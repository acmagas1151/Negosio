using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Entities;

namespace Negosio.Application.Resto;

public interface IRestoProductSetupService
{
    Task<IReadOnlyList<ProductModifierGroupDto>> GetModifierGroupsAsync(Guid productId, CancellationToken cancellationToken = default);

    /// <summary>Full replace of the product's attached modifier groups (Owner/Admin).</summary>
    Task<IReadOnlyList<ProductModifierGroupDto>> SetModifierGroupsAsync(
        Guid productId, SetProductModifierGroupsRequest request, CancellationToken cancellationToken = default);

    Task<RestoStationAssignmentSummaryDto> GetAssignmentSummaryAsync(Guid branchId, CancellationToken cancellationToken = default);

    Task<PagedResult<RestoProductStationRowDto>> ListAssignmentsAsync(
        Guid branchId, RestoStationAssignmentQuery query, CancellationToken cancellationToken = default);

    Task<RestoProductStationRowDto> SetProductStationAsync(
        Guid branchId, Guid productId, SetProductStationRequest request, CancellationToken cancellationToken = default);

    /// <summary>All-or-nothing: either every unassigned active product gets an explicit row, or nothing changes.</summary>
    Task<BulkAssignStationResultDto> BulkAssignAsync(Guid branchId, BulkAssignStationRequest request, CancellationToken cancellationToken = default);
}

public sealed class RestoProductSetupService : IRestoProductSetupService
{
    private const string AssignmentUniqueIndex = "IX_RestoProductStations_TenantId_BranchId_ProductId";
    private const int BulkChunk = 500;

    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;
    private readonly IValidator<SetProductModifierGroupsRequest> _setGroupsValidator;
    private readonly IValidator<SetProductStationRequest> _setStationValidator;
    private readonly IValidator<BulkAssignStationRequest> _bulkValidator;

    public RestoProductSetupService(
        ITenantDbContext db,
        ICurrentUser user,
        IBranchAccessResolver branchAccess,
        IValidator<SetProductModifierGroupsRequest> setGroupsValidator,
        IValidator<SetProductStationRequest> setStationValidator,
        IValidator<BulkAssignStationRequest> bulkValidator)
    {
        _db = db;
        _user = user;
        _branchAccess = branchAccess;
        _setGroupsValidator = setGroupsValidator;
        _setStationValidator = setStationValidator;
        _bulkValidator = bulkValidator;
    }

    // ---- Modifier-group attachments (B4) -------------------------------------------------------

    public async Task<IReadOnlyList<ProductModifierGroupDto>> GetModifierGroupsAsync(Guid productId, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "view product modifiers");
        await RequireProductAsync(tenantId, productId, cancellationToken);
        return await ListAttachmentsAsync(tenantId, productId, cancellationToken);
    }

    public async Task<IReadOnlyList<ProductModifierGroupDto>> SetModifierGroupsAsync(
        Guid productId, SetProductModifierGroupsRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.OwnerAdmin, "change the shared menu definitions");
        await _setGroupsValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        await RequireProductAsync(tenantId, productId, cancellationToken);

        var wanted = request.Groups.ToDictionary(g => g.ModifierGroupId);
        var groups = await _db.ModifierGroups.AsNoTracking()
            .Where(g => g.TenantId == tenantId && wanted.Keys.Contains(g.Id))
            .Select(g => new { g.Id, g.IsActive })
            .ToDictionaryAsync(g => g.Id, g => g.IsActive, cancellationToken);
        if (groups.Count != wanted.Count)
        {
            throw new NotFoundException(ErrorCodes.RestoModifierGroupNotFound, "One of the modifier groups was not found.");
        }

        var existing = await _db.ProductModifierGroups
            .Where(p => p.TenantId == tenantId && p.ProductId == productId)
            .ToListAsync(cancellationToken);

        foreach (var row in existing.Where(e => !wanted.ContainsKey(e.ModifierGroupId)))
        {
            _db.ProductModifierGroups.Remove(row);
        }

        foreach (var input in request.Groups)
        {
            var row = existing.SingleOrDefault(e => e.ModifierGroupId == input.ModifierGroupId);
            if (row is not null)
            {
                row.Update(input.IsRequired, input.DisplayOrder); // an already-attached inactive group may stay
                continue;
            }

            if (!groups[input.ModifierGroupId])
            {
                throw new NotFoundException(ErrorCodes.RestoModifierGroupNotFound, "That modifier group is inactive and cannot be newly attached.");
            }

            _db.ProductModifierGroups.Add(
                ProductModifierGroup.Create(tenantId, productId, input.ModifierGroupId, input.IsRequired, input.DisplayOrder));
        }

        await _db.SaveChangesAsync(cancellationToken);
        return await ListAttachmentsAsync(tenantId, productId, cancellationToken);
    }

    private async Task<IReadOnlyList<ProductModifierGroupDto>> ListAttachmentsAsync(Guid tenantId, Guid productId, CancellationToken cancellationToken) =>
        await (
            from a in _db.ProductModifierGroups.AsNoTracking()
            join g in _db.ModifierGroups.AsNoTracking() on a.ModifierGroupId equals g.Id
            where a.TenantId == tenantId && a.ProductId == productId
            orderby a.DisplayOrder, g.Name, g.Id
            select new ProductModifierGroupDto(g.Id, g.Name, g.SelectionType, g.IsActive, a.IsRequired, a.DisplayOrder)
        ).ToListAsync(cancellationToken);

    private async Task RequireProductAsync(Guid tenantId, Guid productId, CancellationToken cancellationToken)
    {
        if (!await _db.Products.AsNoTracking().AnyAsync(p => p.TenantId == tenantId && p.Id == productId, cancellationToken))
        {
            throw new NotFoundException(ErrorCodes.ProductNotFound, "Product not found.");
        }
    }

    // ---- Station assignment (B5) ---------------------------------------------------------------

    public async Task<RestoStationAssignmentSummaryDto> GetAssignmentSummaryAsync(Guid branchId, CancellationToken cancellationToken = default)
    {
        var (tenantId, branch) = await RequireAssignmentAccessAsync(branchId, cancellationToken);

        var activeStations = await _db.RestoStations.CountAsync(
            s => s.TenantId == tenantId && s.BranchId == branch && s.IsActive, cancellationToken);
        var activeProducts = await _db.Products.CountAsync(p => p.TenantId == tenantId && p.IsActive, cancellationToken);

        var explicitRows = _db.RestoProductStations.Where(m => m.TenantId == tenantId && m.BranchId == branch
            && _db.Products.Any(p => p.Id == m.ProductId && p.IsActive));
        var explicitCount = await explicitRows.CountAsync(cancellationToken);
        var disabledCount = await explicitRows.CountAsync(
            m => !_db.RestoStations.Any(s => s.Id == m.StationId && s.IsActive), cancellationToken);

        var withoutRow = Math.Max(0, activeProducts - explicitCount);
        return new RestoStationAssignmentSummaryDto(
            activeStations, activeProducts, explicitCount, disabledCount,
            UnassignedCount: activeStations == 1 ? 0 : withoutRow,
            RelyingOnSingleStationDefaultCount: activeStations == 1 ? withoutRow : 0);
    }

    public async Task<PagedResult<RestoProductStationRowDto>> ListAssignmentsAsync(
        Guid branchId, RestoStationAssignmentQuery query, CancellationToken cancellationToken = default)
    {
        var (tenantId, branch) = await RequireAssignmentAccessAsync(branchId, cancellationToken);

        var stations = await _db.RestoStations.AsNoTracking()
            .Where(s => s.TenantId == tenantId && s.BranchId == branch)
            .Select(s => new { s.Id, s.Name, s.IsActive })
            .ToListAsync(cancellationToken);
        var branchStationIds = stations.Select(s => s.Id).ToList();
        var activeIds = stations.Where(s => s.IsActive).Select(s => s.Id).ToList();
        var single = activeIds.Count == 1;
        var byId = stations.ToDictionary(s => s.Id);

        var rows =
            from p in _db.Products.AsNoTracking()
            where p.TenantId == tenantId && p.IsActive
            join c in _db.Categories.AsNoTracking() on p.CategoryId equals c.Id into cg
            from c in cg.DefaultIfEmpty()
            join m in _db.RestoProductStations.AsNoTracking().Where(m => m.TenantId == tenantId && m.BranchId == branch)
                on p.Id equals m.ProductId into mg
            from m in mg.DefaultIfEmpty()
            select new { ProductId = p.Id, ProductName = p.Name, CategoryName = c.Name, StationId = (Guid?)m.StationId };

        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var term = query.Search.Trim();
            rows = rows.Where(r => r.ProductName.Contains(term));
        }

        if (query.State is { } state)
        {
            rows = state switch
            {
                RestoStationState.Assigned => rows.Where(r =>
                    (r.StationId != null && activeIds.Contains(r.StationId.Value))
                    || ((r.StationId == null || !branchStationIds.Contains(r.StationId.Value)) && single)),
                RestoStationState.AssignedDisabled => rows.Where(r =>
                    r.StationId != null && branchStationIds.Contains(r.StationId.Value) && !activeIds.Contains(r.StationId.Value)),
                _ => rows.Where(r => (r.StationId == null || !branchStationIds.Contains(r.StationId.Value)) && !single),
            };
        }

        var page = await PagedResult<RestoProductStationRowDto>.CreateAsync(
            rows.OrderBy(r => r.ProductName).ThenBy(r => r.ProductId)
                .Select(r => new RestoProductStationRowDto(
                    r.ProductId, r.ProductName, r.CategoryName, r.StationId, null, RestoStationState.Unassigned, RestoStationSource.None)),
            query.Page, query.PageSize, cancellationToken);

        var items = page.Items.Select(r =>
        {
            if (r.StationId is { } sid && byId.TryGetValue(sid, out var st))
            {
                return r with
                {
                    StationName = st.Name,
                    State = st.IsActive ? RestoStationState.Assigned : RestoStationState.AssignedDisabled,
                    Source = RestoStationSource.Explicit,
                };
            }

            if (single)
            {
                var only = stations.Single(s => s.IsActive);
                return r with
                {
                    StationId = only.Id, StationName = only.Name, State = RestoStationState.Assigned,
                    Source = RestoStationSource.SingleStationDefault,
                };
            }

            return r with { StationId = null };
        }).ToList();

        return page with { Items = items };
    }

    public async Task<RestoProductStationRowDto> SetProductStationAsync(
        Guid branchId, Guid productId, SetProductStationRequest request, CancellationToken cancellationToken = default)
    {
        var (tenantId, branch) = await RequireAssignmentAccessAsync(branchId, cancellationToken);
        await _setStationValidator.ValidateAndThrowAppAsync(request, cancellationToken);

        var product = await _db.Products.AsNoTracking()
            .Where(p => p.TenantId == tenantId && p.Id == productId)
            .Select(p => new { p.Id, p.Name, p.CategoryId })
            .SingleOrDefaultAsync(cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.ProductNotFound, "Product not found.");

        var current = await _db.RestoProductStations
            .SingleOrDefaultAsync(m => m.TenantId == tenantId && m.BranchId == branch && m.ProductId == productId, cancellationToken);

        if (request.StationId is null)
        {
            if (current is not null)
            {
                _db.RestoProductStations.Remove(current);
                await _db.SaveChangesAsync(cancellationToken);
            }
        }
        else
        {
            var station = await LoadAssignableStationAsync(tenantId, branch, request.StationId.Value, cancellationToken);
            if (current is null)
            {
                _db.RestoProductStations.Add(RestoProductStation.Create(tenantId, branch, productId, station.Id));
            }
            else if (current.StationId != station.Id)
            {
                current.Reassign(station.Id);
            }

            try
            {
                await _db.SaveChangesAsync(cancellationToken);
            }
            catch (Exception ex) when (IsAssignmentConflict(ex))
            {
                throw new ConflictException(ErrorCodes.RestoStationAssignmentConflict,
                    "Another assignment was saved at the same time. Refresh and try again.");
            }
        }

        var resolved = (await RestoStationResolver.ResolveAsync(_db, tenantId, branch, [productId], cancellationToken))[productId];
        var categoryName = await _db.Categories.AsNoTracking().Where(c => c.Id == product.CategoryId).Select(c => c.Name).FirstOrDefaultAsync(cancellationToken);
        return new RestoProductStationRowDto(product.Id, product.Name, categoryName, resolved.StationId, resolved.StationName, resolved.State, resolved.Source);
    }

    public async Task<BulkAssignStationResultDto> BulkAssignAsync(
        Guid branchId, BulkAssignStationRequest request, CancellationToken cancellationToken = default)
    {
        var (tenantId, branch) = await RequireAssignmentAccessAsync(branchId, cancellationToken);
        await _bulkValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        var station = await LoadAssignableStationAsync(tenantId, branch, request.StationId, cancellationToken);

        // Atomic (D-28): chunked inside ONE transaction and committed once. Any failure rolls every chunk back, so no
        // partial progress is ever visible, and the count below is reported only after the commit.
        await using var transaction = await _db.Database.BeginTransactionAsync(cancellationToken);
        var total = 0;
        try
        {
            while (true)
            {
                var batch = await _db.Products.AsNoTracking()
                    .Where(p => p.TenantId == tenantId && p.IsActive
                        && !_db.RestoProductStations.Any(m => m.TenantId == tenantId && m.BranchId == branch && m.ProductId == p.Id))
                    .OrderBy(p => p.Id)
                    .Select(p => p.Id)
                    .Take(BulkChunk)
                    .ToListAsync(cancellationToken);
                if (batch.Count == 0)
                {
                    break;
                }

                foreach (var productId in batch)
                {
                    _db.RestoProductStations.Add(RestoProductStation.Create(tenantId, branch, productId, station.Id));
                }

                await _db.SaveChangesAsync(cancellationToken);
                total += batch.Count;
            }

            await transaction.CommitAsync(cancellationToken);
        }
        catch (Exception ex) when (IsAssignmentConflict(ex))
        {
            await RollbackAsync(transaction, cancellationToken); // every chunk is gone BEFORE the caller is told "nothing changed"
            throw new ConflictException(ErrorCodes.RestoStationAssignmentConflict,
                "Another assignment was saved at the same time, so nothing was changed. Try again.");
        }

        return new BulkAssignStationResultDto(total);
    }

    /// <summary>
    /// The other writer won: a unique violation on the (branch, product) index, or SQL error 1205 (this transaction was
    /// chosen as the deadlock victim while racing another assignment). Nothing else is treated as a conflict.
    /// </summary>
    private static bool IsAssignmentConflict(Exception exception) =>
        RestoSqlConflicts.IsUniqueViolationOn(exception, AssignmentUniqueIndex) || RestoSqlConflicts.IsDeadlockVictim(exception);

    /// <summary>
    /// Rolls the bulk transaction back before the conflict is reported. A deadlock victim has already been rolled back by
    /// SQL Server, in which case the explicit rollback has nothing left to do and its own failure is irrelevant.
    /// </summary>
    private static async Task RollbackAsync(Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction transaction, CancellationToken cancellationToken)
    {
        try
        {
            await transaction.RollbackAsync(cancellationToken);
        }
        catch (Exception) when (!cancellationToken.IsCancellationRequested)
        {
            // already rolled back by the server (deadlock victim) or already completed
        }
    }

    private async Task<RestoStation> LoadAssignableStationAsync(Guid tenantId, Guid branchId, Guid stationId, CancellationToken cancellationToken)
    {
        var station = await _db.RestoStations.AsNoTracking()
            .SingleOrDefaultAsync(s => s.TenantId == tenantId && s.Id == stationId, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.RestoStationNotFound, "Station not found.");
        if (station.BranchId != branchId)
        {
            throw new BusinessRuleException(ErrorCodes.RestoStationBranchMismatch, "That station belongs to a different branch.");
        }

        if (!station.IsActive)
        {
            throw new BusinessRuleException(ErrorCodes.RestoStationInactive, "That station is disabled. Enable it before assigning products.");
        }

        return station;
    }

    private async Task<(Guid TenantId, Guid Branch)> RequireAssignmentAccessAsync(Guid branchId, CancellationToken cancellationToken)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage station assignments");
        var branch = await _branchAccess.ResolveTargetBranchAsync(branchId, allowInactive: true, cancellationToken);
        return (tenantId, branch);
    }
}
