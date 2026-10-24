using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Pos;
using Negosio.Application.Registers;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

/// <summary>
/// B9: a settlement retry is a replay only when it is the SAME request. PaymentResolver allocates sequentially, so the
/// comparison is on the resolved payments, not the raw payload (see RestoSettlementPayloadComparer).
/// </summary>
public class RestoSettlementRetryTests : RestoSetupTestBase
{
    public RestoSettlementRetryTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<(Setup S, RestoOrderDto Order)> ReadyOrderAsync(decimal qty = 1m)
    {
        var s = await SetupPayoAsync(50m);
        var o = await AddRoundAsync(await OpenPayoOrderAsync(s));
        o = await AddItemAsync(o, o.Rounds.Single().Id, s, qty);
        return (s, o);
    }

    private async Task<RestoOrderDto> AnotherReadyOrderAsync(Setup s, decimal qty = 1m)
    {
        var o = await AddRoundAsync(await OpenPayoOrderAsync(s));
        return await AddItemAsync(o, o.Rounds.Single().Id, s, qty);
    }

    private Task<HttpResponseMessage> PostSettleAsync(RestoOrderDto order, Setup s, Guid key, params CheckoutPaymentInput[] payments) =>
        Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/settle", new SettleRestoOrderRequest(order.RowVersion, key, s.SessionId, payments));

    [Fact]
    public async Task An_identical_replay_with_a_stale_row_version_returns_the_original_sale()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(1000m)));
        var again = await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(1000m))); // o.RowVersion is now stale
        again.SaleId.Should().Be(first.SaleId);
        again.WasExisting.Should().BeTrue();
        first.WasExisting.Should().BeFalse();
    }

    [Fact]
    public async Task A_stale_row_version_on_an_order_that_is_not_settled_is_still_a_concurrency_conflict()
    {
        var (s, o) = await ReadyOrderAsync();
        await AddItemAsync(o, o.Rounds.Single().Id, s, 1m); // changes the order, so o.RowVersion is stale
        await ShouldFailAsync(await PostSettleAsync(o, s, Guid.NewGuid(), Cash(1000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderConcurrencyConflict);
    }

    [Fact]
    public async Task Split_payments_that_exactly_cover_the_bill_replay_in_any_order()
    {
        var (s, o) = await ReadyOrderAsync();
        var total = o.Summary.GrandTotal;
        var cashPart = Math.Round(total / 2m, 2);
        var cardPart = total - cashPart; // together they cover the bill exactly, so allocation does not depend on order
        var key = Guid.NewGuid();
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(cashPart), Card(cardPart)));
        (await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Card(cardPart), Cash(cashPart)))).SaleId.Should().Be(first.SaleId);
    }

    [Fact]
    public async Task A_reorder_that_changes_the_sequential_allocation_is_a_mismatch()
    {
        var (s, o) = await ReadyOrderAsync();
        var total = o.Summary.GrandTotal;
        var key = Guid.NewGuid();
        // original: cash 10 is applied first, then the card is clamped to the remaining bill
        await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(10m), Card(total)));
        // reordered: the card takes the WHOLE bill first, so the cash is applied as 0 — a different allocation
        await ShouldFailAsync(await PostSettleAsync(o, s, key, Card(total), Cash(10m)), HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);
    }

    [Theory]
    [InlineData("method")]
    [InlineData("reference")]
    [InlineData("tendered")]
    [InlineData("split")]
    public async Task The_same_key_with_changed_payments_is_rejected_and_nothing_changes(string change)
    {
        var (s, o) = await ReadyOrderAsync();
        var total = o.Summary.GrandTotal;
        var key = Guid.NewGuid();
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(total + 25m))); // overpaid in cash

        var retry = change switch
        {
            "method" => new[] { Card(total) },
            "reference" => new[] { new CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: total + 25m, ReferenceNumber: "X") },
            "tendered" => new[] { Cash(total + 100m) },
            _ => new[] { Cash(10m), Card(total) },
        };
        await ShouldFailAsync(await PostSettleAsync(o, s, key, retry), HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);

        var sale = await GetSaleAsync(first.SaleId);
        sale.Payments.Should().ContainSingle().Which.Method.Should().Be(PaymentMethod.Cash);
        (await InScopeAsync(db => db.Sales.CountAsync())).Should().Be(1);
    }

    [Fact]
    public async Task A_payload_that_cannot_even_cover_the_bill_is_a_mismatch_not_a_replay_and_not_a_server_error()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(1000m)));
        await ShouldFailAsync(await PostSettleAsync(o, s, key, Cash(1m)), HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);
    }

    [Fact]
    public async Task A_different_key_on_a_settled_order_is_still_already_settled()
    {
        var (s, o) = await ReadyOrderAsync();
        await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, Guid.NewGuid(), Cash(1000m)));
        await ShouldFailAsync(await PostSettleAsync(o, s, Guid.NewGuid(), Cash(1000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderAlreadySettled);
    }

    [Fact]
    public async Task Concurrent_identical_duplicates_create_exactly_one_sale_and_both_callers_get_it()
    {
        var s = await SetupPayoAsync(200m);
        for (var round = 0; round < 8; round++) // the race window is narrow, so repeat
        {
            var o = await AnotherReadyOrderAsync(s);
            var key = Guid.NewGuid();
            var results = await Task.WhenAll(PostSettleAsync(o, s, key, Cash(1000m)), PostSettleAsync(o, s, key, Cash(1000m)));

            var texts = await Task.WhenAll(results.Select(r => r.Content.ReadAsStringAsync()));
            results.Select(r => r.StatusCode).Should().OnlyContain(c => c == HttpStatusCode.OK, string.Join(" | ", texts));
            var bodies = texts.Select(t => System.Text.Json.JsonSerializer.Deserialize<RestoSettlementResultDto>(t, TestJson.Options)!).ToList();
            bodies.Select(b => b.SaleId).Distinct().Should().HaveCount(1);
            bodies.Count(b => !b.WasExisting).Should().Be(1);
            (await InScopeAsync(db => db.Sales.CountAsync(x => x.ClientRequestId == key))).Should().Be(1);
        }
    }

    [Fact]
    public async Task Concurrent_requests_with_the_same_key_and_different_valid_payloads_create_one_sale_and_the_loser_gets_the_mismatch()
    {
        var s = await SetupPayoAsync(200m);
        for (var round = 0; round < 8; round++)
        {
            var o = await AnotherReadyOrderAsync(s);
            var total = o.Summary.GrandTotal;
            var key = Guid.NewGuid();

            var results = await Task.WhenAll(
                PostSettleAsync(o, s, key, Cash(total)),
                PostSettleAsync(o, s, key, Card(total, "C-" + round))); // both valid, different

            var texts = await Task.WhenAll(results.Select(r => r.Content.ReadAsStringAsync()));
            results.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(new[] { HttpStatusCode.OK, HttpStatusCode.Conflict }, string.Join(" | ", texts));
            texts[results[0].StatusCode == HttpStatusCode.Conflict ? 0 : 1].Should().Contain(ErrorCodes.RestoSettlementPayloadMismatch);
            (await InScopeAsync(db => db.Sales.CountAsync(x => x.ClientRequestId == key))).Should().Be(1);

            // the recorded payment is the winner's, never a mix
            var winnerIndex = results[0].StatusCode == HttpStatusCode.OK ? 0 : 1;
            var winnerSale = System.Text.Json.JsonSerializer.Deserialize<RestoSettlementResultDto>(texts[winnerIndex], TestJson.Options)!;
            var recorded = (await GetSaleAsync(winnerSale.SaleId)).Payments;
            recorded.Should().ContainSingle().Which.Method.Should().Be(winnerIndex == 0 ? PaymentMethod.Cash : PaymentMethod.Card);
        }
    }

    [Fact]
    public async Task A_replay_still_works_after_the_original_register_session_closed()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(1000m)));

        Authorize(s.OwnerToken);
        (await Client.PostAsJsonAsync($"/api/register-sessions/{s.SessionId}/close", new CloseRegisterSessionRequest(1000m))).EnsureSuccessStatusCode();

        var replay = await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(1000m)));
        (replay.SaleId, replay.WasExisting).Should().Be((first.SaleId, true));
        await ShouldFailAsync(await PostSettleAsync(o, s, key, Card(500m)), HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);
        await ShouldFailAsync(await PostSettleAsync(o, s, Guid.NewGuid(), Cash(1000m)), HttpStatusCode.Conflict, ErrorCodes.RestoOrderAlreadySettled);
    }

    [Fact]
    public async Task Branch_authorization_holds_on_every_replay_path()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(o, s, key, Cash(1000m)));

        var bgc = await CreateBranchAsync("BGC", "BGC");
        var outsider = await TokenAsync("outsider@example.com", UserRole.Cashier, bgc.Id);
        var body = new SettleRestoOrderRequest(o.RowVersion, key, s.SessionId, new[] { Cash(1000m) });

        // an identical replay, a changed payload and a different key all answer 404 for another branch's cashier
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, $"/api/resto/orders/{o.Id}/settle", outsider, body), HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, $"/api/resto/orders/{o.Id}/settle", outsider, body with { Payments = new[] { Card(500m) } }), HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, $"/api/resto/orders/{o.Id}/settle", outsider, body with { SettlementRequestId = Guid.NewGuid() }), HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, $"/api/resto/orders/{o.Id}/settle", other.AccessToken, body), HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);
    }

    [Fact]
    public async Task A_key_already_used_by_another_order_or_a_retail_sale_is_a_conflict_and_never_returns_that_sale()
    {
        var (s, a) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        var firstSale = await ReadAsync<RestoSettlementResultDto>(await PostSettleAsync(a, s, key, Cash(1000m)));

        // the same key on a DIFFERENT open order of the same branch
        var b = await AnotherReadyOrderAsync(s);
        var reused = await PostSettleAsync(b, s, key, Cash(1000m));
        await ShouldFailAsync(reused, HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);
        (await reused.Content.ReadAsStringAsync()).Should().NotContain(firstSale.SaleNumber).And.NotContain(firstSale.SaleId.ToString());
        (await GetOrderAsync(b.Id)).Status.Should().Be(RestoOrderStatus.Open);

        // the same key already attached to a Retail checkout
        var retailKey = Guid.NewGuid();
        var retail = await CheckoutOkAsync(new CheckoutRequest(
            s.BranchId, s.SessionId, retailKey, new[] { new CheckoutItemInput(s.VariantId, 1m, null) }, new[] { Cash(500m) }));
        var c = await AnotherReadyOrderAsync(s);
        var clash = await PostSettleAsync(c, s, retailKey, Cash(1000m));
        await ShouldFailAsync(clash, HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);
        (await clash.Content.ReadAsStringAsync()).Should().NotContain(retail.SaleNumber);
        (await GetOrderAsync(c.Id)).Status.Should().Be(RestoOrderStatus.Open);
    }
}
