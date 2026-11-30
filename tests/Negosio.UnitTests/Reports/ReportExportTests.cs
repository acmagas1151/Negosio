using FluentAssertions;
using Microsoft.Extensions.Options;
using Negosio.Application.Common;
using Negosio.Application.Reports;
using Negosio.Application.Reports.Export;
using Negosio.Domain.Enums;

namespace Negosio.UnitTests.Reports;

public class ReportExportConsistencyTests
{
    private static SalesExportRow Sale(decimal net, params (PaymentMethod Method, decimal Amount)[] payments) =>
        new("S-1", DateTime.Today, "Main", "R1", "Ana", SaleOrigin.Retail, SaleStatus.Completed, 1m, net, 0m, 0m, 0m, net,
            payments.ToDictionary(p => p.Method, p => p.Amount), string.Empty);

    private static ReportKpiDto Kpis(decimal net, int count, decimal items) =>
        new(net, 0m, 0m, net, 0m, net, count, count == 0 ? 0m : net / count, items, 0, 0m, 0);

    [Fact]
    public void Matching_detail_and_summary_with_split_tender_is_consistent()
    {
        var rows = new[] { Sale(100m, (PaymentMethod.Cash, 100m)), Sale(200m, (PaymentMethod.Cash, 140m), (PaymentMethod.GCash, 60m)) };
        var methods = new[] { new PaymentMethodBreakdownDto(PaymentMethod.Cash, 240m, 2, 80m), new PaymentMethodBreakdownDto(PaymentMethod.GCash, 60m, 1, 20m) };

        ReportExportConsistency.SalesMatch(Kpis(300m, 2, 2m), methods, rows, [], []).Should().BeTrue();
    }

    [Fact]
    public void A_sale_committed_between_summary_and_detail_reads_is_detected()
    {
        var rows = new[] { Sale(100m, (PaymentMethod.Cash, 100m)), Sale(50m, (PaymentMethod.Cash, 50m)) };
        var methods = new[] { new PaymentMethodBreakdownDto(PaymentMethod.Cash, 100m, 1, 100m) };

        ReportExportConsistency.SalesMatch(Kpis(100m, 1, 1m), methods, rows, [], []).Should().BeFalse();
    }

    [Fact]
    public void A_payment_method_total_that_differs_from_the_breakdown_is_detected()
    {
        var rows = new[] { Sale(100m, (PaymentMethod.Cash, 100m)) };
        var methods = new[] { new PaymentMethodBreakdownDto(PaymentMethod.Card, 100m, 1, 100m) };

        ReportExportConsistency.SalesMatch(Kpis(100m, 1, 1m), methods, rows, [], []).Should().BeFalse();
    }

    private static FulfillmentExportRow Schedule(Guid saleId, decimal charge) =>
        new(saleId, 1, "S-1", "Main", DateOnly.FromDateTime(DateTime.Today), FulfillmentStatus.Pending, false, "Juan", "Addr",
            null, null, charge, 500m, "Cash", "Kate", null, null, null, null, DateTime.Today);

    [Fact]
    public void Replacement_schedules_count_the_sale_and_its_charge_once()
    {
        var sale = Guid.NewGuid();
        var rows = new[] { Schedule(sale, 80m), Schedule(sale, 80m), Schedule(Guid.NewGuid(), 0m) };

        ReportExportConsistency.FulfillmentMatch(FulfillmentMethod.Delivery, 3, 2, 80m, rows).Should().BeTrue();
        ReportExportConsistency.FulfillmentMatch(FulfillmentMethod.Delivery, 3, 2, 160m, rows)
            .Should().BeFalse("a per-row charge sum would double count the rescheduled sale");
        ReportExportConsistency.FulfillmentMatch(FulfillmentMethod.Delivery, 4, 2, 80m, rows).Should().BeFalse();
    }
}

public class ReportExportServiceTests
{
    private sealed class FakeData : IReportExportDataSource
    {
        public int Calls;
        public TaskCompletionSource? Hold;

        public async Task<SalesExportData> GetSalesExportDataAsync(SalesExportQuery query, int maxRows, CancellationToken cancellationToken)
        {
            Calls++;
            if (Hold is not null)
            {
                await Hold.Task;
            }

            var header = new ReportExportHeader("Shop", "Sales report", new DateOnly(2026, 11, 1), new DateOnly(2026, 11, 30), "basis", "tz",
                DateTime.Now, "me", []);
            return new SalesExportData(header, new ReportKpiDto(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), [], [], [], [], []);
        }

        public Task<FulfillmentExportData> GetFulfillmentExportDataAsync(
            FulfillmentMethod method, FulfillmentExportQuery query, int maxRows, CancellationToken cancellationToken)
        {
            Calls++;
            var header = new ReportExportHeader("Shop", "Deliveries", query.FromDate!.Value, query.ToDate!.Value, "basis", "tz", DateTime.Now, "me", []);
            return Task.FromResult(new FulfillmentExportData(header, method, 0, 0, null, null, null, null, 0, 0, 0, 0, []));
        }
    }

    private sealed class FakeRenderer : IReportExcelRenderer, IReportPdfRenderer
    {
        public byte[] RenderSales(SalesExportData data) => [1];

        public byte[] RenderFulfillment(FulfillmentExportData data) => [2];
    }

    private static ReportExportService Service(FakeData data, ReportExportOptions? options = null, ReportExportGate? gate = null)
    {
        var opts = Options.Create(options ?? new ReportExportOptions());
        var renderer = new FakeRenderer();
        var resolver = new ReportPeriodResolver(new FixedTimeProvider(new DateTimeOffset(2026, 11, 30, 4, 0, 0, TimeSpan.Zero)));
        return new ReportExportService(data, renderer, renderer, resolver, gate ?? new ReportExportGate(opts), opts);
    }

    private static readonly DateOnly From = new(2026, 11, 1);
    private static readonly DateOnly To = new(2026, 11, 30);

    [Fact]
    public async Task Builds_the_documented_file_name_and_content_type()
    {
        var file = await Service(new FakeData()).ExportSalesAsync(
            new SalesExportQuery(ReportPeriod.Custom, From, To, null, null, null, ReportExportFormat.Xlsx));

        file.FileName.Should().Be("Negosio_Sales_2026-11-01_to_2026-11-30.xlsx");
        file.ContentType.Should().Be(ReportExportService.XlsxContentType);

        var pdf = await Service(new FakeData()).ExportFulfillmentAsync(FulfillmentMethod.Delivery,
            new FulfillmentExportQuery(From, To, null, null, null, ReportExportFormat.Pdf));
        pdf.FileName.Should().Be("Negosio_Deliveries_2026-11-01_to_2026-11-30.pdf");
        pdf.ContentType.Should().Be("application/pdf");
    }

    [Fact]
    public async Task A_range_longer_than_the_limit_is_rejected_before_reading_data()
    {
        var data = new FakeData();
        var act = () => Service(data).ExportFulfillmentAsync(FulfillmentMethod.Pickup,
            new FulfillmentExportQuery(From.AddDays(-400), To, null, null, null, ReportExportFormat.Xlsx));

        (await act.Should().ThrowAsync<ReportExportException>()).Which.Code.Should().Be(ErrorCodes.ExportRangeInvalid);
        data.Calls.Should().Be(0);
    }

    [Fact]
    public async Task Exactly_the_maximum_range_is_allowed()
    {
        var options = new ReportExportOptions { MaxRangeDays = 30 };
        var file = await Service(new FakeData(), options).ExportFulfillmentAsync(FulfillmentMethod.Pickup,
            new FulfillmentExportQuery(From, To, null, null, null, ReportExportFormat.Xlsx));
        file.Content.Should().Equal(2);
    }

    [Fact]
    public async Task When_every_export_slot_is_busy_the_request_gets_a_clear_busy_error()
    {
        var options = new ReportExportOptions { MaxConcurrentExports = 1, QueueTimeoutSeconds = 0 };
        var gate = new ReportExportGate(Options.Create(options));
        var slow = new FakeData { Hold = new TaskCompletionSource() };
        var first = Service(slow, options, gate).ExportSalesAsync(
            new SalesExportQuery(ReportPeriod.Custom, From, To, null, null, null, ReportExportFormat.Pdf));

        var act = () => Service(new FakeData(), options, gate).ExportSalesAsync(
            new SalesExportQuery(ReportPeriod.Custom, From, To, null, null, null, ReportExportFormat.Pdf));
        var error = (await act.Should().ThrowAsync<ReportExportException>()).Which;
        error.Code.Should().Be(ErrorCodes.ExportBusy);
        error.StatusCode.Should().Be(503);

        slow.Hold.SetResult();
        await first;
        var after = await Service(new FakeData(), options, gate).ExportSalesAsync(
            new SalesExportQuery(ReportPeriod.Custom, From, To, null, null, null, ReportExportFormat.Pdf));
        after.Content.Should().Equal(new byte[] { 1 }, "the slot is released after the first export finishes");
    }

    [Fact]
    public void Too_large_and_data_changed_errors_carry_clear_codes_and_statuses()
    {
        var tooLarge = ReportExportLimits.TooLarge(25_312, 20_000, ReportExportFormat.Xlsx);
        tooLarge.StatusCode.Should().Be(422);
        tooLarge.Message.Should().Contain("25,312").And.Contain("20,000").And.Contain("Excel");

        var changed = ReportExportLimits.DataChanged();
        changed.StatusCode.Should().Be(409);
        changed.Code.Should().Be(ErrorCodes.ExportDataChanged);
    }
}
