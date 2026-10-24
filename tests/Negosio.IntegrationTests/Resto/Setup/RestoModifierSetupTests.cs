using System.Net;
using FluentAssertions;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.RestoSetup;

/// <summary>Every test here is independent of the attachment endpoint; the end-to-end snapshot proof lives with attachments.</summary>
public class RestoModifierSetupTests : RestoSetupTestBase
{
    public RestoModifierSetupTests(NegosioApiFactory factory) : base(factory)
    {
    }

    [Fact]
    public async Task Owner_builds_a_group_with_options_and_lists_it()
    {
        var s = await SetupBillOutAsync(10m);
        var group = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Size", ModifierSelectionType.Single,
                new[] { new CreateModifierOptionRequest("Regular", 0m), new CreateModifierOptionRequest("Large", 20m) })));
        group.Options.Select(o => (o.Name, o.PriceDelta)).Should().BeEquivalentTo(new[] { ("Regular", 0m), ("Large", 20m) });

        var list = await ReadAsync<List<ModifierGroupDto>>(await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups", s.OwnerToken));
        list.Should().ContainSingle(g => g.Id == group.Id).Which.AttachedProductCount.Should().Be(0);
    }

    [Fact]
    public async Task Rename_reprice_and_toggle_work_and_selection_type_is_never_changed()
    {
        var s = await SetupBillOutAsync(10m);
        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Add-ons", ModifierSelectionType.Multiple, new[] { new CreateModifierOptionRequest("Cheese", 15m) })));
        var option = g.Options.Single();

        var renamed = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}", s.OwnerToken, new RenameModifierGroupRequest("Extras")));
        renamed.Name.Should().Be("Extras");
        renamed.SelectionType.Should().Be(ModifierSelectionType.Multiple); // D-24: immutable

        var updated = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}/options/{option.Id}", s.OwnerToken, new UpdateModifierOptionRequest("Extra cheese", 18m)));
        updated.Options.Single().Should().Match<ModifierOptionDto>(o => o.Name == "Extra cheese" && o.PriceDelta == 18m);

        (await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options/{option.Id}/deactivate", s.OwnerToken))).Options.Single().IsActive.Should().BeFalse();
        (await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/deactivate", s.OwnerToken))).IsActive.Should().BeFalse();
        (await ReadAsync<List<ModifierGroupDto>>(await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups?isActive=true", s.OwnerToken))).Should().BeEmpty();
        (await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/reactivate", s.OwnerToken))).IsActive.Should().BeTrue();
    }

    [Theory]
    [InlineData(UserRole.Manager, true)]
    [InlineData(UserRole.Cashier, true)]
    [InlineData(UserRole.KitchenStaff, false)]
    public async Task Only_Owner_and_Admin_may_write_tenant_wide_definitions_but_pos_roles_can_read_them(UserRole role, bool canRead)
    {
        var s = await SetupBillOutAsync(10m);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", token, new CreateModifierGroupRequest("Add-ons", ModifierSelectionType.Multiple, null)))
            .StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups", token))
            .StatusCode.Should().Be(canRead ? HttpStatusCode.OK : HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Admin_may_write_definitions()
    {
        await SetupBillOutAsync(10m);
        var admin = await TokenAsync("admin@example.com", UserRole.Admin, null);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", admin, new CreateModifierGroupRequest("Sauce", ModifierSelectionType.Single, null)))
            .StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task Names_are_unique_case_insensitively_per_tenant_for_groups_and_per_group_for_options_including_under_a_race()
    {
        var s = await SetupBillOutAsync(10m);
        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("Size", ModifierSelectionType.Single, null)));
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("size", ModifierSelectionType.Multiple, null)), HttpStatusCode.Conflict, ErrorCodes.RestoModifierGroupNameTaken);
        await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options", s.OwnerToken, new CreateModifierOptionRequest("Large", 10m)));
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options", s.OwnerToken, new CreateModifierOptionRequest("LARGE", 5m)), HttpStatusCode.Conflict, ErrorCodes.RestoModifierOptionNameTaken);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Dup", ModifierSelectionType.Single, new[] { new CreateModifierOptionRequest("A", 1m), new CreateModifierOptionRequest("a", 2m) })),
            HttpStatusCode.Conflict, ErrorCodes.RestoModifierOptionNameTaken);

        // two simultaneous creates of the same group name: the database allows exactly one
        for (var round = 0; round < 3; round++)
        {
            var name = "Race " + round;
            var results = await Task.WhenAll(
                SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest(name, ModifierSelectionType.Single, null)),
                SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest(name, ModifierSelectionType.Single, null)));
            results.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(HttpStatusCode.Created, HttpStatusCode.Conflict);
        }

        // two simultaneous creates of the same option name in one group
        var optionResults = await Task.WhenAll(
            SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options", s.OwnerToken, new CreateModifierOptionRequest("Race", 1m)),
            SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options", s.OwnerToken, new CreateModifierOptionRequest("Race", 1m)));
        optionResults.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(HttpStatusCode.Created, HttpStatusCode.Conflict);
    }

    [Fact]
    public async Task Negative_price_and_blank_names_are_validation_errors_and_unknown_ids_are_404()
    {
        var s = await SetupBillOutAsync(10m);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Bad", ModifierSelectionType.Single, new[] { new CreateModifierOptionRequest("Neg", -1m) })))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("  ", ModifierSelectionType.Single, null)))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{Guid.NewGuid()}", s.OwnerToken, new RenameModifierGroupRequest("x")),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierGroupNotFound);

        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("Size", ModifierSelectionType.Single, null)));
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}/options/{Guid.NewGuid()}", s.OwnerToken, new UpdateModifierOptionRequest("x", 1m)),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierOptionNotFound);
    }

    [Fact]
    public async Task Another_tenant_cannot_see_or_change_these_groups()
    {
        var s = await SetupBillOutAsync(10m);
        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("Size", ModifierSelectionType.Single, null)));
        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        (await ReadAsync<List<ModifierGroupDto>>(await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups", other.AccessToken))).Should().BeEmpty();
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}", other.AccessToken, new RenameModifierGroupRequest("x")),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierGroupNotFound);
    }
}
