import type { RestoStationImpactDto, RestoTableImpactDto } from '../api/restoTypes'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What disabling a table really does (D-2: it is allowed; an open order is never stranded). */
export function tableDisableCopy(impact: RestoTableImpactDto): string {
  return impact.hasOpenOrder
    ? 'This table has an open order. The order stays open and can still be completed, but no new visit can start at this table.'
    : 'No new visit can start at this table. Nothing else changes.'
}

/** What disabling a station really does: new items are blocked; tickets already sent stay on the kitchen display. */
export function stationDisableCopy(impact: RestoStationImpactDto): string {
  const parts: string[] = ['No new items can be sent to this station.']
  if (impact.liveTicketCount > 0 || impact.draftItemCount > 0) {
    parts.push(
      `${plural(impact.liveTicketCount, 'ticket', 'tickets')} already on the kitchen display and ` +
        `${plural(impact.draftItemCount, 'draft item', 'draft items')} on open orders stay as they are.`,
    )
  }
  if (impact.assignedProductCount > 0) {
    parts.push(
      `${plural(impact.assignedProductCount, 'product is', 'products are')} assigned to it and will show as ` +
        '“assigned to a disabled station” until you reassign them.',
    )
  }
  return parts.join(' ')
}

export const pluralize = plural
