using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Inventory;
using Negosio.Application.Pos;
using Negosio.Application.Registers;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

/// <summary>
/// NOTE: the HTTP status does not tell the groups apart (RESTO_ORDER_NOT_OPEN and PAYMENT_INSUFFICIENT are 400, the version
/// conflict, ALREADY_SETTLED and the NON-terminal INSUFFICIENT_INVENTORY are all 409): classify by error code only.
///
/// Which settlement refusals prove that an EARLIER identical request (same key, same payments, same expectedRowVersion) can
/// never commit afterwards, and which do not. The web client discards its saved attempt (key + frozen payload) only for the
/// first group; for the second it must keep them and reconcile.
///
/// PROVABLE (the earlier identical request can never commit):
///   - RESTO_ORDER_CONCURRENCY_CONFLICT: rowversion only ever increases, so a request carrying an older version fails the
///     post-lock version check forever. A request that commits first turns the order Settled, and a Settled order is answered
///     by the replay path BEFORE the version check, so a conflict is never produced by a request that already committed.
///   - RESTO_ORDER_NOT_OPEN: Cancelled / UnpaidClosed are terminal.
///   - RESTO_ORDER_ALREADY_SETTLED: the order is Settled under a different key; this key was never recorded.
///   - A closed register session is terminal.
///   - PAYMENT_INSUFFICIENT / INVALID_PAYMENT: a pure function of (frozen items at that version, payments); a changed order
///     changes the version first.
/// NOT PROVABLE:
///   - INSUFFICIENT_INVENTORY: depends on stock, which can be restored; the identical request then commits.
/// </summary>
public class RestoSettlementConflictPathTests : RestoSetupTestBase
{
    public RestoSettlementConflictPathTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<(Setup S, RestoOrderDto Order)> ReadyOrderAsync(decimal stock = 50m, decimal qty = 1m)
    {
        var s = await SetupPayoAsync(stock);
        var o = await AddRoundAsync(await OpenPayoOrderAsync(s));
        o = await AddItemAsync(o, o.Rounds.Single().Id, s, qty);
        return (s, o);
    }

    private Task<HttpResponseMessage> SettleAsync(RestoOrderDto order, Setup s, Guid key, params CheckoutPaymentInput[] payments) =>
        Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/settle", new SettleRestoOrderRequest(order.RowVersion, key, s.SessionId, payments));

    private Task<int> SalesWithKeyAsync(Guid key) => InScopeAsync(db => db.Sales.CountAsync(x => x.ClientRequestId == key));

    private async Task AdjustAsync(Setup s, decimal delta)
    {
        var current = await Client.GetFromJsonAsync<PagedResult<InventoryRowDto>>($"/api/inventory?branchId={s.BranchId}&pageSize=200", TestJson.Options);
        var token = current!.Items.Single(i => i.ProductVariantId == s.VariantId).ConcurrencyToken;
        (await Client.PostAsJsonAsync("/api/inventory/adjustments",
            new AdjustInventoryRequest(s.BranchId, await ProductIdAsync(s), null, delta, "Stock count correction", null, token))).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task A_version_conflict_proves_no_earlier_identical_request_can_commit_even_if_it_arrives_afterwards()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        var v1 = o; // the version both "earlier" and "later" identical requests carry

        // The order changes after the cashier froze the request.
        var v2 = await AddItemAsync(o, o.Rounds.Single().Id, s, 1m);

        // Two identical requests racing each other: neither can commit.
        var raced = await Task.WhenAll(SettleAsync(v1, s, key, Cash(5000m)), SettleAsync(v1, s, key, Cash(5000m)));
        foreach (var r in raced) await ShouldFailAsync(r, HttpStatusCode.Conflict, ErrorCodes.RestoOrderConcurrencyConflict);

        // The "earlier" request arriving long after the conflict still cannot commit.
        await Task.Delay(300);
        await ShouldFailAsync(await SettleAsync(v1, s, key, Cash(5000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderConcurrencyConflict);
        (await SalesWithKeyAsync(key)).Should().Be(0);
        (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Open);

        // A new attempt with a new key at the current version succeeds; the old key is then simply not recorded.
        var key2 = Guid.NewGuid();
        (await SettleAsync(v2, s, key2, Cash(5000m))).EnsureSuccessStatusCode();
        await ShouldFailAsync(await SettleAsync(v1, s, key, Cash(5000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderAlreadySettled);
        (await SalesWithKeyAsync(key)).Should().Be(0);
        (await SalesWithKeyAsync(key2)).Should().Be(1);
    }

    [Fact]
    public async Task Identical_requests_racing_at_the_current_version_commit_once_and_neither_ever_reports_a_conflict()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();

        var raced = await Task.WhenAll(SettleAsync(o, s, key, Cash(5000m)), SettleAsync(o, s, key, Cash(5000m)), SettleAsync(o, s, key, Cash(5000m)));

        raced.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.OK, "a request that did not commit is answered by the replay of the one that did, never by a conflict");
        var results = await Task.WhenAll(raced.Select(r => r.Content.ReadFromJsonAsync<RestoSettlementResultDto>(TestJson.Options)));
        results.Count(r => !r!.WasExisting).Should().Be(1);
        results.Select(r => r!.SaleId).Distinct().Should().HaveCount(1);
        (await SalesWithKeyAsync(key)).Should().Be(1);
    }

    [Fact]
    public async Task A_settlement_racing_an_order_edit_has_exactly_one_winner_and_a_losing_settlement_can_never_commit_later()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        var roundId = o.Rounds.Single().Id;

        var settle = SettleAsync(o, s, key, Cash(5000m));
        var edit = Client.PostAsJsonAsync($"/api/resto/orders/{o.Id}/items", new AddRestoItemRequest(
            o.RowVersion, roundId, s.VariantId, 1m, s.StationId, Array.Empty<Guid>(), null, null, null));
        await Task.WhenAll(settle, edit);

        var settleWon = settle.Result.StatusCode == HttpStatusCode.OK;
        var editWon = edit.Result.StatusCode == HttpStatusCode.OK;
        (settleWon ^ editWon).Should().BeTrue("both used the same version, so exactly one can pass the post-lock check");

        if (!settleWon)
        {
            await ShouldFailAsync(settle.Result, HttpStatusCode.Conflict, ErrorCodes.RestoOrderConcurrencyConflict);
            // The same frozen request, sent again at any later time, still cannot commit.
            await ShouldFailAsync(await SettleAsync(o, s, key, Cash(5000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderConcurrencyConflict);
            (await SalesWithKeyAsync(key)).Should().Be(0);
        }
        else
        {
            (await SalesWithKeyAsync(key)).Should().Be(1);
            (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Settled);
            (await GetOrderAsync(o.Id)).Rounds.Single().Items.Should().HaveCount(1, "the losing edit changed nothing");
        }
    }

    [Fact]
    public async Task Not_open_and_already_settled_are_terminal_and_a_replay_of_the_recorded_key_still_works()
    {
        // Cancelled: no sale can ever exist.
        var (s, o) = await ReadyOrderAsync();
        Authorize(s.OwnerToken);
        (await Client.PostAsJsonAsync($"/api/resto/orders/{o.Id}/cancel", new CancelRestoOrderRequest(o.RowVersion, "Changed mind", null))).EnsureSuccessStatusCode();
        var key = Guid.NewGuid();
        await ShouldFailAsync(await SettleAsync(o, s, key, Cash(5000m)), HttpStatusCode.BadRequest, ErrorCodes.RestoOrderNotOpen);
        await ShouldFailAsync(await SettleAsync(o, s, key, Cash(5000m)), HttpStatusCode.BadRequest, ErrorCodes.RestoOrderNotOpen);
        (await SalesWithKeyAsync(key)).Should().Be(0);

        // Settled under key1: key2 is refused for good, key1 is still replayed.
        var o2 = await AddRoundAsync(await OpenPayoOrderAsync(s));
        o2 = await AddItemAsync(o2, o2.Rounds.Single().Id, s, 1m);
        var key1 = Guid.NewGuid();
        var key2 = Guid.NewGuid();
        (await SettleAsync(o2, s, key1, Cash(5000m))).EnsureSuccessStatusCode();
        await ShouldFailAsync(await SettleAsync(o2, s, key2, Cash(5000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderAlreadySettled);
        await ShouldFailAsync(await SettleAsync(o2, s, key2, Cash(5000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderAlreadySettled);
        (await SalesWithKeyAsync(key2)).Should().Be(0);
        (await ReadAsync<RestoSettlementResultDto>(await SettleAsync(o2, s, key1, Cash(5000m)))).WasExisting.Should().BeTrue();
    }

    [Fact]
    public async Task A_closed_register_session_is_terminal_for_the_frozen_request()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        (await Client.PostAsJsonAsync($"/api/register-sessions/{s.SessionId}/close", new CloseRegisterSessionRequest(0m))).EnsureSuccessStatusCode();

        for (var i = 0; i < 2; i++)
        {
            var response = await SettleAsync(o, s, key, Cash(5000m));
            response.IsSuccessStatusCode.Should().BeFalse();
            (await response.Content.ReadAsStringAsync()).Should().ContainAny(ErrorCodes.RestoSessionRequired, "REGISTER_SESSION_NOT_OPEN");
        }

        (await SalesWithKeyAsync(key)).Should().Be(0);
        (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Open);
    }

    [Fact]
    public async Task Payment_failures_are_a_function_of_the_frozen_version_and_a_changed_order_turns_them_into_a_conflict()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();

        // 1 peso cannot cover the order. The identical request fails identically however often it is sent...
        for (var i = 0; i < 2; i++)
        {
            await ShouldFailAsync(await SettleAsync(o, s, key, Cash(1m)), HttpStatusCode.BadRequest, ErrorCodes.PaymentInsufficient);
        }

        // ...until the order changes, after which it can only ever be a conflict.
        await AddItemAsync(o, o.Rounds.Single().Id, s, 1m);
        await ShouldFailAsync(await SettleAsync(o, s, key, Cash(1m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderConcurrencyConflict);
        (await SalesWithKeyAsync(key)).Should().Be(0);
    }

    [Fact]
    public async Task Insufficient_stock_is_NOT_terminal_the_identical_request_commits_once_stock_is_restored()
    {
        var (s, o) = await ReadyOrderAsync(stock: 1m, qty: 2m);
        var key = Guid.NewGuid();
        var payments = new[] { Cash(5000m) };

        await ShouldFailAsync(await SettleAsync(o, s, key, payments), HttpStatusCode.Conflict, ErrorCodes.InsufficientInventory);
        (await SalesWithKeyAsync(key)).Should().Be(0);
        (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Open);

        // Another person restores stock. A delayed copy of the earlier identical request (or the cashier's retry) now commits.
        await AdjustAsync(s, 1m);
        var late = await ReadAsync<RestoSettlementResultDto>(await SettleAsync(o, s, key, payments));
        late.WasExisting.Should().BeFalse();
        (await SalesWithKeyAsync(key)).Should().Be(1);
        (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Settled);
    }
}
