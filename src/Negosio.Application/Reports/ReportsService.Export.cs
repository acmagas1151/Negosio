using Microsoft.EntityFrameworkCore;
using Negosio.Application.Reports.Export;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Reports;

/// <summary>
/// Export data for the Sales, Delivery and Pickup reports. Every figure and filter comes from the same
/// private building blocks as the on-screen report (<see cref="BaseSalesAsync"/>, <see cref="Qualifying"/>,
/// <see cref="ComputeKpisAsync"/>, <see cref="ComputePaymentMethodsAsync"/>, <see cref="FilteredFulfillmentReceiptsAsync"/>
/// and the Delivery/Pickup report totals) — nothing here defines a new financial formula. Detail rows are the
/// same qualifying records, read without paging, and are checked against the summary before being returned
/// (see <see cref="ReportExportConsistency"/>).
/// </summary>
public sealed partial class ReportsService : IReportExportDataSource
{
    private const int MaxConsistentReadAttempts = 3;
    private const string TimeZoneLabel = "Asia/Manila (UTC+8)";

    public async Task<SalesExportData> GetSalesExportDataAsync(
        SalesExportQuery query, int maxRows, CancellationToken cancellationToken)
    {
        RequireAuthenticated();
        var filter = new ReportFilter(query.Period, query.FromDate, query.ToDate, query.BranchId, query.RegisterId, query.CashierId);
        var range = _periodResolver.Resolve(filter.Period, filter.FromDate, filter.ToDate);
        var salesBase = await BaseSalesAsync(filter, cancellationToken);
        var returnsBase = await BaseReturnsAsync(filter, cancellationToken);

        var qualifying = Qualifying(salesBase, range.FromUtc, range.ToUtc);
        var voidedQuery = salesBase.Where(s => s.Status == SaleStatus.Voided
            && s.VoidedAtUtc != null && s.VoidedAtUtc >= range.FromUtc && s.VoidedAtUtc < range.ToUtc);
        var returnsQuery = returnsBase.Where(r => r.CreatedAtUtc >= range.FromUtc && r.CreatedAtUtc < range.ToUtc);

        var rowCount = await qualifying.CountAsync(cancellationToken)
            + await voidedQuery.CountAsync(cancellationToken)
            + await returnsQuery.CountAsync(cancellationToken);
        if (rowCount > maxRows)
        {
            throw ReportExportLimits.TooLarge(rowCount, maxRows, query.Format);
        }

        var names = await LoadNamesAsync(cancellationToken);

        for (var attempt = 1; attempt <= MaxConsistentReadAttempts; attempt++)
        {
            var kpis = await ComputeKpisAsync(salesBase, returnsBase, range.FromUtc, range.ToUtc, cancellationToken);
            var paymentMethods = await ComputePaymentMethodsAsync(salesBase, range.FromUtc, range.ToUtc, cancellationToken);

            var sales = await ReadSaleRowsAsync(qualifying, names, cancellationToken);
            var voided = await ReadVoidedRowsAsync(voidedQuery, names, cancellationToken);
            var returns = await ReadReturnRowsAsync(returnsQuery, names, cancellationToken);
            var categories = await GetCategoryPerformanceAsync(filter, cancellationToken);

            var kpisAfter = await ComputeKpisAsync(salesBase, returnsBase, range.FromUtc, range.ToUtc, cancellationToken);
            var paymentMethodsAfter = await ComputePaymentMethodsAsync(salesBase, range.FromUtc, range.ToUtc, cancellationToken);

            if (ReportExportConsistency.KpisEqual(kpis, kpisAfter)
                && ReportExportConsistency.PaymentMethodsEqual(paymentMethods, paymentMethodsAfter)
                && ReportExportConsistency.SalesMatch(kpis, paymentMethods, sales, voided, returns))
            {
                var fromLocal = DateOnly.FromDateTime(range.FromUtc + ReportPeriodResolver.BusinessOffset);
                var toLocal = DateOnly.FromDateTime(range.ToUtc + ReportPeriodResolver.BusinessOffset).AddDays(-1);
                var resolvedBranch = await _branchAccess.ResolveListFilterAsync(filter.BranchId, cancellationToken);
                var filters = new List<ExportFilterLine>
                {
                    new("Branch", BranchLabel(resolvedBranch, names)),
                    new("Register", filter.RegisterId is { } rid ? names.Registers.GetValueOrDefault(rid, "(unknown register)") : "All registers"),
                    new("Cashier", filter.CashierId is { } cid ? names.Users.GetValueOrDefault(cid, "(unknown user)") : "All cashiers"),
                    new("Sale origin", "All origins (Retail and Restaurant), same as the on-screen report"),
                };
                var header = await BuildHeaderAsync(
                    "Sales report", fromLocal, toLocal,
                    "Sale date: when the sale was completed at the till. Voided sales are listed by void date and returns by return date, as in the on-screen report.",
                    filters, names, cancellationToken);

                return new SalesExportData(header, kpis, paymentMethods, categories, sales, voided, returns);
            }
        }

        throw ReportExportLimits.DataChanged();
    }

    public async Task<FulfillmentExportData> GetFulfillmentExportDataAsync(
        FulfillmentMethod method, FulfillmentExportQuery query, int maxRows, CancellationToken cancellationToken)
    {
        RequireAuthenticated();
        var tenantId = _currentUser.TenantId;
        var todayLocal = DateOnly.FromDateTime(DateTime.UtcNow + ReportPeriodResolver.BusinessOffset);

        var receipts = await FilteredFulfillmentReceiptsAsync(
            method, query.BranchId, query.FromDate, query.ToDate, query.Status, overdueOnly: false,
            query.Search, todayLocal, cancellationToken);
        var joined =
            from dr in receipts
            join s in _db.Sales.AsNoTracking().Where(x => x.TenantId == tenantId && x.Status != SaleStatus.Voided) on dr.SaleId equals s.Id
            select new { dr, s };

        var rowCount = await joined.CountAsync(cancellationToken);
        if (rowCount > maxRows)
        {
            throw ReportExportLimits.TooLarge(rowCount, maxRows, query.Format);
        }

        var names = await LoadNamesAsync(cancellationToken);

        for (var attempt = 1; attempt <= MaxConsistentReadAttempts; attempt++)
        {
            var totals = await ReadFulfillmentTotalsAsync(method, query, cancellationToken);

            var raw = await joined
                .OrderBy(x => x.dr.Status == FulfillmentStatus.Pending ? 0 : 1)
                .ThenBy(x => x.dr.ScheduledDate)
                .ThenByDescending(x => x.dr.CreatedAtUtc)
                .Select(x => new
                {
                    SaleId = x.s.Id,
                    x.dr.SequenceNumber,
                    x.s.SaleNumber,
                    x.dr.BranchId,
                    x.dr.ScheduledDate,
                    x.dr.Status,
                    x.dr.RecipientName,
                    x.dr.DeliveryAddress,
                    x.dr.ContactNumber,
                    x.dr.Notes,
                    x.s.DeliveryCharge,
                    x.s.GrandTotal,
                    x.dr.PreparedByNameSnapshot,
                    x.dr.CompletedAtUtc,
                    x.dr.CancelledAtUtc,
                    x.dr.CancellationReason,
                    x.dr.CancellationDisposition,
                    x.dr.CreatedAtUtc,
                    Methods = _db.Payments.Where(p => p.SaleId == x.s.Id).Select(p => p.Method).Distinct().ToList(),
                })
                .ToListAsync(cancellationToken);

            var totalsAfter = await ReadFulfillmentTotalsAsync(method, query, cancellationToken);

            var rows = raw.Select(r => new FulfillmentExportRow(
                r.SaleId,
                r.SequenceNumber,
                r.SaleNumber,
                names.Branches.GetValueOrDefault(r.BranchId, "(unknown branch)"),
                r.ScheduledDate,
                r.Status,
                r.Status == FulfillmentStatus.Pending && r.ScheduledDate < todayLocal,
                r.RecipientName,
                method == FulfillmentMethod.Delivery ? r.DeliveryAddress ?? string.Empty : null,
                r.ContactNumber,
                r.Notes,
                // A pickup never carries a delivery charge (same rule as the Pickup report).
                method == FulfillmentMethod.Delivery ? r.DeliveryCharge : null,
                r.GrandTotal,
                string.Join(" + ", r.Methods.OrderBy(m => m).Select(PaymentMethodLabel)),
                r.PreparedByNameSnapshot,
                ToLocal(r.CompletedAtUtc),
                ToLocal(r.CancelledAtUtc),
                r.CancellationReason,
                r.CancellationDisposition,
                ToLocal(r.CreatedAtUtc)))
                .ToList();

            if (totals == totalsAfter
                && ReportExportConsistency.FulfillmentMatch(
                    method, totals.TotalSchedules, totals.DistinctSalesCount, totals.TotalDeliveryCharges, rows))
            {
                var isDelivery = method == FulfillmentMethod.Delivery;
                var resolvedBranch = await _branchAccess.ResolveListFilterAsync(query.BranchId, cancellationToken);
                var filters = new List<ExportFilterLine>
                {
                    new("Branch", BranchLabel(resolvedBranch, names)),
                    new("Status", query.Status is { } st ? FulfillmentStatusLabel(st, method) : "All statuses"),
                    new("Search", string.IsNullOrWhiteSpace(query.Search) ? "(none)" : query.Search.Trim()),
                    new("Excluded", "Schedules of voided sales (same as the on-screen report)"),
                };
                var header = await BuildHeaderAsync(
                    isDelivery ? "Deliveries report" : "Pickups report",
                    query.FromDate!.Value, query.ToDate!.Value,
                    isDelivery
                        ? "Scheduled delivery date (inclusive). Each row is one delivery schedule; a rescheduled sale has one row per schedule."
                        : "Scheduled pickup date (inclusive). Each row is one pickup schedule; a rescheduled sale has one row per schedule.",
                    filters, names, cancellationToken);

                return new FulfillmentExportData(
                    header, method, totals.TotalSchedules, totals.DistinctSalesCount,
                    totals.FreeDeliverySalesCount, totals.ChargedDeliverySalesCount,
                    totals.TotalDeliveryCharges, totals.AverageDeliveryChargePerSale,
                    rows.Count(r => r.Status == FulfillmentStatus.Pending),
                    rows.Count(r => r.Status == FulfillmentStatus.Completed),
                    rows.Count(r => r.Status == FulfillmentStatus.Cancelled),
                    rows.Count(r => r.IsOverdue),
                    rows);
            }
        }

        throw ReportExportLimits.DataChanged();
    }

    // ---- helpers ----

    private sealed record FulfillmentTotals(
        int TotalSchedules,
        int DistinctSalesCount,
        int? FreeDeliverySalesCount,
        int? ChargedDeliverySalesCount,
        decimal? TotalDeliveryCharges,
        decimal? AverageDeliveryChargePerSale);

    /// <summary>The on-screen report's own totals for the same explicit filters (page size 1 — only the totals
    /// are used), so the export summary is exactly what the page shows.</summary>
    private async Task<FulfillmentTotals> ReadFulfillmentTotalsAsync(
        FulfillmentMethod method, FulfillmentExportQuery query, CancellationToken cancellationToken)
    {
        if (method == FulfillmentMethod.Delivery)
        {
            var report = await GetDeliveriesAsync(new DeliveryReportQuery(
                query.BranchId, DeliveryReportPreset.All, query.FromDate, query.ToDate, query.Status, query.Search, 1, 1),
                cancellationToken);
            var t = report.Totals;
            return new FulfillmentTotals(t.TotalSchedules, t.DistinctSalesCount, t.FreeDeliverySalesCount,
                t.ChargedDeliverySalesCount, t.TotalDeliveryCharges, t.AverageDeliveryChargePerSale);
        }

        var pickups = await GetPickupsAsync(new PickupReportQuery(
            query.BranchId, PickupReportPreset.All, query.FromDate, query.ToDate, query.Status, query.Search, 1, 1),
            cancellationToken);
        return new FulfillmentTotals(pickups.Totals.TotalSchedules, pickups.Totals.DistinctSalesCount, null, null, null, null);
    }

    private async Task<IReadOnlyList<SalesExportRow>> ReadSaleRowsAsync(
        IQueryable<Sale> qualifying, ExportNames names, CancellationToken cancellationToken)
    {
        var sales = await qualifying
            .OrderBy(s => s.CreatedAtUtc).ThenBy(s => s.SaleNumber)
            .Select(s => new
            {
                s.Id,
                s.SaleNumber,
                s.CreatedAtUtc,
                s.BranchId,
                RegisterId = _db.RegisterSessions.Where(rs => rs.Id == s.RegisterSessionId).Select(rs => (Guid?)rs.RegisterId).FirstOrDefault(),
                s.CreatedByUserId,
                s.Origin,
                s.Status,
                Items = _db.SaleItems.Where(i => i.SaleId == s.Id).Sum(i => (decimal?)i.Quantity) ?? 0m,
                s.Subtotal,
                s.DiscountTotal,
                s.TaxTotal,
                s.DeliveryCharge,
                s.GrandTotal,
            })
            .ToListAsync(cancellationToken);

        // One grouped read for every sale's per-method amounts — same Payment rows (applied amounts) as
        // ComputePaymentMethodsAsync, so the per-method columns total to the Payment Breakdown.
        var payments = await (from p in _db.Payments.AsNoTracking()
                              join s in qualifying on p.SaleId equals s.Id
                              group p by new { p.SaleId, p.Method } into g
                              select new { g.Key.SaleId, g.Key.Method, Amount = g.Sum(x => x.Amount) })
            .ToListAsync(cancellationToken);
        var paymentsBySale = payments
            .GroupBy(p => p.SaleId)
            .ToDictionary(g => g.Key, g => (IReadOnlyDictionary<PaymentMethod, decimal>)g.ToDictionary(p => p.Method, p => p.Amount));
        var empty = new Dictionary<PaymentMethod, decimal>();

        return sales.Select(s =>
        {
            var salePayments = paymentsBySale.GetValueOrDefault(s.Id) ?? empty;
            return new SalesExportRow(
                s.SaleNumber,
                ToLocal(s.CreatedAtUtc),
                names.Branches.GetValueOrDefault(s.BranchId, "(unknown branch)"),
                s.RegisterId is { } rid ? names.Registers.GetValueOrDefault(rid, "(unknown register)") : "(unknown register)",
                names.Users.GetValueOrDefault(s.CreatedByUserId, "(unknown user)"),
                s.Origin,
                s.Status,
                s.Items,
                s.Subtotal,
                s.DiscountTotal,
                s.TaxTotal,
                s.DeliveryCharge,
                s.GrandTotal,
                salePayments,
                string.Join(" + ", salePayments.Keys.OrderBy(m => m).Select(PaymentMethodLabel)));
        }).ToList();
    }

    private static async Task<IReadOnlyList<VoidedSaleExportRow>> ReadVoidedRowsAsync(
        IQueryable<Sale> voidedQuery, ExportNames names, CancellationToken cancellationToken)
    {
        var rows = await voidedQuery
            .OrderBy(s => s.VoidedAtUtc).ThenBy(s => s.SaleNumber)
            .Select(s => new
            {
                s.SaleNumber, s.CreatedAtUtc, s.VoidedAtUtc, s.BranchId, s.VoidedByUserId, s.ApprovedByUserId, s.VoidReason, s.GrandTotal,
            })
            .ToListAsync(cancellationToken);

        return rows.Select(s => new VoidedSaleExportRow(
            s.SaleNumber,
            ToLocal(s.CreatedAtUtc),
            ToLocal(s.VoidedAtUtc!.Value),
            names.Branches.GetValueOrDefault(s.BranchId, "(unknown branch)"),
            s.VoidedByUserId is { } v ? names.Users.GetValueOrDefault(v, "(unknown user)") : "(unknown user)",
            s.ApprovedByUserId is { } a ? names.Users.GetValueOrDefault(a, "(unknown user)") : null,
            s.VoidReason,
            s.GrandTotal)).ToList();
    }

    private async Task<IReadOnlyList<ReturnExportRow>> ReadReturnRowsAsync(
        IQueryable<SaleReturn> returnsQuery, ExportNames names, CancellationToken cancellationToken)
    {
        var rows = await returnsQuery
            .OrderBy(r => r.CreatedAtUtc).ThenBy(r => r.ReturnNumber)
            .Select(r => new
            {
                r.ReturnNumber,
                SaleNumber = _db.Sales.Where(s => s.Id == r.SaleId).Select(s => s.SaleNumber).FirstOrDefault(),
                r.CreatedAtUtc,
                r.BranchId,
                r.CreatedByUserId,
                r.ApprovedByUserId,
                r.Reason,
                r.TotalRefund,
            })
            .ToListAsync(cancellationToken);

        return rows.Select(r => new ReturnExportRow(
            r.ReturnNumber,
            r.SaleNumber ?? "(unknown sale)",
            ToLocal(r.CreatedAtUtc),
            names.Branches.GetValueOrDefault(r.BranchId, "(unknown branch)"),
            names.Users.GetValueOrDefault(r.CreatedByUserId, "(unknown user)"),
            r.ApprovedByUserId is { } a ? names.Users.GetValueOrDefault(a, "(unknown user)") : null,
            r.Reason,
            r.TotalRefund)).ToList();
    }

    private sealed record ExportNames(
        IReadOnlyDictionary<Guid, string> Branches,
        IReadOnlyDictionary<Guid, string> Registers,
        IReadOnlyDictionary<Guid, string> Users);

    /// <summary>Display names for the current tenant only (a tenant has a handful of branches, registers and
    /// users). Ids outside the tenant simply resolve to "(unknown …)".</summary>
    private async Task<ExportNames> LoadNamesAsync(CancellationToken cancellationToken)
    {
        var tenantId = _currentUser.TenantId;
        var branches = await _db.Branches.AsNoTracking().Where(b => b.TenantId == tenantId)
            .ToDictionaryAsync(b => b.Id, b => b.Name, cancellationToken);
        var registers = await _db.Registers.AsNoTracking().Where(r => r.TenantId == tenantId)
            .ToDictionaryAsync(r => r.Id, r => r.Name, cancellationToken);
        var users = await _db.Users.AsNoTracking().Where(u => u.TenantId == tenantId)
            .ToDictionaryAsync(u => u.Id, u => u.FirstName + " " + u.LastName, cancellationToken);
        return new ExportNames(branches, registers, users);
    }

    private async Task<ReportExportHeader> BuildHeaderAsync(
        string title, DateOnly fromLocal, DateOnly toLocal, string dateBasis, IReadOnlyList<ExportFilterLine> filters,
        ExportNames names, CancellationToken cancellationToken)
    {
        var tenantId = _currentUser.TenantId;
        // TenantProfile.Id is the tenant id.
        var businessName = await _db.TenantProfiles.AsNoTracking()
            .Where(p => p.Id == tenantId).Select(p => p.Name).FirstOrDefaultAsync(cancellationToken) ?? "Negosio";
        return new ReportExportHeader(
            businessName,
            title,
            fromLocal,
            toLocal,
            dateBasis,
            TimeZoneLabel,
            ToLocal(DateTime.UtcNow),
            names.Users.GetValueOrDefault(_currentUser.UserId, _currentUser.Email),
            filters);
    }

    private static string BranchLabel(Guid? resolvedBranchId, ExportNames names) =>
        resolvedBranchId is { } b ? names.Branches.GetValueOrDefault(b, "(unknown branch)") : "All branches";

    private static DateTime ToLocal(DateTime utc) =>
        DateTime.SpecifyKind(utc + ReportPeriodResolver.BusinessOffset, DateTimeKind.Unspecified);

    private static DateTime? ToLocal(DateTime? utc) => utc is { } value ? ToLocal(value) : null;

    public static string PaymentMethodLabel(PaymentMethod method) => method switch
    {
        PaymentMethod.Cash => "Cash",
        PaymentMethod.Card => "Card",
        PaymentMethod.GCash => "GCash",
        PaymentMethod.Maya => "Maya",
        PaymentMethod.BankTransfer => "Bank transfer",
        _ => "Other",
    };

    private static string FulfillmentStatusLabel(FulfillmentStatus status, FulfillmentMethod method) => status switch
    {
        FulfillmentStatus.Pending => "Pending",
        FulfillmentStatus.Completed => method == FulfillmentMethod.Delivery ? "Delivered" : "Claimed",
        FulfillmentStatus.Cancelled => "Cancelled",
        _ => status.ToString(),
    };
}
