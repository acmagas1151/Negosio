using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Application.Sales;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;
using Xunit;

namespace Negosio.IntegrationTests.Resto;

/// <summary>
/// M5: the kitchen display — the polling feed, the three ack/ready/served transitions, their interaction with a
/// void (the spec-9 race, Section 1.6 of the M5 plan), and authorization/isolation. The service-level role check
/// and the Draft-item resolver exception are M4-era concerns and not retested here.
/// </summary>
public class RestoKdsTests : RestoTestBase
{
    public RestoKdsTests(NegosioApiFactory factory) : base(factory)
    {
    }

    // ---- Setup ---------------------------------------------------------------------------------------

    /// <summary>A Bill-Out order with one released item: KitchenStatus is Pending, round Released, order Open.</summary>
    private async Task<(RestoOrderDto Order, Guid ItemId)> OpenWithReleasedItemAsync(Setup setup, Guid? tableId = null)
    {
        var order = await OpenOrderAsync(setup, tableId);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, setup, 1m);
        order = await ReleaseRoundAsync(order, roundId);
        return (order, order.Rounds.Single().Items.Single().Id);
    }

    private static HttpRequestMessage Acknowledge(Guid itemId) => new(HttpMethod.Post, $"/api/resto/kds/items/{itemId}/acknowledge");
    private static HttpRequestMessage Ready(Guid itemId) => new(HttpMethod.Post, $"/api/resto/kds/items/{itemId}/ready");
    private static HttpRequestMessage Served(Guid itemId) => new(HttpMethod.Post, $"/api/resto/kds/items/{itemId}/served");

    private static HttpRequestMessage VoidItem(RestoOrderDto order, Guid itemId) =>
        new(HttpMethod.Post, $"/api/resto/orders/{order.Id}/items/{itemId}/void")
        { Content = JsonContent.Create(new VoidRestoItemRequest(order.RowVersion, "Test void", Approval: null)) };

    private async Task<RestoKeysetPageDto<RestoKdsTicketDto>> GetTicketsAsync(Guid? branchId = null, Guid? stationId = null, Guid? afterItemId = null, int? limit = null)
    {
        var query = new List<string>();
        if (branchId is { } b) query.Add($"branchId={b}");
        if (stationId is { } s) query.Add($"stationId={s}");
        if (afterItemId is { } a) query.Add($"afterItemId={a}");
        if (limit is { } l) query.Add($"limit={l}");
        var url = "/api/resto/kds/tickets" + (query.Count > 0 ? "?" + string.Join('&', query) : "");
        return (await Client.GetFromJsonAsync<RestoKeysetPageDto<RestoKdsTicketDto>>(url, TestJson.Options))!;
    }

    // ---- Happy path and illegal transitions -----------------------------------------------------------

    [Fact]
    public async Task An_item_progresses_through_the_full_pending_to_served_lifecycle()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, itemId) = await OpenWithReleasedItemAsync(setup);

        var ack = await Client.SendAsync(Acknowledge(itemId));
        ack.StatusCode.Should().Be(HttpStatusCode.OK);
        var ackDto = (await ack.Content.ReadFromJsonAsync<RestoKdsTicketDto>(TestJson.Options))!;
        ackDto.KitchenStatus.Should().Be(RestoKitchenStatus.Acknowledged);
        ackDto.ItemId.Should().Be(itemId);

        var ready = await Client.SendAsync(Ready(itemId));
        ready.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ready.Content.ReadFromJsonAsync<RestoKdsTicketDto>(TestJson.Options))!.KitchenStatus.Should().Be(RestoKitchenStatus.Ready);

        var served = await Client.SendAsync(Served(itemId));
        served.StatusCode.Should().Be(HttpStatusCode.OK);
        (await served.Content.ReadFromJsonAsync<RestoKdsTicketDto>(TestJson.Options))!.KitchenStatus.Should().Be(RestoKitchenStatus.Served);
    }

    [Fact]
    public async Task An_illegal_jump_is_rejected_with_a_conflict()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);

        var res = await Client.SendAsync(Served(itemId)); // Pending -> Served directly, skipping Acknowledged/Ready

        res.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoKdsTransitionConflict);
    }

    [Fact]
    public async Task Repeating_an_already_done_transition_is_rejected_with_a_conflict()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);
        (await Client.SendAsync(Acknowledge(itemId))).EnsureSuccessStatusCode();

        var again = await Client.SendAsync(Acknowledge(itemId));

        again.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await again.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoKdsTransitionConflict);
    }

    // ---- Served response is not swallowed by the active-feed filter (Section 3.2 fix) -----------------

    [Fact]
    public async Task Marking_an_item_served_still_returns_it_correctly_even_though_it_leaves_the_active_feed()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);
        (await Client.SendAsync(Acknowledge(itemId))).EnsureSuccessStatusCode();
        (await Client.SendAsync(Ready(itemId))).EnsureSuccessStatusCode();

        var served = await Client.SendAsync(Served(itemId));
        served.StatusCode.Should().Be(HttpStatusCode.OK, "the transition committed; the active-feed filter must not make this response look like a failure");
        var dto = (await served.Content.ReadFromJsonAsync<RestoKdsTicketDto>(TestJson.Options))!;
        dto.KitchenStatus.Should().Be(RestoKitchenStatus.Served);
        dto.ItemId.Should().Be(itemId);

        var tickets = await GetTicketsAsync();
        tickets.Items.Should().NotContain(t => t.ItemId == itemId, "Served items drop off the active feed by design (D3)");
    }

    // ---- The spec-9 race: void vs. a KDS transition (Section 1.6/6 of the M5 plan) --------------------
    // Fixture: an OPEN Bill-Out order with a RELEASED round — not settled first (Section 1.7: settling first
    // would make void fail RestoOrderNotOpen before it ever reaches the conditional claim).

    [Fact]
    public async Task Void_first_then_acknowledge_fails_cleanly_with_no_waste()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, itemId) = await OpenWithReleasedItemAsync(setup);
        var before = await GetInventoryQuantityAsync(setup.BranchId, setup.VariantId);

        var voided = await Client.SendAsync(VoidItem(order, itemId));
        voided.StatusCode.Should().Be(HttpStatusCode.OK);
        (await GetInventoryQuantityAsync(setup.BranchId, setup.VariantId)).Should().Be(before, "Pending is not consumed — no waste");

        var ack = await Client.SendAsync(Acknowledge(itemId));
        ack.StatusCode.Should().Be(HttpStatusCode.Conflict, "the item is already voided");
        (await ack.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoKdsTransitionConflict);
    }

    [Fact]
    public async Task Kitchen_moving_first_means_a_later_void_charges_waste_for_the_state_that_actually_won()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, itemId) = await OpenWithReleasedItemAsync(setup);
        var before = await GetInventoryQuantityAsync(setup.BranchId, setup.VariantId);

        (await Client.SendAsync(Acknowledge(itemId))).EnsureSuccessStatusCode();

        var voided = await Client.SendAsync(VoidItem(order, itemId));
        voided.StatusCode.Should().Be(HttpStatusCode.OK);
        (await GetInventoryQuantityAsync(setup.BranchId, setup.VariantId)).Should().Be(before - 1m, "Acknowledged counts as consumed — one unit of waste");
    }

    [Fact]
    public async Task Concurrent_void_and_acknowledge_always_leave_the_item_in_exactly_one_consistent_state()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, itemId) = await OpenWithReleasedItemAsync(setup);
        var before = await GetInventoryQuantityAsync(setup.BranchId, setup.VariantId);

        var voidTask = Task.Run(() => Client.SendAsync(VoidItem(order, itemId)));
        var ackTask = Task.Run(() => Client.SendAsync(Acknowledge(itemId)));
        await Task.WhenAll(voidTask, ackTask);

        var after = await GetInventoryQuantityAsync(setup.BranchId, setup.VariantId);
        var ackSucceeded = ackTask.Result.StatusCode == HttpStatusCode.OK;
        voidTask.Result.StatusCode.Should().Be(HttpStatusCode.OK, "void's own retry means it always eventually claims the item, whichever order the two land in");

        if (ackSucceeded)
        {
            after.Should().Be(before - 1m, "the kitchen moved first, so void must charge waste for the Acknowledged state it actually saw");
        }
        else
        {
            after.Should().Be(before, "void moved first, so the item was still Pending — no waste — and Acknowledge correctly lost");
        }
    }

    // ---- Read: filtering ------------------------------------------------------------------------------

    [Fact]
    public async Task The_feed_excludes_served_voided_and_never_released_items()
    {
        var setup = await SetupBillOutAsync(10m);

        var (servedOrder, servedItemId) = await OpenWithReleasedItemAsync(setup);
        await Client.SendAsync(Acknowledge(servedItemId));
        await Client.SendAsync(Ready(servedItemId));
        await Client.SendAsync(Served(servedItemId));

        var otherTable = await InScopeAsync(async db =>
        {
            var table = RestoTable.Create(setup.TenantId, setup.BranchId, "Table 2");
            db.RestoTables.Add(table);
            await db.SaveChangesAsync();
            return table.Id;
        });
        var (voidedOrder, voidedItemId) = await OpenWithReleasedItemAsync(setup, otherTable);
        await Client.SendAsync(VoidItem(voidedOrder, voidedItemId));

        var draftTable = await InScopeAsync(async db =>
        {
            var table = RestoTable.Create(setup.TenantId, setup.BranchId, "Table 3");
            db.RestoTables.Add(table);
            await db.SaveChangesAsync();
            return table.Id;
        });
        var draftOrder = await OpenOrderAsync(setup, draftTable);
        draftOrder = await AddRoundAsync(draftOrder);
        var draftRoundId = draftOrder.Rounds.Single().Id;
        draftOrder = await AddItemAsync(draftOrder, draftRoundId, setup, 1m); // never released

        var pendingTable = await InScopeAsync(async db =>
        {
            var table = RestoTable.Create(setup.TenantId, setup.BranchId, "Table 4");
            db.RestoTables.Add(table);
            await db.SaveChangesAsync();
            return table.Id;
        });
        var (_, pendingItemId) = await OpenWithReleasedItemAsync(setup, pendingTable);

        var tickets = await GetTicketsAsync();

        tickets.Items.Select(t => t.ItemId).Should().BeEquivalentTo([pendingItemId]);
    }

    [Fact]
    public async Task The_feed_excludes_an_item_from_an_unpaid_closed_order()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, itemId) = await OpenWithReleasedItemAsync(setup);

        var closed = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/unpaid-close",
            new UnpaidCloseRestoOrderRequest(order.RowVersion, Guid.NewGuid(), "Walked out", Approval: null));
        closed.EnsureSuccessStatusCode();

        var tickets = await GetTicketsAsync();
        tickets.Items.Should().NotContain(t => t.ItemId == itemId);
    }

    [Fact]
    public async Task A_voided_sale_removes_its_tickets_from_the_feed_and_blocks_further_transitions()
    {
        // VoidSaleService never touches RestoOrder (R9: the order stays Settled after its Sale is voided), so the
        // KDS feed and transitions must exclude a voided Sale's items explicitly, or a ticket for a transaction
        // that no longer exists would keep progressing through the kitchen unnoticed.
        var setup = await SetupBillOutAsync(10m);
        var (order, itemId) = await OpenWithReleasedItemAsync(setup);
        (await Client.SendAsync(Acknowledge(itemId))).EnsureSuccessStatusCode();

        var settled = await SettleAsync(order, setup, Guid.NewGuid());
        var voided = await Client.SendAsync(new HttpRequestMessage(HttpMethod.Post, $"/api/sales/{settled.SaleId}/void")
        { Content = JsonContent.Create(new VoidSaleRequest("Customer cancelled after payment", Approval: null)) });
        voided.EnsureSuccessStatusCode();

        var tickets = await GetTicketsAsync();
        tickets.Items.Should().NotContain(t => t.ItemId == itemId, "the next poll must drop a ticket whose Sale has been voided");

        var ready = await Client.SendAsync(Ready(itemId));
        ready.StatusCode.Should().Be(HttpStatusCode.Conflict, "the item still exists and is in branch, so it's a conflict, not a 404 — it just can't progress any further");
        (await ready.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoKdsTransitionConflict);
    }

    [Fact]
    public async Task Station_filter_returns_only_that_stations_tickets()
    {
        var setup = await SetupBillOutAsync(10m);
        var otherStationId = await InScopeAsync(async db =>
        {
            var station = RestoStation.Create(setup.TenantId, setup.BranchId, "Bar");
            db.RestoStations.Add(station);
            await db.SaveChangesAsync();
            return station.Id;
        });

        // D-19 gives every product exactly one station per branch: with two active stations the kitchen product is
        // mapped to Kitchen and a second product is mapped to Bar (test updated for D-19; it previously sent the same
        // product to both stations).
        var barCategory = await CreateCategoryAsync("Bar items");
        var barProduct = await CreateSimpleProductAsync(barCategory.Id, "House cocktail", sku: "BAR-1");
        var kitchenProductId = await InScopeAsync(db => db.ProductVariants.Where(v => v.Id == setup.VariantId).Select(v => v.ProductId).SingleAsync());
        await InScopeAsync(async db =>
        {
            db.RestoProductStations.Add(RestoProductStation.Create(setup.TenantId, setup.BranchId, kitchenProductId, setup.StationId));
            db.RestoProductStations.Add(RestoProductStation.Create(setup.TenantId, setup.BranchId, barProduct.Product.Id, otherStationId));
            await db.SaveChangesAsync();
            return true;
        });

        var (_, kitchenItemId) = await OpenWithReleasedItemAsync(setup);

        var barTable = await InScopeAsync(async db =>
        {
            var table = RestoTable.Create(setup.TenantId, setup.BranchId, "Table Bar");
            db.RestoTables.Add(table);
            await db.SaveChangesAsync();
            return table.Id;
        });
        var barOrder = await OpenOrderAsync(setup, barTable);
        barOrder = await AddRoundAsync(barOrder);
        var barRoundId = barOrder.Rounds.Single().Id;
        var barSetup = setup with { StationId = otherStationId, VariantId = barProduct.Variants.Single().Id };
        barOrder = await AddItemAsync(barOrder, barRoundId, barSetup, 1m);
        barOrder = await ReleaseRoundAsync(barOrder, barRoundId);
        var barItemId = barOrder.Rounds.Single().Items.Single().Id;

        var kitchenTickets = await GetTicketsAsync(stationId: setup.StationId);
        kitchenTickets.Items.Select(t => t.ItemId).Should().BeEquivalentTo([kitchenItemId]);

        var barTickets = await GetTicketsAsync(stationId: otherStationId);
        barTickets.Items.Select(t => t.ItemId).Should().BeEquivalentTo([barItemId]);
    }

    [Fact]
    public async Task Pending_releases_page_through_every_active_ticket_exactly_once()
    {
        var setup = await SetupBillOutAsync(30m);
        var itemIds = new List<Guid>();
        for (var i = 0; i < 3; i++)
        {
            var table = await InScopeAsync(async db =>
            {
                var t = RestoTable.Create(setup.TenantId, setup.BranchId, $"Paging Table {i}");
                db.RestoTables.Add(t);
                await db.SaveChangesAsync();
                return t.Id;
            });
            var (_, itemId) = await OpenWithReleasedItemAsync(setup, table);
            itemIds.Add(itemId);
        }

        var first = await GetTicketsAsync(limit: 2);
        first.Items.Should().HaveCount(2);
        first.NextAfterId.Should().NotBeNull();

        var second = await GetTicketsAsync(afterItemId: first.NextAfterId, limit: 2);
        second.Items.Should().HaveCount(1);
        second.NextAfterId.Should().BeNull();

        first.Items.Concat(second.Items).Select(t => t.ItemId).Should().BeEquivalentTo(itemIds);
    }

    // ---- DTO content: table name and round number (Section 3.1/review) -------------------------------

    [Fact]
    public async Task The_ticket_carries_a_readable_table_name_and_round_number()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);

        var tickets = await GetTicketsAsync();
        var ticket = tickets.Items.Single(t => t.ItemId == itemId);

        ticket.TableId.Should().Be(setup.TableId);
        ticket.TableName.Should().Be("Table 1");
        ticket.RoundNumber.Should().Be(1);
    }

    // ---- Authorization and isolation -------------------------------------------------------------------

    [Theory]
    [InlineData(UserRole.KitchenStaff, true)]
    [InlineData(UserRole.Owner, true)]
    [InlineData(UserRole.Admin, true)]
    [InlineData(UserRole.Manager, true)]
    [InlineData(UserRole.Cashier, true)]
    [InlineData(UserRole.InventoryStaff, false)]
    [InlineData(UserRole.Viewer, false)]
    public async Task Only_pos_and_kitchen_roles_can_use_the_kds(UserRole role, bool allowed)
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);

        if (role is not (UserRole.Owner or UserRole.Admin))
        {
            Authorize(await AddTenantUserTokenAsync($"{role}@testco.com", role, setup.BranchId));
        }
        else if (role == UserRole.Admin)
        {
            Authorize(await AddTenantUserTokenAsync("admin@testco.com", UserRole.Admin));
        }

        var res = await Client.SendAsync(Acknowledge(itemId));

        res.StatusCode.Should().Be(allowed ? HttpStatusCode.OK : HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task A_kitchen_staff_token_with_no_open_register_session_anywhere_can_still_use_the_kds()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);

        // No OpenSessionAsync call for this user at all — O9 has no register-session requirement (Section 1.4).
        Authorize(await AddTenantUserTokenAsync("cook@testco.com", UserRole.KitchenStaff, setup.BranchId));

        var res = await Client.SendAsync(Acknowledge(itemId));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task A_cross_branch_item_is_not_found()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);
        var otherBranch = await CreateBranchAsync("Branch B", "BRB");

        Authorize(await AddTenantUserTokenAsync("cook.other@testco.com", UserRole.KitchenStaff, otherBranch.Id));
        var res = await Client.SendAsync(Acknowledge(itemId));

        res.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task A_cross_tenant_item_is_not_found()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, itemId) = await OpenWithReleasedItemAsync(setup);

        var otherTenant = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest(
            businessName: "Unrelated Kitchen Co", branchCode: "UNK", email: "owner.unrelated.kds@example.com"));
        Authorize(otherTenant.AccessToken);

        var res = await Client.SendAsync(Acknowledge(itemId));

        res.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
