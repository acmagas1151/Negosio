using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoOrderListTests : RestoSetupTestBase
{
    public RestoOrderListTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<RestoKeysetPageDto<RestoOrderListRowDto>> ListAsync(Setup s, string query = "", string? token = null) =>
        await ReadAsync<RestoKeysetPageDto<RestoOrderListRowDto>>(await SendAsync(
            HttpMethod.Get, $"/api/resto/orders?branchId={s.BranchId}{query}", token ?? s.OwnerToken));

    private Task BackdateOpenedAsync(Guid orderId, DateTime openedAtUtc) => InScopeAsync(async db =>
    {
        await db.RestoOrders.Where(o => o.Id == orderId).ExecuteUpdateAsync(u => u.SetProperty(o => o.OpenedAtUtc, openedAtUtc));
        return true;
    });

    private async Task<List<Guid>> OpenPayoOrdersAsync(Setup s, int count)
    {
        var ids = new List<Guid>();
        for (var i = 0; i < count; i++)
        {
            ids.Add((await OpenPayoOrderAsync(s)).Id);
        }

        return ids;
    }

    [Fact]
    public async Task Defaults_to_open_orders_newest_first_with_status_and_mine_filters()
    {
        var s = await SetupBillOutAsync(20m);
        var older = await OpenOrderAsync(s);
        await BackdateOpenedAsync(older.Id, DateTime.UtcNow.AddHours(-2));
        var payo = await OpenPayoOrderAsync(s);

        var open = await ListAsync(s);
        open.Items.Select(i => i.OrderId).Should().Equal(payo.Id, older.Id);
        open.Items[1].TableName.Should().Be("Table 1");
        open.Items[0].TableId.Should().BeNull();
        open.NextAfterId.Should().BeNull();

        Authorize(s.OwnerToken);
        (await Client.PostAsJsonAsync($"/api/resto/orders/{payo.Id}/cancel", new CancelRestoOrderRequest(payo.RowVersion, "Test", null))).EnsureSuccessStatusCode();
        (await ListAsync(s, "&status=Cancelled")).Items.Should().ContainSingle(i => i.OrderId == payo.Id && i.Status == RestoOrderStatus.Cancelled);
        (await ListAsync(s)).Items.Select(i => i.OrderId).Should().Equal(older.Id);

        var cashierToken = await TokenAsync("cash@example.com", UserRole.Cashier, s.BranchId);
        (await ListAsync(s, "&mine=true", cashierToken)).Items.Should().BeEmpty(); // the cashier opened nothing
        (await ListAsync(s, "&mine=true")).Items.Should().ContainSingle(i => i.OrderId == older.Id);
    }

    [Fact]
    public async Task Keyset_paging_with_identical_timestamps_returns_every_order_exactly_once()
    {
        var s = await SetupPayoAsync(10m);
        var ids = await OpenPayoOrdersAsync(s, 5);
        var same = DateTime.UtcNow.AddMinutes(-30);
        foreach (var id in ids)
        {
            await BackdateOpenedAsync(id, same);
        }

        var seen = new List<Guid>();
        Guid? after = null;
        for (var guard = 0; guard < 10; guard++)
        {
            var page = await ListAsync(s, "&limit=2" + (after is null ? "" : $"&afterId={after}"));
            seen.AddRange(page.Items.Select(i => i.OrderId));
            after = page.NextAfterId;
            if (after is null)
            {
                break;
            }
        }

        seen.Should().HaveCount(5).And.OnlyHaveUniqueItems().And.BeEquivalentTo(ids);
        seen.Should().Equal(await InScopeAsync(db => db.RestoOrders.Where(o => ids.Contains(o.Id)).OrderBy(o => o.Id).Select(o => o.Id).ToListAsync()));
    }

    [Fact]
    public async Task The_limit_defaults_to_fifty_and_is_capped_at_two_hundred()
    {
        var s = await SetupPayoAsync(10m);
        await InScopeAsync(async db =>
        {
            var owner = await db.Users.Select(u => u.Id).FirstAsync();
            for (var i = 0; i < 205; i++)
            {
                db.RestoOrders.Add(RestoOrder.OpenPayAsYouOrder(s.TenantId, s.BranchId, s.SessionId, owner, "Bulk " + i, false, 0m));
            }

            await db.SaveChangesAsync();
            return true;
        });

        (await ListAsync(s)).Items.Should().HaveCount(50);
        (await ListAsync(s, "&limit=500")).Items.Should().HaveCount(200);
        (await ListAsync(s, "&limit=0")).Items.Should().HaveCount(1);
    }

    [Fact]
    public async Task An_anchor_whose_status_changed_while_paging_is_still_a_valid_cursor()
    {
        var s = await SetupPayoAsync(10m);
        var ids = await OpenPayoOrdersAsync(s, 4);
        for (var i = 0; i < ids.Count; i++)
        {
            await BackdateOpenedAsync(ids[i], DateTime.UtcNow.AddMinutes(-(10 + i))); // ids[0] newest
        }

        var page1 = await ListAsync(s, "&limit=2");
        page1.Items.Select(i => i.OrderId).Should().Equal(ids[0], ids[1]);
        var anchor = page1.Items[^1];

        Authorize(s.OwnerToken);
        var current = await GetOrderAsync(anchor.OrderId);
        (await Client.PostAsJsonAsync($"/api/resto/orders/{anchor.OrderId}/cancel", new CancelRestoOrderRequest(current.RowVersion, "Test", null))).EnsureSuccessStatusCode();

        var page2 = await ListAsync(s, $"&limit=2&afterId={page1.NextAfterId}");
        page2.Items.Select(i => i.OrderId).Should().Equal(ids[2], ids[3]);
        page2.Items.Select(i => i.OrderId).Should().NotContain(new[] { ids[0], ids[1] });
    }

    [Fact]
    public async Task A_cursor_outside_the_callers_scope_is_rejected_and_never_changes_the_results()
    {
        var s = await SetupPayoAsync(10m);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var ownerId = await GetUserIdFromTokenAsync(s.OwnerToken);
        var foreignOrderId = await InScopeAsync(async db =>
        {
            var order = RestoOrder.OpenPayAsYouOrder(s.TenantId, bgc.Id, s.SessionId, ownerId, "BGC counter", false, 0m);
            db.RestoOrders.Add(order);
            await db.SaveChangesAsync();
            return order.Id;
        });
        var cashier = await TokenAsync("cash@example.com", UserRole.Cashier, s.BranchId);
        var mine = (await OpenPayoOrdersAsync(s, 1)).Single(); // opened by the owner, so not the cashier's

        var baseline = await ListAsync(s, token: cashier);

        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders?afterId={foreignOrderId}", cashier), HttpStatusCode.BadRequest, ErrorCodes.RestoInvalidCursor);
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders?mine=true&afterId={mine}", cashier), HttpStatusCode.BadRequest, ErrorCodes.RestoInvalidCursor);
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders?afterId={Guid.NewGuid()}", cashier), HttpStatusCode.BadRequest, ErrorCodes.RestoInvalidCursor);
        (await ListAsync(s, token: cashier)).Items.Select(i => i.OrderId).Should().Equal(baseline.Items.Select(i => i.OrderId));

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        var otherBranch = await InTenantScopeAsync(other.User.TenantId, db => db.Branches.Select(b => b.Id).FirstAsync());
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders?branchId={otherBranch}&afterId={mine}", other.AccessToken), HttpStatusCode.BadRequest, ErrorCodes.RestoInvalidCursor);
    }

    [Fact]
    public async Task A_listed_order_can_be_opened_again_after_a_refresh_and_totals_match_the_board()
    {
        var s = await SetupBillOutAsync(20m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        order = await AddItemAsync(order, order.Rounds.Single().Id, s, 2m);
        order = await ReleaseRoundAsync(order, order.Rounds.Single().Id);

        var row = (await ListAsync(s)).Items.Single();
        var reopened = await GetOrderAsync(row.OrderId);
        reopened.Id.Should().Be(order.Id);
        row.SentTotal.Should().Be(order.Summary.GrandTotal);

        var board = await ReadAsync<RestoTableBoardDto>(await SendAsync(HttpMethod.Get, $"/api/resto/tables/board?branchId={s.BranchId}", s.OwnerToken));
        board.Tables.Single().OpenOrder!.SentTotal.Should().Be(row.SentTotal);
        (row.SentItemCount, row.DraftItemCount).Should().Be((1, 0));
    }

    [Fact]
    public async Task Scoping_by_branch_tenant_and_role()
    {
        var s = await SetupPayoAsync(10m);
        await OpenPayoOrderAsync(s);
        var cashier = await TokenAsync("cash@example.com", UserRole.Cashier, s.BranchId);
        var bgc = await CreateBranchAsync("BGC", "BGC");

        (await SendAsync(HttpMethod.Get, $"/api/resto/orders?branchId={bgc.Id}", cashier)).StatusCode.Should().Be(HttpStatusCode.OK); // a list ignores the branch hint and shows their own
        (await ReadAsync<RestoKeysetPageDto<RestoOrderListRowDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/orders?branchId={bgc.Id}", cashier)))
            .Items.Should().OnlyContain(i => i.BranchId == s.BranchId);

        var kitchen = await TokenAsync("kit@example.com", UserRole.KitchenStaff, s.BranchId);
        (await SendAsync(HttpMethod.Get, "/api/resto/orders", kitchen)).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        (await ReadAsync<RestoKeysetPageDto<RestoOrderListRowDto>>(await SendAsync(HttpMethod.Get, "/api/resto/orders", other.AccessToken))).Items.Should().BeEmpty();
    }
}
