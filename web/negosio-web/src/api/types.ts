export type BusinessType = 'Retail' | 'FoodAndBeverage' | 'DiagnosticCenter'

export type UserRole =
  | 'Owner'
  | 'Admin'
  | 'Manager'
  | 'Cashier'
  | 'InventoryStaff'
  | 'KitchenStaff'
  | 'Viewer'

export interface RegisterBranchInput {
  name: string
  code: string
  addressLine1: string
  addressLine2: string | null
  city: string
  province: string
  postalCode: string | null
}

export interface RegisterOwnerInput {
  firstName: string
  lastName: string
  email: string
  password: string
}

export interface RegisterRequest {
  businessName: string
  businessType: BusinessType
  branch: RegisterBranchInput
  owner: RegisterOwnerInput
}

export interface RegisterResponse {
  tenantId: string
  branchId: string
  ownerUserId: string
}

export interface LoginRequest {
  email: string
  password: string
}

export interface AuthUser {
  id: string
  tenantId: string
  tenantName: string
  businessType: BusinessType
  firstName: string
  lastName: string
  email: string
  role: UserRole
}

export interface LoginResponse {
  accessToken: string
  expiresAtUtc: string
  user: AuthUser
}

export interface DashboardResponse {
  tenant: { id: string; name: string; businessType: BusinessType }
  branchCount: number
  userCount: number
  totalProducts: number
  activeCategories: number
  lowStockItems: number
  todaysSales: number
  todaysTransactions: number
  averageTransactionValue: number
}

export interface ApiErrorBody {
  code: string
  message: string
  traceId: string
  errors?: Record<string, string[]>
}

export interface PagedResult<T> {
  items: T[]
  page: number
  pageSize: number
  totalCount: number
  totalPages: number
}

export interface CategoryDto {
  id: string
  name: string
  description: string | null
  isActive: boolean
  productCount: number
  createdAtUtc: string
  updatedAtUtc: string
}

export interface CreateCategoryRequest {
  name: string
  description: string | null
}

export interface UpdateCategoryRequest {
  name: string
  description: string | null
  isActive: boolean
}

export interface CategoryListParams {
  search?: string
  isActive?: boolean
  page?: number
  pageSize?: number
}

export interface ProductVariantDto {
  id: string
  name: string
  isDefault: boolean
  sku: string | null
  barcode: string | null
  costPrice: number | null
  sellingPrice: number
  isActive: boolean
  createdAtUtc: string
  updatedAtUtc: string
}

export interface ProductDto {
  id: string
  categoryId: string
  categoryName: string
  name: string
  description: string | null
  trackInventory: boolean
  isActive: boolean
  hasVariants: boolean
  variantCount: number
  sku: string | null
  barcode: string | null
  minCostPrice: number | null
  maxCostPrice: number | null
  minSellingPrice: number
  maxSellingPrice: number
  createdAtUtc: string
  updatedAtUtc: string
}

export interface ProductDetailDto {
  product: ProductDto
  variants: ProductVariantDto[]
}

export interface VariantInput {
  name: string
  sku: string | null
  barcode: string | null
  costPrice: number
  sellingPrice: number
}

export interface CreateProductRequest {
  categoryId: string
  name: string
  description: string | null
  trackInventory: boolean
  sku: string | null
  barcode: string | null
  costPrice: number
  sellingPrice: number
  variants: VariantInput[] | null
}

export interface UpdateProductRequest {
  categoryId: string
  name: string
  description: string | null
  trackInventory: boolean
  isActive: boolean
  sku: string | null
  barcode: string | null
  costPrice: number
  sellingPrice: number
}

export type ProductSortBy = 'name' | 'sellingprice' | 'createdatutc'

export interface ProductListParams {
  search?: string
  categoryId?: string
  isActive?: boolean
  trackInventory?: boolean
  page?: number
  pageSize?: number
  sortBy?: ProductSortBy
  sortDirection?: 'asc' | 'desc'
}

// ---- Branches (read-only selector feed) ----

export interface BranchDto {
  id: string
  name: string
  code: string
  addressLine1: string
  addressLine2: string | null
  city: string
  province: string
  postalCode: string | null
  contactNumber: string | null
  isActive: boolean
  createdAtUtc: string
  assignedStaffCount: number
  /** RestoPOS service types enabled for this branch (M4). Disabling one only blocks starting new orders of that type. */
  supportsPayAsYouOrder: boolean
  supportsBillOut: boolean
}

export interface CreateBranchRequest {
  name: string
  code: string
  addressLine1: string
  addressLine2: string | null
  city: string
  province: string
  postalCode: string | null
}

export type UpdateBranchRequest = Omit<CreateBranchRequest, 'code'>

// ---- Inventory ----

export type InventoryStatus = 'OutOfStock' | 'LowStock' | 'InStock'

export interface InventoryRowDto {
  id: string
  branchId: string
  branchName: string
  productId: string
  productName: string
  productVariantId: string
  variantName: string
  isDefaultVariant: boolean
  sku: string | null
  quantityOnHand: number
  reorderLevel: number
  status: InventoryStatus
  costPrice: number | null
  sellingPrice: number
  concurrencyToken: string
  updatedAtUtc: string
}

export type StockMovementType =
  | 'OpeningStock'
  | 'AdjustmentIncrease'
  | 'AdjustmentDecrease'
  | 'Sale'
  | 'Return'
  | 'TransferIn'
  | 'TransferOut'
  | 'Purchase'
  | 'Waste'

export interface StockMovementDto {
  id: string
  branchId: string
  branchName: string
  productId: string
  productName: string
  productVariantId: string
  variantName: string
  type: StockMovementType
  quantity: number
  quantityBefore: number
  quantityAfter: number
  reason: string | null
  createdByUserId: string
  createdByName: string
  createdAtUtc: string
}

export interface AdjustInventoryRequest {
  branchId: string
  productId: string
  productVariantId: string | null
  adjustment: number
  reason: string
  reorderLevel: number | null
  expectedConcurrencyToken: string | null
}

export interface InventoryListParams {
  branchId?: string
  productId?: string
  categoryId?: string
  search?: string
  lowStock?: boolean
  page?: number
  pageSize?: number
}

export interface MovementListParams {
  branchId?: string
  productId?: string
  productVariantId?: string
  type?: StockMovementType
  fromUtc?: string
  toUtc?: string
  page?: number
  pageSize?: number
}

// ---- POS: registers & sessions ----

export type RegisterSessionStatus = 'Open' | 'Closed'

export interface RegisterOpenSessionDto {
  sessionId: string
  openedByUserId: string
  openedByName: string
  openedAtUtc: string
  openingCash: number
}

export interface RegisterDto {
  id: string
  branchId: string
  branchName: string
  name: string
  code: string
  isActive: boolean
  createdAtUtc: string
  updatedAtUtc: string
  openSession: RegisterOpenSessionDto | null
}

export interface CreateRegisterRequest {
  branchId: string
  name: string
  code: string
}

export interface UpdateRegisterRequest {
  name: string
  code: string
  isActive: boolean
}

export interface RegisterListParams {
  branchId?: string
  isActive?: boolean
  page?: number
  pageSize?: number
}

export interface RegisterSessionDto {
  id: string
  branchId: string
  registerId: string
  registerName: string
  status: RegisterSessionStatus
  openedByUserId: string
  openedByName: string
  openedAtUtc: string
  closedAtUtc: string | null
  openingCash: number
  closingCash: number | null
  expectedCash: number | null
  cashDifference: number | null
  grossCashSales: number | null
  voidedCashSales: number | null
  refundCashOut: number | null
  cashIn: number | null
  cashOut: number | null
}

export type CashMovementType = 'CashIn' | 'CashOut'

export interface RegisterCashMovementDto {
  id: string
  type: CashMovementType
  amount: number
  reason: string
  createdByUserId: string
  createdByName: string
  createdAtUtc: string
  /** The Manager/Admin/Owner who approved a Cashier's cash movement — null when the creator acted
   * directly (a privileged role, or a Cashier with the grant). */
  approvedByName: string | null
}

export interface CreateCashMovementRequest {
  type: CashMovementType
  amount: number
  reason: string
  /** Supplied only on a retry after the server returns CASH_MOVEMENT_APPROVAL_REQUIRED. */
  approval?: VoidSaleApprovalInput
}

export interface OpenRegisterSessionRequest {
  registerId: string
  openingCash: number
}

export interface CloseRegisterSessionRequest {
  closingCash: number
}

/** The five components that sum to a session's expected cash — kept separate so the close-session
 * UI can render an unambiguous breakdown instead of one opaque total. Mirrors the same shape the
 * post-close reconciliation result already uses. */
export interface CashReconciliationBreakdown {
  grossCashSales: number
  voidedCashSales: number
  refundCashOut: number
  cashIn: number
  cashOut: number
}

/** Live, advisory expected-cash snapshot for a still-open session — not authoritative; the actual
 * close recomputes this itself under its own lock. */
export interface ExpectedCashPreviewDto {
  openingCash: number
  breakdown: CashReconciliationBreakdown
  expectedCash: number
}

// ---- POS: branch/register context ----

export interface PosBranchDto {
  id: string
  name: string
  code: string
}

export interface PosContextDto {
  branchId: string | null
  branchName: string | null
  canPickBranch: boolean
  branches: PosBranchDto[]
}

export interface PosOpenSessionDto {
  sessionId: string
  openedByUserId: string
  openedByName: string
  mine: boolean
}

export interface PosRegisterDto {
  id: string
  name: string
  code: string
  isActive: boolean
  openSession: PosOpenSessionDto | null
}

// ---- POS: catalog & checkout ----

export type PaymentMethod = 'Cash' | 'Card' | 'GCash' | 'Maya' | 'BankTransfer' | 'Other'
export type DiscountType = 'None' | 'FixedAmount' | 'Percentage'

export interface PosCatalogItemDto {
  productId: string
  productVariantId: string
  productName: string
  variantName: string | null
  sku: string | null
  barcode: string | null
  sellingPrice: number
  quantityAvailable: number
  trackInventory: boolean
  isAvailable: boolean
}

export interface PosCatalogParams {
  branchId: string
  search?: string
  categoryId?: string
  page?: number
  pageSize?: number
}

export interface CheckoutDiscountInput {
  type: DiscountType
  value: number
}

export interface CheckoutItemInput {
  productVariantId: string
  quantity: number
  discount: CheckoutDiscountInput | null
}

export interface CheckoutPaymentInput {
  method: PaymentMethod
  receivedAmount?: number | null
  amount?: number | null
  referenceNumber?: string | null
}

export interface CheckoutRequest {
  branchId: string
  registerSessionId: string
  clientRequestId: string
  items: CheckoutItemInput[]
  payments: CheckoutPaymentInput[]
  /** Whole-sale fulfillment choice — applies to every item at its full quantity. Defaults to
   * TakeNow server-side when omitted. */
  method: FulfillmentMethod
  /** The delivery fee for a "for delivery" sale, 0 for a normal sale. */
  deliveryCharge: number
  /** Manager/Admin/Owner approval — only sent when retrying after a DISCOUNT_APPROVAL_REQUIRED
   * rejection (the sale carries a line discount the cashier can't apply directly). */
  approval?: VoidSaleApprovalInput
}

export interface SaleResultItemDto {
  saleItemId: string
  productVariantId: string
  productName: string
  variantName: string | null
  quantity: number
  deliveryRequiredQuantity: number
}

export interface SaleResultDto {
  saleId: string
  saleNumber: string
  status: SaleStatus
  subtotal: number
  discountTotal: number
  taxTotal: number
  deliveryCharge: number
  grandTotal: number
  amountPaid: number
  changeDue: number
  wasExistingRequest: boolean
  /** The SaleItems this checkout just created. Informational only — the batch delivery-schedule
   * endpoint these ids were originally added for has been removed; fulfillment is now scheduled with
   * a single createDelivery/createPickup call keyed off the sale, and no frontend code reads this
   * field. */
  items: SaleResultItemDto[]
}

// ---- Sales history & detail ----

export type SaleStatus = 'Completed' | 'Voided' | 'Refunded' | 'PartiallyRefunded'

export type SaleOrigin = 'Retail' | 'Resto'

/** One modifier frozen on a sale line. `priceDelta` is per unit and already included in the line's unit price. */
export interface ReceiptModifierDto {
  groupName: string
  optionName: string
  priceDelta: number
}

export interface SaleItemDto {
  id: string
  productVariantId: string
  productName: string
  variantName: string | null
  sku: string | null
  barcode: string | null
  unitPrice: number
  quantity: number
  grossAmount: number
  discountAmount: number
  taxAmount: number
  netAmount: number
  costPriceSnapshot: number | null
  returnedQuantity: number
  deliveryRequiredQuantity: number
  pickupRequiredQuantity: number
  modifiers?: ReceiptModifierDto[] | null
}

export interface SalePaymentDto {
  id: string
  method: PaymentMethod
  amount: number
  referenceNumber: string | null
  receivedAmount: number | null
  changeAmount: number | null
}

export interface SaleSummaryDto {
  id: string
  saleNumber: string
  branchId: string
  branchName: string
  cashierUserId: string
  cashierName: string
  itemCount: number
  grandTotal: number
  status: SaleStatus
  paymentSummary: string
  createdAtUtc: string
}

export interface SaleReturnItemDto {
  id: string
  saleItemId: string
  productVariantId: string
  productName: string
  quantity: number
  refundAmount: number
  restocked: boolean
}

export interface ReceiptPaymentDto {
  method: string
  amount: number
  referenceNumber: string | null
  receivedAmount: number | null
  changeAmount: number | null
}

export interface SaleReturnDto {
  id: string
  returnNumber: string
  saleId: string
  originalSaleNumber: string
  reason: string
  totalRefund: number
  createdByUserId: string
  createdByName: string
  approvedByUserId: string | null
  approvedByName: string | null
  createdAtUtc: string
  items: SaleReturnItemDto[]
  refunds: ReceiptPaymentDto[]
}

export interface VoidSaleApprovalInput {
  approverEmail: string
  approverPassword: string
}

export interface VoidSaleRequest {
  reason: string
  approval?: VoidSaleApprovalInput
}

/** Authorizes cancelling the cart at the register — no sale exists yet, so there is no reason to record. */
export interface CancelTransactionAuthorizationRequest {
  branchId: string
  approval?: VoidSaleApprovalInput
}

/** Authorizes + audits a no-sale cash-drawer open. No hardware/device integration exists yet — this
 * never claims a physical drawer opened, only that the request was authorized and recorded. */
export interface OpenCashDrawerRequest {
  approval?: VoidSaleApprovalInput
}

export interface CashDrawerOpenDto {
  id: string
  registerSessionId: string
  requestedByUserId: string
  requestedByName: string
  approvedByUserId: string | null
  approvedByName: string | null
  createdAtUtc: string
}

export interface SaleDetailDto {
  sale: SaleSummaryDto
  registerSessionId: string
  subtotal: number
  discountTotal: number
  taxTotal: number
  deliveryCharge: number
  amountPaid: number
  changeDue: number
  completedAtUtc: string | null
  items: SaleItemDto[]
  payments: SalePaymentDto[]
  returns: SaleReturnDto[]
  voidedByUserId: string | null
  voidedByName: string | null
  approvedByUserId: string | null
  approvedByName: string | null
  voidReason: string | null
  voidedAtUtc: string | null
  canVoid: boolean
  voidIneligibilityCode: string | null
  origin: SaleOrigin
}

export interface SaleListParams {
  branchId?: string
  registerId?: string
  cashierUserId?: string
  status?: SaleStatus
  fromUtc?: string
  toUtc?: string
  search?: string
  page?: number
  pageSize?: number
}

// ---- Receipt ----

export interface ReceiptLineDto {
  description: string
  variantName: string | null
  quantity: number
  unitPrice: number
  netAmount: number
  modifiers?: ReceiptModifierDto[] | null
}

export interface ReceiptDto {
  storeName: string
  branchName: string
  registerName: string
  saleNumber: string
  cashierName: string
  createdAtUtc: string
  lines: ReceiptLineDto[]
  subtotal: number
  discountTotal: number
  taxTotal: number
  deliveryCharge: number
  grandTotal: number
  payments: ReceiptPaymentDto[]
  changeDue: number
  status: SaleStatus
  headerText: string | null
  footerText: string | null
  businessAddress: string | null
  businessContactNumber: string | null
  taxId: string | null
  showBranch: boolean
  showCashier: boolean
  showPaymentMethod: boolean
  showTaxLine: boolean
  showReferenceNumber: boolean
  width: ReceiptWidth
}

// ---- Fulfillment ----
// Backend contract (SalesController / DeliveryReceiptsController):
//   POST /api/sales/{saleId}/delivery-receipts        -> 201, FulfillmentScheduleDto
//   POST /api/sales/{saleId}/pickups                  -> 201, FulfillmentScheduleDto
//   GET  /api/sales/{saleId}/delivery-receipts        -> 200, FulfillmentScheduleDto[]  (both methods)
//   GET  /api/sales/{saleId}/fulfillment              -> 200, SaleFulfillmentSummaryDto
//   GET  /api/delivery-receipts/{id}                  -> 200 | 404  (serves pickups too)
//   POST /api/delivery-receipts/{id}/deliver          -> 200, FulfillmentScheduleDto
//   POST /api/delivery-receipts/{id}/claim            -> 200, FulfillmentScheduleDto
//   POST /api/delivery-receipts/{id}/cancel           -> 200, CancellationResultDto  (Owner/Admin/Manager)
//   POST /api/pickups/{id}/cancel                     -> 200, CancellationResultDto  (Owner/Admin/Manager)

export type FulfillmentMethod = 'TakeNow' | 'Delivery' | 'Pickup'
export type FulfillmentStatus = 'Unscheduled' | 'Pending' | 'Completed' | 'Cancelled'

export type CancellationDisposition =
  | 'DeliverLater'
  | 'PickupLater'
  | 'ConvertToDelivery'
  | 'ConvertToPickup'
  | 'CustomerPickedUpInstead'
  | 'SaleVoided'

export interface FulfillmentItemDto {
  saleItemId: string
  productName: string
  variantName: string | null
  quantity: number
  unitPrice: number | null
  amount: number | null
}

export interface FulfillmentScheduleDto {
  id: string
  saleId: string | null
  relatedSaleNumber: string | null
  method: FulfillmentMethod
  sequenceNumber: number
  scheduledDate: string // yyyy-MM-dd
  status: FulfillmentStatus
  createdAtUtc: string
  branchName: string
  recipientName: string
  /** null for pickups — a pickup transports nothing. */
  deliveryAddress: string | null
  contactNumber: string | null
  notes: string | null
  preparedByName: string
  completedAtUtc: string | null
  completedByName: string | null
  cancelledAtUtc: string | null
  cancelledByName: string | null
  cancellationReason: string | null
  cancellationDisposition: CancellationDisposition | null
  /** The Manager/Admin/Owner who approved a Cashier's cancellation — null when the canceller acted
   * directly (a privileged role, a Cashier with the grant, or the void cascade). */
  approvedByName: string | null
  items: FulfillmentItemDto[]
  /** Read from the Sale; always 0 for a pickup. Never stored on the schedule. */
  deliveryCharge: number
  headerText: string | null
  footerText: string | null
  businessName: string
  businessAddress: string | null
  businessContactNumber: string | null
  taxId: string | null
  showPrices: boolean
  showRelatedSaleNumber: boolean
  showContactNumber: boolean
  showSignatureFields: boolean
}

export interface CreateDeliveryReceiptRequest {
  scheduledDate: string
  recipientName: string
  deliveryAddress: string
  contactNumber: string | null
  notes: string | null
}

export interface CreatePickupRequest {
  scheduledDate: string
  recipientName: string
  contactNumber: string | null
  notes: string | null
}

export interface PickupReplacementInput {
  scheduledDate: string
  recipientName: string
  contactNumber: string | null
  notes: string | null
}

export interface DeliveryReplacementInput {
  scheduledDate: string
  recipientName: string
  deliveryAddress: string
  contactNumber: string | null
  notes: string | null
}

export interface CancelDeliveryRequest {
  reason: string
  disposition: CancellationDisposition
  /** Required for ConvertToPickup and CustomerPickedUpInstead. Null for every other disposition. */
  replacement: PickupReplacementInput | null
  /** Required for DeliverLater — the new Delivery to create, replacing the cancelled one. Null for
   * every other disposition. */
  rescheduledDelivery?: DeliveryReplacementInput | null
  /** Supplied only on a retry after the server returns FULFILLMENT_CANCEL_APPROVAL_REQUIRED. */
  approval?: VoidSaleApprovalInput
}

export interface CancelPickupRequest {
  reason: string
  disposition: CancellationDisposition
  /** Required for ConvertToDelivery. Null for every other disposition. */
  replacement: DeliveryReplacementInput | null
  /** Required for PickupLater — the new Pickup to create, replacing the cancelled one. Null for
   * every other disposition. */
  rescheduledPickup?: PickupReplacementInput | null
  /** Supplied only on a retry after the server returns FULFILLMENT_CANCEL_APPROVAL_REQUIRED. */
  approval?: VoidSaleApprovalInput
}

export interface CancellationResultDto {
  cancelled: FulfillmentScheduleDto
  replacement: FulfillmentScheduleDto | null
}

/** Whole-sale fulfillment status — one value per sale, not per item. */
export type SaleFulfillmentStatus =
  | 'TakeNow'
  | 'PendingDelivery'
  | 'Delivered'
  | 'PendingPickup'
  | 'Claimed'
  | 'CancelledOrReplaced'

export interface FulfillmentConversionDto {
  id: string
  saleItemId: string
  productName: string
  variantName: string | null
  quantity: number
  fromMethod: FulfillmentMethod
  toMethod: FulfillmentMethod
  sourceRecordId: string | null
  replacementRecordId: string | null
  reason: string
  createdAtUtc: string
  createdByName: string
}

export interface SaleFulfillmentSummaryDto {
  saleId: string
  fulfillmentStatus: SaleFulfillmentStatus
  deliveryCharge: number
  /** The sale's current active schedule (Pending or Completed), or null for a Take-now sale that
   * has never had one. */
  activeSchedule: FulfillmentScheduleDto | null
  deliveries: FulfillmentScheduleDto[]
  pickups: FulfillmentScheduleDto[]
  conversions: FulfillmentConversionDto[]
}

// ---- Returns ----

export interface ReturnLineInput {
  saleItemId: string
  quantity: number
  restock: boolean
}

export interface CreateReturnRequest {
  items: ReturnLineInput[]
  reason: string
  refundMethod: PaymentMethod
  refundReference: string | null
  /** Manager/Admin/Owner approval — only sent when retrying after a RETURN_APPROVAL_REQUIRED
   * rejection (the cashier doesn't hold a direct SalesReturn grant). */
  approval?: VoidSaleApprovalInput
}

// ---- Tenant settings — tax ----
// Backend contract: GET /api/settings/tax -> TaxSettingsDto ; PUT /api/settings/tax (TenantSettingsWrite).
// `taxRatePercent` is percentage points (e.g. 12 = 12%), 0–100. The POS cart preview and the
// server-side SaleLineCalculator both treat it as `taxable * taxRatePercent / 100`.

export interface TaxSettingsDto {
  taxRatePercent: number
  pricesIncludeTax: boolean
}

export interface UpdateTaxSettingsRequest {
  taxRatePercent: number
  pricesIncludeTax: boolean
}

// ---- Tenant settings — business info ----
// Backend contract: GET /api/settings/business-info -> BusinessInfoDto (open to any tenant user);
// PUT /api/settings/business-info (Owner/Admin). `businessName` is read-only here (set elsewhere).

export interface BusinessInfoDto {
  businessName: string
  contactNumber: string | null
  taxId: string | null
}

export interface UpdateBusinessInfoRequest {
  contactNumber: string | null
  taxId: string | null
}

// ---- Tenant settings — receipt ----
// Backend contract: GET /api/settings/receipts?branchId= -> ReceiptSettingsDto ; PUT /api/settings/receipts?branchId= (UpdateReceiptSettingsRequest); DELETE /api/settings/receipts?branchId= (204).

export type ReceiptWidth = 'Mm80' | 'Mm58'

export interface ReceiptSettingsDto {
  scope: 'TenantDefault' | 'Branch'
  branchId: string | null
  canEdit: boolean
  isOverride: boolean
  width: ReceiptWidth
  salesHeaderText: string | null
  salesFooterText: string | null
  salesShowBranch: boolean
  salesShowCashier: boolean
  salesShowPaymentMethod: boolean
  salesShowTaxLine: boolean
  salesShowReferenceNumber: boolean
  deliveryHeaderText: string | null
  deliveryFooterText: string | null
  deliveryShowPrices: boolean
  deliveryShowRelatedSaleNumber: boolean
  deliveryShowContactNumber: boolean
  deliveryShowSignatureFields: boolean
  updatedAtUtc: string | null
  updatedByName: string | null
}

export type UpdateReceiptSettingsRequest = Omit<
  ReceiptSettingsDto,
  'scope' | 'branchId' | 'canEdit' | 'isOverride' | 'updatedAtUtc' | 'updatedByName'
>

// ---- Phase 4: Staff & access management ----
// One email = one Negosio account = one tenant (unchanged). Staff are invited by an Owner/Admin,
// set their own name + password on acceptance, and hold exactly one role.

export type StaffMemberKind = 'Member' | 'Invitation'

export type StaffMemberStatus = 'Active' | 'Deactivated' | 'Invited' | 'Expired'

export interface StaffMemberDto {
  id: string
  kind: StaffMemberKind
  firstName: string | null
  lastName: string | null
  email: string
  role: UserRole
  status: StaffMemberStatus
  joinedAtUtc: string | null
  invitedAtUtc: string | null
  expiresAtUtc: string | null
  invitedByName: string | null
  branchId: string | null
  branchName: string | null
  salesVoid: boolean
  salesReturn: boolean
  discountApply: boolean
  cashDrawerOpen: boolean
  fulfillmentCancel: boolean
  cashMovement: boolean
  restoItemVoid: boolean
  restoOrderCancel: boolean
  restoUnpaidClose: boolean
}

/** One flag per grantable permission (nine) — always sent together, so "Save changes" in the permissions
 * modal is a single request carrying every toggle's current state. The backend treats the request as full-replace:
 * a flag left out is read as false and revokes an existing grant (see lib/staffPermissions.ts). */
export interface ChangeStaffPermissionsRequest {
  salesVoid: boolean
  salesReturn: boolean
  discountApply: boolean
  cashDrawerOpen: boolean
  fulfillmentCancel: boolean
  cashMovement: boolean
  restoItemVoid: boolean
  restoOrderCancel: boolean
  restoUnpaidClose: boolean
}

export interface InviteStaffRequest {
  email: string
  role: UserRole
  branchId?: string | null
}

export interface ChangeStaffRoleRequest {
  role: UserRole
  branchId?: string | null
}

export interface ChangeStaffBranchRequest {
  branchId: string
}

/** `acceptPath` (e.g. "/invite/<token>") is returned outside Production only — no email provider yet. */
export interface StaffInvitationResultDto {
  invitationId: string
  email: string
  role: UserRole
  expiresAtUtc: string
  acceptPath: string | null
}

export interface InvitationPreviewDto {
  businessName: string
  email: string
  role: UserRole
  expiresAtUtc: string
}

export interface AcceptInvitationRequest {
  firstName: string
  lastName: string
  password: string
}

export interface AcceptInvitationResultDto {
  email: string
}

// ---- Reports ----
// Backend contract: GET /api/reports/overview | /top-products | /categories (ReportsController).
// Every figure here is a backend-computed aggregate — the frontend never recomputes a total from
// raw rows. Boundaries for a `period` preset are resolved server-side in the business's own
// (Philippines, fixed UTC+8) local day — never the browser's timezone.

export type ReportPeriod = 'Today' | 'Yesterday' | 'Last7Days' | 'Last30Days' | 'ThisMonth' | 'Custom'

/** Shared filter for every report request. `fromDate`/`toDate` (yyyy-MM-dd) are only read when
 * `period` is 'Custom'. */
export interface ReportFilterParams {
  period: ReportPeriod
  fromDate?: string
  toDate?: string
  branchId?: string
  registerId?: string
  cashierId?: string
}

export type DeliveryReportPreset = 'All' | 'Today' | 'Upcoming' | 'Overdue' | 'Delivered' | 'Cancelled'

export interface DeliveryReportRowDto {
  deliveryReceiptId: string
  saleId: string
  saleNumber: string
  sequenceNumber: number
  scheduledDeliveryDate: string
  status: FulfillmentStatus
  isOverdue: boolean
  createdAtUtc: string
  recipientName: string
  deliveryAddress: string
  contactNumber: string | null
  deliveryNotes: string | null
  deliveryCharge: number
  saleGrandTotal: number
  paymentSummary: string
  preparedByName: string
  deliveredAtUtc: string | null
  cancelledAtUtc: string | null
  cancellationReason: string | null
  cancellationDisposition: CancellationDisposition | null
}

export interface DeliveryReportTotalsDto {
  totalSchedules: number
  distinctSalesCount: number
  freeDeliverySalesCount: number
  chargedDeliverySalesCount: number
  totalDeliveryCharges: number
  averageDeliveryChargePerSale: number
}

export interface DeliveryReportResultDto {
  page: PagedResult<DeliveryReportRowDto>
  totals: DeliveryReportTotalsDto
}

export interface DeliveryReportParams {
  branchId?: string
  preset?: DeliveryReportPreset
  fromDate?: string
  toDate?: string
  status?: FulfillmentStatus
  search?: string
  page?: number
  pageSize?: number
}

// ---- Pickup report (mirrors the delivery report above, method == Pickup) ----

export type PickupReportPreset = 'All' | 'Today' | 'Upcoming' | 'Overdue' | 'Pending' | 'Claimed' | 'Cancelled'

export interface PickupReportRowDto {
  deliveryReceiptId: string
  saleId: string
  saleNumber: string
  sequenceNumber: number
  scheduledPickupDate: string
  status: FulfillmentStatus
  isOverdue: boolean
  createdAtUtc: string
  recipientName: string
  contactNumber: string | null
  notes: string | null
  /** Always 0 for a pickup — never inherited from the sale like the delivery report's figure. */
  deliveryCharge: number
  saleGrandTotal: number
  paymentSummary: string
  preparedByName: string
  completedAtUtc: string | null
  cancelledAtUtc: string | null
  cancellationReason: string | null
  cancellationDisposition: CancellationDisposition | null
}

export interface PickupReportTotalsDto {
  totalSchedules: number
  distinctSalesCount: number
}

export interface PickupReportResultDto {
  page: PagedResult<PickupReportRowDto>
  totals: PickupReportTotalsDto
}

export interface PickupReportParams {
  branchId?: string
  preset?: PickupReportPreset
  fromDate?: string
  toDate?: string
  status?: FulfillmentStatus
  search?: string
  page?: number
  pageSize?: number
}

export interface DeliveryFulfillmentReportRowDto {
  saleId: string
  saleNumber: string
  saleCreatedAtUtc: string
  fulfillmentStatus: SaleFulfillmentStatus
  deliveryCharge: number
  needsScheduling: boolean
  scheduleCount: number
}

export interface DeliveryFulfillmentReportTotalsDto {
  totalSales: number
  totalDeliveryCharges: number
}

export interface DeliveryFulfillmentReportResultDto {
  page: PagedResult<DeliveryFulfillmentReportRowDto>
  totals: DeliveryFulfillmentReportTotalsDto
}

export interface DeliveryFulfillmentReportParams {
  branchId?: string
  status?: SaleFulfillmentStatus
  search?: string
  page?: number
  pageSize?: number
}

export interface ReportKpiDto {
  grossSales: number
  discounts: number
  tax: number
  netSales: number
  returns: number
  netCollected: number
  completedTransactions: number
  averageTransactionValue: number
  totalItemsSold: number
  voidedSalesCount: number
  voidedSalesValue: number
  returnsCount: number
}

/** Percent change vs. the immediately preceding period of equal length. `null` — never a fabricated
 * figure — when the previous period was zero and there's nothing meaningful to divide by. */
export interface ReportKpiComparisonDto {
  grossSalesChangePercent: number | null
  netSalesChangePercent: number | null
  transactionsChangePercent: number | null
  averageTransactionChangePercent: number | null
  returnsChangePercent: number | null
}

/** `bucketLabel` is pre-formatted server-side in business-local time ("9 AM", "Sep 9") — render it
 * verbatim, never re-parse/re-convert `bucketStartUtc` for display. */
export interface SalesTrendPointDto {
  bucketLabel: string
  bucketStartUtc: string
  netSales: number
  transactions: number
}

/** `paymentCount` counts payment *records*, not sales — a split-tender sale contributes to more
 * than one method here, by design. */
export interface PaymentMethodBreakdownDto {
  method: PaymentMethod
  amount: number
  paymentCount: number
  percentage: number
}

export interface ReportsOverviewDto {
  fromUtc: string
  toUtc: string
  kpis: ReportKpiDto
  comparison: ReportKpiComparisonDto
  trendIsHourly: boolean
  trend: SalesTrendPointDto[]
  paymentMethods: PaymentMethodBreakdownDto[]
}

/** Grouped by the stable productVariantId — product/variant/SKU/category shown are the *current*
 * catalog values (a live join), not a point-in-time snapshot. */
export interface TopProductDto {
  productVariantId: string
  productName: string
  variantName: string | null
  sku: string | null
  categoryName: string | null
  quantitySold: number
  salesAmount: number
}

/** Grouped by the product's *current* category — a product recategorized after the sale reports
 * under its new category (no per-sale category snapshot exists). */
export interface CategoryPerformanceDto {
  categoryId: string | null
  categoryName: string
  quantitySold: number
  salesAmount: number
  percentageOfSales: number
}

// ---- Branch performance ----

/** One branch's KPI slice for the resolved range — same formulas as `ReportKpiDto`, grouped by
 * `branchId` instead of aggregated tenant-wide. Voided sales are never folded into
 * `grossSales`/`netSales` — they get their own `voidedSalesCount`/`voidedSalesValue`. */
export interface BranchPerformanceRowDto {
  branchId: string
  branchName: string
  grossSales: number
  netSales: number
  completedTransactions: number
  averageTransactionValue: number
  discounts: number
  returnsCount: number
  returnsValue: number
  voidedSalesCount: number
  voidedSalesValue: number
}

export interface BranchPerformanceResultDto {
  fromUtc: string
  toUtc: string
  rows: BranchPerformanceRowDto[]
}

// ---- Register performance ----

export interface RegisterPerformanceRowDto {
  registerId: string
  registerName: string
  branchId: string
  branchName: string
  grossSales: number
  netSales: number
  completedTransactions: number
  averageTransactionValue: number
  paymentMethods: PaymentMethodBreakdownDto[]
  cashIn: number
  cashOut: number
}

export interface RegisterPerformanceResultDto {
  fromUtc: string
  toUtc: string
  rows: RegisterPerformanceRowDto[]
}

// ---- Register session reconciliation (session-granular, closed sessions only) ----

export interface RegisterSessionReconciliationRowDto {
  sessionId: string
  registerId: string
  registerName: string
  branchId: string
  branchName: string
  openedAtUtc: string
  closedAtUtc: string
  openedByName: string
  closedByName: string
  openingCash: number
  closingCash: number
  expectedCash: number
  cashDifference: number
  grossCashSales: number
  voidedCashSales: number
  refundCashOut: number
  cashIn: number
  cashOut: number
}

// ---- Cashier performance ----

/** One user's KPI slice for the resolved range, attributed by whoever actually performed each
 * action rather than by role — a Manager or Owner who personally completes a checkout, voids a
 * sale, or processes a return shows up here exactly like a Cashier would, by design. No role
 * filter is applied. `discounts` is amount-only — this codebase does not persist who approved a
 * discount anywhere, so no approver identity is exposed or implied here. */
export interface CashierPerformanceRowDto {
  cashierUserId: string
  cashierName: string
  grossSales: number
  netSales: number
  completedTransactions: number
  averageTransactionValue: number
  discounts: number
  returnsCount: number
  returnsValue: number
  voidedSalesCount: number
  voidedSalesValue: number
  // Approver identity, distinct from the actor above (VoidedSalesCount/ReturnsCount) — null approver
  // means the actor acted under their own direct authority. Count-only, not value, per spec.
  voidApprovalsCount: number
  returnApprovalsCount: number
  fulfillmentCancelApprovalsCount: number
}

export interface CashierPerformanceResultDto {
  fromUtc: string
  toUtc: string
  rows: CashierPerformanceRowDto[]
}
