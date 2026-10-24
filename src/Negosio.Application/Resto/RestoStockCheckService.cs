using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

public interface IRestoStockCheckService
{
    /// <summary>
    /// Read-only preview of the stock check an operation would run: the shortage that would make settlement (or an
    /// unpaid closure's waste write-off) fail with INSUFFICIENT_INVENTORY. Only Open orders are checkable.
    /// </summary>
    Task<RestoStockCheckDto> GetAsync(Guid orderId, RestoStockCheckPurpose purpose, CancellationToken cancellationToken = default);
}

public sealed class RestoStockCheckService : IRestoStockCheckService
{
    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;

    public RestoStockCheckService(ITenantDbContext db, ICurrentUser user, IBranchAccessResolver branchAccess)
    {
        _db = db;
        _user = user;
        _branchAccess = branchAccess;
    }

    public async Task<RestoStockCheckDto> GetAsync(Guid orderId, RestoStockCheckPurpose purpose, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "check stock");

        var order = await _db.RestoOrders.AsNoTracking()
            .Where(o => o.TenantId == tenantId && o.Id == orderId)
            .Select(o => new { o.Id, o.BranchId, o.Status, o.ServiceType })
            .SingleOrDefaultAsync(cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.RestoOrderNotFound, "Order not found.");
        var assigned = await _branchAccess.AssignedBranchIdAsync(cancellationToken);
        if (assigned is { } scoped && scoped != order.BranchId)
        {
            throw new NotFoundException(ErrorCodes.RestoOrderNotFound, "Order not found.");
        }

        RestoStockCheckDto NotApplicable(RestoStockCheckNotApplicableReason why) =>
            new(orderId, purpose, Applicable: false, why, HasShortage: false, Lines: []);

        // A settled, closed or cancelled order has already deducted (or will never deduct) its stock: reporting it
        // against current on-hand would present stock that is already gone as a brand-new shortage.
        if (order.Status != RestoOrderStatus.Open)
        {
            return NotApplicable(RestoStockCheckNotApplicableReason.OrderNotOpen);
        }

        var items =
            from i in _db.RestoOrderItems.AsNoTracking()
            join r in _db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
            join v in _db.ProductVariants.AsNoTracking() on i.ProductVariantId equals v.Id
            join p in _db.Products.AsNoTracking() on v.ProductId equals p.Id
            where i.TenantId == tenantId && r.RestoOrderId == orderId && i.VoidedAtUtc == null && p.TrackInventory
            select new { Item = i, Round = r, Variant = v, Product = p };

        if (purpose == RestoStockCheckPurpose.UnpaidClosure)
        {
            if (order.ServiceType != RestoServiceType.BillOut)
            {
                return NotApplicable(RestoStockCheckNotApplicableReason.NotBillOut);
            }

            var hasReleased = await _db.RestoOrderRounds.AsNoTracking()
                .AnyAsync(r => r.RestoOrderId == orderId && r.Status == RestoOrderRoundStatus.Released, cancellationToken);
            if (!hasReleased)
            {
                return NotApplicable(RestoStockCheckNotApplicableReason.NoReleasedRound);
            }

            // Exactly what UnpaidCloseAsync writes off as waste: released rounds, non-voided items, consumed status
            // (the same RestoWastePolicy rule: Acknowledged, Ready or Served).
            items = items.Where(x => x.Round.Status == RestoOrderRoundStatus.Released
                && (x.Item.KitchenStatus == RestoKitchenStatus.Acknowledged
                    || x.Item.KitchenStatus == RestoKitchenStatus.Ready
                    || x.Item.KitchenStatus == RestoKitchenStatus.Served));
        }
        else
        {
            // Exactly what SettleAsync bills and deducts: non-voided items in non-voided rounds (drafts included).
            items = items.Where(x => x.Round.Status != RestoOrderRoundStatus.Voided);
        }

        var required = await items
            .GroupBy(x => new { x.Item.ProductVariantId, ProductName = x.Product.Name, x.Variant.IsDefault, VariantName = x.Variant.Name })
            .Select(g => new
            {
                g.Key.ProductVariantId, g.Key.ProductName, g.Key.IsDefault, g.Key.VariantName, Required = g.Sum(x => x.Item.Quantity),
            })
            .ToListAsync(cancellationToken);

        var variantIds = required.Select(x => x.ProductVariantId).ToList();
        var onHand = await _db.BranchInventories.AsNoTracking()
            .Where(i => i.TenantId == tenantId && i.BranchId == order.BranchId && variantIds.Contains(i.ProductVariantId))
            .ToDictionaryAsync(i => i.ProductVariantId, i => i.QuantityOnHand, cancellationToken);

        var lines = required
            .OrderBy(x => x.ProductName, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.VariantName, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.ProductVariantId)
            .Select(x =>
            {
                var have = onHand.GetValueOrDefault(x.ProductVariantId, 0m);
                return new RestoStockCheckLineDto(
                    x.ProductVariantId, x.ProductName, x.IsDefault ? null : x.VariantName, x.Required, have, Math.Max(0m, x.Required - have));
            })
            .ToList();

        return new RestoStockCheckDto(orderId, purpose, Applicable: true, NotApplicableReason: null, lines.Any(l => l.Shortfall > 0m), lines);
    }
}
