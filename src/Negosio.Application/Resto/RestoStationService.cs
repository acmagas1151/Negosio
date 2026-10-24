using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

public interface IRestoStationService
{
    Task<IReadOnlyList<RestoStationDto>> ListAsync(RestoStationListQuery query, CancellationToken cancellationToken = default);

    Task<RestoStationDto> CreateAsync(CreateRestoStationRequest request, CancellationToken cancellationToken = default);

    Task<RestoStationDto> RenameAsync(Guid id, RenameRestoStationRequest request, CancellationToken cancellationToken = default);

    Task<RestoStationDto> DeactivateAsync(Guid id, CancellationToken cancellationToken = default);

    Task<RestoStationDto> ReactivateAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>Read-only "what would disabling this affect": draft items, live kitchen tickets and mapped products (D-2).</summary>
    Task<RestoStationImpactDto> ImpactAsync(Guid id, CancellationToken cancellationToken = default);
}

public sealed class RestoStationService : IRestoStationService
{
    private const int MaxRows = 500;
    private const string UniqueIndex = "UX_RestoStations_TenantId_BranchId_Name";

    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;
    private readonly IValidator<CreateRestoStationRequest> _createValidator;
    private readonly IValidator<RenameRestoStationRequest> _renameValidator;

    public RestoStationService(
        ITenantDbContext db,
        ICurrentUser user,
        IBranchAccessResolver branchAccess,
        IValidator<CreateRestoStationRequest> createValidator,
        IValidator<RenameRestoStationRequest> renameValidator)
    {
        _db = db;
        _user = user;
        _branchAccess = branchAccess;
        _createValidator = createValidator;
        _renameValidator = renameValidator;
    }

    public async Task<IReadOnlyList<RestoStationDto>> ListAsync(RestoStationListQuery query, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Kds, "view stations");
        var branchId = await _branchAccess.ResolveListFilterAsync(query.BranchId, cancellationToken);

        var stations = _db.RestoStations.AsNoTracking().Where(t => t.TenantId == tenantId);
        if (branchId is { } b)
        {
            stations = stations.Where(t => t.BranchId == b);
        }

        if (query.IsActive is { } active)
        {
            stations = stations.Where(t => t.IsActive == active);
        }

        return await ToDtos(stations.OrderBy(t => t.Name).ThenBy(t => t.Id).Take(MaxRows)).ToListAsync(cancellationToken);
    }

    public async Task<RestoStationDto> CreateAsync(CreateRestoStationRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage stations");
        await _createValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        var branchId = await _branchAccess.ResolveTargetBranchAsync(request.BranchId, cancellationToken: cancellationToken);

        var name = request.Name.Trim();
        if (await _db.RestoStations.AnyAsync(t => t.TenantId == tenantId && t.BranchId == branchId && t.Name == name, cancellationToken))
        {
            throw NameTaken();
        }

        var station = RestoStation.Create(tenantId, branchId, name);
        _db.RestoStations.Add(station);
        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, station.Id, cancellationToken);
    }

    public async Task<RestoStationDto> RenameAsync(Guid id, RenameRestoStationRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage stations");
        await _renameValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        var station = await LoadAsync(tenantId, id, cancellationToken);

        var name = request.Name.Trim();
        if (await _db.RestoStations.AnyAsync(
                t => t.TenantId == tenantId && t.BranchId == station.BranchId && t.Id != id && t.Name == name, cancellationToken))
        {
            throw NameTaken();
        }

        station.Rename(name);
        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, id, cancellationToken);
    }

    public Task<RestoStationDto> DeactivateAsync(Guid id, CancellationToken cancellationToken = default) => SetActiveAsync(id, false, cancellationToken);

    public Task<RestoStationDto> ReactivateAsync(Guid id, CancellationToken cancellationToken = default) => SetActiveAsync(id, true, cancellationToken);

    private async Task<RestoStationDto> SetActiveAsync(Guid id, bool active, CancellationToken cancellationToken)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage stations");
        var station = await LoadAsync(tenantId, id, cancellationToken);
        if (station.IsActive != active)
        {
            if (active)
            {
                station.Enable();
            }
            else
            {
                station.Disable();
            }

            await _db.SaveChangesAsync(cancellationToken);
        }

        return await GetDtoAsync(tenantId, id, cancellationToken);
    }

    public async Task<RestoStationImpactDto> ImpactAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage stations");
        await LoadAsync(tenantId, id, cancellationToken);

        var draft = await (
            from i in _db.RestoOrderItems.AsNoTracking()
            join r in _db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
            join o in _db.RestoOrders.AsNoTracking() on r.RestoOrderId equals o.Id
            where i.TenantId == tenantId && i.StationId == id && i.VoidedAtUtc == null
                && r.Status == RestoOrderRoundStatus.Draft && o.Status == RestoOrderStatus.Open
            select i.Id).CountAsync(cancellationToken);

        // The kitchen's own definition of a live ticket (M5), shared — never re-implemented here.
        var live = await RestoKdsQueries.EligibleItems(_db, tenantId).CountAsync(e => e.StationId == id, cancellationToken);

        var assigned = await _db.RestoProductStations.CountAsync(m => m.TenantId == tenantId && m.StationId == id, cancellationToken);
        return new RestoStationImpactDto(id, draft, live, assigned);
    }

    private static ConflictException NameTaken() =>
        new(ErrorCodes.RestoStationNameTaken, "A station with that name already exists at this branch.");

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

    /// <summary>Tenant + branch-scope guard: a Manager asking for another branch's station gets 404, never a hint it exists.</summary>
    private async Task<RestoStation> LoadAsync(Guid tenantId, Guid id, CancellationToken cancellationToken)
    {
        var station = await _db.RestoStations.SingleOrDefaultAsync(t => t.TenantId == tenantId && t.Id == id, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.RestoStationNotFound, "Station not found.");
        var assigned = await _branchAccess.AssignedBranchIdAsync(cancellationToken);
        if (assigned is { } scoped && scoped != station.BranchId)
        {
            throw new NotFoundException(ErrorCodes.RestoStationNotFound, "Station not found.");
        }

        return station;
    }

    private Task<RestoStationDto> GetDtoAsync(Guid tenantId, Guid id, CancellationToken cancellationToken) =>
        ToDtos(_db.RestoStations.AsNoTracking().Where(t => t.TenantId == tenantId && t.Id == id)).SingleAsync(cancellationToken);

    private IQueryable<RestoStationDto> ToDtos(IQueryable<RestoStation> q) =>
        q.Select(t => new RestoStationDto(
            t.Id,
            t.BranchId,
            _db.Branches.Where(b => b.Id == t.BranchId).Select(b => b.Name).FirstOrDefault() ?? string.Empty,
            t.Name,
            t.IsActive,
            t.CreatedAtUtc,
            t.UpdatedAtUtc));
}
