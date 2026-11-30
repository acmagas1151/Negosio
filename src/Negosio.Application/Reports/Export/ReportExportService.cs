using Microsoft.Extensions.Options;
using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Reports.Export;

/// <summary>Process-wide cap on concurrent export generation (singleton). Exports are synchronous and held
/// in memory, so this bounds CPU/memory use rather than queueing work in the background.</summary>
public sealed class ReportExportGate
{
    private readonly SemaphoreSlim _slots;

    public ReportExportGate(IOptions<ReportExportOptions> options)
    {
        _slots = new SemaphoreSlim(Math.Max(1, options.Value.MaxConcurrentExports));
    }

    public async Task<IDisposable?> TryEnterAsync(TimeSpan wait, CancellationToken cancellationToken)
        => await _slots.WaitAsync(wait, cancellationToken) ? new Releaser(_slots) : null;

    private sealed class Releaser(SemaphoreSlim slots) : IDisposable
    {
        private int _released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _released, 1) == 0)
            {
                slots.Release();
            }
        }
    }
}

/// <summary>
/// Orchestrates one export: validates the requested range, enforces the size and concurrency limits,
/// reads the data through <see cref="IReportExportDataSource"/> (same scoping/calculations as the on-screen
/// report) and hands it to the format renderer. Never truncates: an over-limit export is refused.
/// </summary>
public sealed class ReportExportService : IReportExportService
{
    public const string XlsxContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    public const string PdfContentType = "application/pdf";

    private readonly IReportExportDataSource _data;
    private readonly IReportExcelRenderer _excel;
    private readonly IReportPdfRenderer _pdf;
    private readonly IReportPeriodResolver _periods;
    private readonly ReportExportGate _gate;
    private readonly ReportExportOptions _options;

    public ReportExportService(
        IReportExportDataSource data,
        IReportExcelRenderer excel,
        IReportPdfRenderer pdf,
        IReportPeriodResolver periods,
        ReportExportGate gate,
        IOptions<ReportExportOptions> options)
    {
        _data = data;
        _excel = excel;
        _pdf = pdf;
        _periods = periods;
        _gate = gate;
        _options = options.Value;
    }

    public async Task<ReportExportFile> ExportSalesAsync(SalesExportQuery query, CancellationToken cancellationToken = default)
    {
        RequireFormat(query.Format);
        var range = _periods.Resolve(query.Period, query.FromDate, query.ToDate);
        var days = (int)Math.Round((range.ToUtc - range.FromUtc).TotalDays);
        RequireRangeWithinLimit(days);

        using var slot = await EnterAsync(cancellationToken);
        var data = await _data.GetSalesExportDataAsync(query, MaxRows(query.Format), cancellationToken);
        var content = query.Format == ReportExportFormat.Pdf ? _pdf.RenderSales(data) : _excel.RenderSales(data);
        return BuildFile(content, "Sales", data.Header.FromDate, data.Header.ToDate, query.Format);
    }

    public async Task<ReportExportFile> ExportFulfillmentAsync(
        FulfillmentMethod method, FulfillmentExportQuery query, CancellationToken cancellationToken = default)
    {
        if (method is not (FulfillmentMethod.Delivery or FulfillmentMethod.Pickup))
        {
            throw new ReportExportException(ErrorCodes.ExportRangeInvalid, "Only delivery and pickup reports can be exported.", 400);
        }

        RequireFormat(query.Format);
        if (query.FromDate is null || query.ToDate is null)
        {
            throw new ReportExportException(ErrorCodes.ExportRangeInvalid, "Choose both a From and a To date.", 400);
        }

        if (query.ToDate < query.FromDate)
        {
            throw new ReportExportException(ErrorCodes.ExportRangeInvalid, "The To date cannot be before the From date.", 400);
        }

        RequireRangeWithinLimit(query.ToDate.Value.DayNumber - query.FromDate.Value.DayNumber + 1);

        using var slot = await EnterAsync(cancellationToken);
        var data = await _data.GetFulfillmentExportDataAsync(method, query, MaxRows(query.Format), cancellationToken);
        var content = query.Format == ReportExportFormat.Pdf ? _pdf.RenderFulfillment(data) : _excel.RenderFulfillment(data);
        return BuildFile(content, method == FulfillmentMethod.Delivery ? "Deliveries" : "Pickups",
            query.FromDate.Value, query.ToDate.Value, query.Format);
    }

    /// <summary><c>Negosio_Sales_2026-11-01_to_2026-11-30.xlsx</c> — the frontend builds the same name as a fallback.</summary>
    public static string BuildFileName(string reportName, DateOnly from, DateOnly to, ReportExportFormat format) =>
        $"Negosio_{reportName}_{from:yyyy-MM-dd}_to_{to:yyyy-MM-dd}.{(format == ReportExportFormat.Pdf ? "pdf" : "xlsx")}";

    private static ReportExportFile BuildFile(byte[] content, string reportName, DateOnly from, DateOnly to, ReportExportFormat format) =>
        new(content,
            format == ReportExportFormat.Pdf ? PdfContentType : XlsxContentType,
            BuildFileName(reportName, from, to, format));

    private int MaxRows(ReportExportFormat format) =>
        format == ReportExportFormat.Pdf ? _options.MaxPdfRows : _options.MaxExcelRows;

    private static void RequireFormat(ReportExportFormat format)
    {
        if (!Enum.IsDefined(format))
        {
            throw new ReportExportException(ErrorCodes.ValidationFailed, "Choose Excel (xlsx) or PDF (pdf).", 400);
        }
    }

    private void RequireRangeWithinLimit(int days)
    {
        if (days > _options.MaxRangeDays)
        {
            throw new ReportExportException(
                ErrorCodes.ExportRangeInvalid,
                $"An export can cover at most {_options.MaxRangeDays} days; the selected range has {days}. Choose a shorter range.",
                400);
        }
    }

    private async Task<IDisposable> EnterAsync(CancellationToken cancellationToken) =>
        await _gate.TryEnterAsync(TimeSpan.FromSeconds(Math.Max(0, _options.QueueTimeoutSeconds)), cancellationToken)
        ?? throw new ReportExportException(
            ErrorCodes.ExportBusy, "Other exports are being prepared right now. Please try again in a moment.", 503);
}

/// <summary>Raised by the data source when the matching rows exceed the format's limit.</summary>
public static class ReportExportLimits
{
    public static ReportExportException TooLarge(int rows, int limit, ReportExportFormat format) =>
        new(ErrorCodes.ExportTooLarge,
            $"This export has {rows:N0} rows; the {(format == ReportExportFormat.Pdf ? "PDF" : "Excel")} limit is {limit:N0}. Choose a shorter date range or narrower filters.",
            422);

    public static ReportExportException DataChanged() =>
        new(ErrorCodes.ExportDataChanged,
            "The report data changed while the export was being prepared. Please try again.",
            409);
}
