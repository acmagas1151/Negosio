import { useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { AlertTriangle, ChefHat, ClipboardList, Flame, Package, Receipt, Settings, UtensilsCrossed, Warehouse } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { restoOrdersApi } from '../../api/restoOrders'
import { useAuth } from '../../auth/AuthContext'
import { DashboardLayout } from '../../components/layout/DashboardLayout'
import { Badge, Button, Modal, Select, StatusBadge, TextField } from '../../components/ui'
import { useRestoBranch } from '../../hooks/useRestoBranch'
import { cn } from '../../lib/cn'
import { attemptsForTenant } from '../../lib/restoSettlementStorage'
import { type Capability, useCan } from '../../lib/useCan'
import { RestoThemeScope } from '../../theme/ThemeScope'

const PAGE = 50

/**
 * The Restaurant landing page (also the Restaurant module's /dashboard). It uses only existing capabilities and APIs: open
 * orders, paid orders waiting for kitchen release, released-but-unacknowledged tickets, and any payment attempt on this device
 * that has not been resolved. Every number is the server's; a failed read says so and never shows a reassuring zero. Table and
 * kitchen-display widgets arrive with those screens.
 */
export default function RestoHomePage() {
  const { user } = useAuth()
  const ctx = useRestoBranch()
  const canOperate = useCan('resto:operate')
  const branchId = ctx.branch?.id
  const tenantId = ctx.tenantId

  const open = useQuery({
    queryKey: ['resto', tenantId, branchId, 'landing', 'open'],
    queryFn: () => restoOrdersApi.list({ branchId: branchId!, status: 'Open', limit: PAGE }),
    enabled: !!branchId && canOperate,
  })
  const pending = useQuery({
    queryKey: ['resto', tenantId, branchId, 'landing', 'pending'],
    queryFn: () => restoOrdersApi.pendingReleases({ branchId: branchId!, limit: PAGE }),
    enabled: !!branchId && canOperate,
  })
  const tickets = useQuery({
    queryKey: ['resto', tenantId, branchId, 'landing', 'tickets'],
    queryFn: () => restoOrdersApi.unacknowledgedTickets({ branchId: branchId!, limit: PAGE }),
    enabled: !!branchId && canOperate,
  })
  const unresolved = tenantId ? attemptsForTenant(tenantId) : []

  return (
    <DashboardLayout title="Dashboard">
      <RestoThemeScope>
        <div className="space-y-8">
          <section className="relative overflow-hidden rounded-2xl border border-primary-100 bg-primary-50 p-6 pl-8" data-testid="resto-welcome">
            <span className="absolute inset-y-0 left-0 w-2 bg-accent" aria-hidden="true" />
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="brand">
                <UtensilsCrossed className="size-3.5" aria-hidden="true" /> Restaurant
              </Badge>
              {ctx.branch && <span className="text-sm text-text-secondary">{ctx.branch.name}</span>}
            </div>
            <h2 className="mt-2 text-xl font-bold text-text-primary sm:text-2xl">Welcome back, {user?.firstName}</h2>
            <p className="mt-1 text-sm text-text-secondary">Take orders, take payment and keep the kitchen moving.</p>
            {canOperate && (
              <div className="mt-4">
                <Link
                  to="/restaurant/counter"
                  data-testid="open-counter"
                  className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary-600 px-5 text-sm font-semibold text-white shadow-sm hover:bg-primary-700"
                >
                  <UtensilsCrossed className="size-4" aria-hidden="true" /> Open Counter
                </Link>
              </div>
            )}
          </section>

          {ctx.canPick && ctx.branch && (
            <Select label="Branch" name="branch" value={ctx.branch.id} onChange={(e) => ctx.setBranchId(e.target.value)} className="max-w-xs">
              {ctx.branches
                .filter((b) => b.isActive)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </Select>
          )}

          {unresolved.length > 0 && (
            <div role="alert" data-testid="unresolved-payment-alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-danger/30 bg-danger-light px-4 py-3 text-sm text-danger-strong">
              <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />
              <span className="flex-1">
                {unresolved.length === 1 ? 'A payment on this device has not been resolved.' : `${unresolved.length} payments on this device have not been resolved.`} Do not take payment again for
                {unresolved.length === 1 ? ' that order' : ' those orders'}; open the counter to check its status.
              </span>
              <Link to="/restaurant/counter" className="font-semibold underline">
                Open Counter
              </Link>
            </div>
          )}

          {canOperate && (
            <section aria-label="Needs attention" className="space-y-3">
              <h3 className="text-sm font-semibold text-text-primary">Needs attention</h3>
              <div className="grid gap-4 sm:grid-cols-3">
                <StatCard
                  testId="stat-open"
                  icon={ClipboardList}
                  label="Open orders"
                  query={open}
                  count={open.data?.items.length}
                  more={open.data?.nextAfterId != null}
                  to="/restaurant/counter"
                  linkLabel="Open Counter"
                />
                <StatCard
                  testId="stat-release"
                  icon={Flame}
                  label="Paid, waiting for kitchen release"
                  query={pending}
                  count={pending.data?.items.length}
                  more={pending.data?.nextAfterId != null}
                  to="/restaurant/recovery"
                  linkLabel="Kitchen release"
                  hot
                />
                <StatCard
                  testId="stat-tickets"
                  icon={ChefHat}
                  label="Released tickets nobody has acknowledged"
                  query={tickets}
                  count={tickets.data?.items.length}
                  more={tickets.data?.nextAfterId != null}
                  to="/restaurant/recovery"
                  linkLabel="Kitchen release"
                />
              </div>
              <p className="text-xs text-text-muted">Counts come from the server. “Unacknowledged” means released and not yet acknowledged; it does not show whether the kitchen has seen the ticket.</p>
            </section>
          )}

          <section aria-label="Quick actions" className="space-y-3">
            <h3 className="text-sm font-semibold text-text-primary">Quick actions</h3>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <Action capability="resto:operate" to="/restaurant/counter" icon={UtensilsCrossed} title="Open Counter" description="Take a counter order and payment." />
              <Action capability="resto:operate" to="/restaurant/recovery" icon={Flame} title="Kitchen release" description="Paid orders waiting to be released, and tickets nobody has acknowledged." />
              <Action capability="resto:setup" to="/restaurant/setup" icon={Settings} title="Restaurant setup" description="Order types, tables, stations, product stations and menu options." />
              <Action capability="sales:view" to="/sales" icon={Receipt} title="Sales" description="Completed sales and receipts." />
              <Action to="/products" icon={Package} title="Menu items" description="Products and categories behind the menu." />
              <Action to="/inventory" icon={Warehouse} title="Stock levels" description="What is on hand at your branch." />
            </div>
            <p className="text-xs text-text-muted">Tables and the kitchen display arrive in later releases.</p>
          </section>

          {import.meta.env.DEV && <ThemePreview />}
        </div>
      </RestoThemeScope>
    </DashboardLayout>
  )
}

function StatCard({
  testId, icon: Icon, label, query, count, more, to, linkLabel, hot,
}: {
  testId: string
  icon: LucideIcon
  label: string
  query: { isLoading: boolean; isError: boolean; refetch: () => unknown }
  count: number | undefined
  more: boolean
  to: string
  linkLabel: string
  hot?: boolean
}) {
  const shown = count === undefined ? '—' : `${count}${more ? '+' : ''}`
  const attention = !query.isLoading && !query.isError && (count ?? 0) > 0
  return (
    <div data-testid={testId} className={cn('rounded-xl border bg-surface p-4', hot && attention ? 'border-warning/40' : 'border-border')}>
      <div className="flex items-center gap-2 text-sm font-medium text-text-secondary">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary-50 text-primary-700">
          <Icon className="size-4" aria-hidden="true" />
        </span>
        {label}
      </div>
      {query.isError ? (
        <p className="mt-3 text-sm text-danger" role="alert">
          Could not load this.{' '}
          <button type="button" className="font-semibold underline" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      ) : (
        <p className="mt-3 text-3xl font-bold tabular-nums text-text-primary" aria-busy={query.isLoading}>
          {query.isLoading ? '…' : shown}
        </p>
      )}
      {hot && attention && <StatusBadge kind="warning" label="Needs attention" className="mt-2" />}
      <Link to={to} className="mt-2 flex min-h-11 items-center text-sm font-semibold text-primary-700 hover:underline">
        {linkLabel}
      </Link>
    </div>
  )
}

function Action({
  capability, to, icon: Icon, title, description,
}: {
  capability?: Capability
  to: string
  icon: LucideIcon
  title: string
  description: string
}): ReactNode {
  const allowed = useCan(capability ?? 'pos:operate')
  if (capability && !allowed) return null
  return (
    <Link
      to={to}
      className="flex items-start gap-3 rounded-xl border border-border bg-surface p-4 transition-colors hover:border-primary-500 hover:bg-primary-50"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-700">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <span>
        <span className="block text-sm font-semibold text-text-primary">{title}</span>
        <span className="block text-xs text-text-secondary">{description}</span>
      </span>
    </Link>
  )
}

/** Development-only: lets the theme be checked by eye and by the browser scenes. */
function ThemePreview() {
  const [modalOpen, setModalOpen] = useState(false)
  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="Theme preview (development only)">
      <h2 className="text-sm font-bold">Theme preview (development only)</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Button>Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="destructive">Destructive</Button>
        <Badge tone="brand">Brand</Badge>
        <Badge tone="success">Success</Badge>
        <Badge tone="warning">Warning</Badge>
      </div>
      <TextField label="Focus ring check" name="focus-check" />
      <Button variant="secondary" onClick={() => setModalOpen(true)}>
        Open modal preview
      </Button>
      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Modal preview" footer={<Button onClick={() => setModalOpen(false)}>Done</Button>}>
        <p>This dialog is portaled to the page body but must still use the Resto theme.</p>
        <div className="mt-3">
          <TextField label="Field inside the modal" name="modal-field" />
        </div>
      </Modal>
    </section>
  )
}
