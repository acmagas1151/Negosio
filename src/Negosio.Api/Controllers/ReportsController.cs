using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Common;
using Negosio.Application.Reports;
using Negosio.Application.Reports.Export;
using Negosio.Domain.Enums;

namespace Negosio.Api.Controllers;

/// <summary>
/// Owner/Admin tenant-wide, Manager their own branch only (service-enforced — see
/// <c>ReportsService.BaseSalesAsync</c>/<c>BaseReturnsAsync</c>, same pattern as SalesController).
/// Cashier and every other role never reach these actions at all.
/// </summary>
[ApiController]
[Authorize(Policy = AuthorizationPolicies.ReportsView)]
[Route("api/reports")]
public sealed class ReportsController : ControllerBase
{
    private readonly IReportsService _reports;
    private readonly IReportExportService _exports;

    public ReportsController(IReportsService reports, IReportExportService exports)
    {
        _reports = reports;
        _exports = exports;
    }

    // ---- Exports (same policy and service-level scoping as the reports they export) ----

    [HttpGet("exports/sales")]
    [Produces(ReportExportService.XlsxContentType, ReportExportService.PdfContentType)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> ExportSales([FromQuery] SalesExportQuery query, CancellationToken cancellationToken)
        => ToFile(await _exports.ExportSalesAsync(query, cancellationToken));

    [HttpGet("exports/deliveries")]
    [Produces(ReportExportService.XlsxContentType, ReportExportService.PdfContentType)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> ExportDeliveries([FromQuery] FulfillmentExportQuery query, CancellationToken cancellationToken)
        => ToFile(await _exports.ExportFulfillmentAsync(FulfillmentMethod.Delivery, query, cancellationToken));

    [HttpGet("exports/pickups")]
    [Produces(ReportExportService.XlsxContentType, ReportExportService.PdfContentType)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> ExportPickups([FromQuery] FulfillmentExportQuery query, CancellationToken cancellationToken)
        => ToFile(await _exports.ExportFulfillmentAsync(FulfillmentMethod.Pickup, query, cancellationToken));

    private FileContentResult ToFile(ReportExportFile file)
    {
        // Business data: never cached by the browser or an intermediary.
        Response.Headers.CacheControl = "no-store";
        return File(file.Content, file.ContentType, file.FileName);
    }

    [HttpGet("overview")]
    [ProducesResponseType(typeof(ReportsOverviewDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<ReportsOverviewDto>> Overview(
        [FromQuery] ReportFilter filter, CancellationToken cancellationToken)
        => Ok(await _reports.GetOverviewAsync(filter, cancellationToken));

    [HttpGet("top-products")]
    [ProducesResponseType(typeof(IReadOnlyList<TopProductDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<TopProductDto>>> TopProducts(
        [FromQuery] ReportFilter filter, [FromQuery] int top, CancellationToken cancellationToken)
        => Ok(await _reports.GetTopProductsAsync(filter, top <= 0 ? 10 : top, cancellationToken));

    [HttpGet("categories")]
    [ProducesResponseType(typeof(IReadOnlyList<CategoryPerformanceDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<CategoryPerformanceDto>>> Categories(
        [FromQuery] ReportFilter filter, CancellationToken cancellationToken)
        => Ok(await _reports.GetCategoryPerformanceAsync(filter, cancellationToken));

    [HttpGet("deliveries")]
    [ProducesResponseType(typeof(DeliveryReportResultDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<DeliveryReportResultDto>> Deliveries(
        [FromQuery] DeliveryReportQuery query, CancellationToken cancellationToken)
        => Ok(await _reports.GetDeliveriesAsync(query, cancellationToken));

    [HttpGet("delivery-fulfillment")]
    [ProducesResponseType(typeof(DeliveryFulfillmentReportResultDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<DeliveryFulfillmentReportResultDto>> DeliveryFulfillment(
        [FromQuery] DeliveryFulfillmentReportQuery query, CancellationToken cancellationToken)
        => Ok(await _reports.GetDeliveryFulfillmentAsync(query, cancellationToken));

    [HttpGet("pickup")]
    [ProducesResponseType(typeof(PickupReportResultDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<PickupReportResultDto>> Pickups(
        [FromQuery] PickupReportQuery query, CancellationToken cancellationToken)
        => Ok(await _reports.GetPickupsAsync(query, cancellationToken));

    [HttpGet("branch-performance")]
    [ProducesResponseType(typeof(BranchPerformanceResultDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<BranchPerformanceResultDto>> BranchPerformance(
        [FromQuery] ReportFilter filter, CancellationToken cancellationToken)
        => Ok(await _reports.GetBranchPerformanceAsync(filter, cancellationToken));

    [HttpGet("register-performance")]
    [ProducesResponseType(typeof(RegisterPerformanceResultDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RegisterPerformanceResultDto>> RegisterPerformance(
        [FromQuery] ReportFilter filter, CancellationToken cancellationToken)
        => Ok(await _reports.GetRegisterPerformanceAsync(filter, cancellationToken));

    [HttpGet("register-sessions")]
    [ProducesResponseType(typeof(PagedResult<RegisterSessionReconciliationRowDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<PagedResult<RegisterSessionReconciliationRowDto>>> RegisterSessionReconciliation(
        [FromQuery] RegisterSessionReconciliationQuery query, CancellationToken cancellationToken)
        => Ok(await _reports.GetRegisterSessionReconciliationAsync(query, cancellationToken));

    [HttpGet("resto/sales")]
    [ProducesResponseType(typeof(RestoSalesReportDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoSalesReportDto>> RestoSales(
        [FromQuery] RestoReportFilter filter, CancellationToken cancellationToken)
        => Ok(await _reports.GetRestoSalesAsync(filter, cancellationToken));

    [HttpGet("resto/unpaid-closures")]
    [ProducesResponseType(typeof(RestoUnpaidClosureReportDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoUnpaidClosureReportDto>> RestoUnpaidClosures(
        [FromQuery] RestoPagedReportQuery query, CancellationToken cancellationToken)
        => Ok(await _reports.GetRestoUnpaidClosuresAsync(query, cancellationToken));

    [HttpGet("resto/waste")]
    [ProducesResponseType(typeof(RestoWasteReportDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoWasteReportDto>> RestoWaste(
        [FromQuery] RestoPagedReportQuery query, CancellationToken cancellationToken)
        => Ok(await _reports.GetRestoWasteAsync(query, cancellationToken));

    [HttpGet("cashier-performance")]
    [ProducesResponseType(typeof(CashierPerformanceResultDto), StatusCodes.Status200OK)]
    public async Task<ActionResult<CashierPerformanceResultDto>> CashierPerformance(
        [FromQuery] ReportFilter filter, CancellationToken cancellationToken)
        => Ok(await _reports.GetCashierPerformanceAsync(filter, cancellationToken));
}
