using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Reports;
using Negosio.Application.Sales;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;
using Negosio.IntegrationTests.Resto;

namespace Negosio.IntegrationTests.Reports;

/// <summary>RestoPOS reports (M6): sales by service type, unpaid closures, recorded waste, and proof that the
/// existing KPI reports already include Resto sales without being changed.</summary>
public class RestoReportsTests : RestoReportTestBase
{
    public RestoReportsTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private static RestoServiceTypeSalesDto Row(RestoSalesReportDto r, RestoSalesAttribution type) =>
        r.ByServiceType.Single(x => x.ServiceType == type);

    // ---- Existing reports include Resto sales unchanged -------------------------------------------

    [Fact]
    public async Task Existing_overview_and_performance_reports_include_resto_sales_and_ignore_open_and_unpaid_orders()
    {
        var w = await BuildWorldAsync();
        var payo = await GetSaleAsync(w.PayoSaleId);
        var bill = await GetSaleAsync(w.BillOutSaleId);
        var retail = await GetSaleAsync(w.RetailSaleId);
        var expectedNet = payo.Sale.GrandTotal + bill.Sale.GrandTotal + retail.Sale.GrandTotal;

        var overview = await GetReportAsync<ReportsOverviewDto>("/api/reports/overview?period=Today");
        overview.Kpis.NetSales.Should().Be(expectedNet);
        overview.Kpis.CompletedTransactions.Should().Be(3); // payo + bill-out + retail; open order, unpaid closure, voided sale excluded
        overview.Kpis.VoidedSalesCount.Should().Be(1);
        overview.Kpis.GrossSales.Should().Be(payo.Subtotal + bill.Subtotal + retail.Subtotal);
        overview.PaymentMethods.Sum(p => p.Amount).Should().Be(expectedNet);

        var branch = await GetReportAsync<BranchPerformanceResultDto>("/api/reports/branch-performance?period=Today");
        branch.Rows.Single().NetSales.Should().Be(expectedNet);

        var register = await GetReportAsync<RegisterPerformanceResultDto>("/api/reports/register-performance?period=Today");
        register.Rows.Single().NetSales.Should().Be(expectedNet);

        var cashier = await GetReportAsync<CashierPerformanceResultDto>("/api/reports/cashier-performance?period=Today");
        cashier.Rows.Single().NetSales.Should().Be(expectedNet);
    }

    [Fact]
    public async Task Overview_net_sales_equals_resto_net_plus_retail_net()
    {
        var w = await BuildWorldAsync();
        var retail = await GetSaleAsync(w.RetailSaleId);

        var overview = await GetReportAsync<ReportsOverviewDto>("/api/reports/overview?period=Today");
        var resto = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");

        overview.Kpis.NetSales.Should().Be(resto.Totals.NetSales + retail.Sale.GrandTotal);
        overview.Kpis.CompletedTransactions.Should().Be(resto.Totals.Transactions + 1);
    }

    // ---- Resto sales ------------------------------------------------------------------------------

    [Fact]
    public async Task Sales_report_splits_both_service_types_and_reconciles_to_totals_and_payments()
    {
        var w = await BuildWorldAsync();
        var payo = await GetSaleAsync(w.PayoSaleId);
        var bill = await GetSaleAsync(w.BillOutSaleId);

        var report = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");

        report.ByServiceType.Select(r => r.ServiceType).Should().Equal(
            RestoSalesAttribution.PayAsYouOrder, RestoSalesAttribution.BillOut, RestoSalesAttribution.Unattributed);

        var payoRow = Row(report, RestoSalesAttribution.PayAsYouOrder).Kpis;
        payoRow.Transactions.Should().Be(1);
        payoRow.NetSales.Should().Be(payo.Sale.GrandTotal);
        payoRow.GrossSales.Should().Be(payo.Subtotal);
        payoRow.ItemsSold.Should().Be(2m);
        payoRow.AverageBill.Should().Be(payo.Sale.GrandTotal);

        var billRow = Row(report, RestoSalesAttribution.BillOut).Kpis;
        billRow.Transactions.Should().Be(1);
        billRow.NetSales.Should().Be(bill.Sale.GrandTotal);
        billRow.Discounts.Should().Be(bill.DiscountTotal).And.BeGreaterThan(0m);
        billRow.ItemsSold.Should().Be(4m);
        billRow.VoidedSalesCount.Should().Be(1); // the voided Bill-Out sale

        Row(report, RestoSalesAttribution.Unattributed).Kpis.Transactions.Should().Be(0);

        // Totals are the sum of the rows and of the underlying sales.
        report.Totals.Transactions.Should().Be(2);
        report.Totals.NetSales.Should().Be(payo.Sale.GrandTotal + bill.Sale.GrandTotal);
        report.Totals.GrossSales.Should().Be(report.ByServiceType.Sum(r => r.Kpis.GrossSales));
        report.Totals.Discounts.Should().Be(report.ByServiceType.Sum(r => r.Kpis.Discounts));
        report.Totals.Tax.Should().Be(report.ByServiceType.Sum(r => r.Kpis.Tax));
        report.Totals.NetSales.Should().Be(report.ByServiceType.Sum(r => r.Kpis.NetSales));
        report.Totals.ItemsSold.Should().Be(report.ByServiceType.Sum(r => r.Kpis.ItemsSold));
        report.Totals.VoidedSalesCount.Should().Be(1);
        report.Totals.VoidedSalesValue.Should().Be(report.ByServiceType.Sum(r => r.Kpis.VoidedSalesValue));

        // Payment.Amount is the amount APPLIED to the bill: change is excluded, split tender counts once per method.
        report.PaymentMethods.Sum(p => p.Amount).Should().Be(report.Totals.NetSales);
        report.PaymentMethods.Single(p => p.Method == PaymentMethod.Card).PaymentCount.Should().Be(1);
        report.PaymentMethods.Sum(p => p.PaymentCount).Should().Be(3); // payo cash, bill-out cash + card
        report.Totals.Transactions.Should().Be(2); // never derived from payments

        report.IntegrityIssues.MissingOrderLinkSales.Should().Be(0);
        report.IntegrityIssues.DuplicateOrderLinkSales.Should().Be(0);
    }

    [Fact]
    public async Task Open_unpaid_and_cancelled_orders_never_count_as_sales_or_payments()
    {
        var w = await BuildWorldAsync();
        var before = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");

        // Another open order with released items changes nothing.
        var extra = await OpenPayoOrderAsync(w.Setup);
        extra = await AddRoundAsync(extra);
        await AddItemWithAsync(extra, extra.Rounds.Single().Id, w.Setup, 5m, Array.Empty<Guid>());

        var after = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");
        after.Totals.Should().Be(before.Totals);
        after.PaymentMethods.Sum(p => p.Amount).Should().Be(before.PaymentMethods.Sum(p => p.Amount));
    }

    [Fact]
    public async Task Settlement_retry_with_same_key_still_yields_one_sale()
    {
        var setup = await SetupBillOutAsync(20m);
        var order = await OpenPayoOrderAsync(setup);
        order = await AddRoundAsync(order);
        order = await AddItemWithAsync(order, order.Rounds.Single().Id, setup, 1m, Array.Empty<Guid>());
        var key = Guid.NewGuid();
        var body = new Negosio.Application.Resto.SettleRestoOrderRequest(
            order.RowVersion, key, setup.SessionId,
            new[] { new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 500m) });
        (await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/settle", body)).EnsureSuccessStatusCode();
        (await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/settle", body)).EnsureSuccessStatusCode();

        var report = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");
        report.Totals.Transactions.Should().Be(1);
    }

    [Fact]
    public async Task Missing_or_duplicate_order_links_land_in_unattributed_and_never_lose_revenue()
    {
        var w = await BuildWorldAsync();
        var healthy = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");

        // Missing link: the PAYO order loses its SaleId.
        await InScopeAsync(async db =>
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE RestoOrders SET SaleId = NULL WHERE Id = {w.PayoOrderId}");
            return true;
        });
        var missing = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");
        missing.Totals.Should().Be(healthy.Totals);
        missing.Totals.NetSales.Should().Be(healthy.Totals.NetSales);
        Row(missing, RestoSalesAttribution.PayAsYouOrder).Kpis.Transactions.Should().Be(0);
        Row(missing, RestoSalesAttribution.Unattributed).Kpis.Transactions.Should().Be(1);
        Row(missing, RestoSalesAttribution.Unattributed).Kpis.NetSales.Should().Be(
            Row(healthy, RestoSalesAttribution.PayAsYouOrder).Kpis.NetSales);
        missing.IntegrityIssues.MissingOrderLinkSales.Should().Be(1);
        missing.ByServiceType.Sum(r => r.Kpis.NetSales).Should().Be(missing.Totals.NetSales);

        // Duplicate link: restore the PAYO link, then point the open order at the Bill-Out sale too.
        await InScopeAsync(async db =>
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE RestoOrders SET SaleId = {w.PayoSaleId} WHERE Id = {w.PayoOrderId}");
            await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE RestoOrders SET SaleId = {w.BillOutSaleId} WHERE Id = {w.OpenOrderId}");
            return true;
        });
        var duplicate = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");
        duplicate.Totals.Should().Be(healthy.Totals);
        Row(duplicate, RestoSalesAttribution.BillOut).Kpis.Transactions.Should().Be(0);
        Row(duplicate, RestoSalesAttribution.Unattributed).Kpis.Transactions.Should().Be(1);
        duplicate.IntegrityIssues.DuplicateOrderLinkSales.Should().Be(1);
        duplicate.ByServiceType.Sum(r => r.Kpis.NetSales).Should().Be(duplicate.Totals.NetSales);
    }

    [Fact]
    public async Task Sales_are_bucketed_by_manila_day_at_the_midnight_boundary()
    {
        var setup = await SetupBillOutAsync(20m);
        var lateSale = (await SettlePayoOrderAsync(setup)).SaleId!.Value;
        var earlySale = (await SettlePayoOrderAsync(setup)).SaleId!.Value;
        // 2026-10-14 23:59:59 Manila == 15:59:59Z; 2026-10-15 00:00:00 Manila == 16:00:00Z.
        await BackdateSaleCreatedAtAsync(lateSale, new DateTime(2026, 10, 14, 15, 59, 59, DateTimeKind.Utc));
        await BackdateSaleCreatedAtAsync(earlySale, new DateTime(2026, 10, 14, 16, 0, 0, DateTimeKind.Utc));

        var day14 = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?" + CustomDay(new DateOnly(2026, 10, 14)));
        var day15 = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?" + CustomDay(new DateOnly(2026, 10, 15)));

        day14.Totals.Transactions.Should().Be(1);
        day15.Totals.Transactions.Should().Be(1);
    }

    [Fact]
    public async Task A_void_is_reported_on_its_own_day_not_the_sale_day()
    {
        var setup = await SetupBillOutAsync(20m);
        var saleId = (await SettlePayoOrderAsync(setup)).SaleId!.Value;
        await VoidSaleAsync(saleId);
        await BackdateSaleCreatedAtAsync(saleId, new DateTime(2026, 10, 14, 4, 0, 0, DateTimeKind.Utc));
        await BackdateVoidedAtAsync(saleId, new DateTime(2026, 10, 15, 4, 0, 0, DateTimeKind.Utc));

        var day14 = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?" + CustomDay(new DateOnly(2026, 10, 14)));
        var day15 = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?" + CustomDay(new DateOnly(2026, 10, 15)));

        day14.Totals.Transactions.Should().Be(0);
        day14.Totals.VoidedSalesCount.Should().Be(0);
        day15.Totals.Transactions.Should().Be(0);
        day15.Totals.VoidedSalesCount.Should().Be(1);
    }

    [Fact]
    public async Task Empty_range_returns_zeroed_report_with_all_three_rows()
    {
        await BuildWorldAsync();
        var report = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?" + CustomDay(new DateOnly(2020, 1, 1)));

        report.ByServiceType.Should().HaveCount(3);
        report.Totals.Should().Be(new RestoSalesKpiDto(0m, 0m, 0m, 0m, 0, 0m, 0m, 0, 0m));
        report.PaymentMethods.Should().BeEmpty();
        report.IntegrityIssues.Should().Be(new RestoSalesIntegrityDto(0, 0));
    }

    // ---- Unpaid closures --------------------------------------------------------------------------

    [Fact]
    public async Task Unpaid_closure_report_shows_bill_value_separately_from_sales()
    {
        var w = await BuildWorldAsync();
        var sales = await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today");

        var report = await GetReportAsync<RestoUnpaidClosureReportDto>("/api/reports/resto/unpaid-closures?period=Today");

        report.Totals.ClosureCount.Should().Be(1);
        report.Totals.UnpaidBillValue.Should().Be(w.ClosedUnpaidValue).And.BeGreaterThan(0m);
        var row = report.Page.Items.Single();
        row.OrderId.Should().Be(w.ClosedOrderId);
        row.ReleasedItemCount.Should().Be(2);
        row.ConsumedItemCount.Should().Be(1); // only the acknowledged item
        row.UnpaidBillValue.Should().Be(w.ClosedUnpaidValue);
        row.Reason.Should().Be("Walked out");
        row.TableName.Should().Be("Table 1");

        // Unpaid value is not revenue: sales totals contain no trace of it.
        sales.Totals.Transactions.Should().Be(2);
    }

    [Fact]
    public async Task Unpaid_closure_is_attributed_to_the_closure_day()
    {
        var w = await BuildWorldAsync();
        await BackdateUnpaidClosedAtAsync(w.ClosedOrderId, new DateTime(2026, 10, 14, 15, 59, 59, DateTimeKind.Utc));

        var day14 = await GetReportAsync<RestoUnpaidClosureReportDto>("/api/reports/resto/unpaid-closures?" + CustomDay(new DateOnly(2026, 10, 14)));
        var day15 = await GetReportAsync<RestoUnpaidClosureReportDto>("/api/reports/resto/unpaid-closures?" + CustomDay(new DateOnly(2026, 10, 15)));

        day14.Totals.ClosureCount.Should().Be(1);
        day15.Totals.ClosureCount.Should().Be(0);
    }

    [Fact]
    public async Task Unpaid_closure_list_is_paged_in_a_stable_total_order()
    {
        var setup = await SetupBillOutAsync(50m);
        var ids = new List<Guid>();
        for (var i = 0; i < 5; i++)
        {
            var order = await OpenOrderAsync(setup);
            order = await AddRoundAsync(order);
            var round = order.Rounds.Single().Id;
            order = await AddItemWithAsync(order, round, setup, 1m, Array.Empty<Guid>());
            order = await ReleaseRoundAsync(order, round);
            await UnpaidCloseAsync(order);
            ids.Add(order.Id);
        }

        // Identical timestamps force the Id tie-breaker to decide the order.
        var instant = new DateTime(2026, 10, 14, 4, 0, 0, DateTimeKind.Utc);
        foreach (var id in ids)
        {
            await BackdateUnpaidClosedAtAsync(id, instant);
        }

        var seen = new List<Guid>();
        for (var page = 1; page <= 3; page++)
        {
            var result = await GetReportAsync<RestoUnpaidClosureReportDto>(
                "/api/reports/resto/unpaid-closures?" + CustomDay(new DateOnly(2026, 10, 14)) + $"&page={page}&pageSize=2");
            result.Page.TotalCount.Should().Be(5);
            seen.AddRange(result.Page.Items.Select(r => r.OrderId));
        }

        seen.Should().HaveCount(5);
        seen.Distinct().Should().HaveCount(5);
        seen.Should().BeEquivalentTo(ids);
        // Identical timestamps: the database's own Id ordering (SQL Server GUID collation, not .NET's) decides.
        var expected = await InScopeAsync(db => db.RestoOrders.AsNoTracking()
            .Where(o => ids.Contains(o.Id)).OrderBy(o => o.Id).Select(o => o.Id).ToListAsync());
        seen.Should().Equal(expected);
    }

    // ---- Waste ------------------------------------------------------------------------------------

    [Fact]
    public async Task Waste_report_splits_item_void_and_closure_waste_per_variant_without_double_counting()
    {
        var w = await BuildWorldAsync();

        var report = await GetReportAsync<RestoWasteReportDto>("/api/reports/resto/waste?period=Today");

        report.Scope.Should().Be("InventoryTrackedProductsOnly");
        var row = report.Page.Items.Single();
        row.BranchId.Should().Be(w.Setup.BranchId);
        row.ProductVariantId.Should().Be(w.Setup.VariantId);
        row.ItemVoidQuantity.Should().Be(1m);   // the acknowledged item voided on the open order
        row.ClosureQuantity.Should().Be(1m);    // the acknowledged item of the unpaid closure; the pending item is not waste
        row.TotalQuantity.Should().Be(2m);
        report.Totals.Should().Be(new RestoWasteTotalsDto(2, 1, 1));

        // Reconciles to the raw ledger for this (branch, variant).
        var raw = await InScopeAsync(db => db.StockMovements.AsNoTracking()
            .Where(m => m.Type == StockMovementType.Waste && m.BranchId == w.Setup.BranchId && m.ProductVariantId == w.Setup.VariantId)
            .ToListAsync());
        raw.Should().HaveCount(2);
        row.TotalQuantity.Should().Be(-raw.Sum(m => m.Quantity));
    }

    [Fact]
    public async Task Waste_report_keeps_different_variants_as_separate_rows_with_no_cross_variant_total()
    {
        var w = await BuildWorldAsync();
        var second = await SeedSecondVariantAsync(w);
        var table2 = await InScopeAsync(async db =>
        {
            var table = Negosio.Domain.Entities.RestoTable.Create(w.Setup.TenantId, w.Setup.BranchId, "Table 2");
            db.RestoTables.Add(table);
            await db.SaveChangesAsync();
            return table.Id;
        });
        var order = await OpenOrderAsync(w.Setup, table2); // Table 1 is held by the world's open order
        order = await AddRoundAsync(order);
        var round = order.Rounds.Single().Id;
        var response = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items",
            new Negosio.Application.Resto.AddRestoItemRequest(order.RowVersion, round, second, 3m, w.Setup.StationId,
                Array.Empty<Guid>(), null, null, null));
        response.EnsureSuccessStatusCode();
        order = await GetOrderAsync(order.Id);
        order = await ReleaseRoundAsync(order, round);
        await AcknowledgeItemAsync(order.Rounds.Single().Items.Single().Id, w.OwnerUserId);
        await UnpaidCloseAsync(await GetOrderAsync(order.Id));

        var report = await GetReportAsync<RestoWasteReportDto>("/api/reports/resto/waste?period=Today");

        report.Page.Items.Should().HaveCount(2);
        report.Page.Items.Single(r => r.ProductVariantId == second).TotalQuantity.Should().Be(3m);
        report.Page.Items.Single(r => r.ProductVariantId == w.Setup.VariantId).TotalQuantity.Should().Be(2m);
        report.Totals.MovementCount.Should().Be(3); // counts movements, never a mixed-unit quantity
    }

    [Fact]
    public async Task Waste_rows_for_the_same_variant_in_two_branches_stay_separate_and_page_deterministically()
    {
        var w = await BuildWorldAsync();
        var (bgcBranch, bgcVariant) = await SeedWasteAtSecondBranchAsync(w, sameQuantityAsMain: 2m);

        var all = new List<RestoWasteRowDto>();
        for (var page = 1; page <= 3; page++)
        {
            var result = await GetReportAsync<RestoWasteReportDto>($"/api/reports/resto/waste?period=Today&page={page}&pageSize=1");
            result.Page.TotalCount.Should().Be(2);
            all.AddRange(result.Page.Items);
        }

        all.Should().HaveCount(2);
        all.Select(r => (r.BranchId, r.ProductVariantId)).Should().OnlyHaveUniqueItems();
        all.Select(r => r.BranchId).Should().BeEquivalentTo(new[] { w.Setup.BranchId, bgcBranch });
        all.Select(r => r.TotalQuantity).Should().OnlyContain(q => q == 2m);
        // Equal totals and the same variant: the branch id decides, in the database's own GUID ordering.
        var expectedBranchOrder = await InScopeAsync(db => db.Branches.AsNoTracking()
            .Where(b => b.Id == w.Setup.BranchId || b.Id == bgcBranch).OrderBy(b => b.Id).Select(b => b.Id).ToListAsync());
        all.Select(r => r.BranchId).Should().Equal(expectedBranchOrder);
        all.Select(r => r.ProductVariantId).Should().OnlyContain(v => v == bgcVariant);
    }

    [Fact]
    public async Task Waste_is_attributed_to_the_movement_day_and_pending_items_produce_none()
    {
        var w = await BuildWorldAsync();
        await BackdateWasteMovementsAsync(w.ClosedOrderId, new DateTime(2026, 10, 14, 15, 59, 59, DateTimeKind.Utc));

        var day14 = await GetReportAsync<RestoWasteReportDto>("/api/reports/resto/waste?" + CustomDay(new DateOnly(2026, 10, 14)));
        day14.Totals.ClosureMovements.Should().Be(1);
        day14.Page.Items.Single().ClosureQuantity.Should().Be(1m);

        var empty = await GetReportAsync<RestoWasteReportDto>("/api/reports/resto/waste?" + CustomDay(new DateOnly(2020, 1, 1)));
        empty.Page.Items.Should().BeEmpty();
        empty.Totals.Should().Be(new RestoWasteTotalsDto(0, 0, 0));
    }

    // ---- Authorization, scoping --------------------------------------------------------------------

    [Theory]
    [InlineData("/api/reports/resto/sales?period=Today")]
    [InlineData("/api/reports/resto/unpaid-closures?period=Today")]
    [InlineData("/api/reports/resto/waste?period=Today")]
    public async Task Cashier_cannot_reach_resto_reports(string url)
    {
        var w = await BuildWorldAsync();
        Authorize(await AddTenantUserTokenAsync("cara@example.com", UserRole.Cashier, w.Setup.BranchId));

        (await Client.GetAsync(url)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Manager_is_forced_to_their_own_branch_and_other_tenants_see_nothing()
    {
        var w = await BuildWorldAsync();
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var managerToken = await AddTenantUserTokenAsync("mgr@example.com", UserRole.Manager, bgc.Id);

        // Owner sees the main branch's data.
        (await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today")).Totals.Transactions.Should().Be(2);

        // The BGC manager asks for the main branch explicitly and still only gets BGC (nothing there).
        Authorize(managerToken);
        var asManager = await GetReportAsync<RestoSalesReportDto>($"/api/reports/resto/sales?period=Today&branchId={w.Setup.BranchId}");
        asManager.Totals.Transactions.Should().Be(0);
        (await GetReportAsync<RestoWasteReportDto>($"/api/reports/resto/waste?period=Today&branchId={w.Setup.BranchId}")).Page.Items.Should().BeEmpty();
        (await GetReportAsync<RestoUnpaidClosureReportDto>($"/api/reports/resto/unpaid-closures?period=Today&branchId={w.Setup.BranchId}")).Page.Items.Should().BeEmpty();

        // A different tenant sees none of it.
        await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        (await GetReportAsync<RestoSalesReportDto>("/api/reports/resto/sales?period=Today")).Totals.Transactions.Should().Be(0);
        (await GetReportAsync<RestoWasteReportDto>("/api/reports/resto/waste?period=Today")).Page.Items.Should().BeEmpty();
        (await GetReportAsync<RestoUnpaidClosureReportDto>("/api/reports/resto/unpaid-closures?period=Today")).Page.TotalCount.Should().Be(0);
    }
}
