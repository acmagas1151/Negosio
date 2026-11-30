using Negosio.Domain.Enums;

namespace Negosio.Application.Reports.Export;

/// <summary>
/// Pure checks that an export's detail rows reproduce the authoritative summary figures read in the same
/// attempt. Tenant databases do not use snapshot isolation, so the summary and the detail are separate reads;
/// a sale committed between them would make the file disagree with itself. The data source re-reads on a
/// mismatch and refuses to return an inconsistent file. These checks compare; they never replace a figure.
/// </summary>
public static class ReportExportConsistency
{
    public static bool SalesMatch(
        ReportKpiDto kpis,
        IReadOnlyList<PaymentMethodBreakdownDto> paymentMethods,
        IReadOnlyList<SalesExportRow> sales,
        IReadOnlyList<VoidedSaleExportRow> voided,
        IReadOnlyList<ReturnExportRow> returns)
    {
        if (sales.Count != kpis.CompletedTransactions
            || sales.Sum(s => s.Gross) != kpis.GrossSales
            || sales.Sum(s => s.Discount) != kpis.Discounts
            || sales.Sum(s => s.Tax) != kpis.Tax
            || sales.Sum(s => s.Net) != kpis.NetSales
            || sales.Sum(s => s.Items) != kpis.TotalItemsSold)
        {
            return false;
        }

        if (voided.Count != kpis.VoidedSalesCount || voided.Sum(v => v.Value) != kpis.VoidedSalesValue)
        {
            return false;
        }

        if (returns.Count != kpis.ReturnsCount || returns.Sum(r => r.Refund) != kpis.Returns)
        {
            return false;
        }

        var detailByMethod = sales
            .SelectMany(s => s.Payments)
            .GroupBy(p => p.Key)
            .ToDictionary(g => g.Key, g => g.Sum(p => p.Value));
        var summaryByMethod = paymentMethods.ToDictionary(p => p.Method, p => p.Amount);

        var methods = detailByMethod.Keys.Union(summaryByMethod.Keys);
        return methods.All(m => detailByMethod.GetValueOrDefault(m) == summaryByMethod.GetValueOrDefault(m));
    }

    public static bool KpisEqual(ReportKpiDto a, ReportKpiDto b) => a == b;

    public static bool PaymentMethodsEqual(IReadOnlyList<PaymentMethodBreakdownDto> a, IReadOnlyList<PaymentMethodBreakdownDto> b) =>
        a.OrderBy(x => x.Method).SequenceEqual(b.OrderBy(x => x.Method));

    /// <summary>Row count must equal the report's schedule count, and the distinct sales behind the rows must
    /// equal its distinct-sale count. For deliveries the per-sale charge, counted once per sale, must equal
    /// the report's charge total.</summary>
    public static bool FulfillmentMatch(
        FulfillmentMethod method,
        int totalSchedules,
        int distinctSalesCount,
        decimal? totalDeliveryCharges,
        IReadOnlyList<FulfillmentExportRow> rows)
    {
        if (rows.Count != totalSchedules)
        {
            return false;
        }

        // By sale id, never sale number: sale numbers come from per-branch counters.
        var perSale = rows.GroupBy(r => r.SaleId).Select(g => g.First()).ToList();
        if (perSale.Count != distinctSalesCount)
        {
            return false;
        }

        return method != FulfillmentMethod.Delivery
            || perSale.Sum(r => r.DeliveryCharge ?? 0m) == (totalDeliveryCharges ?? 0m);
    }
}
