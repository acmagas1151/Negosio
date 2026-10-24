using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;
using Xunit;

namespace Negosio.IntegrationTests.Resto;

/// <summary>
/// The web client retries an add-item whose response was lost by re-sending the identical request with the identical
/// <c>expectedRowVersion</c> (Stage 4 plan §3.2). That is only duplicate-proof if EVERY mutation advances the parent order's
/// version and the version is compared after the order lock. These tests pin both halves.
/// </summary>
public class RestoOrderVersionTests : RestoTestBase
{
    public RestoOrderVersionTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private static string V(RestoOrderDto order) => Convert.ToBase64String(order.RowVersion);

    private async Task<RestoOrderDto> PostOrderAsync(string path, object body)
    {
        var response = await Client.PostAsJsonAsync($"/api/resto/orders/{path}", body);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
    }

    [Fact]
    public async Task The_kitchen_note_is_returned_on_the_item_and_survives_a_fresh_read()
    {
        var setup = await SetupPayoAsync(openingStock: 20m);
        var open = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.PayAsYouOrder, setup.SessionId, setup.BranchId, null, "Counter"));
        open.EnsureSuccessStatusCode();
        var order = (await open.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;

        var response = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", new AddRestoItemRequest(
            order.RowVersion, roundId, setup.VariantId, 1m, setup.StationId,
            Array.Empty<Guid>(), Discount: null, Approval: null, KitchenNote: "  no onions  "));
        response.EnsureSuccessStatusCode();
        var added = (await response.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
        added.Rounds.Single().Items.Single().KitchenNote.Should().Be("no onions");

        (await GetOrderAsync(order.Id)).Rounds.Single().Items.Single().KitchenNote.Should().Be("no onions");

        var withoutNote = await AddItemAsync(added, roundId, setup, quantity: 1m);
        withoutNote.Rounds.Single().Items.Count(i => i.KitchenNote is null).Should().Be(1);
    }

    [Fact]
    public async Task Every_order_mutation_returns_a_new_row_version()
    {
        var setup = await SetupBillOutAsync(openingStock: 20m);
        var order = await OpenOrderAsync(setup);
        var versions = new List<string> { V(order) };

        order = await AddRoundAsync(order);
        versions.Add(V(order));
        var roundId = order.Rounds.Single().Id;

        order = await AddItemAsync(order, roundId, setup, quantity: 1m);
        versions.Add(V(order));
        var firstItem = order.Rounds.Single().Items.Single();

        order = await AddItemAsync(order, roundId, setup, quantity: 1m);
        versions.Add(V(order));

        // Void of a never-released (draft) item.
        order = await PostOrderAsync($"{order.Id}/items/{firstItem.Id}/void",
            new VoidRestoItemRequest(order.RowVersion, "Removed before payment", Approval: null));
        versions.Add(V(order));

        order = await ReleaseRoundAsync(order, roundId);
        versions.Add(V(order));

        await SettleAsync(order, setup, Guid.NewGuid());
        var settled = await GetOrderAsync(order.Id);
        versions.Add(V(settled));

        versions.Should().OnlyHaveUniqueItems("each mutation must produce a version the previous request could not match");
    }

    [Fact]
    public async Task Cancel_and_unpaid_close_each_return_a_new_row_version()
    {
        var setup = await SetupBillOutAsync(openingStock: 20m);

        var cancelled = await OpenOrderAsync(setup);
        cancelled = await AddRoundAsync(cancelled);
        cancelled = await AddItemAsync(cancelled, cancelled.Rounds.Single().Id, setup, quantity: 1m);
        var beforeCancel = V(cancelled);
        var afterCancel = await PostOrderAsync($"{cancelled.Id}/cancel",
            new CancelRestoOrderRequest(cancelled.RowVersion, "Customer changed their mind", Approval: null));
        afterCancel.Status.Should().Be(RestoOrderStatus.Cancelled);
        V(afterCancel).Should().NotBe(beforeCancel);

        var closed = await OpenOrderAsync(setup);
        closed = await AddRoundAsync(closed);
        var roundId = closed.Rounds.Single().Id;
        closed = await AddItemAsync(closed, roundId, setup, quantity: 1m);
        closed = await ReleaseRoundAsync(closed, roundId);
        var beforeClose = V(closed);
        var afterClose = await PostOrderAsync($"{closed.Id}/unpaid-close",
            new UnpaidCloseRestoOrderRequest(closed.RowVersion, Guid.NewGuid(), "Walked out", Approval: null));
        afterClose.Status.Should().Be(RestoOrderStatus.UnpaidClosed);
        V(afterClose).Should().NotBe(beforeClose);
    }

    [Fact]
    public async Task Re_sending_an_identical_add_item_request_never_adds_the_line_twice()
    {
        var setup = await SetupPayoAsync(openingStock: 20m);
        var open = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.PayAsYouOrder, setup.SessionId, setup.BranchId, null, "Counter"));
        open.EnsureSuccessStatusCode();
        var order = (await open.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;

        var request = new AddRestoItemRequest(
            order.RowVersion, roundId, setup.VariantId, 1m, setup.StationId,
            Array.Empty<Guid>(), Discount: null, Approval: null, KitchenNote: null);

        var first = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", request);
        first.StatusCode.Should().Be(HttpStatusCode.OK);

        // The lost-response retry: byte-identical request, same expectedRowVersion.
        var second = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", request);
        second.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await second.Content.ReadFromJsonAsync<ApiErrorBody>(TestJson.Options))!.Code
            .Should().Be(ErrorCodes.RestoOrderConcurrencyConflict);

        (await GetOrderAsync(order.Id)).Rounds.Single().Items.Should().HaveCount(1);
    }

    [Fact]
    public async Task Two_identical_add_item_requests_in_flight_together_add_exactly_one_line()
    {
        var setup = await SetupPayoAsync(openingStock: 20m);
        var open = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.PayAsYouOrder, setup.SessionId, setup.BranchId, null, "Counter"));
        open.EnsureSuccessStatusCode();
        var order = (await open.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;

        var request = new AddRestoItemRequest(
            order.RowVersion, roundId, setup.VariantId, 1m, setup.StationId,
            Array.Empty<Guid>(), Discount: null, Approval: null, KitchenNote: null);

        var results = await Task.WhenAll(
            Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", request),
            Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", request));

        results.Count(r => r.StatusCode == HttpStatusCode.OK).Should().Be(1);
        results.Count(r => r.StatusCode == HttpStatusCode.Conflict).Should().Be(1);
        (await GetOrderAsync(order.Id)).Rounds.Single().Items.Should().HaveCount(1);
    }
}
