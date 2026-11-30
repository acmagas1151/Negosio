using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Application.Delivery;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Reports;

/// <summary>
/// Every report query here is SQL aggregation (SUM/COUNT/GROUP BY) over the real, persisted Sale /
/// SaleItem / Payment / SaleReturn tables — never a raw row list materialized into memory. Formulas:
///
///  - Gross sales    = Σ Sale.Subtotal            (before discount, before tax)
///  - Discounts      = Σ Sale.DiscountTotal
///  - Tax            = Σ Sale.TaxTotal
///  - Net sales      = Σ Sale.GrandTotal           (after discount/tax, before returns; as of the
///                      DeliveryCharge feature this also includes any delivery fee — GrandTotal is
///                      saleTotal + DeliveryCharge — this was not a deliberate revenue-classification
///                      decision and may need revisiting)
///  - Returns        = Σ SaleReturn.TotalRefund, attributed to the RETURN's own date, not the
///                      original sale's date
///  - Net collected  = Net sales − Returns
///
/// All five sale-side totals only ever include Status != Voided — a voided sale's original amounts
/// stay on the row for audit but must never inflate a normal total. Voided sales get their own
/// count/value, attributed to VoidedAtUtc. A fully-refunded sale stays in Gross/Net at its original
/// value and is offset by its Return, by design — it never silently disappears from history.
/// </summary>
public sealed partial class ReportsService : IReportsService
{
    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IBranchAccessResolver _branchAccess;
    private readonly IReportPeriodResolver _periodResolver;

    public ReportsService(
        ITenantDbContext db, ICurrentUser currentUser, IBranchAccessResolver branchAccess, IReportPeriodResolver periodResolver)
    {
        _db = db;
        _currentUser = currentUser;
        _branchAccess = branchAccess;
        _periodResolver = periodResolver;
    }

    public async Task<ReportsOverviewDto> GetOverviewAsync(ReportFilter filter, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);

        var salesBase = await BaseSalesAsync(filter, cancellationToken);
        var returnsBase = await BaseReturnsAsync(filter, cancellationToken);

        var current = await ComputeKpisAsync(salesBase, returnsBase, range.FromUtc, range.ToUtc, cancellationToken);
        var previous = await ComputeKpisAsync(salesBase, returnsBase, range.PreviousFromUtc, range.PreviousToUtc, cancellationToken);

        var comparison = new ReportKpiComparisonDto(
            PercentChange(previous.GrossSales, current.GrossSales),
            PercentChange(previous.NetSales, current.NetSales),
            PercentChange(previous.CompletedTransactions, current.CompletedTransactions),
            PercentChange(previous.AverageTransactionValue, current.AverageTransactionValue),
            PercentChange(previous.Returns, current.Returns));

        var trend = await ComputeTrendAsync(salesBase, range, cancellationToken);
        var paymentMethods = await ComputePaymentMethodsAsync(salesBase, range.FromUtc, range.ToUtc, cancellationToken);

        return new ReportsOverviewDto(range.FromUtc, range.ToUtc, current, comparison, range.Hourly, trend, paymentMethods);
    }

    public async Task<IReadOnlyList<TopProductDto>> GetTopProductsAsync(
        ReportFilter filter, int top, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);
        var qualifying = Qualifying(await BaseSalesAsync(filter, cancellationToken), range.FromUtc, range.ToUtc);
        var boundedTop = Math.Clamp(top, 1, 50);

        var agg = await (from i in _db.SaleItems.AsNoTracking()
                          join s in qualifying on i.SaleId equals s.Id
                          group i by i.ProductVariantId into g
                          select new { ProductVariantId = g.Key, Qty = g.Sum(x => x.Quantity), Amount = g.Sum(x => x.NetAmount) })
            .OrderByDescending(x => x.Amount)
            .Take(boundedTop)
            .ToListAsync(cancellationToken);

        if (agg.Count == 0)
        {
            return Array.Empty<TopProductDto>();
        }

        // Live join for display — the current catalog name/SKU/category, not a point-in-time
        // snapshot (SaleItem's own snapshot has no CategoryId to group by in the first place).
        var variantIds = agg.Select(a => a.ProductVariantId).ToList();
        var variants = await _db.ProductVariants.AsNoTracking()
            .Where(v => variantIds.Contains(v.Id))
            .Select(v => new { v.Id, v.Name, v.Sku, v.IsDefault, v.ProductId })
            .ToListAsync(cancellationToken);

        var productIds = variants.Select(v => v.ProductId).Distinct().ToList();
        var products = await _db.Products.AsNoTracking()
            .Where(p => productIds.Contains(p.Id))
            .Select(p => new { p.Id, p.Name, p.CategoryId })
            .ToDictionaryAsync(p => p.Id, cancellationToken);

        var categoryIds = products.Values.Select(p => p.CategoryId).Distinct().ToList();
        var categoryNames = await _db.Categories.AsNoTracking()
            .Where(c => categoryIds.Contains(c.Id))
            .ToDictionaryAsync(c => c.Id, c => c.Name, cancellationToken);

        var variantById = variants.ToDictionary(v => v.Id);

        return agg.Select(a =>
        {
            variantById.TryGetValue(a.ProductVariantId, out var variant);
            var product = variant is not null ? products.GetValueOrDefault(variant.ProductId) : null;
            var categoryName = product is not null ? categoryNames.GetValueOrDefault(product.CategoryId) : null;

            return new TopProductDto(
                a.ProductVariantId,
                product?.Name ?? variant?.Name ?? "(deleted product)",
                variant is { IsDefault: false } ? variant.Name : null,
                variant?.Sku,
                categoryName,
                a.Qty,
                a.Amount);
        }).ToList();
    }

    public async Task<IReadOnlyList<CategoryPerformanceDto>> GetCategoryPerformanceAsync(
        ReportFilter filter, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);
        var qualifying = Qualifying(await BaseSalesAsync(filter, cancellationToken), range.FromUtc, range.ToUtc);

        var agg = await (from i in _db.SaleItems.AsNoTracking()
                          join s in qualifying on i.SaleId equals s.Id
                          join v in _db.ProductVariants.AsNoTracking() on i.ProductVariantId equals v.Id
                          join p in _db.Products.AsNoTracking() on v.ProductId equals p.Id
                          group i by p.CategoryId into g
                          select new { CategoryId = (Guid?)g.Key, Qty = g.Sum(x => x.Quantity), Amount = g.Sum(x => x.NetAmount) })
            .ToListAsync(cancellationToken);

        var totalAmount = agg.Sum(a => a.Amount);
        var categoryIds = agg.Where(a => a.CategoryId is not null).Select(a => a.CategoryId!.Value).Distinct().ToList();
        var categoryNames = await _db.Categories.AsNoTracking()
            .Where(c => categoryIds.Contains(c.Id))
            .ToDictionaryAsync(c => c.Id, c => c.Name, cancellationToken);

        return agg
            .OrderByDescending(a => a.Amount)
            .Select(a => new CategoryPerformanceDto(
                a.CategoryId,
                a.CategoryId is { } cid ? categoryNames.GetValueOrDefault(cid, "(unknown category)") : "(uncategorized)",
                a.Qty,
                a.Amount,
                totalAmount == 0m ? 0m : Math.Round(a.Amount / totalAmount * 100m, 1, MidpointRounding.AwayFromZero)))
            .ToList();
    }

    /// <summary>Same KPI computation as <see cref="GetOverviewAsync"/>, grouped by branch instead of
    /// aggregated tenant-wide. Voided sales and returns are never folded into a branch's Gross/Net —
    /// each gets its own count/value bucket, same rule <see cref="Qualifying"/>'s <c>Status != Voided</c>
    /// filter already enforces for the sale-side aggregates. <see cref="BaseSalesAsync"/>/
    /// <see cref="BaseReturnsAsync"/> already apply tenant + branch/register/cashier scoping (Manager
    /// forced to their own branch) — this method derives every bucket from those two already-scoped
    /// queryables rather than re-resolving scope itself.</summary>
    public async Task<BranchPerformanceResultDto> GetBranchPerformanceAsync(
        ReportFilter filter, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);

        var salesBase = await BaseSalesAsync(filter, cancellationToken);
        var returnsBase = await BaseReturnsAsync(filter, cancellationToken);

        var qualifying = Qualifying(salesBase, range.FromUtc, range.ToUtc);

        var salesRows = await qualifying
            .GroupBy(s => s.BranchId)
            .Select(g => new
            {
                BranchId = g.Key,
                GrossSales = g.Sum(s => s.Subtotal),
                NetSales = g.Sum(s => s.GrandTotal),
                Discounts = g.Sum(s => s.DiscountTotal),
                CompletedTransactions = g.Count(),
            })
            .ToListAsync(cancellationToken);

        // Voided bucket: derived from the SAME already-scoped salesBase, never a re-derived scope —
        // attributed to VoidedAtUtc, not CreatedAtUtc (a sale voided today but created yesterday
        // counts as today's void, mirroring ComputeKpisAsync's own voidedQuery).
        var voidedRows = await salesBase
            .Where(s => s.Status == SaleStatus.Voided && s.VoidedAtUtc != null
                && s.VoidedAtUtc >= range.FromUtc && s.VoidedAtUtc < range.ToUtc)
            .GroupBy(s => s.BranchId)
            .Select(g => new { BranchId = g.Key, Count = g.Count(), Value = g.Sum(s => s.GrandTotal) })
            .ToListAsync(cancellationToken);

        // SaleReturn carries its own BranchId (the branch the return was processed at) — no join to
        // Sales needed to group it, unlike a query that only had the original sale's branch to go on.
        var returnsRows = await returnsBase
            .Where(r => r.CreatedAtUtc >= range.FromUtc && r.CreatedAtUtc < range.ToUtc)
            .GroupBy(r => r.BranchId)
            .Select(g => new { BranchId = g.Key, Count = g.Count(), Value = g.Sum(r => r.TotalRefund) })
            .ToListAsync(cancellationToken);

        var branchIds = salesRows.Select(r => r.BranchId)
            .Union(voidedRows.Select(r => r.BranchId))
            .Union(returnsRows.Select(r => r.BranchId))
            .Distinct()
            .ToList();

        var branchNames = await _db.Branches.AsNoTracking()
            .Where(b => b.TenantId == tenantId && branchIds.Contains(b.Id))
            .ToDictionaryAsync(b => b.Id, b => b.Name, cancellationToken);

        var rows = branchIds.Select(id =>
        {
            var s = salesRows.FirstOrDefault(r => r.BranchId == id);
            var v = voidedRows.FirstOrDefault(r => r.BranchId == id);
            var r = returnsRows.FirstOrDefault(r => r.BranchId == id);
            var netSales = s?.NetSales ?? 0m;
            var count = s?.CompletedTransactions ?? 0;
            return new BranchPerformanceRowDto(
                id,
                branchNames.TryGetValue(id, out var name) ? name : "(unknown branch)",
                s?.GrossSales ?? 0m,
                netSales,
                count,
                count == 0 ? 0m : Money.Round(netSales / count),
                s?.Discounts ?? 0m,
                r?.Count ?? 0,
                r?.Value ?? 0m,
                v?.Count ?? 0,
                v?.Value ?? 0m);
        })
        .OrderByDescending(r => r.NetSales)
        .ToList();

        return new BranchPerformanceResultDto(range.FromUtc, range.ToUtc, rows);
    }

    /// <summary>Same KPI grouping as <see cref="GetBranchPerformanceAsync"/>, but by
    /// <see cref="Register"/> instead of branch, plus a per-register payment-method breakdown and cash
    /// movement totals. A register belongs to exactly one branch, so a registerId-grouped query still
    /// needs the same branch/register/cashier access check as every other report — <see cref="BaseSalesAsync"/>
    /// already applies it for the sales/payments side. <see cref="Registers"/> and
    /// <see cref="RegisterCashMovement"/> aren't reachable through <see cref="BaseSalesAsync"/>/
    /// <see cref="BaseReturnsAsync"/> at all, so they're scoped directly here via the same
    /// <see cref="IBranchAccessResolver.ResolveListFilterAsync"/> call (Manager forced to their own
    /// branch, same as everywhere else) plus the request's own register/cashier filters — otherwise an
    /// out-of-scope register's cash movements could leak a phantom row into the result via the
    /// registerId union below.</summary>
    public async Task<RegisterPerformanceResultDto> GetRegisterPerformanceAsync(
        ReportFilter filter, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);

        var salesBase = await BaseSalesAsync(filter, cancellationToken);
        var qualifying = Qualifying(salesBase, range.FromUtc, range.ToUtc);

        var salesByRegister = await (
            from s in qualifying
            join rs in _db.RegisterSessions.AsNoTracking() on s.RegisterSessionId equals rs.Id
            group s by rs.RegisterId into g
            select new
            {
                RegisterId = g.Key,
                GrossSales = g.Sum(s => s.Subtotal),
                NetSales = g.Sum(s => s.GrandTotal),
                CompletedTransactions = g.Count(),
            })
            .ToListAsync(cancellationToken);

        var paymentRows = await (
            from p in _db.Payments.AsNoTracking()
            join s in qualifying on p.SaleId equals s.Id
            join rs in _db.RegisterSessions.AsNoTracking() on s.RegisterSessionId equals rs.Id
            group p by new { rs.RegisterId, p.Method } into g
            select new { g.Key.RegisterId, g.Key.Method, Amount = g.Sum(x => x.Amount), Count = g.Count() })
            .ToListAsync(cancellationToken);

        // Cash movements sit outside Sales/Payments entirely, so they're scoped here directly rather
        // than inherited from BaseSalesAsync — same branch/register/cashier filters as the rest of this
        // report, applied to this table's own columns (BranchId lives on the movement itself;
        // register/cashier require the RegisterSession join, same as the sales side above).
        var resolvedBranchId = await _branchAccess.ResolveListFilterAsync(filter.BranchId, cancellationToken);
        var movementsBase = _db.RegisterCashMovements.AsNoTracking()
            .Where(m => m.TenantId == tenantId && m.CreatedAtUtc >= range.FromUtc && m.CreatedAtUtc < range.ToUtc);
        if (resolvedBranchId is { } scopedBranchId)
        {
            movementsBase = movementsBase.Where(m => m.BranchId == scopedBranchId);
        }
        if (filter.CashierId is { } scopedCashierId)
        {
            movementsBase = movementsBase.Where(m => m.CreatedByUserId == scopedCashierId);
        }

        var movementsJoined =
            from m in movementsBase
            join rs in _db.RegisterSessions.AsNoTracking() on m.RegisterSessionId equals rs.Id
            select new { rs.RegisterId, m.Type, m.Amount };
        if (filter.RegisterId is { } scopedRegisterId)
        {
            movementsJoined = movementsJoined.Where(x => x.RegisterId == scopedRegisterId);
        }

        var cashMovementsByRegister = await movementsJoined
            .GroupBy(x => new { x.RegisterId, x.Type })
            .Select(g => new { g.Key.RegisterId, g.Key.Type, Total = g.Sum(x => x.Amount) })
            .ToListAsync(cancellationToken);

        var registerIds = salesByRegister.Select(r => r.RegisterId)
            .Union(paymentRows.Select(r => r.RegisterId))
            .Union(cashMovementsByRegister.Select(r => r.RegisterId))
            .Distinct()
            .ToList();

        var registerInfo = await _db.Registers.AsNoTracking()
            .Where(r => r.TenantId == tenantId && registerIds.Contains(r.Id))
            .Select(r => new { r.Id, r.Name, r.BranchId })
            .ToDictionaryAsync(r => r.Id, cancellationToken);
        // Scoped to the branches these in-scope registers actually belong to — same convention as
        // GetBranchPerformanceAsync's own branchNames lookup (branchIds.Contains(b.Id)), rather than
        // loading every tenant branch's name unconditionally.
        var inScopeBranchIds = registerInfo.Values.Select(i => i.BranchId).Distinct().ToList();
        var branchNames = await _db.Branches.AsNoTracking()
            .Where(b => b.TenantId == tenantId && inScopeBranchIds.Contains(b.Id))
            .ToDictionaryAsync(b => b.Id, b => b.Name, cancellationToken);

        var rows = registerIds.Select(id =>
        {
            var s = salesByRegister.FirstOrDefault(r => r.RegisterId == id);
            var registerPayments = paymentRows.Where(p => p.RegisterId == id).ToList();
            // Percentage mirrors ComputePaymentMethodsAsync's own convention, just scoped to this
            // register's own total instead of the whole result set — "this method's share of THIS
            // register's payments", never a share of the tenant-wide total.
            var registerPaymentsTotal = registerPayments.Sum(p => p.Amount);
            var payments = registerPayments
                .OrderByDescending(p => p.Amount)
                .Select(p => new PaymentMethodBreakdownDto(
                    p.Method, p.Amount, p.Count,
                    registerPaymentsTotal == 0m ? 0m : Math.Round(p.Amount / registerPaymentsTotal * 100m, 1, MidpointRounding.AwayFromZero)))
                .ToList();
            var cashIn = cashMovementsByRegister.FirstOrDefault(m => m.RegisterId == id && m.Type == CashMovementType.CashIn)?.Total ?? 0m;
            var cashOut = cashMovementsByRegister.FirstOrDefault(m => m.RegisterId == id && m.Type == CashMovementType.CashOut)?.Total ?? 0m;
            var netSales = s?.NetSales ?? 0m;
            var count = s?.CompletedTransactions ?? 0;
            var info = registerInfo.TryGetValue(id, out var i) ? i : null;
            return new RegisterPerformanceRowDto(
                id,
                info?.Name ?? "(unknown register)",
                info?.BranchId ?? Guid.Empty,
                info != null && branchNames.TryGetValue(info.BranchId, out var bn) ? bn : "(unknown branch)",
                s?.GrossSales ?? 0m,
                netSales,
                count,
                count == 0 ? 0m : Money.Round(netSales / count),
                payments,
                cashIn,
                cashOut);
        })
        .OrderByDescending(r => r.NetSales)
        .ToList();

        return new RegisterPerformanceResultDto(range.FromUtc, range.ToUtc, rows);
    }

    /// <summary>Same KPI-bucket pattern as <see cref="GetBranchPerformanceAsync"/>/
    /// <see cref="GetRegisterPerformanceAsync"/>, grouped by whoever performed each action rather than
    /// by branch/register — and, unlike those two, potentially by THREE DIFFERENT actors for the very
    /// same sale. Sales-side figures (<see cref="CashierPerformanceRowDto.GrossSales"/> etc.) are keyed
    /// to <see cref="Sale.CreatedByUserId"/> — whoever completed the checkout — via
    /// <see cref="BaseSalesAsync"/>'s own scoping (which already applies the request's own
    /// <c>CashierId</c> filter, if any, to that same column). Void activity is deliberately re-grouped
    /// by <see cref="Sale.VoidedByUserId"/> instead — whoever performed the void, which can be a
    /// different person than whoever rang up the original sale (e.g. a Manager voiding a Cashier's
    /// sale) — so one voided sale can appear in one person's sales bucket (excluded from Net/Gross
    /// there, per <see cref="Qualifying"/>'s existing <c>Status != Voided</c> rule) and a DIFFERENT
    /// person's void bucket, in the same report. Return activity is similarly re-grouped by
    /// <see cref="SaleReturn.CreatedByUserId"/> — whoever processed the return, not the original
    /// cashier. No role filter anywhere: a Manager/Owner's own checkout, void, or return shows up here
    /// exactly like a Cashier's would — this report attributes by ACTION, never by role. A FOURTH and
    /// FIFTH bucket cover the distinct APPROVER identity (<see cref="Sale.ApprovedByUserId"/>/
    /// <see cref="SaleReturn.ApprovedByUserId"/>, null when the actor acted under their own direct
    /// authority) — never conflated with the actor's own void/return count, per spec.</summary>
    public async Task<CashierPerformanceResultDto> GetCashierPerformanceAsync(
        ReportFilter filter, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);

        var salesBase = await BaseSalesAsync(filter, cancellationToken);
        var returnsBase = await BaseReturnsAsync(filter, cancellationToken);

        var qualifying = Qualifying(salesBase, range.FromUtc, range.ToUtc);

        var salesByCashier = await qualifying
            .GroupBy(s => s.CreatedByUserId)
            .Select(g => new
            {
                CashierUserId = g.Key,
                GrossSales = g.Sum(s => s.Subtotal),
                NetSales = g.Sum(s => s.GrandTotal),
                Discounts = g.Sum(s => s.DiscountTotal),
                CompletedTransactions = g.Count(),
            })
            .ToListAsync(cancellationToken);

        // Void activity attributed to whoever performed the VOID, never the original checkout cashier —
        // grouped by VoidedByUserId, off the same already-scoped salesBase (branch/register/cashier
        // filters all still apply), not a re-derived query. VoidedByUserId is only ever null on a sale
        // that was never voided, which the Status == Voided filter here already excludes.
        var voidedByActor = await salesBase
            .Where(s => s.Status == SaleStatus.Voided && s.VoidedAtUtc != null
                && s.VoidedAtUtc >= range.FromUtc && s.VoidedAtUtc < range.ToUtc && s.VoidedByUserId != null)
            .GroupBy(s => s.VoidedByUserId!.Value)
            .Select(g => new { ActorUserId = g.Key, Count = g.Count(), Value = g.Sum(s => s.GrandTotal) })
            .ToListAsync(cancellationToken);

        // Return activity attributed to whoever PROCESSED the return — SaleReturn.CreatedByUserId —
        // never the original sale's cashier.
        var returnsByActor = await returnsBase
            .Where(r => r.CreatedAtUtc >= range.FromUtc && r.CreatedAtUtc < range.ToUtc)
            .GroupBy(r => r.CreatedByUserId)
            .Select(g => new { ActorUserId = g.Key, Count = g.Count(), Value = g.Sum(r => r.TotalRefund) })
            .ToListAsync(cancellationToken);

        // Approver activity — a SIBLING bucket to voidedByActor/returnsByActor above, grouped by
        // ApprovedByUserId instead of the actor's own id, and filtered to non-null (null means the actor
        // acted under their own direct authority, no separate approver involved). Spec requirement: actor
        // and approver "must not be conflated into one field" — a Manager who approves a Cashier's void
        // must show up as an approval on the MANAGER's row, distinct from the Cashier's own void count,
        // even if that Manager never personally voided or returned anything themselves (hence the
        // separate union into userIds below, same as the two actor buckets already do).
        var voidApprovalsByApprover = await salesBase
            .Where(s => s.Status == SaleStatus.Voided && s.VoidedAtUtc != null
                && s.VoidedAtUtc >= range.FromUtc && s.VoidedAtUtc < range.ToUtc && s.ApprovedByUserId != null)
            .GroupBy(s => s.ApprovedByUserId!.Value)
            .Select(g => new { ApproverUserId = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken);

        var returnApprovalsByApprover = await returnsBase
            .Where(r => r.CreatedAtUtc >= range.FromUtc && r.CreatedAtUtc < range.ToUtc && r.ApprovedByUserId != null)
            .GroupBy(r => r.ApprovedByUserId!.Value)
            .Select(g => new { ApproverUserId = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken);

        // Fulfillment-cancel approvals — a SIXTH sibling bucket to the void/return approvals above,
        // grouped by DeliveryReceipt.ApprovedByUserId (the approver), filtered to non-null (null means
        // the actor cancelled under their own direct authority: Owner/Admin/Manager, or a granted
        // Cashier). CancelledAtUtc is the natural date anchor here, the same role VoidedAtUtc/
        // SaleReturn.CreatedAtUtc play for the other two buckets. Branch/cashier scoping mirrors
        // BaseSalesAsync/BaseReturnsAsync (Manager forced to their own branch; cashier scoping mirrors
        // BaseReturnsAsync's own actor filter, applied here to CancelledByUserId). RegisterId is
        // resolved the same way BaseReturnsAsync resolves it for SaleReturn — DeliveryReceipt has no
        // register of its own either, so it goes through the identical DeliveryReceipt.SaleId -> Sale ->
        // RegisterSession.RegisterId join. DeliveryReceipt.SaleId is nullable (a receipt can exist with
        // no linked sale in some flows), so a null SaleId can never satisfy a register filter and is
        // excluded outright, same as it would be if it simply had no matching register.
        var branchFilter = await _branchAccess.ResolveListFilterAsync(filter.BranchId, cancellationToken);
        var fulfillmentCancelsBase = _db.DeliveryReceipts.AsNoTracking().Where(d => d.TenantId == tenantId);
        if (branchFilter is { } scopedBranchId)
        {
            fulfillmentCancelsBase = fulfillmentCancelsBase.Where(d => d.BranchId == scopedBranchId);
        }
        if (filter.CashierId is { } cashierFilterId)
        {
            fulfillmentCancelsBase = fulfillmentCancelsBase.Where(d => d.CancelledByUserId == cashierFilterId);
        }
        if (filter.RegisterId is { } cancelRegisterId)
        {
            fulfillmentCancelsBase = fulfillmentCancelsBase.Where(d => d.SaleId != null
                && _db.Sales.Any(s => s.Id == d.SaleId!.Value
                    && _db.RegisterSessions.Any(rs => rs.Id == s.RegisterSessionId && rs.RegisterId == cancelRegisterId)));
        }

        var fulfillmentCancelApprovalsByApprover = await fulfillmentCancelsBase
            .Where(d => d.CancelledAtUtc != null
                && d.CancelledAtUtc >= range.FromUtc && d.CancelledAtUtc < range.ToUtc && d.ApprovedByUserId != null)
            .GroupBy(d => d.ApprovedByUserId!.Value)
            .Select(g => new { ApproverUserId = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken);

        var userIds = salesByCashier.Select(r => r.CashierUserId)
            .Union(voidedByActor.Select(r => r.ActorUserId))
            .Union(returnsByActor.Select(r => r.ActorUserId))
            .Union(voidApprovalsByApprover.Select(r => r.ApproverUserId))
            .Union(returnApprovalsByApprover.Select(r => r.ApproverUserId))
            .Union(fulfillmentCancelApprovalsByApprover.Select(r => r.ApproverUserId))
            .Distinct()
            .ToList();

        var userNames = await _db.Users.AsNoTracking()
            .Where(u => u.TenantId == tenantId && userIds.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => u.FirstName + " " + u.LastName, cancellationToken);

        var rows = userIds.Select(id =>
        {
            var s = salesByCashier.FirstOrDefault(r => r.CashierUserId == id);
            var v = voidedByActor.FirstOrDefault(r => r.ActorUserId == id);
            var r = returnsByActor.FirstOrDefault(r => r.ActorUserId == id);
            var va = voidApprovalsByApprover.FirstOrDefault(x => x.ApproverUserId == id);
            var ra = returnApprovalsByApprover.FirstOrDefault(x => x.ApproverUserId == id);
            var fca = fulfillmentCancelApprovalsByApprover.FirstOrDefault(x => x.ApproverUserId == id);
            var netSales = s?.NetSales ?? 0m;
            var count = s?.CompletedTransactions ?? 0;
            return new CashierPerformanceRowDto(
                id,
                userNames.TryGetValue(id, out var name) ? name : "(unknown user)",
                s?.GrossSales ?? 0m,
                netSales,
                count,
                count == 0 ? 0m : Money.Round(netSales / count),
                s?.Discounts ?? 0m,
                r?.Count ?? 0,
                r?.Value ?? 0m,
                v?.Count ?? 0,
                v?.Value ?? 0m,
                va?.Count ?? 0,
                ra?.Count ?? 0,
                fca?.Count ?? 0);
        })
        .OrderByDescending(r => r.NetSales)
        .ToList();

        return new CashierPerformanceResultDto(range.FromUtc, range.ToUtc, rows);
    }

    /// <summary>Session-granular, not day-bucketed like every other report in this module — a
    /// <see cref="RegisterSession"/>'s reconciliation figures (<see cref="RegisterSession.ClosingCash"/>,
    /// <see cref="RegisterSession.ExpectedCash"/>, etc.) are computed exactly once, at close time, by
    /// <c>RegisterSessionService.ReconcileAndCloseAsync</c>, and persisted directly on the session row —
    /// they cannot be split across a date range the way a sale-level row can, so this returns one row
    /// per CLOSED session, verbatim, never recomputed or proportionally split. An <c>Open</c> session
    /// never appears: its reconciliation columns are all still null (see the entity), so the
    /// <see cref="RegisterSessionStatus.Closed"/> filter below excludes it outright. That same filter is
    /// what makes every <c>!.Value</c> on the nullable reconciliation columns below safe — the type
    /// system doesn't know it, but a session in this result set was only ever transitioned to
    /// <see cref="RegisterSessionStatus.Closed"/> by <see cref="RegisterSession.Close"/>, which sets
    /// every one of those columns in the same call that flips the status, so a closed row can never carry
    /// a null there. <see cref="RegisterSession"/> isn't reachable through <see cref="BaseSalesAsync"/>/
    /// <see cref="BaseReturnsAsync"/>, so branch scoping is resolved directly here via
    /// <see cref="IBranchAccessResolver.ResolveListFilterAsync"/>, same pattern as
    /// <see cref="GetRegisterPerformanceAsync"/>'s own <see cref="RegisterCashMovement"/> handling.</summary>
    public async Task<PagedResult<RegisterSessionReconciliationRowDto>> GetRegisterSessionReconciliationAsync(
        RegisterSessionReconciliationQuery query, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var range = _periodResolver.Resolve(query.Period, query.FromDate, query.ToDate);
        var resolvedBranchId = await _branchAccess.ResolveListFilterAsync(query.BranchId, cancellationToken);

        var sessions = _db.RegisterSessions.AsNoTracking()
            .Where(s => s.TenantId == tenantId
                && s.Status == RegisterSessionStatus.Closed
                && s.ClosedAtUtc != null
                && s.ClosedAtUtc >= range.FromUtc && s.ClosedAtUtc < range.ToUtc);

        if (resolvedBranchId is { } branchId)
        {
            sessions = sessions.Where(s => s.BranchId == branchId);
        }
        if (query.RegisterId is { } registerId)
        {
            sessions = sessions.Where(s => s.RegisterId == registerId);
        }

        var projected =
            from s in sessions
            join r in _db.Registers.AsNoTracking() on s.RegisterId equals r.Id
            join b in _db.Branches.AsNoTracking() on s.BranchId equals b.Id
            join openedBy in _db.Users.AsNoTracking() on s.OpenedByUserId equals openedBy.Id
            join closedBy in _db.Users.AsNoTracking() on s.ClosedByUserId equals closedBy.Id into closedByJoin
            from closedBy in closedByJoin.DefaultIfEmpty()
            // Secondary key breaks ties between sessions closed in the exact same instant — without it,
            // two such sessions could shuffle order between page requests (unstable paging).
            orderby s.ClosedAtUtc descending, s.Id
            select new RegisterSessionReconciliationRowDto(
                s.Id, r.Id, r.Name, b.Id, b.Name,
                s.OpenedAtUtc, s.ClosedAtUtc!.Value,
                openedBy.FirstName + " " + openedBy.LastName,
                closedBy != null ? closedBy.FirstName + " " + closedBy.LastName : "(unknown)",
                s.OpeningCash, s.ClosingCash!.Value, s.ExpectedCash!.Value, s.CashDifference!.Value,
                s.GrossCashSales!.Value, s.VoidedCashSales!.Value, s.RefundCashOut!.Value,
                s.CashIn!.Value, s.CashOut!.Value);

        return await PagedResult<RegisterSessionReconciliationRowDto>.CreateAsync(projected, query.Page, query.PageSize, cancellationToken);
    }

    public async Task<DeliveryReportResultDto> GetDeliveriesAsync(DeliveryReportQuery query, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var todayLocal = DateOnly.FromDateTime(DateTime.UtcNow + ReportPeriodResolver.BusinessOffset);

        // Deliveries only. The schedule table is now shared with pickups (discriminated by Method), so
        // this filter is what keeps the shipped delivery report meaning exactly what it meant before
        // pickups existed. The pickup and combined views are a separate task.
        var (effectiveFrom, effectiveTo, effectiveStatus, overdueOnly) = ResolveDeliveryPreset(query, todayLocal);
        var receipts = await FilteredFulfillmentReceiptsAsync(
            FulfillmentMethod.Delivery, query.BranchId, effectiveFrom, effectiveTo, effectiveStatus, overdueOnly,
            query.Search, todayLocal, cancellationToken);

        var joined =
            from dr in receipts
            join s in _db.Sales.AsNoTracking().Where(x => x.TenantId == tenantId && x.Status != SaleStatus.Voided) on dr.SaleId equals s.Id
            select new { dr, s };

        // Fix: aggregate charge-related totals over DISTINCT sales, never per joined DR row — a sale
        // with N schedules must contribute its DeliveryCharge exactly once (see Global Constraints).
        var distinctSales = joined.Select(x => new { x.s.Id, x.s.DeliveryCharge }).Distinct();
        var distinctSalesCount = await distinctSales.CountAsync(cancellationToken);
        var freeSalesCount = await distinctSales.CountAsync(x => x.DeliveryCharge == 0m, cancellationToken);
        var totalCharges = distinctSalesCount == 0 ? 0m : await distinctSales.SumAsync(x => x.DeliveryCharge, cancellationToken);
        var averageChargePerSale = distinctSalesCount == 0 ? 0m : Money.Round(totalCharges / distinctSalesCount);
        var totalSchedules = await joined.CountAsync(cancellationToken);

        var totals = new DeliveryReportTotalsDto(
            totalSchedules, distinctSalesCount, freeSalesCount, distinctSalesCount - freeSalesCount, totalCharges, averageChargePerSale);

        // Recommended ordering: Pending first, earliest scheduled date, newest-created tiebreak.
        var projected = joined
            .OrderBy(x => x.dr.Status == FulfillmentStatus.Pending ? 0 : 1)
            .ThenBy(x => x.dr.ScheduledDate)
            .ThenByDescending(x => x.dr.CreatedAtUtc)
            .Select(x => new DeliveryReportRow(
                x.dr.Id, x.s.Id, x.s.SaleNumber, x.dr.SequenceNumber, x.dr.ScheduledDate, x.dr.Status,
                x.dr.Status == FulfillmentStatus.Pending && x.dr.ScheduledDate < todayLocal,
                // DeliveryAddress is nullable on the shared schedule entity (a pickup has none) but is
                // always present on a Delivery row, which is all this query selects.
                x.dr.CreatedAtUtc, x.dr.RecipientName, x.dr.DeliveryAddress ?? string.Empty, x.dr.ContactNumber, x.dr.Notes,
                x.s.DeliveryCharge, x.s.GrandTotal, x.dr.PreparedByNameSnapshot,
                x.dr.CompletedAtUtc, x.dr.CancelledAtUtc, x.dr.CancellationReason, x.dr.CancellationDisposition,
                _db.Payments.Where(p => p.SaleId == x.s.Id).Select(p => p.Method).Distinct().ToList()));

        var rows = await PagedResult<DeliveryReportRow>.CreateAsync(projected, query.Page, query.PageSize, cancellationToken);
        var items = rows.Items.Select(r => new DeliveryReportRowDto(
            r.DeliveryReceiptId, r.SaleId, r.SaleNumber, r.SequenceNumber, r.ScheduledDeliveryDate, r.Status, r.IsOverdue,
            r.CreatedAtUtc, r.RecipientName, r.DeliveryAddress, r.ContactNumber, r.DeliveryNotes, r.DeliveryCharge, r.SaleGrandTotal,
            string.Join(" + ", r.Methods.Select(m => m.ToString())), r.PreparedByName, r.DeliveredAtUtc, r.CancelledAtUtc,
            r.CancellationReason, r.CancellationDisposition))
            .ToList();

        return new DeliveryReportResultDto(
            new PagedResult<DeliveryReportRowDto>(items, rows.Page, rows.PageSize, rows.TotalCount, rows.TotalPages),
            totals);
    }

    private static (DateOnly? From, DateOnly? To, FulfillmentStatus? Status, bool OverdueOnly) ResolveDeliveryPreset(
        DeliveryReportQuery query, DateOnly todayLocal) => query.Preset switch
    {
        DeliveryReportPreset.Today => (todayLocal, todayLocal, FulfillmentStatus.Pending, false),
        DeliveryReportPreset.Upcoming => (todayLocal.AddDays(1), null, FulfillmentStatus.Pending, false),
        DeliveryReportPreset.Overdue => (null, null, null, true),
        DeliveryReportPreset.Delivered => (null, null, FulfillmentStatus.Completed, false),
        DeliveryReportPreset.Cancelled => (null, null, FulfillmentStatus.Cancelled, false),
        _ => (query.FromDate, query.ToDate, query.Status, false),
    };

    private sealed record DeliveryReportRow(
        Guid DeliveryReceiptId, Guid SaleId, string SaleNumber, int SequenceNumber, DateOnly ScheduledDeliveryDate,
        FulfillmentStatus Status, bool IsOverdue, DateTime CreatedAtUtc,
        string RecipientName, string DeliveryAddress, string? ContactNumber, string? DeliveryNotes,
        decimal DeliveryCharge, decimal SaleGrandTotal, string PreparedByName,
        DateTime? DeliveredAtUtc, DateTime? CancelledAtUtc, string? CancellationReason,
        CancellationDisposition? CancellationDisposition, List<PaymentMethod> Methods);

    /// <summary>Pickup's counterpart to <see cref="GetDeliveriesAsync"/> — same filter plumbing, same
    /// paging, same branch scoping, filtered to <see cref="FulfillmentMethod.Pickup"/> instead. The two
    /// differences from the delivery report: no address column (a pickup transports nothing) and
    /// <see cref="PickupReportRowDto.DeliveryCharge"/> is hardcoded to 0 rather than read from the Sale —
    /// a pickup never carries one, even when the same sale's delivery side does.</summary>
    public async Task<PickupReportResultDto> GetPickupsAsync(PickupReportQuery query, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var todayLocal = DateOnly.FromDateTime(DateTime.UtcNow + ReportPeriodResolver.BusinessOffset);

        var (effectiveFrom, effectiveTo, effectiveStatus, overdueOnly) = ResolvePickupPreset(query, todayLocal);
        var receipts = await FilteredFulfillmentReceiptsAsync(
            FulfillmentMethod.Pickup, query.BranchId, effectiveFrom, effectiveTo, effectiveStatus, overdueOnly,
            query.Search, todayLocal, cancellationToken);

        var joined =
            from dr in receipts
            join s in _db.Sales.AsNoTracking().Where(x => x.TenantId == tenantId && x.Status != SaleStatus.Voided) on dr.SaleId equals s.Id
            select new { dr, s };

        var distinctSales = joined.Select(x => new { x.s.Id }).Distinct();
        var distinctSalesCount = await distinctSales.CountAsync(cancellationToken);
        var totalSchedules = await joined.CountAsync(cancellationToken);

        var totals = new PickupReportTotalsDto(totalSchedules, distinctSalesCount);

        var projected = joined
            .OrderBy(x => x.dr.Status == FulfillmentStatus.Pending ? 0 : 1)
            .ThenBy(x => x.dr.ScheduledDate)
            .ThenByDescending(x => x.dr.CreatedAtUtc)
            .Select(x => new PickupReportRow(
                x.dr.Id, x.s.Id, x.s.SaleNumber, x.dr.SequenceNumber, x.dr.ScheduledDate, x.dr.Status,
                x.dr.Status == FulfillmentStatus.Pending && x.dr.ScheduledDate < todayLocal,
                x.dr.CreatedAtUtc, x.dr.RecipientName, x.dr.ContactNumber, x.dr.Notes,
                x.s.GrandTotal, x.dr.PreparedByNameSnapshot,
                x.dr.CompletedAtUtc, x.dr.CancelledAtUtc, x.dr.CancellationReason, x.dr.CancellationDisposition,
                _db.Payments.Where(p => p.SaleId == x.s.Id).Select(p => p.Method).Distinct().ToList()));

        var rows = await PagedResult<PickupReportRow>.CreateAsync(projected, query.Page, query.PageSize, cancellationToken);
        var items = rows.Items.Select(r => new PickupReportRowDto(
            r.DeliveryReceiptId, r.SaleId, r.SaleNumber, r.SequenceNumber, r.ScheduledPickupDate, r.Status, r.IsOverdue,
            r.CreatedAtUtc, r.RecipientName, r.ContactNumber, r.Notes,
            DeliveryCharge: 0m, // never read from the Sale — a pickup never carries one.
            r.SaleGrandTotal, string.Join(" + ", r.Methods.Select(m => m.ToString())), r.PreparedByName,
            r.CompletedAtUtc, r.CancelledAtUtc, r.CancellationReason, r.CancellationDisposition))
            .ToList();

        return new PickupReportResultDto(
            new PagedResult<PickupReportRowDto>(items, rows.Page, rows.PageSize, rows.TotalCount, rows.TotalPages),
            totals);
    }

    private static (DateOnly? From, DateOnly? To, FulfillmentStatus? Status, bool OverdueOnly) ResolvePickupPreset(
        PickupReportQuery query, DateOnly todayLocal) => query.Preset switch
    {
        PickupReportPreset.Today => (todayLocal, todayLocal, FulfillmentStatus.Pending, false),
        PickupReportPreset.Upcoming => (todayLocal.AddDays(1), null, FulfillmentStatus.Pending, false),
        PickupReportPreset.Overdue => (null, null, null, true),
        PickupReportPreset.Pending => (null, null, FulfillmentStatus.Pending, false),
        PickupReportPreset.Claimed => (null, null, FulfillmentStatus.Completed, false),
        PickupReportPreset.Cancelled => (null, null, FulfillmentStatus.Cancelled, false),
        _ => (query.FromDate, query.ToDate, query.Status, false),
    };

    private sealed record PickupReportRow(
        Guid DeliveryReceiptId, Guid SaleId, string SaleNumber, int SequenceNumber, DateOnly ScheduledPickupDate,
        FulfillmentStatus Status, bool IsOverdue, DateTime CreatedAtUtc,
        string RecipientName, string? ContactNumber, string? Notes,
        decimal SaleGrandTotal, string PreparedByName,
        DateTime? CompletedAtUtc, DateTime? CancelledAtUtc, string? CancellationReason,
        CancellationDisposition? CancellationDisposition, List<PaymentMethod> Methods);

    public async Task<DeliveryFulfillmentReportResultDto> GetDeliveryFulfillmentAsync(
        DeliveryFulfillmentReportQuery query, CancellationToken cancellationToken = default)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var branchFilter = await _branchAccess.ResolveListFilterAsync(query.BranchId, cancellationToken);
        var todayLocal = DateOnly.FromDateTime(DateTime.UtcNow + ReportPeriodResolver.BusinessOffset);

        var qualifyingSales = _db.Sales.AsNoTracking().Where(s => s.TenantId == tenantId && s.Status != SaleStatus.Voided
            && _db.SaleItems.Any(i => i.SaleId == s.Id && i.DeliveryRequiredQuantity > 0m));
        if (branchFilter is { } b)
        {
            qualifyingSales = qualifyingSales.Where(s => s.BranchId == b);
        }

        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var term = query.Search.Trim();
            qualifyingSales = qualifyingSales.Where(s => s.SaleNumber.Contains(term));
        }

        // Aggregated in SQL, but the FulfillmentStatus derivation itself is arithmetic-only and cannot
        // be translated into a single EF-queryable predicate — so it's computed in memory over this
        // already tenant/branch/search-narrowed (delivery-bearing sales only) candidate set, never the
        // whole Sales table. Acceptable for this report's realistic scale; revisit if a tenant's
        // delivery-bearing sale count ever grows large enough for this to matter.
        var rows = await qualifyingSales
            .Select(s => new
            {
                s.Id,
                s.SaleNumber,
                s.CreatedAtUtc,
                s.DeliveryCharge,
                TotalRequired = _db.SaleItems.Where(i => i.SaleId == s.Id).Sum(i => i.DeliveryRequiredQuantity),
                // Every DeliveryReceipts predicate below is Method-filtered: the table is now shared with
                // pickups, and this report is the delivery-only view.
                TotalPending = _db.DeliveryReceiptItems.Where(dri => _db.DeliveryReceipts
                        .Any(d => d.Id == dri.DeliveryReceiptId && d.SaleId == s.Id
                            && d.Method == FulfillmentMethod.Delivery && d.Status == FulfillmentStatus.Pending))
                    .Sum(dri => (decimal?)dri.Quantity) ?? 0m,
                TotalDelivered = _db.DeliveryReceiptItems.Where(dri => _db.DeliveryReceipts
                        .Any(d => d.Id == dri.DeliveryReceiptId && d.SaleId == s.Id
                            && d.Method == FulfillmentMethod.Delivery && d.Status == FulfillmentStatus.Completed))
                    .Sum(dri => (decimal?)dri.Quantity) ?? 0m,
                ScheduleCount = _db.DeliveryReceipts.Count(d => d.SaleId == s.Id && d.Method == FulfillmentMethod.Delivery),
                HasOverduePending = _db.DeliveryReceipts.Any(d => d.SaleId == s.Id && d.Method == FulfillmentMethod.Delivery
                    && d.Status == FulfillmentStatus.Pending && d.ScheduledDate < todayLocal),
            })
            .ToListAsync(cancellationToken);

        var mapped = rows.Select(r =>
        {
            var needsScheduling = r.TotalPending == 0m && r.TotalDelivered == 0m;
            // Delivery-only projection onto the sale-level calculator: this view's "sold" quantity IS the
            // delivery-required quantity (take-now/pickup are out of scope here — see this method's own
            // doc comment). Derive now reads a sale's (method, status) pair off its one active-or-most-
            // recent schedule instead of raw quantities, so it's fed directly from what this projection
            // already computed: a completed delivery wins over a still-pending one (a sale can't be both),
            // and no delivery activity at all reads as TakeNow.
            FulfillmentMethod? method = r.TotalDelivered > 0m || r.TotalPending > 0m ? FulfillmentMethod.Delivery : null;
            FulfillmentStatus? status = r.TotalDelivered > 0m ? FulfillmentStatus.Completed
                : r.TotalPending > 0m ? FulfillmentStatus.Pending
                : null;
            var fulfillmentStatus = SaleFulfillmentCalculator.Derive(method, status);
            return new
            {
                Dto = new DeliveryFulfillmentReportRowDto(
                    r.Id, r.SaleNumber, r.CreatedAtUtc, fulfillmentStatus, r.DeliveryCharge,
                    needsScheduling, r.ScheduleCount),
                r.HasOverduePending,
            };
        });

        if (query.Status is { } statusFilter)
        {
            mapped = mapped.Where(m => m.Dto.FulfillmentStatus == statusFilter);
        }

        var ordered = mapped
            // The simplified 6-value SaleFulfillmentStatus has no overdue-specific member any more
            // (Derive is now a pure method+status switch) — "float overdue sales to the top" (the old
            // NeedsAttention/NeedsRescheduling intent) is expressed directly off the sale's own
            // overdue-pending flag instead of a status comparison.
            .OrderBy(m => m.HasOverduePending ? 0 : 1)
            .ThenByDescending(m => m.Dto.SaleCreatedAtUtc)
            .Select(m => m.Dto)
            .ToList();

        var totals = new DeliveryFulfillmentReportTotalsDto(ordered.Count, ordered.Sum(m => m.DeliveryCharge));

        var pageSize = query.PageSize <= 0 ? PagedResult<DeliveryFulfillmentReportRowDto>.DefaultPageSize : query.PageSize;
        var page = Math.Max(query.Page, 1);
        var pageItems = ordered.Skip((page - 1) * pageSize).Take(pageSize).ToList();
        var totalPages = ordered.Count == 0 ? 0 : (int)Math.Ceiling(ordered.Count / (double)pageSize);

        return new DeliveryFulfillmentReportResultDto(
            new PagedResult<DeliveryFulfillmentReportRowDto>(pageItems, page, pageSize, ordered.Count, totalPages),
            totals);
    }

    // ---- shared filtering ----

    /// <summary>The schedule-side filter shared by the Delivery/Pickup reports and their exports: tenant,
    /// method, linked to a sale, branch access (Manager forced to own branch), scheduled-date range
    /// (inclusive business dates), status, overdue-only and free-text search. The not-voided Sale join
    /// stays with each caller.</summary>
    private async Task<IQueryable<DeliveryReceipt>> FilteredFulfillmentReceiptsAsync(
        FulfillmentMethod method, Guid? requestedBranchId, DateOnly? from, DateOnly? to, FulfillmentStatus? status,
        bool overdueOnly, string? search, DateOnly todayLocal, CancellationToken cancellationToken)
    {
        var tenantId = _currentUser.TenantId;
        var branchFilter = await _branchAccess.ResolveListFilterAsync(requestedBranchId, cancellationToken);

        var receipts = _db.DeliveryReceipts.AsNoTracking()
            .Where(d => d.TenantId == tenantId && d.SaleId != null && d.Method == method);
        if (branchFilter is { } b)
        {
            receipts = receipts.Where(d => d.BranchId == b);
        }

        if (from is { } fromDate) receipts = receipts.Where(d => d.ScheduledDate >= fromDate);
        if (to is { } toDate) receipts = receipts.Where(d => d.ScheduledDate <= toDate);
        if (status is { } statusValue) receipts = receipts.Where(d => d.Status == statusValue);
        if (overdueOnly) receipts = receipts.Where(d => d.Status == FulfillmentStatus.Pending && d.ScheduledDate < todayLocal);

        if (!string.IsNullOrWhiteSpace(search))
        {
            var term = search.Trim();
            // Delivery search also matches the address (a pickup has none) — unchanged from the two
            // reports' original inline filters.
            receipts = method == FulfillmentMethod.Delivery
                ? receipts.Where(d =>
                    (d.RelatedSaleNumber != null && d.RelatedSaleNumber.Contains(term)) ||
                    d.RecipientName.Contains(term) ||
                    (d.DeliveryAddress != null && d.DeliveryAddress.Contains(term)) ||
                    (d.ContactNumber != null && d.ContactNumber.Contains(term)))
                : receipts.Where(d =>
                    (d.RelatedSaleNumber != null && d.RelatedSaleNumber.Contains(term)) ||
                    d.RecipientName.Contains(term) ||
                    (d.ContactNumber != null && d.ContactNumber.Contains(term)));
        }

        return receipts;
    }

    private async Task<IQueryable<Sale>> BaseSalesAsync(ReportFilter filter, CancellationToken cancellationToken)
    {
        var tenantId = _currentUser.TenantId;
        // Branch-scoped roles (Manager) get their assigned branch forced regardless of what was
        // requested — the same enforcement SaleQueryService/DashboardService already rely on.
        var branchFilter = await _branchAccess.ResolveListFilterAsync(filter.BranchId, cancellationToken);

        var q = _db.Sales.AsNoTracking().Where(s => s.TenantId == tenantId);
        if (branchFilter is { } b)
        {
            q = q.Where(s => s.BranchId == b);
        }

        if (filter.RegisterId is { } registerId)
        {
            q = q.Where(s => _db.RegisterSessions.Any(rs => rs.Id == s.RegisterSessionId && rs.RegisterId == registerId));
        }

        if (filter.CashierId is { } cashierId)
        {
            q = q.Where(s => s.CreatedByUserId == cashierId);
        }

        return q;
    }

    private async Task<IQueryable<SaleReturn>> BaseReturnsAsync(ReportFilter filter, CancellationToken cancellationToken)
    {
        var tenantId = _currentUser.TenantId;
        var branchFilter = await _branchAccess.ResolveListFilterAsync(filter.BranchId, cancellationToken);

        var q = _db.SaleReturns.AsNoTracking().Where(r => r.TenantId == tenantId);
        if (branchFilter is { } b)
        {
            q = q.Where(r => r.BranchId == b);
        }

        if (filter.CashierId is { } cashierId)
        {
            q = q.Where(r => r.CreatedByUserId == cashierId);
        }

        // A return has no register of its own — it inherits the original sale's register.
        if (filter.RegisterId is { } registerId)
        {
            q = q.Where(r => _db.Sales.Any(s => s.Id == r.SaleId
                && _db.RegisterSessions.Any(rs => rs.Id == s.RegisterSessionId && rs.RegisterId == registerId)));
        }

        return q;
    }

    private static IQueryable<Sale> Qualifying(IQueryable<Sale> salesBase, DateTime fromUtc, DateTime toUtc) =>
        salesBase.Where(s => s.CreatedAtUtc >= fromUtc && s.CreatedAtUtc < toUtc && s.Status != SaleStatus.Voided);

    // ---- KPIs ----

    /// <summary>
    /// A handful of small, separately-awaited aggregate queries rather than one combined query —
    /// each is a trivial indexed SUM/COUNT, and keeping them separate avoids the empty-result-set
    /// ambiguity a single GroupBy(_ => 1) trick would introduce (a GroupBy over zero rows produces
    /// zero groups, not one group of zeros). Clarity over shaving a few round trips on an admin page.
    /// </summary>
    private async Task<ReportKpiDto> ComputeKpisAsync(
        IQueryable<Sale> salesBase, IQueryable<SaleReturn> returnsBase, DateTime fromUtc, DateTime toUtc, CancellationToken cancellationToken)
    {
        var qualifying = Qualifying(salesBase, fromUtc, toUtc);

        var gross = await qualifying.SumAsync(s => s.Subtotal, cancellationToken);
        var discounts = await qualifying.SumAsync(s => s.DiscountTotal, cancellationToken);
        var tax = await qualifying.SumAsync(s => s.TaxTotal, cancellationToken);
        var net = await qualifying.SumAsync(s => s.GrandTotal, cancellationToken);
        var count = await qualifying.CountAsync(cancellationToken);

        var itemsSold = await (from i in _db.SaleItems.AsNoTracking()
                                join s in qualifying on i.SaleId equals s.Id
                                select i.Quantity).SumAsync(cancellationToken);

        var voidedQuery = salesBase.Where(s => s.Status == SaleStatus.Voided
            && s.VoidedAtUtc != null && s.VoidedAtUtc >= fromUtc && s.VoidedAtUtc < toUtc);
        var voidedCount = await voidedQuery.CountAsync(cancellationToken);
        var voidedValue = await voidedQuery.SumAsync(s => s.GrandTotal, cancellationToken);

        var returnsQuery = returnsBase.Where(r => r.CreatedAtUtc >= fromUtc && r.CreatedAtUtc < toUtc);
        var returnsCount = await returnsQuery.CountAsync(cancellationToken);
        var returnsValue = await returnsQuery.SumAsync(r => r.TotalRefund, cancellationToken);

        var netCollected = net - returnsValue;
        var averageTransactionValue = count == 0 ? 0m : Money.Round(net / count);

        return new ReportKpiDto(
            gross, discounts, tax, net, returnsValue, netCollected, count, averageTransactionValue, itemsSold,
            voidedCount, voidedValue, returnsCount);
    }

    private static decimal? PercentChange(decimal previous, decimal current)
    {
        if (previous == 0m)
        {
            // Nothing to compare against — 0% only if current is also 0; otherwise there is no
            // meaningful percentage (never fabricate one, e.g. "infinite%" or a made-up number).
            return current == 0m ? 0m : null;
        }

        return Math.Round((current - previous) / previous * 100m, 1, MidpointRounding.AwayFromZero);
    }

    private static decimal? PercentChange(int previous, int current) => PercentChange((decimal)previous, current);

    // ---- trend ----

    private async Task<IReadOnlyList<SalesTrendPointDto>> ComputeTrendAsync(
        IQueryable<Sale> salesBase, ResolvedReportRange range, CancellationToken cancellationToken)
    {
        var qualifying = Qualifying(salesBase, range.FromUtc, range.ToUtc);

        if (range.Hourly)
        {
            var rows = await qualifying
                .Select(s => new { Hour = s.CreatedAtUtc.AddHours(8).Hour, s.GrandTotal })
                .GroupBy(x => x.Hour)
                .Select(g => new { Hour = g.Key, Net = g.Sum(x => x.GrandTotal), Count = g.Count() })
                .ToListAsync(cancellationToken);
            var byHour = rows.ToDictionary(r => r.Hour);

            var points = new List<SalesTrendPointDto>(24);
            for (var hour = 0; hour < 24; hour++)
            {
                var bucketStartUtc = range.FromUtc.AddHours(hour);
                var label = FormatHourLabel(hour);
                points.Add(byHour.TryGetValue(hour, out var row)
                    ? new SalesTrendPointDto(label, bucketStartUtc, row.Net, row.Count)
                    : new SalesTrendPointDto(label, bucketStartUtc, 0m, 0));
            }

            return points;
        }

        var dailyRows = await qualifying
            .Select(s => new { LocalDate = s.CreatedAtUtc.AddHours(8).Date, s.GrandTotal })
            .GroupBy(x => x.LocalDate)
            .Select(g => new { Date = g.Key, Net = g.Sum(x => x.GrandTotal), Count = g.Count() })
            .ToListAsync(cancellationToken);
        var byDate = dailyRows.ToDictionary(r => r.Date);

        var totalDays = (int)Math.Round((range.ToUtc - range.FromUtc).TotalDays);
        var dailyPoints = new List<SalesTrendPointDto>(totalDays);
        for (var day = 0; day < totalDays; day++)
        {
            var bucketStartUtc = range.FromUtc.AddDays(day);
            var localDate = (bucketStartUtc + ReportPeriodResolver.BusinessOffset).Date;
            var label = localDate.ToString("MMM d");
            dailyPoints.Add(byDate.TryGetValue(localDate, out var row)
                ? new SalesTrendPointDto(label, bucketStartUtc, row.Net, row.Count)
                : new SalesTrendPointDto(label, bucketStartUtc, 0m, 0));
        }

        return dailyPoints;
    }

    private static string FormatHourLabel(int hour) => DateTime.MinValue.AddHours(hour).ToString("h tt");

    // ---- payment methods ----

    private async Task<IReadOnlyList<PaymentMethodBreakdownDto>> ComputePaymentMethodsAsync(
        IQueryable<Sale> salesBase, DateTime fromUtc, DateTime toUtc, CancellationToken cancellationToken)
    {
        var qualifying = Qualifying(salesBase, fromUtc, toUtc);

        // Grouped by payment RECORD, not by sale — a split-tender sale correctly contributes to more
        // than one method's amount/count here.
        var rows = await (from p in _db.Payments.AsNoTracking()
                           join s in qualifying on p.SaleId equals s.Id
                           group p by p.Method into g
                           select new { Method = g.Key, Amount = g.Sum(x => x.Amount), Count = g.Count() })
            .ToListAsync(cancellationToken);

        var total = rows.Sum(r => r.Amount);

        return rows
            .OrderByDescending(r => r.Amount)
            .Select(r => new PaymentMethodBreakdownDto(
                r.Method, r.Amount, r.Count,
                total == 0m ? 0m : Math.Round(r.Amount / total * 100m, 1, MidpointRounding.AwayFromZero)))
            .ToList();
    }

    private void RequireAuthenticated()
    {
        if (!_currentUser.IsAuthenticated)
        {
            throw new UnauthorizedAppException("Not authenticated.");
        }
    }
}
