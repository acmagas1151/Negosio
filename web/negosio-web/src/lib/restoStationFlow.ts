import type { RestoStationAssignmentSummaryDto, RestoStationDto } from '../api/restoTypes'
import { isOutcomeUnknown } from './restoErrors'

/** D-30: adding a second station would silently un-assign every product that relies on the single-station default. */
export interface AssignmentWarning {
  needed: boolean
  productCount: number
  /** The existing station those products currently go to (the bulk-assign target). */
  station: Pick<RestoStationDto, 'id' | 'name'> | null
}

export function planStationCreation(summary: RestoStationAssignmentSummaryDto, stations: RestoStationDto[]): AssignmentWarning {
  const active = stations.filter((s) => s.isActive)
  const needed = active.length === 1 && summary.relyingOnSingleStationDefaultCount > 0
  return {
    needed,
    productCount: needed ? summary.relyingOnSingleStationDefaultCount : 0,
    station: needed ? { id: active[0].id, name: active[0].name } : null,
  }
}

export type StepStatus = 'waiting' | 'working' | 'done' | 'failed' | 'unknown'
export interface FlowSteps {
  assign: StepStatus | 'skipped'
  create: StepStatus
}

/** Full success is only ever claimed when every requested step has been CONFIRMED done. */
export function isFullSuccess(steps: FlowSteps): boolean {
  return (steps.assign === 'done' || steps.assign === 'skipped') && steps.create === 'done'
}

export function stepOutcomeForError(error: unknown): 'failed' | 'unknown' {
  return isOutcomeUnknown(error) ? 'unknown' : 'failed'
}

export interface FlowContext {
  count: number
  stationName: string
  newName: string
  assignedCount?: number
  /** The create got no usable answer, so the station list was read to find out; it showed the station. */
  reconciled?: boolean
  /** What that read showed when the station was NOT found: the list was readable but did not contain it, or could not be read. */
  listCheck?: 'absent' | 'failed'
}

/** The honest one-line summary shown under the progress list. */
export function describeFlow(steps: FlowSteps, ctx: FlowContext): string {
  const assigned = ctx.assignedCount ?? ctx.count
  const verified = `“${ctx.newName}” is now in the station list. The confirmation did not reach this screen, so the list was checked.`
  if (isFullSuccess(steps) && ctx.reconciled) {
    return steps.assign === 'skipped'
      ? `${verified} ${ctx.count} products have no station until you assign them.`
      : `${assigned} products assigned to “${ctx.stationName}”. ${verified}`
  }
  if (isFullSuccess(steps)) {
    return steps.assign === 'skipped'
      ? `“${ctx.newName}” was added. ${ctx.count} products have no station until you assign them.`
      : `${assigned} products assigned to “${ctx.stationName}”, and “${ctx.newName}” was added.`
  }
  if (steps.assign === 'unknown') {
    return 'No response was received for assigning the products, so it is not known whether that was applied. The station was not added.'
  }
  if (steps.assign === 'failed') {
    return 'The products were not assigned and the station has not been added. Nothing was changed.'
  }
  if (steps.assign === 'done' && steps.create === 'failed') {
    return `The ${assigned} products stay assigned to “${ctx.stationName}” (they were already going there). “${ctx.newName}” has not been added.`
  }
  if (steps.assign === 'done' && steps.create === 'unknown') {
    return `The ${assigned} products stay assigned to “${ctx.stationName}”. ${unknownCreate(ctx)}`
  }
  if (steps.assign === 'skipped' && steps.create === 'failed') {
    return `“${ctx.newName}” has not been added.`
  }
  if (steps.assign === 'skipped' && steps.create === 'unknown') {
    return unknownCreate(ctx)
  }
  return 'Working…'
}

/** Only states what is known: no response arrived, and what the follow-up read of the station list did or did not show. */
function unknownCreate(ctx: FlowContext): string {
  return ctx.listCheck === 'failed'
    ? `No response was received for adding “${ctx.newName}”, and the station list could not be checked, so it is not known whether it was added.`
    : `No response was received for adding “${ctx.newName}”, and it is not in the station list right now. It may still be added, so check the list before trying again.`
}
