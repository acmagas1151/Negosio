namespace Negosio.Application.Branches;

/// <summary>Branch shape for selectors and management screens.</summary>
public sealed record BranchDto(
    Guid Id,
    string Name,
    string Code,
    string AddressLine1,
    string? AddressLine2,
    string City,
    string Province,
    string? PostalCode,
    bool IsActive,
    DateTime CreatedAtUtc,
    int AssignedStaffCount,
    string? ContactNumber,
    bool SupportsPayAsYouOrder,
    bool SupportsBillOut);

public sealed record CreateBranchRequest(
    string Name,
    string Code,
    string AddressLine1,
    string? AddressLine2,
    string City,
    string Province,
    string? PostalCode,
    string? ContactNumber);

public sealed record UpdateBranchRequest(
    string Name,
    string AddressLine1,
    string? AddressLine2,
    string City,
    string Province,
    string? PostalCode,
    string? ContactNumber);

/// <summary>
/// Full replacement of a branch's RestoPOS service-type flags. Both fields are <c>required</c> deliberately — a
/// client omitting one from the JSON body must get a 400, not have that field silently default to <c>false</c> and
/// disable a service type nobody meant to touch.
/// </summary>
public sealed record UpdateBranchRestoServiceTypesRequest
{
    public required bool SupportsPayAsYouOrder { get; init; }

    public required bool SupportsBillOut { get; init; }
}

public interface IBranchQueryService
{
    /// <summary>
    /// Branch selector feed. Owner/Admin: active branches, or active + inactive when
    /// <paramref name="includeInactive"/> is set. Branch-scoped users: always exactly their
    /// assigned branch.
    /// </summary>
    Task<IReadOnlyList<BranchDto>> ListAsync(bool includeInactive = false, CancellationToken cancellationToken = default);
}

public interface IBranchManagementService
{
    Task<BranchDto> GetAsync(Guid id, CancellationToken cancellationToken = default);

    Task<BranchDto> CreateAsync(CreateBranchRequest request, CancellationToken cancellationToken = default);

    Task<BranchDto> UpdateAsync(Guid id, UpdateBranchRequest request, CancellationToken cancellationToken = default);

    /// <summary>Owner/Admin: any branch. Manager: only their own branch. Enforced here in the service, not only by
    /// the endpoint's authorization policy (<c>RestoServiceSettingsManage</c> in the API project).</summary>
    Task<BranchDto> UpdateRestoServiceTypesAsync(
        Guid id, UpdateBranchRestoServiceTypesRequest request, CancellationToken cancellationToken = default);

    Task<BranchDto> DeactivateAsync(Guid id, CancellationToken cancellationToken = default);

    Task<BranchDto> ReactivateAsync(Guid id, CancellationToken cancellationToken = default);
}
