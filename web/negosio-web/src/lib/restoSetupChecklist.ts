import type { BranchDto } from '../api/types'
import type { RestoStationAssignmentSummaryDto, RestoStationDto, RestoTableDto } from '../api/restoTypes'

export type ChecklistStatus = 'ok' | 'blocking' | 'info'
export type SetupSection = 'service-types' | 'tables' | 'stations' | 'assignments' | 'menu'

export interface ChecklistItem {
  key: string
  status: ChecklistStatus
  title: string
  detail: string
  section: SetupSection
}

export interface ChecklistInput {
  branch: Pick<BranchDto, 'supportsPayAsYouOrder' | 'supportsBillOut'>
  tables: RestoTableDto[]
  stations: RestoStationDto[]
  summary: RestoStationAssignmentSummaryDto
  modifierGroupCount: number
  attachedProductCount: number
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * What still stands between this branch and taking orders. Pure so the rules are testable: each blocking item names the
 * real rule it comes from (a Bill-Out order needs an active table; every item needs a station; …).
 */
export function buildChecklist(input: ChecklistInput): ChecklistItem[] {
  const { branch, tables, stations, summary } = input
  const items: ChecklistItem[] = []

  const anyType = branch.supportsPayAsYouOrder || branch.supportsBillOut
  if (anyType) {
    const enabled = [branch.supportsPayAsYouOrder && 'Pay as you order', branch.supportsBillOut && 'Bill out'].filter(Boolean)
    items.push({ key: 'service-types', status: 'ok', section: 'service-types', title: 'Order types', detail: `${enabled.join(' and ')} enabled.` })
  } else {
    items.push({
      key: 'service-types', status: 'blocking', section: 'service-types', title: 'No order type is enabled',
      detail: 'Turn on Pay as you order or Bill out, or no order can be started at this branch.',
    })
  }

  if (branch.supportsBillOut) {
    const activeTables = tables.filter((t) => t.isActive).length
    items.push(
      activeTables > 0
        ? { key: 'tables', status: 'ok', section: 'tables', title: 'Tables', detail: `${plural(activeTables, 'active table', 'active tables')}.` }
        : { key: 'tables', status: 'blocking', section: 'tables', title: 'No active table',
            detail: 'A bill-out order must be opened on a table. Add or enable at least one table.' },
    )
  }

  const activeStations = stations.filter((s) => s.isActive).length
  items.push(
    activeStations > 0
      ? { key: 'stations', status: 'ok', section: 'stations', title: 'Kitchen stations', detail: `${plural(activeStations, 'active station', 'active stations')}.` }
      : { key: 'stations', status: 'blocking', section: 'stations', title: 'No active station',
          detail: 'Every item is prepared at a station. Add or enable at least one station.' },
  )

  if (summary.activeProductCount === 0) {
    items.push({ key: 'products', status: 'blocking', section: 'assignments', title: 'No active products', detail: 'Add products in the catalog before taking orders.' })
  } else if (activeStations > 0) {
    const byDefault = `${plural(summary.relyingOnSingleStationDefaultCount, 'product uses', 'products use')} the branch’s only station by default.`
    if (summary.unassignedCount > 0) {
      items.push({
        key: 'unassigned', status: 'blocking', section: 'assignments',
        title: `${plural(summary.unassignedCount, 'product has', 'products have')} no station`,
        detail: 'These cannot be ordered until each is assigned to a station.',
      })
    }
    if (summary.assignedDisabledCount > 0) {
      items.push({
        key: 'assigned-disabled', status: 'blocking', section: 'assignments',
        title: `${plural(summary.assignedDisabledCount, 'product is', 'products are')} assigned to a disabled station`,
        detail: 'Reassign them to an active station, or enable that station again.',
      })
    }
    if (summary.unassignedCount === 0 && summary.assignedDisabledCount === 0) {
      items.push({
        key: 'assignments', status: 'ok', section: 'assignments', title: 'Product stations',
        detail: summary.relyingOnSingleStationDefaultCount > 0 ? byDefault : 'Every product has a station.',
      })
    } else if (summary.relyingOnSingleStationDefaultCount > 0) {
      items.push({ key: 'default', status: 'info', section: 'assignments', title: 'Single-station default', detail: byDefault })
    }
  }

  if (input.modifierGroupCount > 0 && input.attachedProductCount === 0) {
    items.push({
      key: 'attachments', status: 'info', section: 'menu', title: 'Modifier groups are not attached',
      detail: 'Groups only appear when ordering once they are attached to a product.',
    })
  }

  return items
}

export const isReadyToOrder = (items: ChecklistItem[]) => items.every((i) => i.status !== 'blocking')
