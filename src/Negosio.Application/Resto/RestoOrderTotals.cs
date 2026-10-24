using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Pos;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

/// <summary>
/// One calculation of "what has been sent" for the table board and the order list. Counts and totals cover NON-VOIDED
/// items; "sent" means items in Released rounds. The total uses <see cref="SaleTotals"/> with the order's own tax
/// snapshot — the calculator settlement and the order summary use — so these screens can never disagree with them.
/// </summary>
internal static class RestoOrderTotals
{
    internal sealed record Summary(int SentItemCount, int DraftItemCount, int ReleasedRoundCount, decimal SentTotal);

    public static async Task<Dictionary<Guid, Summary>> LoadAsync(
        ITenantDbContext db,
        Guid tenantId,
        IReadOnlyCollection<(Guid OrderId, bool PricesIncludeTax)> orders,
        CancellationToken cancellationToken)
    {
        var ids = orders.Select(o => o.OrderId).ToList();
        if (ids.Count == 0)
        {
            return new Dictionary<Guid, Summary>();
        }

        var items = await (
            from i in db.RestoOrderItems.AsNoTracking()
            join r in db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
            where i.TenantId == tenantId && ids.Contains(r.RestoOrderId) && i.VoidedAtUtc == null && r.Status != RestoOrderRoundStatus.Voided
            select new { r.RestoOrderId, RoundStatus = r.Status, i.GrossAmount, i.DiscountAmount, i.TaxAmount, i.NetAmount }
        ).ToListAsync(cancellationToken);

        var releasedRounds = await db.RestoOrderRounds.AsNoTracking()
            .Where(r => r.TenantId == tenantId && ids.Contains(r.RestoOrderId) && r.Status == RestoOrderRoundStatus.Released)
            .GroupBy(r => r.RestoOrderId)
            .Select(g => new { OrderId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.OrderId, x => x.Count, cancellationToken);

        var result = new Dictionary<Guid, Summary>(ids.Count);
        foreach (var (orderId, pricesIncludeTax) in orders)
        {
            var mine = items.Where(i => i.RestoOrderId == orderId).ToList();
            var sent = mine.Where(i => i.RoundStatus == RestoOrderRoundStatus.Released).ToList();
            var total = SaleTotals.Compute(
                sent.Select(i => new SaleLineCalculator.Line(i.GrossAmount, i.DiscountAmount, i.TaxAmount, i.NetAmount)),
                pricesIncludeTax, deliveryCharge: 0m).GrandTotal;
            result[orderId] = new Summary(
                sent.Count,
                mine.Count(i => i.RoundStatus == RestoOrderRoundStatus.Draft),
                releasedRounds.GetValueOrDefault(orderId),
                total);
        }

        return result;
    }

    public static async Task<Dictionary<Guid, string>> UserNamesAsync(
        ITenantDbContext db, Guid tenantId, IEnumerable<Guid> userIds, CancellationToken cancellationToken)
    {
        var ids = userIds.Distinct().ToList();
        if (ids.Count == 0)
        {
            return new Dictionary<Guid, string>();
        }

        return await db.Users.AsNoTracking()
            .Where(u => u.TenantId == tenantId && ids.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => u.FirstName + " " + u.LastName, cancellationToken);
    }
}
