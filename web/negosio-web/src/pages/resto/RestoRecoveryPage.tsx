import { useCallback, useState } from 'react'
import { Building2 } from 'lucide-react'
import { restoOrdersApi } from '../../api/restoOrders'
import type { PendingPayoReleaseRowDto, UnacknowledgedTicketRowDto } from '../../api/restoTypes'
import { DashboardLayout } from '../../components/layout/DashboardLayout'
import { Button, Callout, EmptyState, ErrorState, Select, SkeletonText } from '../../components/ui'
import { useKeysetList } from '../../hooks/useKeysetList'
import { useRestoBranch } from '../../hooks/useRestoBranch'
import { formatTime } from '../../lib/format'
import { RELEASE_COPY } from '../../lib/restoRelease'
import { RestoThemeScope } from '../../theme/ThemeScope'

/** Worklists for the kitchen side of counter orders: paid orders still waiting for release, and tickets nobody has acknowledged. */
export default function RestoRecoveryPage() {
  const ctx = useRestoBranch()
  let body
  if (ctx.isLoading) body = <SkeletonText className="w-full" />
  else if (ctx.isError) body = <ErrorState title="Could not load your branches" onRetry={() => void ctx.refetch()} />
  else if (!ctx.branch) body = <EmptyState icon={Building2} title="No branch available" description="Ask an owner to assign you to a branch." />
  else {
    body = (
      <div className="space-y-6">
        {ctx.canPick && (
          <Select label="Branch" name="branch" value={ctx.branch.id} onChange={(e) => ctx.setBranchId(e.target.value)} className="min-w-56">
            {ctx.branches
              .filter((b) => b.isActive)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
          </Select>
        )}
        <PendingReleases key={`p-${ctx.branch.id}`} branchId={ctx.branch.id} />
        <UnacknowledgedTickets key={`u-${ctx.branch.id}`} branchId={ctx.branch.id} />
      </div>
    )
  }
  return (
    <DashboardLayout title="Kitchen release">
      <RestoThemeScope>{body}</RestoThemeScope>
    </DashboardLayout>
  )
}

function PendingReleases({ branchId }: { branchId: string }) {
  const list = useKeysetList<PendingPayoReleaseRowDto>(
    (after) => restoOrdersApi.pendingReleases({ branchId, afterOrderId: after, limit: 2 }),
    branchId,
  )
  const [working, setWorking] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const release = useCallback(
    async (row: PendingPayoReleaseRowDto) => {
      if (working) return
      setWorking(row.orderId)
      setNote(null)
      try {
        const fresh = await restoOrdersApi.get(row.orderId)
        const round = fresh.rounds.find((r) => r.status === 'Draft')
        if (!round) setNote('That order has already been released.')
        else {
          await restoOrdersApi.releaseRound(fresh.id, round.id, { expectedRowVersion: fresh.rowVersion })
          setNote('Released. The list was refreshed.')
        }
      } catch {
        setNote('No confirmed answer for that release. The list was refreshed; if the order is still listed it is still waiting for release.')
      } finally {
        setWorking(null)
        await list.reload()
      }
    },
    [list, working],
  )

  return (
    <section aria-label="Paid orders waiting for release" className="space-y-3" data-testid="pending-releases">
      <h2 className="text-base font-bold text-text-primary">Paid orders waiting for release</h2>
      <p className="text-sm text-text-secondary">{RELEASE_COPY.pending}</p>
      {note && <Callout tone="info">{note}</Callout>}
      {list.firstFailed ? (
        <ErrorState title="Could not load this list" onRetry={() => void list.reload()} />
      ) : list.items.length === 0 && !list.loading ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-text-muted" data-testid="pending-empty">
          No paid orders are waiting for release.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
          {list.items.map((r) => (
            <li key={r.orderId} className="flex items-center justify-between gap-3 px-4 py-3 text-sm" data-testid="pending-row">
              <span className="text-text-secondary">
                Order {r.orderId} · paid {formatTime(r.settledAtUtc)} · waiting {Math.round(r.ageSeconds / 60)} min
              </span>
              <Button size="sm" onClick={() => void release(r)} loading={working === r.orderId} disabled={working !== null && working !== r.orderId}>
                Release now
              </Button>
            </li>
          ))}
        </ul>
      )}
      {list.incomplete && (
        <Callout tone="error">
          <span data-testid="pending-incomplete">The next page could not be loaded, so this list is incomplete.</span>
        </Callout>
      )}
      {(list.hasMore || list.incomplete) && (
        <Button variant="secondary" size="sm" onClick={() => void list.loadMore()} loading={list.loading}>
          Load more
        </Button>
      )}
    </section>
  )
}

function UnacknowledgedTickets({ branchId }: { branchId: string }) {
  const list = useKeysetList<UnacknowledgedTicketRowDto>(
    (after) => restoOrdersApi.unacknowledgedTickets({ branchId, afterItemId: after, limit: 20 }),
    branchId,
  )
  return (
    <section aria-label="Unacknowledged tickets" className="space-y-3" data-testid="unacknowledged">
      <h2 className="text-base font-bold text-text-primary">Tickets available to the kitchen but unacknowledged</h2>
      <p className="text-sm text-text-secondary">
        These tickets were released and nobody has acknowledged them yet. This does not show whether the kitchen has received them.
      </p>
      {list.firstFailed ? (
        <ErrorState title="Could not load this list" onRetry={() => void list.reload()} />
      ) : list.items.length === 0 && !list.loading ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-text-muted">No unacknowledged tickets.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
          {list.items.map((t) => (
            <li key={t.itemId} className="px-4 py-3 text-sm text-text-secondary" data-testid="ticket-row">
              {t.quantity} × {t.productName} · {t.stationName} · released {formatTime(t.releasedAtUtc)} · unacknowledged{' '}
              {Math.round(t.ageSeconds / 60)} min
            </li>
          ))}
        </ul>
      )}
      {list.incomplete && <Callout tone="error">The next page could not be loaded, so this list is incomplete.</Callout>}
      {(list.hasMore || list.incomplete) && (
        <Button variant="secondary" size="sm" onClick={() => void list.loadMore()} loading={list.loading}>
          Load more
        </Button>
      )}
    </section>
  )
}
