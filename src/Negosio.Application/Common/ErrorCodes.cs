namespace Negosio.Application.Common;

/// <summary>Stable, machine-readable error codes returned in the API error envelope.</summary>
public static class ErrorCodes
{
    public const string ValidationFailed = "VALIDATION_FAILED";
    public const string NotFound = "NOT_FOUND";
    public const string Unauthorized = "UNAUTHORIZED";
    public const string Forbidden = "FORBIDDEN";
    public const string InternalError = "INTERNAL_ERROR";

    // ---- Phase 2.5: database-per-tenant ----
    public const string TenantNotFound = "TENANT_NOT_FOUND";
    public const string TenantUnavailable = "TENANT_UNAVAILABLE";
    public const string TenantSuspended = "TENANT_SUSPENDED";
    public const string TenantProvisioningFailed = "TENANT_PROVISIONING_FAILED";

    public const string DuplicateEmail = "DUPLICATE_EMAIL";
    public const string BusinessTypeNotAvailable = "BUSINESS_TYPE_NOT_AVAILABLE";
    public const string InvalidCredentials = "INVALID_CREDENTIALS";
    public const string AccountInactive = "ACCOUNT_INACTIVE";
    public const string DuplicateBranchCode = "DUPLICATE_BRANCH_CODE";

    // ---- Phase 2: Catalog + Inventory ----
    public const string CategoryNotFound = "CATEGORY_NOT_FOUND";
    public const string CategoryAlreadyExists = "CATEGORY_ALREADY_EXISTS";
    public const string ProductNotFound = "PRODUCT_NOT_FOUND";
    public const string SkuAlreadyExists = "SKU_ALREADY_EXISTS";
    public const string BarcodeAlreadyExists = "BARCODE_ALREADY_EXISTS";
    public const string VariantNotFound = "VARIANT_NOT_FOUND";
    public const string VariantRequired = "VARIANT_REQUIRED";
    public const string ProductHasVariants = "PRODUCT_HAS_VARIANTS";
    public const string InventoryNotFound = "INVENTORY_NOT_FOUND";
    public const string InvalidInventoryAdjustment = "INVALID_INVENTORY_ADJUSTMENT";
    public const string InsufficientInventory = "INSUFFICIENT_INVENTORY";
    public const string InventoryConcurrencyConflict = "INVENTORY_CONCURRENCY_CONFLICT";
    public const string BranchNotFound = "BRANCH_NOT_FOUND";

    // ---- Phase 3: Retail POS ----
    public const string RegisterNotFound = "REGISTER_NOT_FOUND";
    public const string RegisterAlreadyExists = "REGISTER_ALREADY_EXISTS";
    public const string RegisterSessionAlreadyOpen = "REGISTER_SESSION_ALREADY_OPEN";
    public const string RegisterSessionNotOpen = "REGISTER_SESSION_NOT_OPEN";
    public const string RegisterSessionNotFound = "REGISTER_SESSION_NOT_FOUND";
    public const string SaleNotFound = "SALE_NOT_FOUND";
    public const string SaleAlreadyProcessed = "SALE_ALREADY_PROCESSED";
    public const string InvalidSaleItem = "INVALID_SALE_ITEM";
    public const string InvalidQuantity = "INVALID_QUANTITY";
    public const string CheckoutConcurrencyConflict = "CHECKOUT_CONCURRENCY_CONFLICT";
    public const string PaymentInsufficient = "PAYMENT_INSUFFICIENT";
    public const string InvalidPayment = "INVALID_PAYMENT";
    public const string InvalidDiscount = "INVALID_DISCOUNT";
    public const string ReturnNotAllowed = "RETURN_NOT_ALLOWED";
    public const string ReturnQuantityExceeded = "RETURN_QUANTITY_EXCEEDED";
    public const string DuplicateCheckoutRequest = "DUPLICATE_CHECKOUT_REQUEST";

    // ---- Phase 4: Staff & access management ----
    public const string StaffNotFound = "STAFF_NOT_FOUND";
    public const string InvitationNotFound = "INVITATION_NOT_FOUND";
    public const string InvitationInvalid = "INVITATION_INVALID";        // expired / revoked / already accepted
    public const string InvitationAlreadyAccepted = "INVITATION_ALREADY_ACCEPTED";
    public const string StaffEmailInUse = "STAFF_EMAIL_IN_USE";          // email already has a login (this or another tenant)
    public const string StaffAlreadyInvited = "STAFF_ALREADY_INVITED";
    public const string RoleNotAssignable = "ROLE_NOT_ASSIGNABLE";       // acting user may not grant this role
    public const string OwnerRoleForbidden = "OWNER_ROLE_FORBIDDEN";     // Owner is never assignable (no transfer yet)
    public const string OwnerProtected = "OWNER_PROTECTED";              // Admin cannot act on an Owner
    public const string StaffSelfAction = "STAFF_SELF_ACTION";           // cannot deactivate / re-role yourself
    public const string LastOwner = "LAST_OWNER";                        // cannot remove the tenant's last Owner
    public const string StaffAlreadyActive = "STAFF_ALREADY_ACTIVE";
    public const string StaffAlreadyDeactivated = "STAFF_ALREADY_DEACTIVATED";
    public const string SessionStale = "SESSION_STALE";                  // JWT role/active state no longer matches — sign in again

    // ---- Phase 5: Branch management & branch-scoped access ----
    public const string LastActiveBranch = "LAST_ACTIVE_BRANCH";         // cannot deactivate the tenant's last active branch
    public const string BranchInactive = "BRANCH_INACTIVE";              // assigned / target branch is inactive
    public const string BranchForbidden = "BRANCH_FORBIDDEN";            // branch-scoped user targeted a branch that is not theirs
    public const string SessionNotOwned = "SESSION_NOT_OWNED";           // operating / closing another user's register session
    public const string CashierSessionOpen = "CASHIER_SESSION_OPEN";     // user already has an open register session
    public const string StaffHasOpenRegisterSession = "STAFF_HAS_OPEN_REGISTER_SESSION"; // cannot reassign while a session is open

    // ---- Phase 6: Void sales & cash operations ----
    public const string SaleNotVoidable = "SALE_NOT_VOIDABLE";
    public const string SaleHasReturns = "SALE_HAS_RETURNS";
    public const string VoidSessionClosed = "VOID_SESSION_CLOSED";
    public const string VoidCutoffExpired = "VOID_CUTOFF_EXPIRED";
    public const string VoidApprovalRequired = "VOID_APPROVAL_REQUIRED";
    public const string InvalidApproverCredentials = "INVALID_APPROVER_CREDENTIALS";
    public const string VoidApproverNotAuthorized = "VOID_APPROVER_NOT_AUTHORIZED";
    public const string VoidApproverWrongBranch = "VOID_APPROVER_WRONG_BRANCH";
    // Generic across every grantable UserPermission (SalesVoid, SalesReturn, DiscountApply,
    // CashDrawerOpen, ...) — not void-specific despite living in this "Phase 6" block, since the
    // write path (UserPermissionGrantService.SetAsync) is shared by all of them.
    public const string PermissionSelfGrant = "PERMISSION_SELF_GRANT";
    public const string PermissionGrantRoleInvalid = "PERMISSION_GRANT_ROLE_INVALID";
    public const string CashMovementInvalidAmount = "CASH_MOVEMENT_INVALID_AMOUNT";
    public const string CashMovementSessionClosed = "CASH_MOVEMENT_SESSION_CLOSED";
    public const string CashMovementNotOwner = "CASH_MOVEMENT_NOT_OWNER";
    public const string CashDrawerSessionClosed = "CASH_DRAWER_SESSION_CLOSED";
    public const string CashDrawerNotOwner = "CASH_DRAWER_NOT_OWNER";
    public const string CashDrawerApprovalRequired = "CASH_DRAWER_APPROVAL_REQUIRED";
    public const string DiscountApprovalRequired = "DISCOUNT_APPROVAL_REQUIRED";
    public const string ReturnApprovalRequired = "RETURN_APPROVAL_REQUIRED";
    public const string FulfillmentCancelApprovalRequired = "FULFILLMENT_CANCEL_APPROVAL_REQUIRED";
    public const string CashMovementApprovalRequired = "CASH_MOVEMENT_APPROVAL_REQUIRED";

    // ---- RestoPOS (M2) ----
    public const string RestoItemVoidApprovalRequired = "RESTO_ITEM_VOID_APPROVAL_REQUIRED";
    public const string RestoOrderCancelApprovalRequired = "RESTO_ORDER_CANCEL_APPROVAL_REQUIRED";
    public const string RestoUnpaidCloseApprovalRequired = "RESTO_UNPAID_CLOSE_APPROVAL_REQUIRED";
    public const string ReturnNotAllowedForResto = "RETURN_NOT_ALLOWED_FOR_RESTO";
    public const string RestoOrderAlreadySettled = "RESTO_ORDER_ALREADY_SETTLED";
    public const string RestoOrderConcurrencyConflict = "RESTO_ORDER_CONCURRENCY_CONFLICT";
    public const string RestoOrderNotOpen = "RESTO_ORDER_NOT_OPEN";
    public const string RestoOrderNotFound = "RESTO_ORDER_NOT_FOUND";
    public const string RestoDraftRoundsPending = "RESTO_DRAFT_ROUNDS_PENDING";
    public const string RestoRoundNotDraft = "RESTO_ROUND_NOT_DRAFT";
    public const string RestoRoundNotFound = "RESTO_ROUND_NOT_FOUND";
    public const string RestoServiceTypeNotEnabled = "RESTO_SERVICE_TYPE_NOT_ENABLED";
    public const string RestoTableRequired = "RESTO_TABLE_REQUIRED";
    public const string RestoTableNotFound = "RESTO_TABLE_NOT_FOUND";
    public const string RestoTableOccupied = "RESTO_TABLE_OCCUPIED";
    public const string RestoOrderCancelHasReleasedRound = "RESTO_ORDER_CANCEL_HAS_RELEASED_ROUND";
    public const string RestoUnpaidCloseRequiresReleasedRound = "RESTO_UNPAID_CLOSE_REQUIRES_RELEASED_ROUND";
    public const string RestoItemAlreadyVoided = "RESTO_ITEM_ALREADY_VOIDED";
    public const string RestoItemNotFound = "RESTO_ITEM_NOT_FOUND";
    public const string RestoNoBillableItems = "RESTO_NO_BILLABLE_ITEMS";
    public const string RestoSessionRequired = "RESTO_SESSION_REQUIRED";
    public const string RestoModifierNotAllowedAfterRelease = "RESTO_MODIFIER_NOT_ALLOWED_AFTER_RELEASE";
    public const string RestoModifierOptionNotFound = "RESTO_MODIFIER_OPTION_NOT_FOUND";
    public const string RestoStationNotFound = "RESTO_STATION_NOT_FOUND";
    public const string RestoStationInactive = "RESTO_STATION_INACTIVE";
    public const string RestoProductNotOrderable = "RESTO_PRODUCT_NOT_ORDERABLE";
    public const string RestoPayoSingleRound = "RESTO_PAYO_SINGLE_ROUND";
    public const string RestoUnpaidCloseBillOutOnly = "RESTO_UNPAID_CLOSE_BILL_OUT_ONLY";
    public const string RestoReleaseSaleNotCompleted = "RESTO_RELEASE_SALE_NOT_COMPLETED";
    public const string RestoRequiredModifierMissing = "RESTO_REQUIRED_MODIFIER_MISSING";
    public const string RestoModifierSelectionInvalid = "RESTO_MODIFIER_SELECTION_INVALID";
    public const string RestoKdsTransitionConflict = "RESTO_KDS_TRANSITION_CONFLICT";
    public const string RestoTableNameTaken = "RESTO_TABLE_NAME_TAKEN";
    public const string RestoStationNameTaken = "RESTO_STATION_NAME_TAKEN";
    public const string RestoModifierGroupNotFound = "RESTO_MODIFIER_GROUP_NOT_FOUND";
    public const string RestoModifierGroupNameTaken = "RESTO_MODIFIER_GROUP_NAME_TAKEN";
    public const string RestoModifierOptionNameTaken = "RESTO_MODIFIER_OPTION_NAME_TAKEN";
    public const string RestoStationBranchMismatch = "RESTO_STATION_BRANCH_MISMATCH";
    public const string RestoStationNotAssigned = "RESTO_STATION_NOT_ASSIGNED";
    public const string RestoStationMismatch = "RESTO_STATION_MISMATCH";
    public const string RestoStationAssignmentConflict = "RESTO_STATION_ASSIGNMENT_CONFLICT";
    public const string RestoSettlementPayloadMismatch = "RESTO_SETTLEMENT_PAYLOAD_MISMATCH";
    public const string RestoInvalidCursor = "RESTO_INVALID_CURSOR";

    // ---- Delivery receipts ----
    public const string DeliveryReceiptNotFound = "DELIVERY_RECEIPT_NOT_FOUND";
    public const string DeliveryReceiptNotAllowed = "DELIVERY_RECEIPT_NOT_ALLOWED";
    public const string DeliveryScheduleDateInPast = "DELIVERY_SCHEDULE_DATE_IN_PAST";
    public const string DeliveryQuantityExceedsAvailable = "DELIVERY_QUANTITY_EXCEEDS_AVAILABLE";
    public const string DeliveryDuplicateSaleItem = "DELIVERY_DUPLICATE_SALE_ITEM";
    public const string DeliveryReceiptNotPending = "DELIVERY_RECEIPT_NOT_PENDING";
    public const string DeliveryCancellationReasonRequired = "DELIVERY_CANCELLATION_REASON_REQUIRED";
    public const string DeliveryReceiptConcurrencyConflict = "DELIVERY_RECEIPT_CONCURRENCY_CONFLICT";
    public const string FulfillmentMethodMismatch = "FULFILLMENT_METHOD_MISMATCH";
    public const string InvalidCancellationDisposition = "INVALID_CANCELLATION_DISPOSITION";
    public const string ReplacementDetailsRequired = "REPLACEMENT_DETAILS_REQUIRED";
    public const string PickupQuantityExceedsAvailable = "PICKUP_QUANTITY_EXCEEDS_AVAILABLE";
    public const string PickupScheduleDateInPast = "PICKUP_SCHEDULE_DATE_IN_PAST";

    // ---- Report exports ----
    public const string ExportRangeInvalid = "EXPORT_RANGE_INVALID";
    public const string ExportTooLarge = "EXPORT_TOO_LARGE";
    public const string ExportDataChanged = "EXPORT_DATA_CHANGED";
    public const string ExportBusy = "EXPORT_BUSY";
}
