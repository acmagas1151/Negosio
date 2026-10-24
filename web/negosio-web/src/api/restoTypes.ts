import type { CheckoutPaymentInput } from './types'

// RestoPOS DTOs, mirroring src/Negosio.Application/Resto/RestoSetupContracts.cs. Enums are serialized as strings by the API.
// Kept apart from api/types.ts on purpose (spec D-16) so that file does not grow by the whole Resto surface.

export type ModifierSelectionType = 'Single' | 'Multiple'
export type RestoStationState = 'Assigned' | 'AssignedDisabled' | 'Unassigned'
export type RestoStationSource = 'Explicit' | 'SingleStationDefault' | 'None'

// ---- Tables / stations ----
export interface RestoTableDto {
  id: string
  branchId: string
  branchName: string
  name: string
  isActive: boolean
  createdAtUtc: string
  updatedAtUtc: string
}
export type RestoStationDto = RestoTableDto

export interface RestoTableImpactDto {
  tableId: string
  hasOpenOrder: boolean
  openOrderId: string | null
}

export interface RestoStationImpactDto {
  stationId: string
  draftItemCount: number
  liveTicketCount: number
  assignedProductCount: number
}

export interface CreateNamedRequest {
  branchId: string
  name: string
}

// ---- Modifiers ----
export interface ModifierOptionDto {
  id: string
  name: string
  priceDelta: number
  isActive: boolean
}

export interface ModifierGroupDto {
  id: string
  name: string
  selectionType: ModifierSelectionType
  isActive: boolean
  options: ModifierOptionDto[]
  attachedProductCount: number
}

export interface CreateModifierOptionRequest {
  name: string
  priceDelta: number
}

export interface CreateModifierGroupRequest {
  name: string
  selectionType: ModifierSelectionType
  options: CreateModifierOptionRequest[] | null
}

export interface ProductModifierGroupDto {
  modifierGroupId: string
  groupName: string
  selectionType: ModifierSelectionType
  groupIsActive: boolean
  isRequired: boolean
  displayOrder: number
}

export interface ProductModifierGroupInput {
  modifierGroupId: string
  isRequired: boolean
  displayOrder: number
}

// ---- Station assignment ----
export interface RestoProductStationRowDto {
  productId: string
  productName: string
  categoryName: string | null
  stationId: string | null
  stationName: string | null
  state: RestoStationState
  source: RestoStationSource
}

export interface RestoStationAssignmentSummaryDto {
  activeStationCount: number
  activeProductCount: number
  explicitCount: number
  assignedDisabledCount: number
  unassignedCount: number
  relyingOnSingleStationDefaultCount: number
}

export interface BulkAssignStationResultDto {
  assignedCount: number
}

// ---- Orderable menu (B6) ----
export type RestoStockState = 'Untracked' | 'InStock' | 'Low' | 'Out'
export type RestoNotOrderableReason = 'StationUnassigned' | 'StationDisabled' | 'OutOfStock' | 'RequiredModifierUnavailable'

export interface RestoMenuOptionDto {
  id: string
  name: string
  priceDelta: number
}

export interface RestoMenuModifierGroupDto {
  id: string
  name: string
  selectionType: ModifierSelectionType
  isRequired: boolean
  displayOrder: number
  options: RestoMenuOptionDto[]
}

export interface RestoMenuItemDto {
  productId: string
  productVariantId: string
  productName: string
  variantName: string | null
  sku: string | null
  categoryId: string
  sellingPrice: number
  trackInventory: boolean
  quantityAvailable: number
  stockState: RestoStockState
  stationId: string | null
  stationName: string | null
  stationState: RestoStationState
  stationSource: RestoStationSource
  isOrderable: boolean
  notOrderableReason: RestoNotOrderableReason | null
  modifierGroups: RestoMenuModifierGroupDto[]
}

// ---- Orders ----
export type RestoServiceType = 'PayAsYouOrder' | 'BillOut'
export type RestoOrderStatus = 'Open' | 'Settled' | 'Cancelled' | 'UnpaidClosed'
export type RestoOrderRoundStatus = 'Draft' | 'Released' | 'Voided'
export type RestoKitchenStatus = 'Pending' | 'Acknowledged' | 'Ready' | 'Served'

export interface RestoModifierDto {
  groupName: string
  optionName: string
  priceDelta: number
}

export interface RestoItemDto {
  id: string
  productVariantId: string
  productName: string
  variantName: string | null
  stationName: string
  quantity: number
  unitPrice: number
  grossAmount: number
  discountAmount: number
  taxAmount: number
  netAmount: number
  kitchenStatus: RestoKitchenStatus | null
  voidedAtUtc: string | null
  modifiers: RestoModifierDto[]
  kitchenNote: string | null
}

export interface RestoRoundDto {
  id: string
  roundNumber: number
  status: RestoOrderRoundStatus
  releasedAtUtc: string | null
  items: RestoItemDto[]
}

/** Totals computed by the server with the formula settlement uses. The client never recomputes money. */
export interface RestoOrderSummaryDto {
  subtotal: number
  discountTotal: number
  taxTotal: number
  saleTotal: number
  grandTotal: number
}

export interface RestoOrderDto {
  id: string
  branchId: string
  serviceType: RestoServiceType
  status: RestoOrderStatus
  tableId: string | null
  displayLabel: string | null
  registerSessionId: string
  pricesIncludeTax: boolean
  /** Opaque (base64). Echoed back unchanged as expectedRowVersion. */
  rowVersion: string
  rounds: RestoRoundDto[]
  summary: RestoOrderSummaryDto
  saleId: string | null
}

export interface RestoOrderListRowDto {
  orderId: string
  branchId: string
  serviceType: RestoServiceType
  status: RestoOrderStatus
  tableId: string | null
  tableName: string | null
  displayLabel: string | null
  openedAtUtc: string
  openedByUserId: string
  openedByName: string
  sentItemCount: number
  draftItemCount: number
  sentTotal: number
  saleId: string | null
}

export interface RestoKeysetPageDto<T> {
  items: T[]
  nextAfterId: string | null
}

export interface OpenRestoOrderRequest {
  serviceType: RestoServiceType
  registerSessionId: string
  branchId: string
  tableId: string | null
  displayLabel: string | null
}

export interface RestoDiscountInput {
  type: 'None' | 'FixedAmount' | 'Percentage'
  value: number
}

export interface RestoApprovalInput {
  approverEmail: string
  approverPassword: string
}

export interface AddRestoItemRequest {
  expectedRowVersion: string
  roundId: string
  productVariantId: string
  quantity: number
  stationId: string
  modifierOptionIds: string[]
  discount: RestoDiscountInput | null
  approval: RestoApprovalInput | null
  kitchenNote: string | null
}

export interface VoidRestoItemRequest {
  expectedRowVersion: string
  reason: string
  approval: RestoApprovalInput | null
}

export interface CancelRestoOrderRequest {
  expectedRowVersion: string
  reason: string
  approval: RestoApprovalInput | null
}

export interface RestoStructuralRequest {
  expectedRowVersion: string
}

// ---- Settlement (Stage 4b) ----
export interface SettleRestoOrderRequest {
  expectedRowVersion: string
  /** The idempotency key: a retry with the same key returns the original result. */
  settlementRequestId: string
  registerSessionId: string
  payments: CheckoutPaymentInput[]
}

export interface RestoSettlementResultDto {
  saleId: string
  saleNumber: string
  subtotal: number
  discountTotal: number
  taxTotal: number
  grandTotal: number
  amountPaid: number
  changeDue: number
  /** True when this answer replays a settlement that had already been recorded. */
  wasExisting: boolean
}

export interface RestoStockCheckLineDto {
  productVariantId: string
  productName: string
  variantName: string | null
  required: number
  onHand: number
  shortfall: number
}

export interface RestoStockCheckDto {
  orderId: string
  purpose: 'Settlement' | 'UnpaidClosure'
  applicable: boolean
  notApplicableReason: 'OrderNotOpen' | 'NotBillOut' | 'NoReleasedRound' | null
  hasShortage: boolean
  lines: RestoStockCheckLineDto[]
}

export interface PendingPayoReleaseRowDto {
  orderId: string
  roundId: string
  branchId: string
  settledAtUtc: string
  ageSeconds: number
}

export interface UnacknowledgedTicketRowDto {
  itemId: string
  orderId: string
  roundId: string
  branchId: string
  stationName: string
  productName: string
  quantity: number
  releasedAtUtc: string
  ageSeconds: number
}
