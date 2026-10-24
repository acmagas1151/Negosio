import { Link } from 'react-router-dom'
import { useQueries } from '@tanstack/react-query'
import { AlertCircle, CheckCircle2, Info } from 'lucide-react'
import { restoSetupApi } from '../../../api/restoSetup'
import type { BranchDto } from '../../../api/types'
import { restoErrorMessage } from '../../../lib/restoErrors'
import { restoKeys } from '../../../lib/restoQueryKeys'
import { buildChecklist, isReadyToOrder } from '../../../lib/restoSetupChecklist'
import type { ChecklistStatus, SetupSection } from '../../../lib/restoSetupChecklist'
import { Card, ErrorState, SkeletonText } from '../../ui'

const PATH: Record<SetupSection, string> = {
  'service-types': '/restaurant/setup/service-types',
  tables: '/restaurant/setup/tables',
  stations: '/restaurant/setup/stations',
  assignments: '/restaurant/setup/assignments',
  menu: '/restaurant/setup/menu',
}

const ICON: Record<ChecklistStatus, { Icon: typeof Info; cls: string; label: string }> = {
  ok: { Icon: CheckCircle2, cls: 'text-success', label: 'Done' },
  blocking: { Icon: AlertCircle, cls: 'text-danger', label: 'Needs attention' },
  info: { Icon: Info, cls: 'text-primary-600', label: 'Note' },
}

/** "Finish setup" checklist for one branch. It never claims readiness while any of its reads failed. */
export function SetupChecklistPanel({ tenantId, branch }: { tenantId: string; branch: BranchDto }) {
  const [tables, stations, summary, groups] = useQueries({
    queries: [
      { queryKey: restoKeys.tables(tenantId, branch.id), queryFn: () => restoSetupApi.listTables(branch.id) },
      { queryKey: restoKeys.stations(tenantId, branch.id), queryFn: () => restoSetupApi.listStations(branch.id) },
      { queryKey: restoKeys.summary(tenantId, branch.id), queryFn: () => restoSetupApi.assignmentSummary(branch.id) },
      { queryKey: restoKeys.modifierGroups(tenantId), queryFn: () => restoSetupApi.listModifierGroups() },
    ],
  })

  const failed = [tables, stations, summary, groups].find((q) => q.isError)
  if (failed) {
    return (
      <ErrorState
        title="Could not check this branch’s setup"
        message={restoErrorMessage(failed.error)}
        onRetry={() => void Promise.all([tables, stations, summary, groups].map((q) => q.refetch()))}
      />
    )
  }
  if (!tables.data || !stations.data || !summary.data || !groups.data) {
    return (
      <div className="space-y-2" aria-busy="true">
        <SkeletonText className="w-full" />
        <SkeletonText className="w-full" />
        <SkeletonText className="w-3/4" />
      </div>
    )
  }

  const items = buildChecklist({
    branch,
    tables: tables.data,
    stations: stations.data,
    summary: summary.data,
    modifierGroupCount: groups.data.length,
    attachedProductCount: groups.data.reduce((sum, g) => sum + g.attachedProductCount, 0),
  })
  const ready = isReadyToOrder(items)
  const search = `?branchId=${branch.id}`

  return (
    <Card padding="md">
      <p
        className={`mb-3 text-sm font-semibold ${ready ? 'text-success-strong' : 'text-text-primary'}`}
        data-testid="setup-readiness"
      >
        {ready ? `${branch.name} is ready to take orders.` : `${branch.name} still needs a few things before it can take orders.`}
      </p>
      <ul className="divide-y divide-border" aria-label="Setup checklist">
        {items.map((item) => {
          const { Icon, cls, label } = ICON[item.status]
          return (
            <li key={item.key} className="flex items-start gap-3 py-3" data-status={item.status} data-key={item.key}>
              <Icon className={`mt-0.5 size-4 shrink-0 ${cls}`} aria-label={label} />
              <div className="flex-1">
                <p className="text-sm font-semibold text-text-primary">{item.title}</p>
                <p className="text-[13px] text-text-secondary">{item.detail}</p>
              </div>
              {item.status !== 'ok' && (
                <Link to={{ pathname: PATH[item.section], search }} className="text-[13px] font-semibold text-primary-700 hover:underline">
                  Fix
                </Link>
              )}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
