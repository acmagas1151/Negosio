using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

public class RestoProductModifierAttachmentTests : RestoSetupTestBase
{
    public RestoProductModifierAttachmentTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<ModifierGroupDto> CreateGroupAsync(Setup s, string name, ModifierSelectionType type, params CreateModifierOptionRequest[] options) =>
        await ReadAsync<ModifierGroupDto>(await SendAsync(
            HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest(name, type, options)));

    private Task<HttpResponseMessage> PutAsync(Setup s, Guid productId, params ProductModifierGroupInput[] groups) =>
        SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken, new SetProductModifierGroupsRequest(groups));

    [Fact]
    public async Task Set_replaces_the_attachment_list_and_required_groups_are_enforced_at_add_item()
    {
        var s = await SetupBillOutAsync(20m);
        var productId = await ProductIdAsync(s);
        var size = await CreateGroupAsync(s, "Size", ModifierSelectionType.Single, new CreateModifierOptionRequest("Large", 20m));
        var put = await ReadAsync<List<ProductModifierGroupDto>>(await PutAsync(s, productId, new ProductModifierGroupInput(size.Id, true, 1)));
        put.Should().ContainSingle(x => x.ModifierGroupId == size.Id && x.IsRequired);
        (await ReadAsync<List<ModifierGroupDto>>(await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups", s.OwnerToken)))
            .Single(g => g.Id == size.Id).AttachedProductCount.Should().Be(1);

        var order = await AddRoundAsync(await OpenOrderAsync(s));
        Authorize(s.OwnerToken);
        var res = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", new AddRestoItemRequest(
            order.RowVersion, order.Rounds.Single().Id, s.VariantId, 1m, s.StationId, Array.Empty<Guid>(), null, null, null));
        await ShouldFailAsync(res, HttpStatusCode.BadRequest, ErrorCodes.RestoRequiredModifierMissing);

        (await PutAsync(s, productId)).IsSuccessStatusCode.Should().BeTrue();
        (await ReadAsync<List<ProductModifierGroupDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken))).Should().BeEmpty();
    }

    [Fact]
    public async Task Updating_an_attachment_changes_required_and_order_in_place()
    {
        var s = await SetupBillOutAsync(20m);
        var productId = await ProductIdAsync(s);
        var a = await CreateGroupAsync(s, "A", ModifierSelectionType.Single);
        var b = await CreateGroupAsync(s, "B", ModifierSelectionType.Multiple);
        await ReadAsync<List<ProductModifierGroupDto>>(await PutAsync(s, productId, new ProductModifierGroupInput(a.Id, false, 2), new ProductModifierGroupInput(b.Id, false, 1)));
        var after = await ReadAsync<List<ProductModifierGroupDto>>(await PutAsync(s, productId, new ProductModifierGroupInput(a.Id, true, 1), new ProductModifierGroupInput(b.Id, false, 2)));
        after.Select(x => (x.GroupName, x.IsRequired)).Should().Equal(("A", true), ("B", false));
        (await InScopeAsync(db => db.ProductModifierGroups.CountAsync(x => x.ProductId == productId))).Should().Be(2);
    }

    [Fact]
    public async Task Unknown_duplicate_inactive_and_foreign_tenant_groups_and_products_are_rejected()
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        var g = await CreateGroupAsync(s, "Size", ModifierSelectionType.Single);

        await ShouldFailAsync(await PutAsync(s, productId, new ProductModifierGroupInput(Guid.NewGuid(), false, 1)),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierGroupNotFound);
        (await PutAsync(s, productId, new ProductModifierGroupInput(g.Id, false, 1), new ProductModifierGroupInput(g.Id, true, 2)))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await ShouldFailAsync(await PutAsync(s, Guid.NewGuid()), HttpStatusCode.NotFound, ErrorCodes.ProductNotFound);

        // an inactive group cannot be newly attached
        await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/deactivate", s.OwnerToken);
        await ShouldFailAsync(await PutAsync(s, productId, new ProductModifierGroupInput(g.Id, false, 1)),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierGroupNotFound);

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", other.AccessToken,
            new SetProductModifierGroupsRequest(Array.Empty<ProductModifierGroupInput>())), HttpStatusCode.NotFound, ErrorCodes.ProductNotFound);
        var foreign = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", other.AccessToken,
            new CreateModifierGroupRequest("Foreign", ModifierSelectionType.Single, null)));
        await ShouldFailAsync(await PutAsync(s, productId, new ProductModifierGroupInput(foreign.Id, false, 1)),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierGroupNotFound);
    }

    [Theory]
    [InlineData(UserRole.Manager, HttpStatusCode.OK)]
    [InlineData(UserRole.Cashier, HttpStatusCode.Forbidden)]
    public async Task A_manager_can_read_attachments_but_nobody_below_owner_or_admin_can_write_them(UserRole role, HttpStatusCode readStatus)
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);

        (await SendAsync(HttpMethod.Get, $"/api/resto/products/{productId}/modifier-groups", token)).StatusCode.Should().Be(readStatus);
        (await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", token,
            new SetProductModifierGroupsRequest(Array.Empty<ProductModifierGroupInput>()))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Attaching_a_required_group_never_changes_an_existing_draft_item_and_the_round_can_still_be_released()
    {
        var s = await SetupBillOutAsync(20m);
        var productId = await ProductIdAsync(s);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 2m);
        var before = order.Summary;

        var size = await CreateGroupAsync(s, "Size", ModifierSelectionType.Single, new CreateModifierOptionRequest("Large", 20m));
        (await PutAsync(s, productId, new ProductModifierGroupInput(size.Id, true, 1))).EnsureSuccessStatusCode();

        var after = await GetOrderAsync(order.Id);
        after.Summary.Should().Be(before);
        after.Rounds.Single().Items.Single().Modifiers.Should().BeEmpty();
        (await ReleaseRoundAsync(after, roundId)).Rounds.Single().Status.Should().Be(RestoOrderRoundStatus.Released);
    }

    [Fact]
    public async Task A_price_change_never_alters_a_settled_sale_and_a_disabled_option_blocks_new_items()
    {
        var s = await SetupBillOutAsync(20m);
        var productId = await ProductIdAsync(s);
        var g = await CreateGroupAsync(s, "Add-ons", ModifierSelectionType.Multiple, new CreateModifierOptionRequest("Cheese", 15m));
        (await PutAsync(s, productId, new ProductModifierGroupInput(g.Id, false, 1))).EnsureSuccessStatusCode();
        var cheese = g.Options.Single();

        var order = await AddRoundAsync(await OpenPayoOrderAsync(s));
        order = await AddItemWithAsync(order, order.Rounds.Single().Id, s, 1m, new[] { cheese.Id });
        var settled = await SettleWithAsync(order, s, Cash(500m));
        var before = await GetSaleAsync(settled.SaleId);

        await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}/options/{cheese.Id}", s.OwnerToken, new UpdateModifierOptionRequest("Cheese", 99m)));
        await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options/{cheese.Id}/deactivate", s.OwnerToken));

        var after = await GetSaleAsync(settled.SaleId);
        after.Sale.GrandTotal.Should().Be(before.Sale.GrandTotal);
        var frozen = await InScopeAsync(db => db.SaleItemModifiers.Where(m => m.ModifierOptionNameSnapshot == "Cheese").Select(m => m.PriceDeltaSnapshot).ToListAsync());
        frozen.Should().Equal(15m); // the snapshot, not the new 99

        var next = await AddRoundAsync(await OpenPayoOrderAsync(s));
        Authorize(s.OwnerToken);
        var add = await Client.PostAsJsonAsync($"/api/resto/orders/{next.Id}/items", new AddRestoItemRequest(
            next.RowVersion, next.Rounds.Single().Id, s.VariantId, 1m, s.StationId, new[] { cheese.Id }, null, null, null));
        await ShouldFailAsync(add, HttpStatusCode.BadRequest, ErrorCodes.RestoModifierOptionNotFound);
    }
}
