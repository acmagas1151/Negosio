import type { ReactNode } from 'react'
import { NavLink, useSearchParams } from 'react-router-dom'
import { cn } from '../../../lib/cn'
import { useRestoBranch } from '../../../hooks/useRestoBranch'
import type { RestoBranchContext } from '../../../hooks/useRestoBranch'
import { DashboardLayout } from '../../layout/DashboardLayout'
import { EmptyState, ErrorState, Select, SkeletonText } from '../../ui'
import { RestoThemeScope } from '../../../theme/ThemeScope'
import { Building2 } from 'lucide-react'

const TABS = [
  { label: 'Overview', to: '/restaurant/setup', end: true },
  { label: 'Order types', to: '/restaurant/setup/service-types' },
  { label: 'Tables', to: '/restaurant/setup/tables' },
  { label: 'Stations', to: '/restaurant/setup/stations' },
  { label: 'Product stations', to: '/restaurant/setup/assignments' },
  { label: 'Menu options', to: '/restaurant/setup/menu' },
] as const

/**
 * Chrome shared by every setup screen: the Resto theme scope, the section tabs (which keep `?branchId=`), and the
 * branch bar — a picker for Owner/Admin with several branches, a fixed label otherwise. `branchScoped={false}` is for
 * the tenant-wide menu screen, which does not depend on a branch.
 */
export function RestoSetupLayout({
  title,
  branchScoped = true,
  children,
}: {
  title: string
  branchScoped?: boolean
  children: (ctx: RestoBranchContext & { branch: NonNullable<RestoBranchContext['branch']> }) => ReactNode
}) {
  const ctx = useRestoBranch()
  const [params] = useSearchParams()
  const search = params.get('branchId') ? `?branchId=${params.get('branchId')}` : ''

  let body: ReactNode
  if (ctx.isLoading) {
    body = (
      <div className="space-y-3" aria-busy="true">
        <SkeletonText className="w-48" />
        <SkeletonText className="w-full" />
        <SkeletonText className="w-2/3" />
      </div>
    )
  } else if (ctx.isError) {
    body = <ErrorState title="Could not load your branches" onRetry={() => void ctx.refetch()} />
  } else if (!ctx.branch) {
    body = (
      <EmptyState
        icon={Building2}
        title="No branch available"
        description="Create a branch first, or ask an owner to assign you to one."
      />
    )
  } else {
    body = children({ ...ctx, branch: ctx.branch })
  }

  return (
    <DashboardLayout title={title}>
      <RestoThemeScope>
        <nav aria-label="Restaurant setup sections" className="mb-4 border-b border-border">
          <ul className="-mb-px flex flex-wrap gap-x-6">
            {TABS.map((tab) => (
              <li key={tab.to}>
                <NavLink
                  to={{ pathname: tab.to, search }}
                  end={'end' in tab ? tab.end : false}
                  className={({ isActive }) =>
                    cn(
                      'inline-block border-b-2 px-1 pb-3 text-sm font-semibold transition-colors',
                      isActive
                        ? 'border-primary-500 text-text-primary'
                        : 'border-transparent text-text-muted hover:text-text-primary',
                    )
                  }
                >
                  {tab.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        {branchScoped && ctx.branch && !ctx.isLoading && (
          <div className="mb-5 flex flex-wrap items-end gap-3" data-testid="branch-bar">
            {ctx.canPick ? (
              <Select
                label="Branch"
                name="branch"
                value={ctx.branch.id}
                onChange={(e) => ctx.setBranchId(e.target.value)}
                className="min-w-56"
              >
                {ctx.branches.filter((b) => b.isActive).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            ) : (
              <p className="text-sm text-text-secondary">
                Branch: <span className="font-semibold text-text-primary">{ctx.branch.name}</span>
                {ctx.role === 'Manager' && <span className="text-text-muted"> — you manage this branch.</span>}
              </p>
            )}
          </div>
        )}

        {body}
      </RestoThemeScope>
    </DashboardLayout>
  )
}
