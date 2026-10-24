import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Building2, UtensilsCrossed } from 'lucide-react'
import { restoOrdersApi } from '../../api/restoOrders'
import { sessionsApi } from '../../api/pos'
import { ApiError } from '../../api/client'
import type { BranchDto } from '../../api/types'
import type { RestoMenuItemDto } from '../../api/restoTypes'
import { ApprovalModal } from '../../components/resto/counter/ApprovalModal'
import { CartPanel } from '../../components/resto/counter/CartPanel'
import { CounterNotices } from '../../components/resto/counter/CounterNotices'
import { ItemModal } from '../../components/resto/counter/ItemModal'
import { PaidPanel } from '../../components/resto/counter/PaidPanel'
import { RestoPaymentModal } from '../../components/resto/counter/RestoPaymentModal'
import { MenuGrid } from '../../components/resto/counter/MenuGrid'
import { OpenOrdersPanel } from '../../components/resto/counter/OpenOrdersPanel'
import { DashboardLayout } from '../../components/layout/DashboardLayout'
import { Button, ConfirmDialog, EmptyState, ErrorState, Select, SkeletonText } from '../../components/ui'
import { useAuth } from '../../auth/AuthContext'
import { useRestoBranch } from '../../hooks/useRestoBranch'
import { useRestoCounter } from '../../hooks/useRestoCounter'
import { useRestoRelease } from '../../hooks/useRestoRelease'
import { useRestoSettlement } from '../../hooks/useRestoSettlement'
import { liveItems } from '../../lib/restoOrderFlow'
import { ordersWithAttempts } from '../../lib/restoSettlementStorage'
import { useCan } from '../../lib/useCan'
import { RestoThemeScope } from '../../theme/ThemeScope'

/** Counter (Pay-as-you-order) ordering. Taking payment arrives in the next stage; items are kept on the open order. */
export default function CounterPage() {
  const ctx = useRestoBranch()

  let body
  if (ctx.isLoading) {
    body = (
      <div className="space-y-3" aria-busy="true">
        <SkeletonText className="w-48" />
        <SkeletonText className="w-full" />
      </div>
    )
  } else if (ctx.isError) {
    body = <ErrorState title="Could not load your branches" onRetry={() => void ctx.refetch()} />
  } else if (!ctx.branch) {
    body = <EmptyState icon={Building2} title="No branch available" description="Ask an owner to assign you to a branch." />
  } else {
    body = (
      <>
        {ctx.canPick && (
          <div className="mb-4">
            <Select label="Branch" name="branch" value={ctx.branch.id} onChange={(e) => ctx.setBranchId(e.target.value)} className="min-w-56">
              {ctx.branches.filter((b) => b.isActive).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <CounterGate key={ctx.branch.id} branch={ctx.branch} tenantId={ctx.tenantId} />
      </>
    )
  }

  return (
    <DashboardLayout title="Counter">
      <RestoThemeScope>{body}</RestoThemeScope>
    </DashboardLayout>
  )
}

/** Checks the two preconditions the server enforces: counter ordering enabled for the branch, and the caller's own open session. */
function CounterGate({ branch, tenantId }: { branch: BranchDto; tenantId: string }) {
  const canOpenSetup = useCan('resto:setup')
  const session = useQuery({
    queryKey: ['resto', tenantId, branch.id, 'session'],
    queryFn: () => sessionsApi.current({ branchId: branch.id }),
    retry: false,
  })

  if (!branch.supportsPayAsYouOrder) {
    return (
      <EmptyState
        icon={UtensilsCrossed}
        title="Counter ordering is not turned on for this branch"
        description={canOpenSetup ? 'Turn on Pay-as-you-order in Restaurant setup.' : 'Ask a manager to turn on Pay-as-you-order.'}
        action={canOpenSetup ? <Link to="/restaurant/setup/service-types" className="text-sm font-semibold text-primary-700 hover:underline">Open order types</Link> : undefined}
      />
    )
  }
  if (session.isLoading) return <SkeletonText className="w-full" />
  const noSession = session.error instanceof ApiError && session.error.status === 404
  if (session.isError && !noSession) return <ErrorState title="Could not check your register session" onRetry={() => void session.refetch()} />

  return (
    <>
      {noSession && (
        <p className="mb-4 rounded-lg border border-warning/30 bg-warning-light px-3 py-2 text-sm text-warning-strong" role="status">
          You have no open register session on this branch, so orders cannot be started.{' '}
          <Link to="/pos" className="font-semibold underline">Open a register</Link>
        </p>
      )}
      <CounterWorkspace branch={branch} tenantId={tenantId} registerSessionId={session.data?.id ?? null} canOpenSetup={canOpenSetup} />
    </>
  )
}

function CounterWorkspace({ branch, tenantId, registerSessionId, canOpenSetup }: { branch: BranchDto; tenantId: string; registerSessionId: string | null; canOpenSetup: boolean }) {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const [menuVersion, setMenuVersion] = useState(0)
  const [picked, setPicked] = useState<RestoMenuItemDto | null>(null)
  const [confirmStartOver, setConfirmStartOver] = useState(false)

  const openOrders = useQuery({
    queryKey: ['resto', tenantId, branch.id, 'open-orders'],
    queryFn: () => restoOrdersApi.list({ branchId: branch.id, status: 'Open', mine: true, limit: 50 }),
  })
  const onMenuStale = useCallback(() => setMenuVersion((v) => v + 1), [])
  const onOrdersChanged = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['resto', tenantId, branch.id, 'open-orders'] })
  }, [queryClient, tenantId, branch.id])

  const counter = useRestoCounter({
    scope: { tenantId, branchId: branch.id, userId: user?.id ?? '' },
    registerSessionId,
    onMenuStale,
    onOrdersChanged,
    hasPaymentAttempt: (id) => ordersWithAttempts({ tenantId, branchId: branch.id }).includes(id),
  })

  const canFixStock = useCan('inventory:write')
  const settlement = useRestoSettlement({
    scope: { tenantId, branchId: branch.id },
    order: counter.order,
    registerSessionId,
    adoptOrder: counter.adoptServerOrder,
    fetchOrder: counter.fetchOrder,
    canFixStock,
    onSettled: onOrdersChanged,
    notify: (text) => counter.setNotice({ tone: 'info', text }),
    leaveOrder: counter.clearOrder,
  })
  const release = useRestoRelease(counter.order, counter.fetchOrder, counter.adoptServerOrder)
  const [payOpen, setPayOpen] = useState(false)

  // A saved payment attempt always brings its order back, even if the "current order" pointer was lost.
  const recovered = useRef(false)
  useEffect(() => {
    if (counter.loading || recovered.current || counter.order) return
    recovered.current = true
    const ids = ordersWithAttempts({ tenantId, branchId: branch.id })
    if (ids.length > 0) void counter.resume(ids[0])
  }, [counter, tenantId, branch.id])

  // "Paid" is only shown once nothing about the payment is in doubt.
  const paid =
    counter.order?.status === 'Settled' &&
    !settlement.blocking &&
    !(settlement.phase === 'idle' && ordersWithAttempts({ tenantId, branchId: branch.id }).includes(counter.order.id))
  const locked = counter.busy || counter.pending !== null || counter.approval !== null || counter.loading || settlement.blocking || settlement.busy
  const itemCount = counter.order ? liveItems(counter.order).length : 0
  const openPayment = async () => {
    if (settlement.phase === 'idle') {
      settlement.reset()
      await settlement.checkStock()
    }
    setPayOpen(true)
  }
  const approvalItem = counter.approval?.write.kind === 'add' ? counter.approval.write.label : ''

  return (
    <div className="space-y-4">
      <CounterNotices
        notice={counter.notice}
        pending={counter.pending}
        createCheck={counter.createCheck}
        busy={counter.busy}
        onDismiss={counter.dismissNotice}
        onResend={() => void counter.resendPending()}
        onCheckCreated={() => void counter.checkCreated()}
        onAdopt={(id) => void counter.adoptOrder(id)}
        onAbandonCreate={counter.abandonCreate}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <MenuGrid
          tenantId={tenantId}
          branchId={branch.id}
          canOpenSetup={canOpenSetup}
          menuVersion={menuVersion}
          disabled={locked || paid || !counter.editable || (!registerSessionId && !counter.order)}
          onPick={setPicked}
        />
        <div className="space-y-4">
          {paid && counter.order ? (
            <PaidPanel
              order={counter.order}
              result={settlement.result}
              saleNumber={settlement.paidSale?.number ?? null}
              message={settlement.message}
              release={{ state: release.state, busy: release.busy, note: release.note, pollExpired: release.pollExpired, release: () => void release.release() }}
              onNewOrder={() => {
                settlement.startNewOrder()
                counter.clearOrder()
              }}
            />
          ) : (
            <CartPanel
              order={counter.order}
              locked={locked}
              editable={counter.editable}
              onRemove={(item) => void counter.removeItem(item)}
              onStartOver={() => setConfirmStartOver(true)}
              onPay={() => void openPayment()}
              payLabel={settlement.blocking ? 'Payment status unknown — open' : settlement.holding ? 'Payment on hold — open' : 'Pay'}
              payDisabled={settlement.blocking || settlement.holding ? false : itemCount === 0 || locked || !counter.editable || !registerSessionId}
            />
          )}
          <OpenOrdersPanel
            rows={openOrders.data?.items ?? []}
            currentId={counter.order?.id ?? null}
            disabled={locked}
            onResume={(id) => void counter.resume(id)}
          />
        </div>
      </div>

      {(settlement.blocking || settlement.holding) && !payOpen && (
        <div role="alert" data-testid="payment-unknown-banner" className="flex flex-wrap items-center gap-3 rounded-lg border border-danger/30 bg-danger-light px-4 py-3 text-sm text-danger-strong">
          <span className="flex-1">{settlement.message?.text ?? 'A payment on this order is unresolved. Do not take payment again.'}</span>
          <Button size="sm" onClick={() => setPayOpen(true)}>Open payment</Button>
        </div>
      )}

      {payOpen && counter.order && settlement.phase !== 'settled' && (
        <RestoPaymentModal
          order={counter.order}
          phase={settlement.phase}
          record={settlement.record}
          busy={settlement.busy}
          message={settlement.message}
          stock={settlement.stock}
          canFixStock={canFixStock}
          onPay={(rows) => void settlement.pay(rows)}
          onRetrySame={() => void settlement.retrySame()}
          onCheckStatus={() => void settlement.checkStatus()}
          onClearCorrupt={settlement.clearCorrupt}
          onClose={() => setPayOpen(false)}
        />
      )}

      {picked && !counter.approval && (
        <ItemModal
          key={picked.productVariantId}
          item={picked}
          busy={counter.busy}
          onAdd={(input) => counter.addItem(input)}
          onClose={() => setPicked(null)}
        />
      )}

      {counter.approval && (
        <ApprovalModal
          subject={`A discount on ${approvalItem}`}
          error={counter.approval.error}
          submitting={counter.busy}
          onSubmit={(credentials) => {
            void counter.submitApproval(credentials).then((added) => {
              if (added) setPicked(null)
            })
          }}
          onCancel={() => {
            counter.cancelApproval()
            setPicked(null)
          }}
        />
      )}

      <ConfirmDialog
        open={confirmStartOver}
        onClose={() => setConfirmStartOver(false)}
        onConfirm={() => {
          setConfirmStartOver(false)
          void counter.startOver()
        }}
        title="Cancel this order?"
        message="Everything on this order will be removed and the order cancelled. Nothing has been paid or sent to the kitchen."
        confirmLabel="Cancel order"
        tone="danger"
      />
    </div>
  )
}
