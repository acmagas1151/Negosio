using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

public interface IRestoTableService
{
    Task<IReadOnlyList<RestoTableDto>> ListAsync(RestoTableListQuery query, CancellationToken cancellationToken = default);

    Task<RestoTableDto> CreateAsync(CreateRestoTableRequest request, CancellationToken cancellationToken = default);

    Task<RestoTableDto> RenameAsync(Guid id, RenameRestoTableRequest request, CancellationToken cancellationToken = default);

    Task<RestoTableDto> DeactivateAsync(Guid id, CancellationToken cancellationToken = default);

    Task<RestoTableDto> ReactivateAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>Read-only "what would disabling this affect" — D-2 allows the disable, the UI warns first.</summary>
    Task<RestoTableImpactDto> ImpactAsync(Guid id, CancellationToken cancellationToken = default);
}

public sealed class RestoTableService : IRestoTableService
{
    private const int MaxRows = 500;
    private const string UniqueIndex = "UX_RestoTables_TenantId_BranchId_Name";

    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;
    private readonly IValidator<CreateRestoTableRequest> _createValidator;
    private readonly IValidator<RenameRestoTableRequest> _renameValidator;

    public RestoTableService(
        ITenantDbContext db,
        ICurrentUser user,
        IBranchAccessResolver branchAccess,
        IValidator<CreateRestoTableRequest> createValidator,
        IValidator<RenameRestoTableRequest> renameValidator)
    {
        _db = db;
        _user = user;
        _branchAccess = branchAccess;
        _createValidator = createValidator;
        _renameValidator = renameValidator;
    }

    public async Task<IReadOnlyList<RestoTableDto>> ListAsync(RestoTableListQuery query, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "view tables");
        var branchId = await _branchAccess.ResolveListFilterAsync(query.BranchId, cancellationToken);

        var tables = _db.RestoTables.AsNoTracking().Where(t => t.TenantId == tenantId);
        if (branchId is { } b)
        {
            tables = tables.Where(t => t.BranchId == b);
        }

        if (query.IsActive is { } active)
        {
            tables = tables.Where(t => t.IsActive == active);
        }

        return await ToDtos(tables.OrderBy(t => t.Name).ThenBy(t => t.Id).Take(MaxRows)).ToListAsync(cancellationToken);
    }

    public async Task<RestoTableDto> CreateAsync(CreateRestoTableRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        await _createValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        var branchId = await _branchAccess.ResolveTargetBranchAsync(request.BranchId, cancellationToken: cancellationToken);

        var name = request.Name.Trim();
        if (await _db.RestoTables.AnyAsync(t => t.TenantId == tenantId && t.BranchId == branchId && t.Name == name, cancellationToken))
        {
            throw NameTaken();
        }

        var table = RestoTable.Create(tenantId, branchId, name);
        _db.RestoTables.Add(table);
        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, table.Id, cancellationToken);
    }

    public async Task<RestoTableDto> RenameAsync(Guid id, RenameRestoTableRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        await _renameValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        var table = await LoadAsync(tenantId, id, cancellationToken);

        var name = request.Name.Trim();
        if (await _db.RestoTables.AnyAsync(
                t => t.TenantId == tenantId && t.BranchId == table.BranchId && t.Id != id && t.Name == name, cancellationToken))
        {
            throw NameTaken();
        }

        table.Rename(name);
        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, id, cancellationToken);
    }

    public Task<RestoTableDto> DeactivateAsync(Guid id, CancellationToken cancellationToken = default) => SetActiveAsync(id, false, cancellationToken);

    public Task<RestoTableDto> ReactivateAsync(Guid id, CancellationToken cancellationToken = default) => SetActiveAsync(id, true, cancellationToken);

    private async Task<RestoTableDto> SetActiveAsync(Guid id, bool active, CancellationToken cancellationToken)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        var table = await LoadAsync(tenantId, id, cancellationToken);
        if (table.IsActive != active)
        {
            if (active)
            {
                table.Enable();
            }
            else
            {
                table.Disable();
            }

            await _db.SaveChangesAsync(cancellationToken);
        }

        return await GetDtoAsync(tenantId, id, cancellationToken);
    }

    public async Task<RestoTableImpactDto> ImpactAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        await LoadAsync(tenantId, id, cancellationToken);

        var orderId = await _db.RestoOrders.AsNoTracking()
            .Where(o => o.TenantId == tenantId && o.TableId == id && o.Status == RestoOrderStatus.Open)
            .Select(o => (Guid?)o.Id)
            .FirstOrDefaultAsync(cancellationToken);
        return new RestoTableImpactDto(id, orderId is not null, orderId);
    }

    private static ConflictException NameTaken() =>
        new(ErrorCodes.RestoTableNameTaken, "A table with that name already exists at this branch.");

    /// <summary>The pre-check gives the friendly message; this catches the race where two requests both pass it.</summary>
    private async Task SaveAsync(CancellationToken cancellationToken)
    {
        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (SqlUniqueViolation.TryGetConstraintName(ex, out var name)
                                           && name?.Contains(UniqueIndex, StringComparison.OrdinalIgnoreCase) == true)
        {
            throw NameTaken();
        }
    }

    /// <summary>Tenant + branch-scope guard: a Manager asking for another branch's table gets 404, never a hint it exists.</summary>
    private async Task<RestoTable> LoadAsync(Guid tenantId, Guid id, CancellationToken cancellationToken)
    {
        var table = await _db.RestoTables.SingleOrDefaultAsync(t => t.TenantId == tenantId && t.Id == id, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.RestoTableNotFound, "Table not found.");
        var assigned = await _branchAccess.AssignedBranchIdAsync(cancellationToken);
        if (assigned is { } scoped && scoped != table.BranchId)
        {
            throw new NotFoundException(ErrorCodes.RestoTableNotFound, "Table not found.");
        }

        return table;
    }

    private Task<RestoTableDto> GetDtoAsync(Guid tenantId, Guid id, CancellationToken cancellationToken) =>
        ToDtos(_db.RestoTables.AsNoTracking().Where(t => t.TenantId == tenantId && t.Id == id)).SingleAsync(cancellationToken);

    private IQueryable<RestoTableDto> ToDtos(IQueryable<RestoTable> q) =>
        q.Select(t => new RestoTableDto(
            t.Id,
            t.BranchId,
            _db.Branches.Where(b => b.Id == t.BranchId).Select(b => b.Name).FirstOrDefault() ?? string.Empty,
            t.Name,
            t.IsActive,
            t.CreatedAtUtc,
            t.UpdatedAtUtc));
}
