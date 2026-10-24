using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Common;
using Negosio.Domain.Entities;

namespace Negosio.Application.Resto;

public interface IRestoModifierService
{
    Task<IReadOnlyList<ModifierGroupDto>> ListAsync(ModifierGroupListQuery query, CancellationToken cancellationToken = default);

    Task<ModifierGroupDto> CreateGroupAsync(CreateModifierGroupRequest request, CancellationToken cancellationToken = default);

    Task<ModifierGroupDto> RenameGroupAsync(Guid groupId, RenameModifierGroupRequest request, CancellationToken cancellationToken = default);

    Task<ModifierGroupDto> SetGroupActiveAsync(Guid groupId, bool active, CancellationToken cancellationToken = default);

    Task<ModifierGroupDto> AddOptionAsync(Guid groupId, CreateModifierOptionRequest request, CancellationToken cancellationToken = default);

    Task<ModifierGroupDto> UpdateOptionAsync(Guid groupId, Guid optionId, UpdateModifierOptionRequest request, CancellationToken cancellationToken = default);

    Task<ModifierGroupDto> SetOptionActiveAsync(Guid groupId, Guid optionId, bool active, CancellationToken cancellationToken = default);
}

/// <summary>
/// Tenant-wide modifier definitions (D-22: Owner/Admin write, POS roles read). A group's selection type is immutable
/// (D-24) and options are ordered by creation (D-25). Editing a price or disabling anything never changes a placed
/// order or a settled Sale — those carry frozen snapshots.
/// </summary>
public sealed class RestoModifierService : IRestoModifierService
{
    private const string GroupUniqueIndex = "UX_ModifierGroups_TenantId_Name";
    private const string OptionUniqueIndex = "UX_ModifierOptions_TenantId_ModifierGroupId_Name";

    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IValidator<CreateModifierGroupRequest> _createGroupValidator;
    private readonly IValidator<RenameModifierGroupRequest> _renameGroupValidator;
    private readonly IValidator<CreateModifierOptionRequest> _createOptionValidator;
    private readonly IValidator<UpdateModifierOptionRequest> _updateOptionValidator;

    public RestoModifierService(
        ITenantDbContext db,
        ICurrentUser user,
        IValidator<CreateModifierGroupRequest> createGroupValidator,
        IValidator<RenameModifierGroupRequest> renameGroupValidator,
        IValidator<CreateModifierOptionRequest> createOptionValidator,
        IValidator<UpdateModifierOptionRequest> updateOptionValidator)
    {
        _db = db;
        _user = user;
        _createGroupValidator = createGroupValidator;
        _renameGroupValidator = renameGroupValidator;
        _createOptionValidator = createOptionValidator;
        _updateOptionValidator = updateOptionValidator;
    }

    public async Task<IReadOnlyList<ModifierGroupDto>> ListAsync(ModifierGroupListQuery query, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "view modifier groups");

        var groups = _db.ModifierGroups.AsNoTracking().Where(g => g.TenantId == tenantId);
        if (query.IsActive is { } active)
        {
            groups = groups.Where(g => g.IsActive == active);
        }

        var ids = await groups.OrderBy(g => g.Name).ThenBy(g => g.Id).Select(g => g.Id).Take(500).ToListAsync(cancellationToken);
        var result = new List<ModifierGroupDto>(ids.Count);
        foreach (var dto in await LoadDtosAsync(tenantId, ids, cancellationToken))
        {
            result.Add(dto);
        }

        return result;
    }

    public async Task<ModifierGroupDto> CreateGroupAsync(CreateModifierGroupRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireWriter();
        await _createGroupValidator.ValidateAndThrowAppAsync(request, cancellationToken);

        var name = request.Name.Trim();
        if (await _db.ModifierGroups.AnyAsync(g => g.TenantId == tenantId && g.Name == name, cancellationToken))
        {
            throw GroupNameTaken();
        }

        var optionRequests = request.Options ?? [];
        if (optionRequests.Select(o => o.Name.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).Count() != optionRequests.Count)
        {
            throw OptionNameTaken();
        }

        var group = ModifierGroup.Create(tenantId, name, request.SelectionType);
        _db.ModifierGroups.Add(group);
        foreach (var o in optionRequests)
        {
            _db.ModifierOptions.Add(group.AddOption(o.Name, o.PriceDelta));
        }

        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, group.Id, cancellationToken);
    }

    public async Task<ModifierGroupDto> RenameGroupAsync(Guid groupId, RenameModifierGroupRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireWriter();
        await _renameGroupValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        var group = await LoadGroupAsync(tenantId, groupId, cancellationToken);

        var name = request.Name.Trim();
        if (await _db.ModifierGroups.AnyAsync(g => g.TenantId == tenantId && g.Id != groupId && g.Name == name, cancellationToken))
        {
            throw GroupNameTaken();
        }

        group.Rename(name);
        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, groupId, cancellationToken);
    }

    public async Task<ModifierGroupDto> SetGroupActiveAsync(Guid groupId, bool active, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireWriter();
        var group = await LoadGroupAsync(tenantId, groupId, cancellationToken);
        if (group.IsActive != active)
        {
            if (active)
            {
                group.Enable();
            }
            else
            {
                group.Disable();
            }

            await _db.SaveChangesAsync(cancellationToken);
        }

        return await GetDtoAsync(tenantId, groupId, cancellationToken);
    }

    public async Task<ModifierGroupDto> AddOptionAsync(Guid groupId, CreateModifierOptionRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireWriter();
        await _createOptionValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        var group = await LoadGroupAsync(tenantId, groupId, cancellationToken);

        var name = request.Name.Trim();
        if (await _db.ModifierOptions.AnyAsync(o => o.TenantId == tenantId && o.ModifierGroupId == groupId && o.Name == name, cancellationToken))
        {
            throw OptionNameTaken();
        }

        // The option's key is assigned client-side, so a tracked parent would otherwise see it as an existing row.
        _db.ModifierOptions.Add(group.AddOption(name, request.PriceDelta));
        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, groupId, cancellationToken);
    }

    public async Task<ModifierGroupDto> UpdateOptionAsync(
        Guid groupId, Guid optionId, UpdateModifierOptionRequest request, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireWriter();
        await _updateOptionValidator.ValidateAndThrowAppAsync(request, cancellationToken);
        await LoadGroupAsync(tenantId, groupId, cancellationToken);
        var option = await LoadOptionAsync(tenantId, groupId, optionId, cancellationToken);

        var name = request.Name.Trim();
        if (await _db.ModifierOptions.AnyAsync(
                o => o.TenantId == tenantId && o.ModifierGroupId == groupId && o.Id != optionId && o.Name == name, cancellationToken))
        {
            throw OptionNameTaken();
        }

        option.Rename(name);
        option.SetPriceDelta(request.PriceDelta);
        await SaveAsync(cancellationToken);
        return await GetDtoAsync(tenantId, groupId, cancellationToken);
    }

    public async Task<ModifierGroupDto> SetOptionActiveAsync(Guid groupId, Guid optionId, bool active, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireWriter();
        await LoadGroupAsync(tenantId, groupId, cancellationToken);
        var option = await LoadOptionAsync(tenantId, groupId, optionId, cancellationToken);
        if (option.IsActive != active)
        {
            if (active)
            {
                option.Enable();
            }
            else
            {
                option.Disable();
            }

            await _db.SaveChangesAsync(cancellationToken);
        }

        return await GetDtoAsync(tenantId, groupId, cancellationToken);
    }

    private Guid RequireWriter()
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.OwnerAdmin, "change the shared menu definitions");
        return tenantId;
    }

    private async Task<ModifierGroup> LoadGroupAsync(Guid tenantId, Guid groupId, CancellationToken cancellationToken) =>
        await _db.ModifierGroups.SingleOrDefaultAsync(g => g.TenantId == tenantId && g.Id == groupId, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.RestoModifierGroupNotFound, "Modifier group not found.");

    private async Task<ModifierOption> LoadOptionAsync(Guid tenantId, Guid groupId, Guid optionId, CancellationToken cancellationToken) =>
        await _db.ModifierOptions.SingleOrDefaultAsync(
            o => o.TenantId == tenantId && o.ModifierGroupId == groupId && o.Id == optionId, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.RestoModifierOptionNotFound, "Modifier option not found.");

    private static ConflictException GroupNameTaken() =>
        new(ErrorCodes.RestoModifierGroupNameTaken, "A modifier group with that name already exists.");

    private static ConflictException OptionNameTaken() =>
        new(ErrorCodes.RestoModifierOptionNameTaken, "An option with that name already exists in this group.");

    /// <summary>The pre-checks give the friendly messages; this catches the race where two requests both pass them.</summary>
    private async Task SaveAsync(CancellationToken cancellationToken)
    {
        try
        {
            await _db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (SqlUniqueViolation.TryGetConstraintName(ex, out var name))
        {
            if (name?.Contains(GroupUniqueIndex, StringComparison.OrdinalIgnoreCase) == true)
            {
                throw GroupNameTaken();
            }

            if (name?.Contains(OptionUniqueIndex, StringComparison.OrdinalIgnoreCase) == true)
            {
                throw OptionNameTaken();
            }

            throw;
        }
    }

    private async Task<ModifierGroupDto> GetDtoAsync(Guid tenantId, Guid groupId, CancellationToken cancellationToken) =>
        (await LoadDtosAsync(tenantId, [groupId], cancellationToken)).Single();

    private async Task<IReadOnlyList<ModifierGroupDto>> LoadDtosAsync(Guid tenantId, IReadOnlyList<Guid> ids, CancellationToken cancellationToken)
    {
        var groups = await _db.ModifierGroups.AsNoTracking()
            .Where(g => g.TenantId == tenantId && ids.Contains(g.Id))
            .Select(g => new { g.Id, g.Name, g.SelectionType, g.IsActive })
            .ToListAsync(cancellationToken);
        var options = await _db.ModifierOptions.AsNoTracking()
            .Where(o => o.TenantId == tenantId && ids.Contains(o.ModifierGroupId))
            .OrderBy(o => o.CreatedAtUtc).ThenBy(o => o.Id)
            .Select(o => new { o.ModifierGroupId, Dto = new ModifierOptionDto(o.Id, o.Name, o.PriceDelta, o.IsActive) })
            .ToListAsync(cancellationToken);
        var attached = await _db.ProductModifierGroups.AsNoTracking()
            .Where(p => p.TenantId == tenantId && ids.Contains(p.ModifierGroupId))
            .GroupBy(p => p.ModifierGroupId)
            .Select(g => new { GroupId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.GroupId, x => x.Count, cancellationToken);
        var optionsByGroup = options.ToLookup(o => o.ModifierGroupId, o => o.Dto);

        return groups
            .OrderBy(g => g.Name, StringComparer.OrdinalIgnoreCase).ThenBy(g => g.Id)
            .Select(g => new ModifierGroupDto(
                g.Id, g.Name, g.SelectionType, g.IsActive, optionsByGroup[g.Id].ToList(), attached.GetValueOrDefault(g.Id)))
            .ToList();
    }
}
