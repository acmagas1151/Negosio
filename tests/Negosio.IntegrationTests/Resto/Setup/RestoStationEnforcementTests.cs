using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

/// <summary>D-19: AddItem accepts only the station this branch has resolved for the product.</summary>
public class RestoStationEnforcementTests : RestoSetupTestBase
{
    public RestoStationEnforcementTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<Guid> AddStationAsync(Setup s, string name) =>
        (await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken,
            new CreateRestoStationRequest(s.BranchId, name)))).Id;

    private async Task<HttpResponseMessage> TryAddAsync(Setup s, RestoOrderDto order, Guid stationId)
    {
        Authorize(s.OwnerToken);
        return await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", new AddRestoItemRequest(
            order.RowVersion, order.Rounds.Single(r => r.Status == Negosio.Domain.Enums.RestoOrderRoundStatus.Draft).Id,
            s.VariantId, 1m, stationId, Array.Empty<Guid>(), null, null, null));
    }

    [Fact]
    public async Task A_single_station_branch_keeps_working_with_no_mapping_at_all()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var added = await AddItemAsync(order, order.Rounds.Single().Id, s, 1m);
        added.Rounds.Single().Items.Single().StationName.Should().Be("Kitchen");
    }

    [Fact]
    public async Task With_two_active_stations_and_no_mapping_the_item_is_rejected_as_unassigned()
    {
        var s = await SetupBillOutAsync(10m);
        var bar = await AddStationAsync(s, "Bar");
        var order = await AddRoundAsync(await OpenOrderAsync(s));

        await ShouldFailAsync(await TryAddAsync(s, order, s.StationId), HttpStatusCode.BadRequest, ErrorCodes.RestoStationNotAssigned);
        await ShouldFailAsync(await TryAddAsync(s, order, bar), HttpStatusCode.BadRequest, ErrorCodes.RestoStationNotAssigned);
    }

    [Fact]
    public async Task An_explicit_mapping_accepts_only_its_station_and_the_item_carries_that_stations_name()
    {
        var s = await SetupBillOutAsync(10m);
        var bar = await AddStationAsync(s, "Bar");
        var productId = await ProductIdAsync(s);
        (await SendAsync(HttpMethod.Put, $"/api/resto/branches/{s.BranchId}/products/{productId}/station", s.OwnerToken, new SetProductStationRequest(bar))).EnsureSuccessStatusCode();
        var order = await AddRoundAsync(await OpenOrderAsync(s));

        await ShouldFailAsync(await TryAddAsync(s, order, s.StationId), HttpStatusCode.BadRequest, ErrorCodes.RestoStationMismatch);

        var ok = await TryAddAsync(s, order, bar);
        ok.StatusCode.Should().Be(HttpStatusCode.OK, await ok.Content.ReadAsStringAsync());
        (await ReadAsync<RestoOrderDto>(ok)).Rounds.Single().Items.Single().StationName.Should().Be("Bar");
    }

    [Fact]
    public async Task A_mapped_station_that_was_later_disabled_is_reported_as_disabled()
    {
        var s = await SetupBillOutAsync(10m);
        var bar = await AddStationAsync(s, "Bar");
        var productId = await ProductIdAsync(s);
        (await SendAsync(HttpMethod.Put, $"/api/resto/branches/{s.BranchId}/products/{productId}/station", s.OwnerToken, new SetProductStationRequest(bar))).EnsureSuccessStatusCode();
        await SendAsync(HttpMethod.Post, $"/api/resto/stations/{bar}/deactivate", s.OwnerToken);
        var order = await AddRoundAsync(await OpenOrderAsync(s));

        await ShouldFailAsync(await TryAddAsync(s, order, bar), HttpStatusCode.BadRequest, ErrorCodes.RestoStationInactive);
    }

    [Fact]
    public async Task Earlier_items_keep_their_station_when_the_mapping_changes_later()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        order = await AddItemAsync(order, order.Rounds.Single().Id, s, 1m);
        var itemId = order.Rounds.Single().Items.Single().Id;

        var bar = await AddStationAsync(s, "Bar");
        var productId = await ProductIdAsync(s);
        (await SendAsync(HttpMethod.Put, $"/api/resto/branches/{s.BranchId}/products/{productId}/station", s.OwnerToken, new SetProductStationRequest(bar))).EnsureSuccessStatusCode();

        var after = await GetOrderAsync(order.Id);
        var item = after.Rounds.Single().Items.Single(i => i.Id == itemId);
        item.StationName.Should().Be("Kitchen");
        (await Client.GetFromJsonAsync<RestoOrderDto>($"/api/resto/orders/{order.Id}", TestJson.Options))!.Rounds.Single().Items.Should().ContainSingle();
    }
}
