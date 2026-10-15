using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Common;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Branches;

public sealed class BranchManagementService : IBranchManagementService
{
    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IBranchAccessResolver _branchAccess;
    private readonly IValidator<CreateBranchRequest> _createValidator;
    private readonly IValidator<UpdateBranchRequest> _updateValidator;

    public BranchManagementService(
        ITenantDbContext db,
        ICurrentUser currentUser,
        IBranchAccessResolver branchAccess,
        IValidator<CreateBranchRequest> createValidator,
        IValidator<UpdateBranchRequest> updateValidator)
    {
        _db = db;
        _currentUser = currentUser;
        _branchAccess = branchAccess;
        _createValidator = createValidator;
        _updateValidator = updateValidator;
    }

    public async Task<BranchDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenant();

        var dto = await _db.Branches.AsNoTracking()
            .Where(b => b.TenantId == tenantId && b.Id == id)
            .Select(Projection)
            .SingleOrDefaultAsync(cancellationToken);

        return dto ?? throw new NotFoundException(ErrorCodes.BranchNotFound, "Branch not found.");
    }

    public async Task<BranchDto> CreateAsync(CreateBranchRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenant();
        await _createValidator.ValidateAndThrowAppAsync(request, cancellationToken);

        var branch = Branch.Create(
            tenantId, request.Name, request.Code, request.AddressLine1,
            request.AddressLine2, request.City, request.Province, request.PostalCode, request.ContactNumber);
        _db.Branches.Add(branch);

        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (SqlUniqueViolation.Is(ex))
        {
            throw new ConflictException(ErrorCodes.DuplicateBranchCode, "A branch with this code already exists.");
        }

        return await GetAsync(branch.Id, cancellationToken);
    }

    public async Task<BranchDto> UpdateAsync(Guid id, UpdateBranchRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenant();
        await _updateValidator.ValidateAndThrowAppAsync(request, cancellationToken);

        var branch = await _db.Branches
            .SingleOrDefaultAsync(b => b.TenantId == tenantId && b.Id == id, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.BranchNotFound, "Branch not found.");

        branch.UpdateDetails(
            request.Name, request.AddressLine1, request.AddressLine2,
            request.City, request.Province, request.PostalCode, request.ContactNumber);

        await _db.SaveChangesAsync(cancellationToken);
        return await GetAsync(id, cancellationToken);
    }

    /// <summary>
    /// Full replacement of a branch's RestoPOS service-type flags. Enforces the role check itself — Owner/Admin/
    /// Manager only — rather than relying solely on the endpoint's <c>RestoServiceSettingsManage</c> policy, matching
    /// how every Resto authorization resolver checks its own role first. <see cref="IBranchAccessResolver"/> then
    /// scopes the write: Owner/Admin may target any existing branch, a Manager only their own (403 otherwise).
    /// </summary>
    public async Task<BranchDto> UpdateRestoServiceTypesAsync(
        Guid id, UpdateBranchRestoServiceTypesRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenant();

        if (_currentUser.Role is not (UserRole.Owner or UserRole.Admin or UserRole.Manager))
        {
            throw new ForbiddenAppException(ErrorCodes.Forbidden, "This role cannot configure Resto service types.");
        }

        var branchId = await _branchAccess.ResolveTargetBranchAsync(id, allowInactive: true, cancellationToken);

        var branch = await _db.Branches
            .SingleOrDefaultAsync(b => b.TenantId == tenantId && b.Id == branchId, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.BranchNotFound, "Branch not found.");

        branch.ConfigureRestoServiceTypes(request.SupportsPayAsYouOrder, request.SupportsBillOut);
        await _db.SaveChangesAsync(cancellationToken);

        return await GetAsync(branchId, cancellationToken);
    }

    public async Task<BranchDto> DeactivateAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenant();

        var branch = await _db.Branches
            .SingleOrDefaultAsync(b => b.TenantId == tenantId && b.Id == id, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.BranchNotFound, "Branch not found.");

        if (branch.IsActive)
        {
            var otherActive = await _db.Branches
                .CountAsync(b => b.TenantId == tenantId && b.IsActive && b.Id != id, cancellationToken);
            if (otherActive == 0)
            {
                throw new BusinessRuleException(
                    ErrorCodes.LastActiveBranch, "You can't deactivate the last active branch.");
            }

            branch.Deactivate();
            await _db.SaveChangesAsync(cancellationToken);
        }

        return await GetAsync(id, cancellationToken);
    }

    public async Task<BranchDto> ReactivateAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenant();

        var branch = await _db.Branches
            .SingleOrDefaultAsync(b => b.TenantId == tenantId && b.Id == id, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.BranchNotFound, "Branch not found.");

        if (!branch.IsActive)
        {
            branch.Reactivate();
            await _db.SaveChangesAsync(cancellationToken);
        }

        return await GetAsync(id, cancellationToken);
    }

    private System.Linq.Expressions.Expression<Func<Branch, BranchDto>> Projection =>
        b => new BranchDto(
            b.Id, b.Name, b.Code, b.AddressLine1, b.AddressLine2, b.City, b.Province, b.PostalCode,
            b.IsActive, b.CreatedAtUtc,
            _db.Users.Count(u => u.BranchId == b.Id && u.IsActive),
            b.ContactNumber, b.SupportsPayAsYouOrder, b.SupportsBillOut);

    private Guid RequireTenant()
    {
        if (!_currentUser.IsAuthenticated)
        {
            throw new UnauthorizedAppException("Not authenticated.");
        }

        return _currentUser.TenantId;
    }
}
