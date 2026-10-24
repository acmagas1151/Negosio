using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

/// <summary>
/// Tenant-explicit queries for the kitchen display. <see cref="ActiveTicketsPageAsync"/> backs the polling feed;
/// <see cref="GetTicketRowAsync"/> is deliberately filter-free (no <c>KitchenStatus</c>/round/order-status
/// restriction) so a successful transition's response never depends on whether the item still matches the active
/// feed — marking an item <c>Served</c> removes it from the feed by design (M5 decision D3), but the response to
/// the very call that did that must still describe the ticket correctly.
/// </summary>
internal static class RestoKdsQueries
{
    internal sealed record TicketRow(
        Guid ItemId, Guid OrderId, Guid RoundId, int RoundNumber, Guid BranchId, Guid StationId, string StationName,
        string ProductName, string? VariantName, decimal Quantity, string? KitchenNote, RestoKitchenStatus KitchenStatus,
        DateTime ReleasedAtUtc, Guid? TableId, string? TableName, string? DisplayLabel, IReadOnlyList<RestoModifierDto> Modifiers);

    /// <summary>One eligible kitchen item with the scalar columns the feed projects.</summary>
    internal sealed class EligibleRow
    {
        public Guid Id { get; init; }
        public Guid OrderId { get; init; }
        public Guid RoundId { get; init; }
        public int RoundNumber { get; init; }
        public Guid BranchId { get; init; }
        public Guid StationId { get; init; }
        public string StationName { get; init; } = string.Empty;
        public string ProductName { get; init; } = string.Empty;
        public string? VariantName { get; init; }
        public decimal Quantity { get; init; }
        public string? KitchenNote { get; init; }
        public RestoKitchenStatus KitchenStatus { get; init; }
        public DateTime ReleasedAtUtc { get; init; }
        public DateTime CreatedAtUtc { get; init; }
        public Guid? TableId { get; init; }
        public string? DisplayLabel { get; init; }
    }

    /// <summary>
    /// THE single definition of "a ticket the kitchen may still act on": a released, non-voided item that is not yet
    /// Served, on an Open order or on a Settled order whose Sale is still Completed. The polling feed and the station
    /// impact read both start from this query so they cannot drift apart.
    /// </summary>
    internal static IQueryable<EligibleRow> EligibleItems(ITenantDbContext db, Guid tenantId) =>
        from i in db.RestoOrderItems.AsNoTracking()
        join r in db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
        join o in db.RestoOrders.AsNoTracking() on r.RestoOrderId equals o.Id
        where i.TenantId == tenantId
            && i.VoidedAtUtc == null
            && r.Status == RestoOrderRoundStatus.Released
            && (i.KitchenStatus == RestoKitchenStatus.Pending
                || i.KitchenStatus == RestoKitchenStatus.Acknowledged
                || i.KitchenStatus == RestoKitchenStatus.Ready)
            // Open: no Sale exists yet. Settled: a voided Sale must be excluded explicitly — VoidSaleService
            // never touches RestoOrder (R9), so the order stays Settled and would otherwise still pass this
            // filter for a transaction that no longer exists.
            && (o.Status == RestoOrderStatus.Open
                || (o.Status == RestoOrderStatus.Settled
                    && (o.SaleId == null || db.Sales.Any(s => s.Id == o.SaleId && s.Status == SaleStatus.Completed))))
        select new EligibleRow
        {
            Id = i.Id,
            OrderId = o.Id,
            RoundId = r.Id,
            RoundNumber = r.RoundNumber,
            BranchId = o.BranchId,
            StationId = i.StationId,
            StationName = i.StationNameSnapshot,
            ProductName = i.ProductNameSnapshot,
            VariantName = i.VariantNameSnapshot,
            Quantity = i.Quantity,
            KitchenNote = i.KitchenNote,
            KitchenStatus = i.KitchenStatus!.Value,
            ReleasedAtUtc = r.ReleasedAtUtc!.Value,
            CreatedAtUtc = i.CreatedAtUtc,
            TableId = o.TableId,
            DisplayLabel = o.DisplayLabel,
        };

    public static async Task<KeysetPage<TicketRow, Guid>> ActiveTicketsPageAsync(
        ITenantDbContext db,
        Guid tenantId,
        Guid? branchScope,
        Guid? stationId,
        Guid? afterItemId,
        int limit,
        CancellationToken cancellationToken)
    {
        var query = EligibleItems(db, tenantId);

        if (branchScope is { } scope)
        {
            query = query.Where(x => x.BranchId == scope);
        }

        if (stationId is { } station)
        {
            query = query.Where(x => x.StationId == station);
        }

        if (afterItemId is { } after)
        {
            var anchor = await db.RestoOrderItems.AsNoTracking()
                .Where(i => i.TenantId == tenantId && i.Id == after)
                .Select(i => (DateTime?)i.CreatedAtUtc)
                .SingleOrDefaultAsync(cancellationToken);
            if (anchor is null)
            {
                return new KeysetPage<TicketRow, Guid>([], HasMore: false, LastKey: null);
            }

            var createdAfter = anchor.Value;
            query = query.Where(x => x.CreatedAtUtc > createdAfter || (x.CreatedAtUtc == createdAfter && x.Id > after));
        }

        var fetched = await query
            .OrderBy(x => x.CreatedAtUtc).ThenBy(x => x.Id)
            .Take(limit + 1)
            .ToListAsync(cancellationToken);

        var hasMore = fetched.Count > limit;
        var page = fetched.Take(limit).ToList();
        var itemIds = page.Select(x => x.Id).ToList();
        var tableNames = await TableNamesAsync(db, tenantId, page.Select(x => x.TableId), cancellationToken);
        var modifiers = await ModifiersByItemAsync(db, tenantId, itemIds, cancellationToken);

        var rows = page.Select(x => new TicketRow(
            x.Id, x.OrderId, x.RoundId, x.RoundNumber, x.BranchId, x.StationId, x.StationName, x.ProductName, x.VariantName,
            x.Quantity, x.KitchenNote, x.KitchenStatus, x.ReleasedAtUtc,
            x.TableId, x.TableId is { } t ? tableNames.GetValueOrDefault(t) : null, x.DisplayLabel,
            modifiers.GetValueOrDefault(x.Id, []))).ToList();

        return new KeysetPage<TicketRow, Guid>(rows, hasMore, rows.Count == 0 ? null : rows[^1].ItemId);
    }

    /// <summary>
    /// Deliberately not filtered by KitchenStatus/round/order-status: used only after a transition has already
    /// committed, to build its response from whatever the item's current state actually is.
    /// </summary>
    public static async Task<TicketRow?> GetTicketRowAsync(
        ITenantDbContext db, Guid tenantId, Guid itemId, CancellationToken cancellationToken)
    {
        var row = await (
            from i in db.RestoOrderItems.AsNoTracking()
            join r in db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
            join o in db.RestoOrders.AsNoTracking() on r.RestoOrderId equals o.Id
            where i.TenantId == tenantId && i.Id == itemId
            select new
            {
                i.Id,
                OrderId = o.Id,
                RoundId = r.Id,
                r.RoundNumber,
                o.BranchId,
                i.StationId,
                StationName = i.StationNameSnapshot,
                ProductName = i.ProductNameSnapshot,
                VariantName = i.VariantNameSnapshot,
                i.Quantity,
                i.KitchenNote,
                i.KitchenStatus,
                r.ReleasedAtUtc,
                o.TableId,
                o.DisplayLabel,
            }
        ).SingleOrDefaultAsync(cancellationToken);

        if (row is null || row.KitchenStatus is null || row.ReleasedAtUtc is null)
        {
            return null;
        }

        var tableName = row.TableId is { } t ? (await TableNamesAsync(db, tenantId, [row.TableId], cancellationToken)).GetValueOrDefault(t) : null;
        var modifiers = await ModifiersByItemAsync(db, tenantId, [itemId], cancellationToken);

        return new TicketRow(
            row.Id, row.OrderId, row.RoundId, row.RoundNumber, row.BranchId, row.StationId, row.StationName, row.ProductName,
            row.VariantName, row.Quantity, row.KitchenNote, row.KitchenStatus.Value, row.ReleasedAtUtc.Value,
            row.TableId, tableName, row.DisplayLabel, modifiers.GetValueOrDefault(itemId, []));
    }

    public static async Task<Dictionary<Guid, List<RestoModifierDto>>> ModifiersByItemAsync(
        ITenantDbContext db, Guid tenantId, IReadOnlyList<Guid> itemIds, CancellationToken cancellationToken)
    {
        var rows = await db.RestoOrderItemModifiers.AsNoTracking()
            .Where(m => m.TenantId == tenantId && itemIds.Contains(m.RestoOrderItemId))
            .OrderBy(m => m.CreatedAtUtc)
            .Select(m => new { m.RestoOrderItemId, m.ModifierGroupNameSnapshot, m.ModifierOptionNameSnapshot, m.PriceDeltaSnapshot })
            .ToListAsync(cancellationToken);

        return rows
            .GroupBy(m => m.RestoOrderItemId)
            .ToDictionary(
                g => g.Key,
                g => g.Select(m => new RestoModifierDto(m.ModifierGroupNameSnapshot, m.ModifierOptionNameSnapshot, m.PriceDeltaSnapshot)).ToList());
    }

    private static async Task<Dictionary<Guid, string>> TableNamesAsync(
        ITenantDbContext db, Guid tenantId, IEnumerable<Guid?> tableIds, CancellationToken cancellationToken)
    {
        var ids = tableIds.Where(id => id is not null).Select(id => id!.Value).Distinct().ToList();
        if (ids.Count == 0)
        {
            return new Dictionary<Guid, string>();
        }

        return await db.RestoTables.AsNoTracking()
            .Where(t => t.TenantId == tenantId && ids.Contains(t.Id))
            .ToDictionaryAsync(t => t.Id, t => t.Name, cancellationToken);
    }
}
