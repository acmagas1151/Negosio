using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

// ---- Tables (B1) / Board (B7) ----
public sealed record RestoTableDto(Guid Id, Guid BranchId, string BranchName, string Name, bool IsActive, DateTime CreatedAtUtc, DateTime UpdatedAtUtc);
public sealed record RestoTableListQuery(Guid? BranchId = null, bool? IsActive = null);
public sealed record CreateRestoTableRequest(Guid? BranchId, string Name);
public sealed record RenameRestoTableRequest(string Name);
public sealed record RestoTableImpactDto(Guid TableId, bool HasOpenOrder, Guid? OpenOrderId);

public enum RestoTableOccupancy { Available = 1, Open = 2, Disabled = 3 }
public sealed record RestoTableOpenOrderDto(
    Guid OrderId, DateTime OpenedAtUtc, Guid OpenedByUserId, string OpenedByName,
    int SentItemCount, int DraftItemCount, decimal SentTotal, int ReleasedRoundCount);
public sealed record RestoTableBoardRowDto(Guid TableId, string Name, bool IsActive, RestoTableOccupancy Occupancy, RestoTableOpenOrderDto? OpenOrder);
public sealed record RestoTableBoardDto(Guid BranchId, IReadOnlyList<RestoTableBoardRowDto> Tables);

// ---- Stations (B2) ----
public sealed record RestoStationDto(Guid Id, Guid BranchId, string BranchName, string Name, bool IsActive, DateTime CreatedAtUtc, DateTime UpdatedAtUtc);
public sealed record RestoStationListQuery(Guid? BranchId = null, bool? IsActive = null);
public sealed record CreateRestoStationRequest(Guid? BranchId, string Name);
public sealed record RenameRestoStationRequest(string Name);
public sealed record RestoStationImpactDto(Guid StationId, int DraftItemCount, int LiveTicketCount, int AssignedProductCount);

// ---- Modifiers (B3) and attachments (B4) ----
public sealed record ModifierOptionDto(Guid Id, string Name, decimal PriceDelta, bool IsActive);
public sealed record ModifierGroupDto(Guid Id, string Name, ModifierSelectionType SelectionType, bool IsActive, IReadOnlyList<ModifierOptionDto> Options, int AttachedProductCount);
public sealed record ModifierGroupListQuery(bool? IsActive = null);
public sealed record CreateModifierOptionRequest(string Name, decimal PriceDelta);
public sealed record CreateModifierGroupRequest(string Name, ModifierSelectionType SelectionType, IReadOnlyList<CreateModifierOptionRequest>? Options);
public sealed record RenameModifierGroupRequest(string Name);
public sealed record UpdateModifierOptionRequest(string Name, decimal PriceDelta);
public sealed record ProductModifierGroupInput(Guid ModifierGroupId, bool IsRequired, int DisplayOrder);
public sealed record SetProductModifierGroupsRequest(IReadOnlyList<ProductModifierGroupInput> Groups);
public sealed record ProductModifierGroupDto(Guid ModifierGroupId, string GroupName, ModifierSelectionType SelectionType, bool GroupIsActive, bool IsRequired, int DisplayOrder);

// ---- Station assignment (B5) ----
public enum RestoStationState { Assigned = 1, AssignedDisabled = 2, Unassigned = 3 }
public enum RestoStationSource { Explicit = 1, SingleStationDefault = 2, None = 3 }
public sealed record RestoStationResolution(Guid? StationId, string? StationName, RestoStationState State, RestoStationSource Source);
public sealed record RestoProductStationRowDto(
    Guid ProductId, string ProductName, string? CategoryName, Guid? StationId, string? StationName,
    RestoStationState State, RestoStationSource Source);
public sealed record RestoStationAssignmentQuery(string? Search = null, RestoStationState? State = null, int Page = 1,
    int PageSize = PagedResult<RestoProductStationRowDto>.DefaultPageSize);
public sealed record SetProductStationRequest(Guid? StationId);          // null clears the explicit row
public sealed record BulkAssignStationRequest(Guid StationId);           // assigns every active product that has no explicit row, atomically
public sealed record BulkAssignStationResultDto(int AssignedCount);
public sealed record RestoStationAssignmentSummaryDto(
    int ActiveStationCount, int ActiveProductCount, int ExplicitCount, int AssignedDisabledCount,
    int UnassignedCount, int RelyingOnSingleStationDefaultCount);

// ---- Menu (B6) ----
public enum RestoStockState { Untracked = 1, InStock = 2, Low = 3, Out = 4 }
public enum RestoNotOrderableReason { StationUnassigned = 1, StationDisabled = 2, OutOfStock = 3, RequiredModifierUnavailable = 4 }
public sealed record RestoMenuOptionDto(Guid Id, string Name, decimal PriceDelta);
public sealed record RestoMenuModifierGroupDto(Guid Id, string Name, ModifierSelectionType SelectionType, bool IsRequired, int DisplayOrder, IReadOnlyList<RestoMenuOptionDto> Options);

/// <summary>One orderable menu line. Stock hints are advisory — stock is only enforced at settlement (D-3).</summary>
public sealed record RestoMenuItemDto(
    Guid ProductId, Guid ProductVariantId, string ProductName, string? VariantName, string? Sku, Guid CategoryId,
    decimal SellingPrice, bool TrackInventory, decimal QuantityAvailable, RestoStockState StockState,
    Guid? StationId, string? StationName, RestoStationState StationState, RestoStationSource StationSource,
    bool IsOrderable, RestoNotOrderableReason? NotOrderableReason, IReadOnlyList<RestoMenuModifierGroupDto> ModifierGroups);
public sealed record RestoMenuQuery(Guid? BranchId = null, string? Search = null, Guid? CategoryId = null, int Page = 1,
    int PageSize = PagedResult<RestoMenuItemDto>.DefaultPageSize);

// ---- Order list (B8) ----
public sealed record RestoOrderListRowDto(
    Guid OrderId, Guid BranchId, RestoServiceType ServiceType, RestoOrderStatus Status, Guid? TableId, string? TableName,
    string? DisplayLabel, DateTime OpenedAtUtc, Guid OpenedByUserId, string OpenedByName,
    int SentItemCount, int DraftItemCount, decimal SentTotal, Guid? SaleId);

// ---- Stock check (B10) ----
public enum RestoStockCheckPurpose { Settlement = 1, UnpaidClosure = 2 }
public enum RestoStockCheckNotApplicableReason { OrderNotOpen = 1, NotBillOut = 2, NoReleasedRound = 3 }
public sealed record RestoStockCheckLineDto(Guid ProductVariantId, string ProductName, string? VariantName, decimal Required, decimal OnHand, decimal Shortfall);
public sealed record RestoStockCheckDto(
    Guid OrderId, RestoStockCheckPurpose Purpose, bool Applicable, RestoStockCheckNotApplicableReason? NotApplicableReason,
    bool HasShortage, IReadOnlyList<RestoStockCheckLineDto> Lines);
