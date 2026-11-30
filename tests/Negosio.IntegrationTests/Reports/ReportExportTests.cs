using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using ClosedXML.Excel;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Negosio.Application.Delivery;
using Negosio.Application.Pos;
using Negosio.Application.Reports;
using Negosio.Application.Sales;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;
using UglyToad.PdfPig;

namespace Negosio.IntegrationTests.Reports;

/// <summary>
/// Report exports (Excel/PDF) through the real API on throw-away databases. Every workbook and PDF is parsed
/// back (ClosedXML / PdfPig) and compared with the on-screen report endpoint for the same filters.
/// </summary>
public class ReportExportTests : IntegrationTest
{
    private const string Xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    public ReportExportTests(NegosioApiFactory factory) : base(factory) { }

    private static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow.AddHours(8));

    private static string Iso(DateOnly d) => d.ToString("yyyy-MM-dd");

    private async Task<(Guid BranchId, Guid SessionId, Guid VariantId)> ArrangeAsync(decimal price = 100m, decimal stock = 500m)
    {
        var owner = await RegisterLoginAndAuthorizeAsync();
        var branchId = await GetMainBranchIdAsync(owner);
        var register = await CreateRegisterAsync(branchId);
        var session = await OpenSessionAsync(register.Id);
        var category = await CreateCategoryAsync();
        var (_, variantId) = await SeedStockedProductAsync(branchId, category.Id, sellingPrice: price, openingStock: stock);
        return (branchId, session.Id, variantId);
    }

    private Task<SaleResultDto> SellCashAsync(Guid branchId, Guid sessionId, Guid variantId, decimal qty, decimal received,
        FulfillmentMethod method = FulfillmentMethod.TakeNow, decimal deliveryCharge = 0m) =>
        CheckoutOkAsync(new CheckoutRequest(
            branchId, sessionId, Guid.NewGuid(),
            new[] { new CheckoutItemInput(variantId, qty, null) },
            new[] { new CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: received) },
            Method: method,
            DeliveryCharge: deliveryCharge));

    private async Task<HttpResponseMessage> GetAsync(string url) => await Client.GetAsync(url);

    private static async Task<XLWorkbook> ReadWorkbookAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        response.Content.Headers.ContentType!.MediaType.Should().Be(Xlsx);
        return new XLWorkbook(new MemoryStream(await response.Content.ReadAsByteArrayAsync()));
    }

    private static async Task<PdfDocument> ReadPdfAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        response.Content.Headers.ContentType!.MediaType.Should().Be("application/pdf");
        return PdfDocument.Open(await response.Content.ReadAsByteArrayAsync());
    }

    private static int ColumnOf(IXLWorksheet sheet, string header) =>
        sheet.Row(1).CellsUsed().Single(c => c.GetString() == header).Address.ColumnNumber;

    private static List<IXLRow> DataRows(IXLWorksheet sheet)
    {
        var rows = new List<IXLRow>();
        for (var r = 2; !sheet.Row(r).IsEmpty(); r++)
        {
            rows.Add(sheet.Row(r));
        }

        return rows;
    }

    private static decimal SumColumn(IXLWorksheet sheet, string header)
    {
        var col = ColumnOf(sheet, header);
        return DataRows(sheet).Sum(r => r.Cell(col).IsEmpty() ? 0m : (decimal)r.Cell(col).GetDouble());
    }

    private static object? SummaryValue(IXLWorksheet summary, string label)
    {
        var cell = summary.Column(1).CellsUsed().First(c => c.GetString() == label);
        var value = summary.Cell(cell.Address.RowNumber, 2);
        return value.DataType == XLDataType.Number ? (decimal)value.GetDouble() : value.GetString();
    }

    private static string AllText(PdfDocument pdf) =>
        string.Join("\n", pdf.GetPages().Select(p => string.Join(" ", p.GetWords().Select(w => w.Text))));

    // ---- Sales ----

    [Fact]
    public async Task Sales_xlsx_reconciles_with_the_on_screen_report_including_split_tender_void_and_return()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 100m);
        await SellCashAsync(branchId, sessionId, variantId, 1m, 100m);

        // Split tender: 2 x 100 = 200, paid 60 GCash + 140 cash (received 200, change 60).
        await CheckoutOkAsync(new CheckoutRequest(branchId, sessionId, Guid.NewGuid(),
            new[] { new CheckoutItemInput(variantId, 2m, null) },
            new[]
            {
                new CheckoutPaymentInput(PaymentMethod.GCash, Amount: 60m),
                new CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 200m),
            }));

        var voided = await SellCashAsync(branchId, sessionId, variantId, 1m, 100m);
        (await Client.PostAsJsonAsync($"/api/sales/{voided.SaleId}/void", new VoidSaleRequest("Wrong item")))
            .StatusCode.Should().Be(HttpStatusCode.OK);

        var returned = await SellCashAsync(branchId, sessionId, variantId, 1m, 100m);
        var detail = await Client.GetFromJsonAsync<SaleDetailDto>($"/api/sales/{returned.SaleId}", TestJson.Options);
        (await Client.PostAsJsonAsync($"/api/sales/{returned.SaleId}/returns",
            new CreateReturnRequest(new[] { new ReturnLineInput(detail!.Items.Single().Id, 1m) }, "Damaged", PaymentMethod.Cash, null)))
            .StatusCode.Should().Be(HttpStatusCode.Created);

        var overview = (await Client.GetFromJsonAsync<ReportsOverviewDto>("/api/reports/overview?period=Today", TestJson.Options))!;

        var response = await GetAsync("/api/reports/exports/sales?format=xlsx&period=Today");
        using var wb = await ReadWorkbookAsync(response);

        response.Content.Headers.ContentDisposition!.FileNameStar.Should().Be($"Negosio_Sales_{Iso(Today)}_to_{Iso(Today)}.xlsx");
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        wb.Worksheets.Select(w => w.Name).Should().Equal("Summary", "Sales", "Payment Breakdown", "Voided Sales", "Returns", "Categories");

        var summary = wb.Worksheet("Summary");
        SummaryValue(summary, "Net sales (includes delivery charges)").Should().Be(overview.Kpis.NetSales);
        SummaryValue(summary, "Gross sales").Should().Be(overview.Kpis.GrossSales);
        SummaryValue(summary, "Transactions").Should().Be((decimal)overview.Kpis.CompletedTransactions);
        SummaryValue(summary, "Returns (refunded)").Should().Be(overview.Kpis.Returns);
        SummaryValue(summary, "Voided sales (value, excluded above)").Should().Be(overview.Kpis.VoidedSalesValue);
        SummaryValue(summary, "Time zone").Should().Be("Asia/Manila (UTC+8)");

        var sales = wb.Worksheet("Sales");
        DataRows(sales).Should().HaveCount(overview.Kpis.CompletedTransactions, "one row per transaction; split tender is not duplicated");
        overview.Kpis.CompletedTransactions.Should().Be(3);
        SumColumn(sales, "Net (sale total)").Should().Be(overview.Kpis.NetSales);
        SumColumn(sales, "Gross").Should().Be(overview.Kpis.GrossSales);
        SumColumn(sales, "Discount").Should().Be(overview.Kpis.Discounts);
        SumColumn(sales, "Tax").Should().Be(overview.Kpis.Tax);
        foreach (var method in overview.PaymentMethods)
        {
            var header = method.Method == PaymentMethod.BankTransfer ? "Bank transfer" : method.Method.ToString();
            SumColumn(sales, header).Should().Be(method.Amount, $"the {header} column must total the payment breakdown");
        }

        SumColumn(sales, "GCash").Should().Be(60m);
        SumColumn(sales, "Cash").Should().Be(340m,
            "100 + 140 applied (change excluded) + 100 for the later-returned sale, which stays in sales and is offset by Returns");
        sales.Cell(2, ColumnOf(sales, "Net (sale total)")).Style.NumberFormat.Format.Should().Contain("₱");
        sales.Cell(2, ColumnOf(sales, "Date & time")).DataType.Should().Be(XLDataType.DateTime);
        sales.SheetView.SplitRow.Should().Be(1, "header row is frozen");
        sales.AutoFilter.IsEnabled.Should().BeTrue();

        var breakdown = wb.Worksheet("Payment Breakdown");
        DataRows(breakdown).Should().HaveCount(overview.PaymentMethods.Count);
        SumColumn(breakdown, "Payment records").Should().Be(overview.PaymentMethods.Sum(p => p.PaymentCount));

        var voidedSheet = wb.Worksheet("Voided Sales");
        DataRows(voidedSheet).Should().ContainSingle();
        SumColumn(voidedSheet, "Value").Should().Be(100m);

        var returns = wb.Worksheet("Returns");
        DataRows(returns).Should().ContainSingle();
        SumColumn(returns, "Refund").Should().Be(overview.Kpis.Returns);
    }

    [Fact]
    public async Task Sales_pdf_is_a_real_text_pdf_with_peso_sign_totals_and_page_numbers()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 1234.5m);
        await SellCashAsync(branchId, sessionId, variantId, 2m, 5000m);

        var response = await GetAsync($"/api/reports/exports/sales?format=pdf&period=Custom&fromDate={Iso(Today)}&toDate={Iso(Today)}");
        using var pdf = await ReadPdfAsync(response);

        response.Content.Headers.ContentDisposition!.FileNameStar.Should().EndWith(".pdf");
        var text = AllText(pdf);
        text.Should().Contain("₱2,469.00", "net sales printed with the peso sign and two decimals");
        text.Should().Contain("Sales report");
        text.Should().Contain("Page 1 of 1");
        text.Should().Contain("Asia/Manila");
        var page = pdf.GetPage(1);
        page.Width.Should().BeGreaterThan(page.Height, "A4 landscape");
    }

    [Fact]
    public async Task Sales_export_uses_manila_day_boundaries_and_excludes_neighbouring_days()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 10m);
        var day = Today.AddDays(-3);
        var lastSecond = await SellCashAsync(branchId, sessionId, variantId, 1m, 10m);
        var firstSecondNextDay = await SellCashAsync(branchId, sessionId, variantId, 2m, 20m);
        var firstSecond = await SellCashAsync(branchId, sessionId, variantId, 3m, 30m);

        // Manila 23:59:59 on `day` is 15:59:59 UTC; Manila 00:00:00 on `day`+1 is 16:00:00 UTC.
        var dayStartUtc = day.ToDateTime(TimeOnly.MinValue).AddHours(-8);
        await BackdateSaleCreatedAtAsync(lastSecond.SaleId, dayStartUtc.AddDays(1).AddSeconds(-1));
        await BackdateSaleCreatedAtAsync(firstSecondNextDay.SaleId, dayStartUtc.AddDays(1));
        await BackdateSaleCreatedAtAsync(firstSecond.SaleId, dayStartUtc);

        using var wb = await ReadWorkbookAsync(
            await GetAsync($"/api/reports/exports/sales?format=xlsx&period=Custom&fromDate={Iso(day)}&toDate={Iso(day)}"));

        var sales = wb.Worksheet("Sales");
        DataRows(sales).Should().HaveCount(2);
        SumColumn(sales, "Net (sale total)").Should().Be(40m, "00:00:00 and 23:59:59 are in, next day's 00:00:00 is out");
    }

    [Fact]
    public async Task Sales_export_includes_resto_origin_sales_like_the_on_screen_report()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 50m);
        var sale = await SellCashAsync(branchId, sessionId, variantId, 1m, 50m);
        await InScopeAsync(async db =>
        {
            await Microsoft.EntityFrameworkCore.RelationalDatabaseFacadeExtensions.ExecuteSqlInterpolatedAsync(
                db.Database, $"UPDATE Sales SET Origin = {(int)SaleOrigin.Resto} WHERE Id = {sale.SaleId}");
            return true;
        });

        var overview = (await Client.GetFromJsonAsync<ReportsOverviewDto>("/api/reports/overview?period=Today", TestJson.Options))!;
        using var wb = await ReadWorkbookAsync(await GetAsync("/api/reports/exports/sales?format=xlsx&period=Today"));

        var sales = wb.Worksheet("Sales");
        overview.Kpis.NetSales.Should().Be(50m);
        DataRows(sales).Single().Cell(ColumnOf(sales, "Origin")).GetString().Should().Be("Restaurant");
    }

    [Fact]
    public async Task Empty_sales_export_has_headers_and_a_no_records_note_in_both_formats()
    {
        await ArrangeAsync();

        using var wb = await ReadWorkbookAsync(await GetAsync("/api/reports/exports/sales?format=xlsx&period=Today"));
        DataRows(wb.Worksheet("Sales")).Should().BeEmpty();
        wb.Worksheet("Sales").Cell(1, 1).GetString().Should().Be("Sale #");
        wb.Worksheet("Summary").Column(1).CellsUsed().Should().Contain(c => c.GetString() == "No records for the selected filters.");

        using var pdf = await ReadPdfAsync(await GetAsync("/api/reports/exports/sales?format=pdf&period=Today"));
        pdf.NumberOfPages.Should().Be(1);
        AllText(pdf).Should().Contain("No records for the selected filters.");
    }

    // ---- Authorization, scoping, isolation ----

    [Fact]
    public async Task Only_report_roles_can_export_and_anonymous_is_rejected()
    {
        var (branchId, _, _) = await ArrangeAsync();
        var urls = new[]
        {
            "/api/reports/exports/sales?format=xlsx&period=Today",
            $"/api/reports/exports/deliveries?format=xlsx&fromDate={Iso(Today)}&toDate={Iso(Today)}",
            $"/api/reports/exports/pickups?format=pdf&fromDate={Iso(Today)}&toDate={Iso(Today)}",
        };

        foreach (var role in new[] { UserRole.Cashier, UserRole.InventoryStaff, UserRole.KitchenStaff, UserRole.Viewer })
        {
            Authorize(await AddTenantUserTokenAsync($"{role}@example.com".ToLowerInvariant(), role, branchId));
            foreach (var url in urls)
            {
                (await Client.GetAsync(url)).StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{role} on {url}");
            }
        }

        var anonymous = Factory.CreateClient();
        foreach (var url in urls)
        {
            (await anonymous.GetAsync(url)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }
    }

    [Fact]
    public async Task Manager_export_is_forced_to_their_own_branch_even_when_another_branch_is_requested()
    {
        var owner = await RegisterLoginAndAuthorizeAsync();
        var mainId = await GetMainBranchIdAsync(owner);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var category = await CreateCategoryAsync();

        var mainSession = await OpenSessionAsync((await CreateRegisterAsync(mainId, "M1", "M1")).Id);
        var (_, mainVariant) = await SeedStockedProductAsync(mainId, category.Id, sku: "MAIN", sellingPrice: 100m, openingStock: 10m);
        await SellCashAsync(mainId, mainSession.Id, mainVariant, 1m, 100m);
        (await Client.PostAsJsonAsync($"/api/register-sessions/{mainSession.Id}/close", new Negosio.Application.Registers.CloseRegisterSessionRequest(1100m)))
            .EnsureSuccessStatusCode();

        var bgcSession = await OpenSessionAsync((await CreateRegisterAsync(bgc.Id, "B1", "B1")).Id);
        var (_, bgcVariant) = await SeedStockedProductAsync(bgc.Id, category.Id, sku: "BGC", sellingPrice: 150m, openingStock: 10m);
        await SellCashAsync(bgc.Id, bgcSession.Id, bgcVariant, 1m, 150m);

        Authorize(await AddTenantUserTokenAsync("mgr@example.com", UserRole.Manager, mainId));
        using var wb = await ReadWorkbookAsync(await GetAsync($"/api/reports/exports/sales?format=xlsx&period=Today&branchId={bgc.Id}"));

        var sales = wb.Worksheet("Sales");
        DataRows(sales).Should().ContainSingle();
        SumColumn(sales, "Net (sale total)").Should().Be(100m, "a Manager is always forced to their own branch");
        SummaryValue(wb.Worksheet("Summary"), "Branch").Should().Be("Main Branch");
    }

    [Fact]
    public async Task Another_tenants_branch_id_never_exposes_that_tenants_data()
    {
        var (branchA, sessionA, variantA) = await ArrangeAsync(price: 100m);
        await SellCashAsync(branchA, sessionA, variantA, 1m, 100m);

        await RegisterLoginAndAuthorizeAsync(NewRegisterRequest(businessName: "Other Shop", email: "olivia@example.com", branchCode: "OTH"));

        var response = await GetAsync($"/api/reports/exports/sales?format=xlsx&period=Today&branchId={branchA}");
        if (response.StatusCode == HttpStatusCode.OK)
        {
            using var wb = new XLWorkbook(new MemoryStream(await response.Content.ReadAsByteArrayAsync()));
            DataRows(wb.Worksheet("Sales")).Should().BeEmpty("tenant B must never see tenant A's sales");
        }
        else
        {
            ((int)response.StatusCode).Should().BeInRange(400, 404);
        }
    }

    // ---- Validation and limits ----

    [Fact]
    public async Task Invalid_ranges_are_rejected_with_a_clear_error()
    {
        await ArrangeAsync();

        var tooLong = await GetAsync($"/api/reports/exports/sales?format=xlsx&period=Custom&fromDate={Iso(Today.AddDays(-400))}&toDate={Iso(Today)}");
        tooLong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await tooLong.Content.ReadAsStringAsync()).Should().Contain("EXPORT_RANGE_INVALID");

        var reversed = await GetAsync($"/api/reports/exports/deliveries?format=xlsx&fromDate={Iso(Today)}&toDate={Iso(Today.AddDays(-1))}");
        reversed.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var missing = await GetAsync("/api/reports/exports/pickups?format=pdf");
        missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await missing.Content.ReadAsStringAsync()).Should().Contain("EXPORT_RANGE_INVALID");
    }

    [Fact]
    public async Task Over_limit_export_is_refused_with_the_row_count_never_truncated()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 10m);
        for (var i = 0; i < 3; i++)
        {
            await SellCashAsync(branchId, sessionId, variantId, 1m, 10m);
        }

        using var limited = Factory.WithWebHostBuilder(b => b.ConfigureAppConfiguration((_, c) =>
            c.AddInMemoryCollection(new Dictionary<string, string?> { ["Reports:Export:MaxExcelRows"] = "2" })));
        var client = limited.CreateClient();
        client.DefaultRequestHeaders.Authorization = Client.DefaultRequestHeaders.Authorization;

        var response = await client.GetAsync("/api/reports/exports/sales?format=xlsx&period=Today");

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        var body = await response.Content.ReadAsStringAsync();
        body.Should().Contain("EXPORT_TOO_LARGE").And.Contain("3 rows").And.Contain("limit is 2");
    }

    // ---- Deliveries / Pickups ----

    private async Task<Guid> SellForDeliveryAsync(Guid branchId, Guid sessionId, Guid variantId, decimal charge, DateOnly date,
        string recipient = "Juan Dela Cruz", string address = "123 Ayala Ave, Makati", string? notes = null)
    {
        var sale = await SellCashAsync(branchId, sessionId, variantId, 1m, 100m + charge, FulfillmentMethod.Delivery, charge);
        var res = await Client.PostAsJsonAsync($"/api/sales/{sale.SaleId}/delivery-receipts",
            new CreateDeliveryReceiptRequest(date, recipient, address, "0917 000 0000", notes));
        res.StatusCode.Should().Be(HttpStatusCode.Created, await res.Content.ReadAsStringAsync());
        return (await res.Content.ReadFromJsonAsync<FulfillmentScheduleDto>(TestJson.Options))!.Id;
    }

    [Fact]
    public async Task Deliveries_export_contains_every_row_beyond_ui_paging_and_matches_report_totals()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 100m);
        for (var i = 0; i < 101; i++)
        {
            await SellForDeliveryAsync(branchId, sessionId, variantId, i % 2 == 0 ? 50m : 0m, Today);
        }

        var report = (await Client.GetFromJsonAsync<DeliveryReportResultDto>(
            $"/api/reports/deliveries?fromDate={Iso(Today)}&toDate={Iso(Today)}&pageSize=100", TestJson.Options))!;
        report.Page.Items.Should().HaveCount(100, "the screen pages at 100");

        using var wb = await ReadWorkbookAsync(
            await GetAsync($"/api/reports/exports/deliveries?format=xlsx&fromDate={Iso(Today)}&toDate={Iso(Today)}"));
        var schedules = wb.Worksheet("Schedules");
        DataRows(schedules).Should().HaveCount(101);
        var summary = wb.Worksheet("Summary");
        SummaryValue(summary, "Schedules").Should().Be((decimal)report.Totals.TotalSchedules);
        SummaryValue(summary, "Total delivery charges (each sale once)").Should().Be(report.Totals.TotalDeliveryCharges);
        report.Totals.TotalDeliveryCharges.Should().Be(51 * 50m);

        using var pdf = await ReadPdfAsync(
            await GetAsync($"/api/reports/exports/deliveries?format=pdf&fromDate={Iso(Today)}&toDate={Iso(Today)}"));
        pdf.NumberOfPages.Should().BeGreaterThan(1);
        foreach (var page in pdf.GetPages())
        {
            string.Join(" ", page.GetWords().Select(w => w.Text)).Should().Contain("Recipient", $"page {page.Number} repeats the table header");
        }

        AllText(pdf).Should().Contain($"Page {pdf.NumberOfPages} of {pdf.NumberOfPages}");
    }

    [Fact]
    public async Task Replacement_schedule_adds_a_row_but_the_sale_and_its_charge_count_once()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 100m);
        var firstId = await SellForDeliveryAsync(branchId, sessionId, variantId, 80m, Today);
        var cancel = await Client.PostAsJsonAsync($"/api/delivery-receipts/{firstId}/cancel",
            new CancelDeliveryRequest("Customer away", CancellationDisposition.DeliverLater, null,
                new DeliveryReplacementInput(Today.AddDays(1), "Juan Dela Cruz", "123 Ayala Ave, Makati", null, null)));
        cancel.StatusCode.Should().Be(HttpStatusCode.OK, await cancel.Content.ReadAsStringAsync());

        using var wb = await ReadWorkbookAsync(
            await GetAsync($"/api/reports/exports/deliveries?format=xlsx&fromDate={Iso(Today)}&toDate={Iso(Today.AddDays(1))}"));

        var summary = wb.Worksheet("Summary");
        SummaryValue(summary, "Schedules").Should().Be(2m);
        SummaryValue(summary, "Distinct sales").Should().Be(1m);
        SummaryValue(summary, "Total delivery charges (each sale once)").Should().Be(80m);
        SummaryValue(summary, "Cancelled").Should().Be(1m);

        var schedules = wb.Worksheet("Schedules");
        DataRows(schedules).Should().HaveCount(2);
        DataRows(schedules).Select(r => r.Cell(ColumnOf(schedules, "Cancellation disposition")).GetString())
            .Should().Contain("Deliver later");
    }

    [Fact]
    public async Task Formula_like_and_special_text_stays_literal_text_in_excel_and_renders_in_pdf()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 100m);
        var longNote = new string('x', 900) + " end";
        await SellForDeliveryAsync(branchId, sessionId, variantId, 0m, Today,
            recipient: "=HYPERLINK(\"http://evil.example\",\"click\")",
            address: "+63 Street & <Niño> \"Q\" 'apostrophe'",
            notes: "@SUM(A1) " + longNote);
        await SellForDeliveryAsync(branchId, sessionId, variantId, 0m, Today, recipient: "-2+3", notes: "Señora Peña");

        var response = await GetAsync($"/api/reports/exports/deliveries?format=xlsx&fromDate={Iso(Today)}&toDate={Iso(Today)}");
        var bytes = await response.Content.ReadAsByteArrayAsync();
        using var wb = new XLWorkbook(new MemoryStream(bytes));
        var schedules = wb.Worksheet("Schedules");
        var recipientCol = ColumnOf(schedules, "Recipient");
        var recipients = DataRows(schedules).Select(r => r.Cell(recipientCol)).ToList();

        recipients.Should().OnlyContain(c => c.DataType == XLDataType.Text && !c.HasFormula && c.Style.IncludeQuotePrefix);
        recipients.Select(c => c.GetString()).Should().Contain("=HYPERLINK(\"http://evil.example\",\"click\")").And.Contain("-2+3");
        DataRows(schedules).Select(r => r.Cell(ColumnOf(schedules, "Address")).GetString())
            .Should().Contain("+63 Street & <Niño> \"Q\" 'apostrophe'");
        DataRows(schedules).Select(r => r.Cell(ColumnOf(schedules, "Notes")).GetString())
            .Should().Contain("@SUM(A1) " + longNote);

        using (var zip = new ZipArchive(new MemoryStream(bytes)))
        {
            foreach (var entry in zip.Entries.Where(e => e.FullName.StartsWith("xl/worksheets/", StringComparison.Ordinal)))
            {
                using var reader = new StreamReader(entry.Open(), Encoding.UTF8);
                var xml = await reader.ReadToEndAsync();
                xml.Should().NotContain("<f>").And.NotContain("<f ", $"{entry.FullName} must not contain formulas");
            }
        }

        using var pdf = await ReadPdfAsync(
            await GetAsync($"/api/reports/exports/deliveries?format=pdf&fromDate={Iso(Today)}&toDate={Iso(Today)}"));
        var text = AllText(pdf);
        text.Should().Contain("Peña").And.Contain("<Niño>");
    }

    [Fact]
    public async Task Pickups_export_filters_by_scheduled_date_and_status_without_charges()
    {
        var (branchId, sessionId, variantId) = await ArrangeAsync(price: 100m);
        foreach (var date in new[] { Today, Today.AddDays(2) })
        {
            var sale = await SellCashAsync(branchId, sessionId, variantId, 1m, 100m, FulfillmentMethod.Pickup);
            (await Client.PostAsJsonAsync($"/api/sales/{sale.SaleId}/pickups",
                new CreatePickupRequest(date, "Maria Clara", "0917 111 2222", null))).StatusCode.Should().Be(HttpStatusCode.Created);
        }

        using var wb = await ReadWorkbookAsync(await GetAsync(
            $"/api/reports/exports/pickups?format=xlsx&fromDate={Iso(Today)}&toDate={Iso(Today)}&status=Pending"));

        var schedules = wb.Worksheet("Schedules");
        DataRows(schedules).Should().ContainSingle("the other pickup is scheduled outside the range");
        schedules.Row(1).CellsUsed().Select(c => c.GetString()).Should().NotContain(h => h.StartsWith("Delivery charge") || h == "Address");
        schedules.Cell(2, ColumnOf(schedules, "Scheduled")).DataType.Should().Be(XLDataType.DateTime);
        SummaryValue(wb.Worksheet("Summary"), "Status").Should().Be("Pending");
        SummaryValue(wb.Worksheet("Summary"), "Date basis").Should().BeOfType<string>().Which.Should().StartWith("Scheduled pickup date");
    }
}
