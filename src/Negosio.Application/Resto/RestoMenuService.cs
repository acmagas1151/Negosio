using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;

namespace Negosio.Application.Resto;

public interface IRestoMenuService
{
    /// <summary>
    /// The orderable menu for one branch in a single call: price, advisory stock, the resolved kitchen station and its
    /// state, active modifier groups/options and — when an item cannot be ordered — exactly why.
    /// </summary>
    Task<PagedResult<RestoMenuItemDto>> ListAsync(RestoMenuQuery query, CancellationToken cancellationToken = default);
}

public sealed class RestoMenuService : IRestoMenuService
{
    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;

    public RestoMenuService(ITenantDbContext db, ICurrentUser user, IBranchAccessResolver branchAccess)
    {
        _db = db;
        _user = user;
        _branchAccess = branchAccess;
    }

    public async Task<PagedResult<RestoMenuItemDto>> ListAsync(RestoMenuQuery query, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "view the menu");
        var branchId = await _branchAccess.ResolveTargetBranchAsync(query.BranchId, cancellationToken: cancellationToken);

        var source =
            from v in _db.ProductVariants.AsNoTracking()
            where v.TenantId == tenantId && v.IsActive
            join p in _db.Products.AsNoTracking() on v.ProductId equals p.Id
            where p.TenantId == tenantId && p.IsActive
            select new { p, v };

        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var term = query.Search.Trim();
            source = source.Where(x => x.p.Name.Contains(term)
                || x.v.Name.Contains(term)
                || (x.v.Sku != null && x.v.Sku.Contains(term))
                || (x.v.Barcode != null && x.v.Barcode.Contains(term)));
        }

        if (query.CategoryId is { } categoryId)
        {
            source = source.Where(x => x.p.CategoryId == categoryId);
        }

        var (page, pageSize) = PagedResult<RestoMenuItemDto>.Normalize(query.Page, query.PageSize);
        var total = await source.CountAsync(cancellationToken);

        var rows = await source
            .OrderBy(x => x.p.Name).ThenBy(x => x.v.Name).ThenBy(x => x.v.Id)
            .Skip((page - 1) * pageSize).Take(pageSize)
            .Select(x => new
            {
                ProductId = x.p.Id,
                VariantId = x.v.Id,
                ProductName = x.p.Name,
                x.v.IsDefault,
                VariantName = x.v.Name,
                x.v.Sku,
                x.p.CategoryId,
                Price = x.v.SellingPrice,
                Track = x.p.TrackInventory,
                OnHand = _db.BranchInventories
                    .Where(i => i.TenantId == tenantId && i.BranchId == branchId && i.ProductVariantId == x.v.Id)
                    .Select(i => (decimal?)i.QuantityOnHand).FirstOrDefault() ?? 0m,
                Reorder = _db.BranchInventories
                    .Where(i => i.TenantId == tenantId && i.BranchId == branchId && i.ProductVariantId == x.v.Id)
                    .Select(i => (decimal?)i.ReorderLevel).FirstOrDefault() ?? 0m,
            })
            .ToListAsync(cancellationToken);

        var productIds = rows.Select(r => r.ProductId).Distinct().ToList();
        var stations = await RestoStationResolver.ResolveAsync(_db, tenantId, branchId, productIds, cancellationToken);

        var attachments = await (
            from a in _db.ProductModifierGroups.AsNoTracking()
            join g in _db.ModifierGroups.AsNoTracking() on a.ModifierGroupId equals g.Id
            where a.TenantId == tenantId && productIds.Contains(a.ProductId)
            select new { a.ProductId, GroupId = g.Id, g.Name, g.SelectionType, g.IsActive, a.IsRequired, a.DisplayOrder }
        ).ToListAsync(cancellationToken);

        var activeGroupIds = attachments.Where(a => a.IsActive).Select(a => a.GroupId).Distinct().ToList();
        var options = await _db.ModifierOptions.AsNoTracking()
            .Where(o => o.TenantId == tenantId && o.IsActive && activeGroupIds.Contains(o.ModifierGroupId))
            .OrderBy(o => o.CreatedAtUtc).ThenBy(o => o.Id)
            .Select(o => new { o.ModifierGroupId, Dto = new RestoMenuOptionDto(o.Id, o.Name, o.PriceDelta) })
            .ToListAsync(cancellationToken);
        var optionsByGroup = options.ToLookup(o => o.ModifierGroupId, o => o.Dto);

        var items = rows.Select(r =>
        {
            var station = stations[r.ProductId];
            var mine = attachments.Where(a => a.ProductId == r.ProductId)
                .OrderBy(a => a.DisplayOrder).ThenBy(a => a.Name, StringComparer.OrdinalIgnoreCase).ToList();
            var groups = mine.Where(a => a.IsActive)
                .Select(a => new RestoMenuModifierGroupDto(
                    a.GroupId, a.Name, a.SelectionType, a.IsRequired, a.DisplayOrder, optionsByGroup[a.GroupId].ToList()))
                .ToList();

            // A required group that is inactive, or active with no active option, can never be satisfied: AddItem would
            // always refuse the item, so the menu must not offer it.
            var requiredBroken = mine.Any(a => a.IsRequired && (!a.IsActive || !optionsByGroup[a.GroupId].Any()));

            var stock = !r.Track ? RestoStockState.Untracked
                : r.OnHand <= 0m ? RestoStockState.Out
                : r.OnHand <= r.Reorder ? RestoStockState.Low
                : RestoStockState.InStock;

            // Setup problems outrank stock: fixing stock cannot help an item with nowhere to be prepared.
            RestoNotOrderableReason? reason =
                station.State == RestoStationState.Unassigned ? RestoNotOrderableReason.StationUnassigned
                : station.State == RestoStationState.AssignedDisabled ? RestoNotOrderableReason.StationDisabled
                : requiredBroken ? RestoNotOrderableReason.RequiredModifierUnavailable
                : stock == RestoStockState.Out ? RestoNotOrderableReason.OutOfStock
                : null;

            return new RestoMenuItemDto(
                r.ProductId, r.VariantId, r.ProductName, r.IsDefault ? null : r.VariantName, r.Sku, r.CategoryId,
                r.Price, r.Track, r.OnHand, stock,
                station.StationId, station.StationName, station.State, station.Source,
                reason is null, reason, groups);
        }).ToList();

        var totalPages = total == 0 ? 0 : (int)Math.Ceiling(total / (double)pageSize);
        return new PagedResult<RestoMenuItemDto>(items, page, pageSize, total, totalPages);
    }
}
