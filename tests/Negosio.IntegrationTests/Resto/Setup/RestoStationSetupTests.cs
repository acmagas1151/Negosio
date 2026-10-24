using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoStationSetupTests : RestoSetupTestBase
{
    public RestoStationSetupTests(NegosioApiFactory factory) : base(factory)
    {
    }

    [Fact]
    public async Task Owner_creates_lists_renames_disables_and_reenables_a_station()
    {
        var s = await SetupBillOutAsync(10m); // main branch + "Kitchen"
        var created = await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken,
            new CreateRestoStationRequest(s.BranchId, "Bar")));
        created.Name.Should().Be("Bar");

        var list = await ReadAsync<List<RestoStationDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/stations?branchId={s.BranchId}", s.OwnerToken));
        list.Select(t => t.Name).Should().BeEquivalentTo(new[] { "Kitchen", "Bar" });

        (await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Put, $"/api/resto/stations/{created.Id}", s.OwnerToken, new RenameRestoStationRequest("Bar 2")))).Name.Should().Be("Bar 2");
        (await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, $"/api/resto/stations/{created.Id}/deactivate", s.OwnerToken))).IsActive.Should().BeFalse();
        (await ReadAsync<List<RestoStationDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/stations?branchId={s.BranchId}&isActive=true", s.OwnerToken)))
            .Should().NotContain(t => t.Id == created.Id);
        (await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, $"/api/resto/stations/{created.Id}/reactivate", s.OwnerToken))).IsActive.Should().BeTrue();
    }

    [Fact]
    public async Task Duplicate_station_names_are_rejected_in_a_branch_but_allowed_in_another_even_under_a_race()
    {
        var s = await SetupBillOutAsync(10m);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken, new CreateRestoStationRequest(s.BranchId, "KITCHEN")),
            HttpStatusCode.Conflict, ErrorCodes.RestoStationNameTaken);
        var other = await CreateBranchAsync("BGC", "BGC");
        (await SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken, new CreateRestoStationRequest(other.Id, "Kitchen")))
            .StatusCode.Should().Be(HttpStatusCode.Created);

        for (var round = 0; round < 3; round++)
        {
            var name = "Race " + round;
            var results = await Task.WhenAll(
                SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken, new CreateRestoStationRequest(s.BranchId, name)),
                SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken, new CreateRestoStationRequest(s.BranchId, name)));
            results.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(HttpStatusCode.Created, HttpStatusCode.Conflict);
            (await InScopeAsync(db => db.RestoStations.CountAsync(x => x.Name == name))).Should().Be(1);
        }
    }

    [Theory]
    [InlineData(UserRole.Manager, true)]
    [InlineData(UserRole.Cashier, false)]
    [InlineData(UserRole.KitchenStaff, false)]
    public async Task Only_management_roles_may_write_stations_and_a_manager_stays_in_their_branch(UserRole role, bool allowed)
    {
        var s = await SetupBillOutAsync(10m);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
        (await SendAsync(HttpMethod.Post, "/api/resto/stations", token, new CreateRestoStationRequest(s.BranchId, "Pass " + role)))
            .StatusCode.Should().Be(allowed ? HttpStatusCode.Created : HttpStatusCode.Forbidden);

        if (allowed)
        {
            var bgc = await CreateBranchAsync("BGC", "BGC");
            var foreign = await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken, new CreateRestoStationRequest(bgc.Id, "BGC Grill")));
            await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/stations", token, new CreateRestoStationRequest(bgc.Id, "Hijack")), HttpStatusCode.Forbidden, ErrorCodes.BranchForbidden);
            await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/stations/{foreign.Id}", token, new RenameRestoStationRequest("Hijack")), HttpStatusCode.NotFound, ErrorCodes.RestoStationNotFound);
        }
    }

    [Fact]
    public async Task Another_tenant_cannot_see_or_change_these_stations()
    {
        var s = await SetupBillOutAsync(10m);
        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        (await ReadAsync<List<RestoStationDto>>(await SendAsync(HttpMethod.Get, "/api/resto/stations", other.AccessToken))).Should().BeEmpty();
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/stations/{s.StationId}", other.AccessToken, new RenameRestoStationRequest("x")),
            HttpStatusCode.NotFound, ErrorCodes.RestoStationNotFound);
    }

    [Fact]
    public async Task KitchenStaff_can_list_stations_of_their_branch_but_not_write()
    {
        var s = await SetupBillOutAsync(10m);
        var kitchen = await TokenAsync("kit@example.com", UserRole.KitchenStaff, s.BranchId);
        var list = await ReadAsync<List<RestoStationDto>>(await SendAsync(HttpMethod.Get, "/api/resto/stations", kitchen));
        list.Should().ContainSingle(x => x.Id == s.StationId);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/stations", kitchen, new CreateRestoStationRequest(s.BranchId, "Bar")), HttpStatusCode.Forbidden);
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{s.StationId}/impact", kitchen), HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task A_disabled_station_rejects_new_items_but_its_existing_ticket_stays_on_the_kds_and_can_be_served()
    {
        var s = await SetupBillOutAsync(20m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 1m);
        order = await ReleaseRoundAsync(order, roundId);
        var itemId = order.Rounds.Single().Items.Single().Id;

        await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, $"/api/resto/stations/{s.StationId}/deactivate", s.OwnerToken));

        var feed = await ReadAsync<RestoKeysetPageDto<RestoKdsTicketDto>>(await SendAsync(HttpMethod.Get, "/api/resto/kds/tickets", s.OwnerToken));
        feed.Items.Should().Contain(t => t.ItemId == itemId);
        foreach (var step in new[] { "acknowledge", "ready", "served" })
        {
            (await SendAsync(HttpMethod.Post, $"/api/resto/kds/items/{itemId}/{step}", s.OwnerToken)).EnsureSuccessStatusCode();
        }

        order = await AddRoundAsync(await GetOrderAsync(order.Id));
        Authorize(s.OwnerToken);
        var add = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", new AddRestoItemRequest(
            order.RowVersion, order.Rounds.Single(r => r.Status == RestoOrderRoundStatus.Draft).Id, s.VariantId, 1m, s.StationId,
            Array.Empty<Guid>(), null, null, null));
        await ShouldFailAsync(add, HttpStatusCode.BadRequest, ErrorCodes.RestoStationInactive);
    }

    [Fact]
    public async Task Station_impact_live_tickets_equal_the_kds_feed_including_voided_sale_and_served_exclusions()
    {
        var w = await BuildWorldAsync(); // open order, settled orders, a Resto sale that was VOIDED, an unpaid closure, a voided item
        var feed = await ReadAsync<RestoKeysetPageDto<RestoKdsTicketDto>>(await SendAsync(HttpMethod.Get, "/api/resto/kds/tickets?limit=200", w.Setup.OwnerToken));
        var impact = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{w.Setup.StationId}/impact", w.Setup.OwnerToken));

        impact.LiveTicketCount.Should().Be(feed.Items.Count); // same eligibility rule, by construction and by test
        feed.Items.Should().NotContain(t => t.OrderId == w.VoidedOrderId); // the voided Sale's tickets are excluded from both
        impact.LiveTicketCount.Should().BeGreaterThan(0);
    }

    [Fact]
    public async Task Station_impact_counts_draft_items_and_serving_a_ticket_removes_it_from_the_live_count()
    {
        var s = await SetupBillOutAsync(20m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 1m); // draft
        var draft = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{s.StationId}/impact", s.OwnerToken));
        (draft.DraftItemCount, draft.LiveTicketCount).Should().Be((1, 0));

        order = await ReleaseRoundAsync(order, roundId); // now a live ticket
        var live = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{s.StationId}/impact", s.OwnerToken));
        (live.DraftItemCount, live.LiveTicketCount).Should().Be((0, 1));

        var itemId = order.Rounds.Single().Items.Single().Id;
        foreach (var step in new[] { "acknowledge", "ready", "served" })
        {
            (await SendAsync(HttpMethod.Post, $"/api/resto/kds/items/{itemId}/{step}", s.OwnerToken)).EnsureSuccessStatusCode();
        }

        var served = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{s.StationId}/impact", s.OwnerToken));
        served.LiveTicketCount.Should().Be(0);
    }
}
