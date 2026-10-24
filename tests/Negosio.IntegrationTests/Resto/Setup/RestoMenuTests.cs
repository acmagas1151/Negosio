using System.Net;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoMenuTests : RestoSetupTestBase
{
    public RestoMenuTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<PagedResult<RestoMenuItemDto>> MenuAsync(Setup s, string query = "", string? token = null, Guid? branchId = null) =>
        await ReadAsync<PagedResult<RestoMenuItemDto>>(await SendAsync(
            HttpMethod.Get, $"/api/resto/menu?branchId={branchId ?? s.BranchId}&pageSize=100{query}", token ?? s.OwnerToken));

    private async Task<ModifierGroupDto> GroupAsync(Setup s, string name, ModifierSelectionType type, params CreateModifierOptionRequest[] options) =>
        await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest(name, type, options)));

    private Task<HttpResponseMessage> AttachAsync(Setup s, Guid productId, params ProductModifierGroupInput[] groups) =>
        SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken, new SetProductModifierGroupsRequest(groups));

    [Fact]
    public async Task Each_item_carries_price_category_station_and_stock_in_one_call()
    {
        var s = await SetupBillOutAsync(10m);
        var menu = await MenuAsync(s);

        var item = menu.Items.Single();
        item.SellingPrice.Should().Be(75m);
        item.StockState.Should().Be(RestoStockState.InStock);
        item.QuantityAvailable.Should().Be(10m);
        item.StationId.Should().Be(s.StationId);
        (item.StationState, item.StationSource).Should().Be((RestoStationState.Assigned, RestoStationSource.SingleStationDefault));
        item.IsOrderable.Should().BeTrue();
        item.NotOrderableReason.Should().BeNull();
        item.VariantName.Should().BeNull(); // default variant
    }

    [Fact]
    public async Task Stock_states_are_untracked_out_low_and_in_stock_with_out_blocking_ordering()
    {
        var s = await SetupBillOutAsync(0m); // tracked, zero stock
        var category = await CreateCategoryAsync("Extras");
        await CreateSimpleProductAsync(category.Id, "Water", sku: "W-1", trackInventory: false);
        var low = await SeedStockedProductAsync(s.BranchId, category.Id, "Lowball", "L-1", openingStock: 3m);
        await InScopeAsync(async db =>
        {
            var row = await db.BranchInventories.SingleAsync(x => x.BranchId == s.BranchId && x.ProductVariantId == low.VariantId);
            row.SetReorderLevel(5m); // 3 on hand <= 5
            await db.SaveChangesAsync();
            return true;
        });

        var menu = await MenuAsync(s);
        var out1 = menu.Items.Single(i => i.ProductVariantId == s.VariantId);
        (out1.StockState, out1.IsOrderable, out1.NotOrderableReason).Should().Be((RestoStockState.Out, false, RestoNotOrderableReason.OutOfStock));
        menu.Items.Single(i => i.ProductName == "Water").StockState.Should().Be(RestoStockState.Untracked);
        var lowItem = menu.Items.Single(i => i.ProductName == "Lowball");
        (lowItem.StockState, lowItem.IsOrderable).Should().Be((RestoStockState.Low, true));
    }

    [Fact]
    public async Task Station_problems_explain_themselves_and_outrank_stock()
    {
        var s = await SetupBillOutAsync(0m); // also out of stock
        var productId = await ProductIdAsync(s);
        var bar = (await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, "/api/resto/stations", s.OwnerToken, new CreateRestoStationRequest(s.BranchId, "Bar")))).Id;

        var unassigned = (await MenuAsync(s)).Items.Single();
        (unassigned.StationState, unassigned.NotOrderableReason).Should().Be((RestoStationState.Unassigned, RestoNotOrderableReason.StationUnassigned));

        (await SendAsync(HttpMethod.Put, $"/api/resto/branches/{s.BranchId}/products/{productId}/station", s.OwnerToken, new SetProductStationRequest(bar))).EnsureSuccessStatusCode();
        await SendAsync(HttpMethod.Post, $"/api/resto/stations/{bar}/deactivate", s.OwnerToken);
        var disabled = (await MenuAsync(s)).Items.Single();
        (disabled.StationState, disabled.StationName, disabled.NotOrderableReason)
            .Should().Be((RestoStationState.AssignedDisabled, "Bar", RestoNotOrderableReason.StationDisabled));
    }

    [Fact]
    public async Task Only_active_groups_and_options_are_offered_ordered_and_a_broken_required_group_blocks_the_item()
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        var size = await GroupAsync(s, "Size", ModifierSelectionType.Single, new CreateModifierOptionRequest("Regular", 0m), new CreateModifierOptionRequest("Large", 20m));
        var extras = await GroupAsync(s, "Extras", ModifierSelectionType.Multiple, new CreateModifierOptionRequest("Cheese", 15m));
        (await AttachAsync(s, productId, new ProductModifierGroupInput(extras.Id, false, 2), new ProductModifierGroupInput(size.Id, true, 1))).EnsureSuccessStatusCode();

        var item = (await MenuAsync(s)).Items.Single();
        item.ModifierGroups.Select(g => g.Name).Should().Equal("Size", "Extras");
        item.ModifierGroups[0].IsRequired.Should().BeTrue();
        item.ModifierGroups[0].Options.Select(o => o.Name).Should().Equal("Regular", "Large");
        item.IsOrderable.Should().BeTrue();

        // one option off: it disappears, the item stays orderable
        await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{size.Id}/options/{size.Options[1].Id}/deactivate", s.OwnerToken);
        (await MenuAsync(s)).Items.Single().ModifierGroups[0].Options.Select(o => o.Name).Should().Equal("Regular");

        // the optional group off: it disappears
        await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{extras.Id}/deactivate", s.OwnerToken);
        (await MenuAsync(s)).Items.Single().ModifierGroups.Select(g => g.Name).Should().Equal("Size");

        // every option of the REQUIRED group off: nothing can satisfy it
        await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{size.Id}/options/{size.Options[0].Id}/deactivate", s.OwnerToken);
        var broken = (await MenuAsync(s)).Items.Single();
        (broken.IsOrderable, broken.NotOrderableReason).Should().Be((false, RestoNotOrderableReason.RequiredModifierUnavailable));

        // a required group that is itself disabled is equally unsatisfiable
        await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{size.Id}/reactivate", s.OwnerToken);
        await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{size.Id}/options/{size.Options[0].Id}/reactivate", s.OwnerToken);
        (await MenuAsync(s)).Items.Single().IsOrderable.Should().BeTrue();
        await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{size.Id}/deactivate", s.OwnerToken);
        (await MenuAsync(s)).Items.Single().NotOrderableReason.Should().Be(RestoNotOrderableReason.RequiredModifierUnavailable);
    }

    [Fact]
    public async Task Search_category_and_paging_are_deterministic_and_inactive_items_are_absent()
    {
        var s = await SetupBillOutAsync(10m);
        var food = await CreateCategoryAsync("Food");
        for (var i = 0; i < 6; i++)
        {
            await CreateSimpleProductAsync(food.Id, $"Dish {i}", sku: $"D-{i}");
        }

        (await MenuAsync(s, "&search=Dish 3")).Items.Should().ContainSingle(i => i.ProductName == "Dish 3");
        (await MenuAsync(s, $"&categoryId={food.Id}")).TotalCount.Should().Be(6);

        var seen = new List<Guid>();
        for (var page = 1; ; page++)
        {
            var result = await ReadAsync<PagedResult<RestoMenuItemDto>>(await SendAsync(
                HttpMethod.Get, $"/api/resto/menu?branchId={s.BranchId}&page={page}&pageSize=3", s.OwnerToken));
            seen.AddRange(result.Items.Select(i => i.ProductVariantId));
            if (page >= result.TotalPages)
            {
                break;
            }
        }

        seen.Should().HaveCount(7).And.OnlyHaveUniqueItems();

        var dish0 = (await MenuAsync(s, "&search=Dish 0")).Items.Single().ProductId;
        await InScopeAsync(async db =>
        {
            await db.Products.Where(p => p.Id == dish0).ExecuteUpdateAsync(u => u.SetProperty(p => p.IsActive, false));
            return true;
        });
        (await MenuAsync(s, "&search=Dish 0")).Items.Should().BeEmpty();
    }

    [Fact]
    public async Task A_cashier_always_sees_their_own_branchs_stock_and_stations_and_other_tenants_see_nothing()
    {
        var s = await SetupBillOutAsync(10m);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var cashier = await TokenAsync("cash@example.com", UserRole.Cashier, s.BranchId);

        // a cashier gets their own branch by default, and asking for another branch is refused outright
        var own = await ReadAsync<PagedResult<RestoMenuItemDto>>(await SendAsync(HttpMethod.Get, "/api/resto/menu", cashier));
        own.Items.Single().QuantityAvailable.Should().Be(10m);
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/menu?branchId={bgc.Id}", cashier), HttpStatusCode.Forbidden, ErrorCodes.BranchForbidden);

        // the owner viewing BGC sees BGC's reality: no stock, no station, so unassigned and out
        var bgcView = (await MenuAsync(s, branchId: bgc.Id)).Items.Single();
        (bgcView.QuantityAvailable, bgcView.StationState).Should().Be((0m, RestoStationState.Unassigned));

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        var otherBranch = await InTenantScopeAsync(other.User.TenantId, db => db.Branches.Select(b => b.Id).FirstAsync());
        (await ReadAsync<PagedResult<RestoMenuItemDto>>(await SendAsync(
            HttpMethod.Get, $"/api/resto/menu?branchId={otherBranch}", other.AccessToken))).Items.Should().BeEmpty();
    }

    [Fact]
    public async Task Roles_without_pos_access_cannot_read_the_menu()
    {
        var s = await SetupBillOutAsync(10m);
        foreach (var role in new[] { UserRole.KitchenStaff, UserRole.InventoryStaff, UserRole.Viewer })
        {
            var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
            (await SendAsync(HttpMethod.Get, "/api/resto/menu", token)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }
    }
}
