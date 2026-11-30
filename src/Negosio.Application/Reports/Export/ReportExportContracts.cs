using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Reports.Export;

public enum ReportExportFormat
{
    Xlsx = 1,
    Pdf = 2,
}

/// <summary>Sales report export. Same filter semantics as <see cref="ReportFilter"/> (period presets resolve
/// server-side in Asia/Manila; Custom needs both dates, inclusive) plus the output format.</summary>
public sealed record SalesExportQuery(
    ReportPeriod Period,
    DateOnly? FromDate,
    DateOnly? ToDate,
    Guid? BranchId,
    Guid? RegisterId,
    Guid? CashierId,
    ReportExportFormat Format);

/// <summary>Delivery or pickup schedule export. Always explicit filters (the existing report's
/// <c>Preset = All</c> path): an inclusive range on the SCHEDULED date, optional status, branch and search.</summary>
public sealed record FulfillmentExportQuery(
    DateOnly? FromDate,
    DateOnly? ToDate,
    Guid? BranchId,
    FulfillmentStatus? Status,
    string? Search,
    ReportExportFormat Format);

public sealed record ExportFilterLine(string Label, string Value);

/// <summary>Everything a renderer prints above the data. Times are already Asia/Manila local.</summary>
public sealed record ReportExportHeader(
    string BusinessName,
    string ReportTitle,
    DateOnly FromDate,
    DateOnly ToDate,
    string DateBasis,
    string TimeZoneLabel,
    DateTime GeneratedAtLocal,
    string GeneratedBy,
    IReadOnlyList<ExportFilterLine> Filters);

/// <summary>One qualifying sale (created in range, not voided) — the rows behind the KPI totals.</summary>
public sealed record SalesExportRow(
    string SaleNumber,
    DateTime CreatedAtLocal,
    string BranchName,
    string RegisterName,
    string CashierName,
    SaleOrigin Origin,
    SaleStatus Status,
    decimal Items,
    decimal Gross,
    decimal Discount,
    decimal Tax,
    decimal DeliveryCharge,
    decimal Net,
    IReadOnlyDictionary<PaymentMethod, decimal> Payments,
    string PaymentMethods);

public sealed record VoidedSaleExportRow(
    string SaleNumber,
    DateTime CreatedAtLocal,
    DateTime VoidedAtLocal,
    string BranchName,
    string VoidedByName,
    string? ApprovedByName,
    string? Reason,
    decimal Value);

public sealed record ReturnExportRow(
    string ReturnNumber,
    string SaleNumber,
    DateTime CreatedAtLocal,
    string BranchName,
    string ProcessedByName,
    string? ApprovedByName,
    string? Reason,
    decimal Refund);

/// <summary>Summary figures come from the same service methods as the on-screen report
/// (<c>ComputeKpisAsync</c>, <c>ComputePaymentMethodsAsync</c>, <c>GetCategoryPerformanceAsync</c>);
/// renderers print them, they never re-add the detail rows.</summary>
public sealed record SalesExportData(
    ReportExportHeader Header,
    ReportKpiDto Kpis,
    IReadOnlyList<PaymentMethodBreakdownDto> PaymentMethods,
    IReadOnlyList<CategoryPerformanceDto> Categories,
    IReadOnlyList<SalesExportRow> Sales,
    IReadOnlyList<VoidedSaleExportRow> VoidedSales,
    IReadOnlyList<ReturnExportRow> Returns);

/// <summary>One delivery or pickup SCHEDULE (not a sale). <see cref="DeliveryCharge"/> and
/// <see cref="SaleTotal"/> are per-sale reference values that repeat on every schedule of the same sale —
/// never summed. <see cref="DeliveryCharge"/> and <see cref="Address"/> are null for pickups.</summary>
public sealed record FulfillmentExportRow(
    Guid SaleId,
    int SequenceNumber,
    string SaleNumber,
    string BranchName,
    DateOnly ScheduledDate,
    FulfillmentStatus Status,
    bool IsOverdue,
    string RecipientName,
    string? Address,
    string? ContactNumber,
    string? Notes,
    decimal? DeliveryCharge,
    decimal SaleTotal,
    string PaymentMethods,
    string PreparedByName,
    DateTime? CompletedAtLocal,
    DateTime? CancelledAtLocal,
    string? CancellationReason,
    CancellationDisposition? CancellationDisposition,
    DateTime CreatedAtLocal);

/// <summary>Totals are the on-screen report's own totals (<c>GetDeliveriesAsync</c>/<c>GetPickupsAsync</c>,
/// computed over distinct sales). Charge figures are null for pickups. Status counts are schedule counts.</summary>
public sealed record FulfillmentExportData(
    ReportExportHeader Header,
    FulfillmentMethod Method,
    int TotalSchedules,
    int DistinctSalesCount,
    int? FreeDeliverySalesCount,
    int? ChargedDeliverySalesCount,
    decimal? TotalDeliveryCharges,
    decimal? AverageDeliveryChargePerSale,
    int PendingCount,
    int CompletedCount,
    int CancelledCount,
    int OverdueCount,
    IReadOnlyList<FulfillmentExportRow> Rows);

public sealed record ReportExportFile(byte[] Content, string ContentType, string FileName);

/// <summary>Reads export data with the on-screen reports' own scoping and calculations. Implemented by
/// <see cref="ReportsService"/> so it reuses the private report building blocks instead of copying them.</summary>
public interface IReportExportDataSource
{
    Task<SalesExportData> GetSalesExportDataAsync(SalesExportQuery query, int maxRows, CancellationToken cancellationToken);

    Task<FulfillmentExportData> GetFulfillmentExportDataAsync(
        FulfillmentMethod method, FulfillmentExportQuery query, int maxRows, CancellationToken cancellationToken);
}

public interface IReportExcelRenderer
{
    byte[] RenderSales(SalesExportData data);

    byte[] RenderFulfillment(FulfillmentExportData data);
}

public interface IReportPdfRenderer
{
    byte[] RenderSales(SalesExportData data);

    byte[] RenderFulfillment(FulfillmentExportData data);
}

public interface IReportExportService
{
    Task<ReportExportFile> ExportSalesAsync(SalesExportQuery query, CancellationToken cancellationToken = default);

    Task<ReportExportFile> ExportFulfillmentAsync(
        FulfillmentMethod method, FulfillmentExportQuery query, CancellationToken cancellationToken = default);
}

/// <summary>Bound from configuration section <c>Reports:Export</c>.</summary>
public sealed class ReportExportOptions
{
    public const string SectionName = "Reports:Export";

    public int MaxRangeDays { get; set; } = 366;

    public int MaxExcelRows { get; set; } = 20_000;

    public int MaxPdfRows { get; set; } = 3_000;

    public int MaxConcurrentExports { get; set; } = 2;

    public int QueueTimeoutSeconds { get; set; } = 10;
}

public sealed class ReportExportException : AppException
{
    public ReportExportException(string code, string message, int statusCode)
        : base(code, message, statusCode)
    {
    }
}
