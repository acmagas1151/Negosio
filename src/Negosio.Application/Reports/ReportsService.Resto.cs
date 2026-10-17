using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Reports;

/// <summary>
/// RestoPOS reports (M6). Purely additive: a Resto sale is an ordinary <c>Sale</c> row, so every report in
/// <c>ReportsService</c> already includes it, and nothing here changes those formulas. Definitions follow the
/// Overview exactly (gross = Σ Subtotal, discounts = Σ DiscountTotal, net = Σ GrandTotal, sales dated by
/// <c>CreatedAtUtc</c>, voids dated by <c>VoidedAtUtc</c>, voided sales never in sale-side figures); the extra
/// dimension is the service type, taken from the persisted RestoOrder→Sale link.
///
/// The schema does not enforce one order per sale, so attribution never trusts it: a Resto sale with no order
/// or with several is reported as <see cref="RestoSalesAttribution.Unattributed"/> and counted in
/// <see cref="RestoSalesIntegrityDto"/>, and the report totals are computed straight from the Sale rows so a
/// broken link can never remove revenue. Unpaid closures and waste never touch Sales or Payments.
/// </summary>
public sealed partial class ReportsService
{
    private const string RestoWasteScope = "InventoryTrackedProductsOnly";
    private const string WasteRefItem = "RestoOrderItem";
    private const string WasteRefOrder = "RestoOrder";

    // Bucket keys: 1/2 mirror RestoServiceType; negatives are the two unattributed cases.
    private const int BucketMissing = -1;
    private const int BucketDuplicate = -2;

    public async Task<RestoSalesReportDto> GetRestoSalesAsync(RestoReportFilter filter, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);

        var salesBase = await BaseSalesAsync(
            new ReportFilter(filter.Period, filter.FromDate, filter.ToDate, filter.BranchId, null, null), cancellationToken);
        var resto = salesBase.Where(s => s.Origin == SaleOrigin.Resto);
        var qualifying = Qualifying(resto, range.FromUtc, range.ToUtc);
        var voided = resto.Where(s => s.Status == SaleStatus.Voided
            && s.VoidedAtUtc != null && s.VoidedAtUtc >= range.FromUtc && s.VoidedAtUtc < range.ToUtc);

        // Totals come straight from the Sale rows — independent of any order link.
        var totals = await ComputeRestoKpisAsync(qualifying, voided, cancellationToken);

        // Per-sale attribution: exactly one linked order → its service type; none or several → unattributed.
        var qualifyingBuckets = ClassifyRestoSales(tenantId, qualifying);
        var voidedBuckets = ClassifyRestoSales(tenantId, voided);

        var salesByBucket = await qualifyingBuckets
            .GroupBy(x => x.Bucket)
            .Select(g => new
            {
                Bucket = g.Key,
                Gross = g.Sum(x => x.Subtotal),
                Discounts = g.Sum(x => x.DiscountTotal),
                Tax = g.Sum(x => x.TaxTotal),
                Net = g.Sum(x => x.GrandTotal),
                Count = g.Count(),
            })
            .ToListAsync(cancellationToken);

        var itemsByBucket = await (from i in _db.SaleItems.AsNoTracking()
                                   join q in qualifyingBuckets on i.SaleId equals q.Id
                                   group i by q.Bucket into g
                                   select new { Bucket = g.Key, Qty = g.Sum(x => x.Quantity) })
            .ToListAsync(cancellationToken);

        var voidedByBucket = await voidedBuckets
            .GroupBy(x => x.Bucket)
            .Select(g => new { Bucket = g.Key, Count = g.Count(), Value = g.Sum(x => x.GrandTotal) })
            .ToListAsync(cancellationToken);

        static RestoSalesAttribution Attribution(int bucket) => bucket switch
        {
            (int)RestoServiceType.PayAsYouOrder => RestoSalesAttribution.PayAsYouOrder,
            (int)RestoServiceType.BillOut => RestoSalesAttribution.BillOut,
            _ => RestoSalesAttribution.Unattributed,
        };

        var rows = new[] { RestoSalesAttribution.PayAsYouOrder, RestoSalesAttribution.BillOut, RestoSalesAttribution.Unattributed }
            .Select(type =>
            {
                var sales = salesByBucket.Where(r => Attribution(r.Bucket) == type).ToList();
                var net = sales.Sum(r => r.Net);
                var count = sales.Sum(r => r.Count);
                var voids = voidedByBucket.Where(r => Attribution(r.Bucket) == type).ToList();
                return new RestoServiceTypeSalesDto(type, new RestoSalesKpiDto(
                    sales.Sum(r => r.Gross), sales.Sum(r => r.Discounts), sales.Sum(r => r.Tax), net, count,
                    count == 0 ? 0m : Money.Round(net / count),
                    itemsByBucket.Where(r => Attribution(r.Bucket) == type).Sum(r => r.Qty),
                    voids.Sum(r => r.Count), voids.Sum(r => r.Value)));
            })
            .ToList();

        var paymentMethods = await ComputePaymentMethodsAsync(resto, range.FromUtc, range.ToUtc, cancellationToken);

        var allBuckets = salesByBucket.Select(r => (r.Bucket, r.Count)).Concat(voidedByBucket.Select(r => (r.Bucket, r.Count))).ToList();
        var integrity = new RestoSalesIntegrityDto(
            allBuckets.Where(r => r.Bucket == BucketMissing).Sum(r => r.Count),
            allBuckets.Where(r => r.Bucket == BucketDuplicate).Sum(r => r.Count));

        return new RestoSalesReportDto(range.FromUtc, range.ToUtc, totals, rows, paymentMethods, integrity);
    }

    private async Task<RestoSalesKpiDto> ComputeRestoKpisAsync(
        IQueryable<Domain.Entities.Sale> qualifying, IQueryable<Domain.Entities.Sale> voided, CancellationToken cancellationToken)
    {
        var gross = await qualifying.SumAsync(s => s.Subtotal, cancellationToken);
        var discounts = await qualifying.SumAsync(s => s.DiscountTotal, cancellationToken);
        var tax = await qualifying.SumAsync(s => s.TaxTotal, cancellationToken);
        var net = await qualifying.SumAsync(s => s.GrandTotal, cancellationToken);
        var count = await qualifying.CountAsync(cancellationToken);
        var items = await (from i in _db.SaleItems.AsNoTracking()
                           join s in qualifying on i.SaleId equals s.Id
                           select i.Quantity).SumAsync(cancellationToken);
        var voidedCount = await voided.CountAsync(cancellationToken);
        var voidedValue = await voided.SumAsync(s => s.GrandTotal, cancellationToken);

        return new RestoSalesKpiDto(gross, discounts, tax, net, count, count == 0 ? 0m : Money.Round(net / count), items, voidedCount, voidedValue);
    }

    private IQueryable<RestoSaleBucket> ClassifyRestoSales(Guid tenantId, IQueryable<Domain.Entities.Sale> sales) =>
        sales.Select(s => new
        {
            s.Id,
            s.Subtotal,
            s.DiscountTotal,
            s.TaxTotal,
            s.GrandTotal,
            Links = _db.RestoOrders.Count(o => o.TenantId == tenantId && o.SaleId == s.Id),
            ServiceType = _db.RestoOrders
                .Where(o => o.TenantId == tenantId && o.SaleId == s.Id)
                .Select(o => (int?)o.ServiceType)
                .FirstOrDefault(),
        })
        .Select(x => new RestoSaleBucket
        {
            Id = x.Id,
            Subtotal = x.Subtotal,
            DiscountTotal = x.DiscountTotal,
            TaxTotal = x.TaxTotal,
            GrandTotal = x.GrandTotal,
            Bucket = x.Links == 1 ? (x.ServiceType ?? BucketMissing) : (x.Links == 0 ? BucketMissing : BucketDuplicate),
        });

    private sealed class RestoSaleBucket
    {
        public Guid Id { get; init; }
        public decimal Subtotal { get; init; }
        public decimal DiscountTotal { get; init; }
        public decimal TaxTotal { get; init; }
        public decimal GrandTotal { get; init; }
        public int Bucket { get; init; }
    }

    // ---- Unpaid closures ----

    public async Task<RestoUnpaidClosureReportDto> GetRestoUnpaidClosuresAsync(
        RestoPagedReportQuery query, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var range = _periodResolver.Resolve(query.Period, query.FromDate, query.ToDate);
        var branchId = await _branchAccess.ResolveListFilterAsync(query.BranchId, cancellationToken);

        var closed = _db.RestoOrders.AsNoTracking().Where(o => o.TenantId == tenantId
            && o.Status == RestoOrderStatus.UnpaidClosed
            && o.UnpaidClosedAtUtc != null && o.UnpaidClosedAtUtc >= range.FromUtc && o.UnpaidClosedAtUtc < range.ToUtc);
        if (branchId is { } scopedBranch)
        {
            closed = closed.Where(o => o.BranchId == scopedBranch);
        }

        // What the guest owed: non-voided items of released rounds, at their frozen amounts.
        var billItems = from i in _db.RestoOrderItems.AsNoTracking()
                        join r in _db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
                        join o in closed on r.RestoOrderId equals o.Id
                        where r.Status == RestoOrderRoundStatus.Released && i.VoidedAtUtc == null
                        select new { OrderId = o.Id, i.NetAmount, i.KitchenStatus };

        var closureCount = await closed.CountAsync(cancellationToken);
        var totalValue = await billItems.SumAsync(x => x.NetAmount, cancellationToken);

        // Id is unique, so the order is total: pages cannot shuffle or repeat rows.
        var projected =
            from o in closed
            join b in _db.Branches.AsNoTracking() on o.BranchId equals b.Id
            join t in _db.RestoTables.AsNoTracking() on o.TableId equals t.Id into tj
            from t in tj.DefaultIfEmpty()
            join cu in _db.Users.AsNoTracking() on o.UnpaidClosedByUserId equals cu.Id into cj
            from cu in cj.DefaultIfEmpty()
            join au in _db.Users.AsNoTracking() on o.UnpaidClosureApprovedByUserId equals au.Id into aj
            from au in aj.DefaultIfEmpty()
            orderby o.UnpaidClosedAtUtc descending, o.Id
            select new UnpaidClosureBase(
                o.Id, o.BranchId, b.Name, t == null ? null : t.Name, o.DisplayLabel, o.UnpaidClosedAtUtc!.Value,
                cu == null ? "(unknown)" : cu.FirstName + " " + cu.LastName,
                au == null ? null : au.FirstName + " " + au.LastName,
                o.UnpaidClosureReason);

        var page = await PagedResult<UnpaidClosureBase>.CreateAsync(projected, query.Page, query.PageSize, cancellationToken);

        var pageIds = page.Items.Select(r => r.OrderId).ToList();
        var itemAggregates = await billItems
            .Where(x => pageIds.Contains(x.OrderId))
            .GroupBy(x => x.OrderId)
            .Select(g => new
            {
                OrderId = g.Key,
                Released = g.Count(),
                Consumed = g.Count(x => x.KitchenStatus == RestoKitchenStatus.Acknowledged
                    || x.KitchenStatus == RestoKitchenStatus.Ready || x.KitchenStatus == RestoKitchenStatus.Served),
                Value = g.Sum(x => x.NetAmount),
            })
            .ToListAsync(cancellationToken);
        var byOrder = itemAggregates.ToDictionary(a => a.OrderId);

        var items = page.Items.Select(r =>
        {
            byOrder.TryGetValue(r.OrderId, out var a);
            return new RestoUnpaidClosureRowDto(
                r.OrderId, r.BranchId, r.BranchName, r.TableName, r.DisplayLabel, r.ClosedAtUtc, r.ClosedByName,
                r.ApprovedByName, r.Reason, a?.Released ?? 0, a?.Consumed ?? 0, a?.Value ?? 0m);
        }).ToList();

        return new RestoUnpaidClosureReportDto(
            range.FromUtc, range.ToUtc, new RestoUnpaidClosureTotalsDto(closureCount, totalValue),
            new PagedResult<RestoUnpaidClosureRowDto>(items, page.Page, page.PageSize, page.TotalCount, page.TotalPages));
    }

    private sealed record UnpaidClosureBase(
        Guid OrderId, Guid BranchId, string BranchName, string? TableName, string? DisplayLabel, DateTime ClosedAtUtc,
        string ClosedByName, string? ApprovedByName, string? Reason);

    // ---- Waste ----

    public async Task<RestoWasteReportDto> GetRestoWasteAsync(
        RestoPagedReportQuery query, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var range = _periodResolver.Resolve(query.Period, query.FromDate, query.ToDate);
        var branchId = await _branchAccess.ResolveListFilterAsync(query.BranchId, cancellationToken);

        // Waste is a stock movement, so only inventory-tracked products appear here. Item-void and
        // unpaid-closure waste are told apart by what the movement references; one movement is in exactly one.
        var movements = _db.StockMovements.AsNoTracking().Where(m => m.TenantId == tenantId
            && m.Type == StockMovementType.Waste
            && (m.ReferenceType == WasteRefItem || m.ReferenceType == WasteRefOrder)
            && m.CreatedAtUtc >= range.FromUtc && m.CreatedAtUtc < range.ToUtc);
        if (branchId is { } scopedBranch)
        {
            movements = movements.Where(m => m.BranchId == scopedBranch);
        }

        var itemVoidMovements = await movements.CountAsync(m => m.ReferenceType == WasteRefItem, cancellationToken);
        var closureMovements = await movements.CountAsync(m => m.ReferenceType == WasteRefOrder, cancellationToken);

        // One row per (branch, variant) — never summed across variants, there is no unit of measure.
        // Total order: quantity, then variant id, then branch id (the group key), so paging is deterministic.
        var grouped = movements
            .GroupBy(m => new { m.BranchId, m.ProductVariantId })
            .Select(g => new
            {
                g.Key.BranchId,
                g.Key.ProductVariantId,
                ItemVoid = g.Sum(m => m.ReferenceType == WasteRefItem ? -m.Quantity : 0m),
                Closure = g.Sum(m => m.ReferenceType == WasteRefOrder ? -m.Quantity : 0m),
            })
            .Select(x => new WasteGroup { BranchId = x.BranchId, ProductVariantId = x.ProductVariantId, ItemVoid = x.ItemVoid, Closure = x.Closure })
            .OrderByDescending(x => x.ItemVoid + x.Closure)
            .ThenBy(x => x.ProductVariantId)
            .ThenBy(x => x.BranchId);

        var page = await PagedResult<WasteGroup>.CreateAsync(grouped, query.Page, query.PageSize, cancellationToken);

        var variantIds = page.Items.Select(r => r.ProductVariantId).Distinct().ToList();
        var variants = await _db.ProductVariants.AsNoTracking()
            .Where(v => variantIds.Contains(v.Id))
            .Select(v => new { v.Id, v.Name, v.IsDefault, v.ProductId })
            .ToDictionaryAsync(v => v.Id, cancellationToken);
        var productIds = variants.Values.Select(v => v.ProductId).Distinct().ToList();
        var productNames = await _db.Products.AsNoTracking()
            .Where(p => productIds.Contains(p.Id))
            .ToDictionaryAsync(p => p.Id, p => p.Name, cancellationToken);
        var branchIds = page.Items.Select(r => r.BranchId).Distinct().ToList();
        var branchNames = await _db.Branches.AsNoTracking()
            .Where(b => b.TenantId == tenantId && branchIds.Contains(b.Id))
            .ToDictionaryAsync(b => b.Id, b => b.Name, cancellationToken);

        var items = page.Items.Select(r =>
        {
            variants.TryGetValue(r.ProductVariantId, out var variant);
            var productName = variant is not null ? productNames.GetValueOrDefault(variant.ProductId) : null;
            return new RestoWasteRowDto(
                r.BranchId, branchNames.GetValueOrDefault(r.BranchId, "(unknown branch)"), r.ProductVariantId,
                productName ?? variant?.Name ?? "(deleted product)",
                variant is { IsDefault: false } ? variant.Name : null,
                r.ItemVoid, r.Closure, r.ItemVoid + r.Closure);
        }).ToList();

        return new RestoWasteReportDto(
            range.FromUtc, range.ToUtc, RestoWasteScope,
            new RestoWasteTotalsDto(itemVoidMovements + closureMovements, itemVoidMovements, closureMovements),
            new PagedResult<RestoWasteRowDto>(items, page.Page, page.PageSize, page.TotalCount, page.TotalPages));
    }

    private sealed class WasteGroup
    {
        public Guid BranchId { get; init; }
        public Guid ProductVariantId { get; init; }
        public decimal ItemVoid { get; init; }
        public decimal Closure { get; init; }
    }
}
