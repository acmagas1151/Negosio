import { ApiError } from '../api/client'
import type {
  AddRestoItemRequest,
  OpenRestoOrderRequest,
  RestoDiscountInput,
  RestoItemDto,
  RestoMenuItemDto,
  RestoMenuModifierGroupDto,
  RestoNotOrderableReason,
  RestoOrderDto,
  RestoOrderListRowDto,
  RestoRoundDto,
  RestoStructuralRequest,
  VoidRestoItemRequest,
} from '../api/restoTypes'
import { isOutcomeUnknown } from './restoErrors'

// Pure logic for the counter (Pay-as-you-order) ordering flow. Nothing here touches the network or the DOM.
// Money is never computed here: line and summary amounts come from the server's order DTO.

/** A structural write whose outcome is not known yet. Re-sending it unchanged is duplicate-proof (see the Stage 4 plan §3.2). */
export type PendingWrite =
  | { kind: 'create'; startedAtMs: number; request: OpenRestoOrderRequest }
  | { kind: 'round'; orderId: string; request: RestoStructuralRequest }
  | { kind: 'add'; orderId: string; label: string; request: AddRestoItemRequest }
  | { kind: 'void'; orderId: string; itemId: string; label: string; request: VoidRestoItemRequest }

export type WriteOutcome =
  | 'unknown' // no usable answer: network, timeout, 5xx
  | 'version-conflict' // the order changed since the version we sent
  | 'approval-required'
  | 'invalid-approver'
  | 'station-changed' // setup changed after the menu loaded
  | 'rejected' // any other definitive refusal

const STATION_CODES = new Set([
  'RESTO_STATION_MISMATCH',
  'RESTO_STATION_NOT_ASSIGNED',
  'RESTO_STATION_INACTIVE',
  'RESTO_STATION_NOT_FOUND',
  'RESTO_PRODUCT_NOT_ORDERABLE',
])

export function classifyWriteError(error: unknown): WriteOutcome {
  if (isOutcomeUnknown(error)) return 'unknown'
  if (error instanceof ApiError) {
    if (error.code === 'RESTO_ORDER_CONCURRENCY_CONFLICT') return 'version-conflict'
    if (error.code === 'DISCOUNT_APPROVAL_REQUIRED') return 'approval-required'
    if (error.code === 'INVALID_APPROVER_CREDENTIALS') return 'invalid-approver'
    if (STATION_CODES.has(error.code)) return 'station-changed'
  }
  return 'rejected'
}

/** What may be written to storage: never an approver's credentials. */
export function withoutCredentials(write: PendingWrite): PendingWrite {
  if (write.kind === 'add') return { ...write, request: { ...write.request, approval: null } }
  if (write.kind === 'void') return { ...write, request: { ...write.request, approval: null } }
  return write
}

// ---- Modifier selection ----

export function toggleOption(group: RestoMenuModifierGroupDto, selected: readonly string[], optionId: string): string[] {
  const inGroup = new Set(group.options.map((o) => o.id))
  const others = selected.filter((id) => !inGroup.has(id))
  const mine = selected.filter((id) => inGroup.has(id))
  if (group.selectionType === 'Single') return mine.includes(optionId) && !group.isRequired ? others : [...others, optionId]
  return mine.includes(optionId) ? [...others, ...mine.filter((id) => id !== optionId)] : [...others, ...mine, optionId]
}

/** UX-only mirror of the server rules (the server stays the authority). Keys are group ids. */
export function validateSelection(groups: readonly RestoMenuModifierGroupDto[], selected: readonly string[]): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const g of groups) {
    const chosen = g.options.filter((o) => selected.includes(o.id)).length
    if (g.isRequired && chosen === 0) errors[g.id] = `Choose an option for ${g.name}.`
    else if (g.selectionType === 'Single' && chosen > 1) errors[g.id] = `Choose only one option for ${g.name}.`
  }
  return errors
}

// ---- Building requests ----

export interface AddItemInput {
  rowVersion: string
  roundId: string
  item: RestoMenuItemDto
  selectedOptionIds: readonly string[]
  quantity: number
  note: string
  discount: RestoDiscountInput
}

/** The station always comes from the menu's resolved station — the cashier never picks one (D-19). */
export function buildAddItemRequest(input: AddItemInput): AddRestoItemRequest {
  const { item } = input
  if (!item.isOrderable || !item.stationId) throw new Error('That item cannot be ordered right now.')
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) throw new Error('Enter a quantity of at least 1.')
  const note = input.note.trim()
  const hasDiscount = input.discount.type !== 'None' && input.discount.value > 0
  return {
    expectedRowVersion: input.rowVersion,
    roundId: input.roundId,
    productVariantId: item.productVariantId,
    quantity: input.quantity,
    stationId: item.stationId,
    modifierOptionIds: [...input.selectedOptionIds],
    discount: hasDiscount ? { type: input.discount.type, value: input.discount.value } : null,
    approval: null,
    kitchenNote: note === '' ? null : note,
  }
}

export function itemLabel(item: { productName: string; variantName: string | null }): string {
  return item.variantName ? `${item.productName} (${item.variantName})` : item.productName
}

// ---- Reading the order ----

export function draftRound(order: RestoOrderDto): RestoRoundDto | undefined {
  return order.rounds.find((r) => r.status === 'Draft')
}

export function liveItems(order: RestoOrderDto): RestoItemDto[] {
  return order.rounds.filter((r) => r.status !== 'Voided').flatMap((r) => r.items.filter((i) => i.voidedAtUtc === null))
}

/** An order the counter may still change: Pay-as-you-order, Open, and nothing released to the kitchen yet. */
export function isEditable(order: RestoOrderDto): boolean {
  return order.serviceType === 'PayAsYouOrder' && order.status === 'Open' && !order.rounds.some((r) => r.status === 'Released')
}

export function modifierText(item: RestoItemDto): string[] {
  return item.modifiers.map((m) => m.optionName)
}

// ---- Menu copy ----

export function notOrderableCopy(reason: RestoNotOrderableReason | null, canOpenSetup: boolean): string {
  switch (reason) {
    case 'StationUnassigned':
      return canOpenSetup ? 'No kitchen station assigned. Assign one in Restaurant setup.' : 'No kitchen station assigned. Ask a manager to assign one.'
    case 'StationDisabled':
      return canOpenSetup ? 'Its kitchen station is disabled. Enable it in Restaurant setup.' : 'Its kitchen station is disabled. Ask a manager.'
    case 'RequiredModifierUnavailable':
      return 'A required option is unavailable.'
    case 'OutOfStock':
      return 'Out of stock'
    default:
      return 'Not available'
  }
}

// ---- Uncertain order creation (D-36) ----

/**
 * Orders that could be the result of a create whose answer was lost: the caller's own open counter orders, still empty,
 * opened after the attempt began (a small allowance covers clock differences). The caller chooses; nothing is adopted
 * automatically, because an empty order opened some other way would look identical.
 */
export function createCandidates(rows: readonly RestoOrderListRowDto[], startedAtMs: number, skewMs = 120_000): RestoOrderListRowDto[] {
  return rows.filter(
    (r) =>
      r.serviceType === 'PayAsYouOrder' &&
      r.status === 'Open' &&
      r.draftItemCount === 0 &&
      r.sentItemCount === 0 &&
      Date.parse(r.openedAtUtc) >= startedAtMs - skewMs,
  )
}

// ---- Copy for write outcomes (never claims more than is known) ----

export function describeWrite(write: PendingWrite): string {
  switch (write.kind) {
    case 'create':
      return 'starting the order'
    case 'round':
      return 'preparing the order'
    case 'add':
      return `adding ${write.label}`
    case 'void':
      return `removing ${write.label}`
  }
}

export function uncertainCopy(write: PendingWrite): string {
  return `No response was received for ${describeWrite(write)}, so it is not known whether it was applied.`
}

export function versionConflictCopy(write: PendingWrite): string {
  switch (write.kind) {
    case 'add':
      return `The order changed, so it was refreshed. Check whether ${write.label} is on it before adding it again.`
    case 'void':
      return `The order changed, so it was refreshed. Check whether ${write.label} is still on it.`
    default:
      return 'The order changed, so it was refreshed. Check it and try again.'
  }
}
