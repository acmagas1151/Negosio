using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Negosio.Application.Common;
using Negosio.Application.Inventory;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoStockCheckTests : RestoSetupTestBase
{
    public RestoStockCheckTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<RestoStockCheckDto> CheckAsync(Setup s, Guid orderId, string purpose = "Settlement", string? token = null) =>
        await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{orderId}/stock-check?purpose={purpose}", token ?? s.OwnerToken));

    /// <summary>The audited correction the recovery path uses: an inventory adjustment with a reason.</summary>
    private async Task AdjustAsync(Setup s, Guid productId, decimal delta)
    {
        var current = await Client.GetFromJsonAsync<PagedResult<InventoryRowDto>>($"/api/inventory?branchId={s.BranchId}&pageSize=200", TestJson.Options);
        var token = current!.Items.Single(i => i.ProductVariantId == s.VariantId).ConcurrencyToken;
        (await Client.PostAsJsonAsync("/api/inventory/adjustments",
            new AdjustInventoryRequest(s.BranchId, productId, null, delta, "Stock count correction", null, token))).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Settlement_shortage_is_reported_then_recovered_by_an_audited_adjustment_and_settlement_then_succeeds()
    {
        var s = await SetupPayoAsync(openingStock: 5m);
        var o = await AddRoundAsync(await OpenPayoOrderAsync(s));
        o = await AddItemAsync(o, o.Rounds.Single().Id, s, 3m);
        o = await AddItemAsync(o, o.Rounds.Single().Id, s, 3m); // 6 required, 5 on hand

        var check = await CheckAsync(s, o.Id);
        check.Purpose.Should().Be(RestoStockCheckPurpose.Settlement);
        (check.Applicable, check.HasShortage).Should().Be((true, true));
        var line = check.Lines.Single();
        (line.Required, line.OnHand, line.Shortfall).Should().Be((6m, 5m, 1m));

        Authorize(s.OwnerToken);
        var key = Guid.NewGuid();
        var pay = Cash(5000m);
        var request = new SettleRestoOrderRequest(o.RowVersion, key, s.SessionId, new[] { pay });
        await ShouldFailAsync(await Client.PostAsJsonAsync($"/api/resto/orders/{o.Id}/settle", request), HttpStatusCode.Conflict, ErrorCodes.InsufficientInventory);
        (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Open);

        await AdjustAsync(s, await ProductIdAsync(s), 1m);
        (await CheckAsync(s, o.Id)).HasShortage.Should().BeFalse();
        (await Client.PostAsJsonAsync($"/api/resto/orders/{o.Id}/settle", request)).EnsureSuccessStatusCode(); // same key, same payload
        (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Settled);
    }

    [Fact]
    public async Task Unpaid_closure_shortage_uses_the_consumed_set_and_has_its_own_recovery_path()
    {
        var s = await SetupBillOutAsync(openingStock: 5m);
        var ownerId = await GetUserIdFromTokenAsync(s.OwnerToken);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 6m); // will be acknowledged (consumed): 6 > 5 on hand
        order = await AddItemAsync(order, roundId, s, 20m); // stays Pending: not consumed, so not waste
        order = await ReleaseRoundAsync(order, roundId);
        await AcknowledgeItemAsync(order.Rounds.Single().Items.Single(i => i.Quantity == 6m).Id, ownerId);
        order = await GetOrderAsync(order.Id);

        var closure = await CheckAsync(s, order.Id, "UnpaidClosure");
        closure.Applicable.Should().BeTrue();
        var line = closure.Lines.Single();
        (line.Required, line.OnHand, line.Shortfall).Should().Be((6m, 5m, 1m)); // the pending 20 is not in the write-off set

        var settlement = await CheckAsync(s, order.Id, "Settlement");
        settlement.Lines.Single().Required.Should().Be(26m); // a different set: everything billable

        // closing is really blocked by the same shortage…
        Authorize(s.OwnerToken);
        var closureId = Guid.NewGuid();
        await ShouldFailAsync(await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/unpaid-close",
            new UnpaidCloseRestoOrderRequest(order.RowVersion, closureId, "Walked out", null)), HttpStatusCode.Conflict, ErrorCodes.InsufficientInventory);
        (await GetOrderAsync(order.Id)).Status.Should().Be(RestoOrderStatus.Open);

        // …and the audited adjustment unblocks it, retried with the SAME closure id
        await AdjustAsync(s, await ProductIdAsync(s), 1m);
        (await CheckAsync(s, order.Id, "UnpaidClosure")).HasShortage.Should().BeFalse();
        (await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/unpaid-close",
            new UnpaidCloseRestoOrderRequest((await GetOrderAsync(order.Id)).RowVersion, closureId, "Walked out", null))).EnsureSuccessStatusCode();
        (await GetOrderAsync(order.Id)).Status.Should().Be(RestoOrderStatus.UnpaidClosed);
    }

    [Fact]
    public async Task Settled_closed_and_cancelled_orders_are_not_applicable_so_deducted_stock_is_never_a_new_shortage()
    {
        var w = await BuildWorldAsync(); // settled Bill-Out and PAYO orders, a voided-sale order, an unpaid-closed order, an open order
        foreach (var finishedOrderId in new[] { w.BillOutOrderId, w.PayoOrderId, w.VoidedOrderId, w.ClosedOrderId })
        {
            foreach (var purpose in new[] { "Settlement", "UnpaidClosure" })
            {
                var check = await CheckAsync(w.Setup, finishedOrderId, purpose);
                (check.Applicable, check.NotApplicableReason, check.HasShortage).Should().Be((false, RestoStockCheckNotApplicableReason.OrderNotOpen, false));
                check.Lines.Should().BeEmpty();
            }
        }

        // the order that IS open still checks normally
        (await CheckAsync(w.Setup, w.OpenOrderId)).Applicable.Should().BeTrue();
    }

    [Fact]
    public async Task A_cancelled_order_is_not_applicable()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        order = await AddItemAsync(order, order.Rounds.Single().Id, s, 50m);
        Authorize(s.OwnerToken);
        (await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/cancel", new CancelRestoOrderRequest(order.RowVersion, "Mistake", null))).EnsureSuccessStatusCode();

        var check = await CheckAsync(s, order.Id);
        (check.Applicable, check.NotApplicableReason, check.HasShortage).Should().Be((false, RestoStockCheckNotApplicableReason.OrderNotOpen, false));
    }

    [Fact]
    public async Task The_unpaid_closure_purpose_is_not_applicable_to_pay_as_you_order_or_to_a_bill_with_nothing_sent()
    {
        var s = await SetupPayoAsync(10m);
        var payo = await AddRoundAsync(await OpenPayoOrderAsync(s));
        var payoCheck = await CheckAsync(s, payo.Id, "UnpaidClosure");
        (payoCheck.Applicable, payoCheck.NotApplicableReason).Should().Be((false, RestoStockCheckNotApplicableReason.NotBillOut));

        var table = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, "T9")));
        Authorize(s.OwnerToken);
        var bill = await AddRoundAsync(await OpenOrderAsync(s, table.Id)); // a draft round only
        var billCheck = await CheckAsync(s, bill.Id, "UnpaidClosure");
        (billCheck.Applicable, billCheck.NotApplicableReason).Should().Be((false, RestoStockCheckNotApplicableReason.NoReleasedRound));
    }

    [Fact]
    public async Task Untracked_and_voided_items_are_excluded_and_repeated_variants_are_summed()
    {
        var s = await SetupBillOutAsync(openingStock: 50m);
        var extras = await CreateCategoryAsync("Extras");
        var water = await CreateSimpleProductAsync(extras.Id, "Water", sku: "W-1", trackInventory: false);
        var waterSetup = s with { VariantId = water.Variants.Single().Id };

        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 2m); // tracked, line 1
        order = await AddItemAsync(order, roundId, s, 3m); // tracked, same variant, line 2
        order = await AddItemAsync(order, roundId, waterSetup, 4m); // untracked
        order = await AddItemAsync(order, roundId, s, 10m); // voided below
        var voidId = order.Rounds.Single().Items.Single(i => i.Quantity == 10m).Id;
        order = await VoidItemAsync(order, voidId);

        var check = await CheckAsync(s, order.Id);
        var line = check.Lines.Should().ContainSingle().Subject;
        line.ProductVariantId.Should().Be(s.VariantId);
        line.Required.Should().Be(5m); // 2 + 3; the voided 10 and the untracked water are excluded
        check.HasShortage.Should().BeFalse();
    }

    [Fact]
    public async Task Another_branchs_cashier_and_another_tenant_cannot_check_this_order_and_non_pos_roles_are_forbidden()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(s);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var bgcCashier = await TokenAsync("bgc@example.com", UserRole.Cashier, bgc.Id);
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check", bgcCashier), HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);

        foreach (var role in new[] { UserRole.KitchenStaff, UserRole.InventoryStaff, UserRole.Viewer })
        {
            var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
            (await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check", token)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check", other.AccessToken), HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);
    }

    [Fact]
    public async Task The_stock_check_never_mutates_the_order_or_the_stock()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        order = await AddItemAsync(order, order.Rounds.Single().Id, s, 2m);
        var onHandBefore = await GetInventoryQuantityAsync(s.BranchId, s.VariantId);

        foreach (var purpose in new[] { "Settlement", "UnpaidClosure", "Settlement" })
        {
            (await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check?purpose={purpose}", s.OwnerToken)).EnsureSuccessStatusCode();
        }

        (await GetOrderAsync(order.Id)).RowVersion.Should().Equal(order.RowVersion);
        (await GetInventoryQuantityAsync(s.BranchId, s.VariantId)).Should().Be(onHandBefore);
    }
}
