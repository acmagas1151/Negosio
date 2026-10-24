using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoTableBoardTests : RestoSetupTestBase
{
    public RestoTableBoardTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<RestoTableBoardDto> BoardAsync(Setup s, string? token = null, Guid? branchId = null) =>
        await ReadAsync<RestoTableBoardDto>(await SendAsync(HttpMethod.Get, $"/api/resto/tables/board?branchId={branchId ?? s.BranchId}", token ?? s.OwnerToken));

    private async Task<Guid> AddTableAsync(Setup s, string name) =>
        (await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, name)))).Id;

    [Fact]
    public async Task A_branch_without_tables_has_an_empty_board_and_a_free_table_is_available()
    {
        var s = await SetupBillOutAsync(10m);
        var empty = await BoardAsync(s, branchId: (await CreateBranchAsync("BGC", "BGC")).Id);
        empty.Tables.Should().BeEmpty();

        var board = await BoardAsync(s);
        var row = board.Tables.Single();
        (row.Name, row.Occupancy, row.OpenOrder).Should().Be(("Table 1", RestoTableOccupancy.Available, null));
    }

    [Fact]
    public async Task An_open_bill_shows_who_opened_it_how_much_was_sent_and_what_is_still_a_draft()
    {
        var s = await SetupBillOutAsync(20m);
        var order = await OpenOrderAsync(s);
        order = await AddRoundAsync(order);
        var round1 = order.Rounds.Single().Id;
        order = await AddItemAsync(order, round1, s, 2m);
        order = await ReleaseRoundAsync(order, round1);
        var sentTotal = order.Summary.GrandTotal;
        order = await AddRoundAsync(order);
        order = await AddItemAsync(order, order.Rounds.Single(r => r.Status == RestoOrderRoundStatus.Draft).Id, s, 1m);

        var open = (await BoardAsync(s)).Tables.Single().OpenOrder!;
        (await BoardAsync(s)).Tables.Single().Occupancy.Should().Be(RestoTableOccupancy.Open);
        open.OrderId.Should().Be(order.Id);
        open.OpenedByName.Should().Be("Ace Agas");
        (open.SentItemCount, open.DraftItemCount, open.ReleasedRoundCount).Should().Be((1, 1, 1));
        open.SentTotal.Should().Be(sentTotal); // the server's own calculator, over released items only
    }

    [Fact]
    public async Task The_sent_total_matches_the_total_settlement_charges_once_everything_is_sent()
    {
        var s = await SetupBillOutAsync(20m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 3m);
        order = await ReleaseRoundAsync(order, roundId);

        var open = (await BoardAsync(s)).Tables.Single().OpenOrder!;
        var settled = await SettleAsync(order, s, Guid.NewGuid());
        open.SentTotal.Should().Be(settled.GrandTotal);
    }

    [Fact]
    public async Task A_disabled_table_with_an_open_order_still_shows_as_open_while_an_empty_one_shows_as_disabled()
    {
        var s = await SetupBillOutAsync(10m);
        var spare = await AddTableAsync(s, "Spare");
        await OpenOrderAsync(s); // Table 1
        await SendAsync(HttpMethod.Post, $"/api/resto/tables/{s.TableId}/deactivate", s.OwnerToken);
        await SendAsync(HttpMethod.Post, $"/api/resto/tables/{spare}/deactivate", s.OwnerToken);

        var board = await BoardAsync(s);
        board.Tables.Single(t => t.TableId == s.TableId).Occupancy.Should().Be(RestoTableOccupancy.Open);
        board.Tables.Single(t => t.TableId == spare).Occupancy.Should().Be(RestoTableOccupancy.Disabled);
    }

    [Fact]
    public async Task Settled_cancelled_and_unpaid_closed_orders_free_their_tables_and_pay_as_you_order_never_appears()
    {
        var s = await SetupBillOutAsync(30m);
        var t2 = await AddTableAsync(s, "T2");
        var t3 = await AddTableAsync(s, "T3");

        var settled = await AddRoundAsync(await OpenOrderAsync(s));
        settled = await AddItemAsync(settled, settled.Rounds.Single().Id, s, 1m);
        settled = await ReleaseRoundAsync(settled, settled.Rounds.Single().Id);
        await SettleAsync(settled, s, Guid.NewGuid());

        var cancelled = await OpenOrderAsync(s, t2);
        Authorize(s.OwnerToken);
        (await Client.PostAsJsonAsync($"/api/resto/orders/{cancelled.Id}/cancel", new CancelRestoOrderRequest(cancelled.RowVersion, "Mistake", null))).EnsureSuccessStatusCode();

        var closed = await AddRoundAsync(await OpenOrderAsync(s, t3));
        closed = await AddItemAsync(closed, closed.Rounds.Single().Id, s, 1m);
        closed = await ReleaseRoundAsync(closed, closed.Rounds.Single().Id);
        await UnpaidCloseAsync(closed);

        await OpenPayoOrderAsync(s); // a counter order has no table

        var board = await BoardAsync(s);
        board.Tables.Should().HaveCount(3).And.OnlyContain(t => t.Occupancy == RestoTableOccupancy.Available && t.OpenOrder == null);
    }

    [Fact]
    public async Task Scoping_roles_and_tenants()
    {
        var s = await SetupBillOutAsync(10m);
        await OpenOrderAsync(s);
        var bgc = await CreateBranchAsync("BGC", "BGC");

        var cashier = await TokenAsync("cash@example.com", UserRole.Cashier, s.BranchId);
        var own = await ReadAsync<RestoTableBoardDto>(await SendAsync(HttpMethod.Get, "/api/resto/tables/board", cashier));
        own.BranchId.Should().Be(s.BranchId);
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/tables/board?branchId={bgc.Id}", cashier), HttpStatusCode.Forbidden, ErrorCodes.BranchForbidden);

        (await SendAsync(HttpMethod.Get, "/api/resto/tables/board", s.OwnerToken)).StatusCode.Should().Be(HttpStatusCode.BadRequest); // an owner must name the branch

        var kitchen = await TokenAsync("kit@example.com", UserRole.KitchenStaff, s.BranchId);
        (await SendAsync(HttpMethod.Get, "/api/resto/tables/board", kitchen)).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        (await SendAsync(HttpMethod.Get, $"/api/resto/tables/board?branchId={s.BranchId}", other.AccessToken)).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
