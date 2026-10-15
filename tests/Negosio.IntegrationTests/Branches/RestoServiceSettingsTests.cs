using System.Net;
using System.Net.Http.Json;
using System.Text;
using FluentAssertions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Branches;

/// <summary>
/// M4: authorization for reading and writing a branch's RestoPOS service-type flags
/// (<see cref="Branch.SupportsPayAsYouOrder"/> / <see cref="Branch.SupportsBillOut"/>). Read is the existing
/// branch-list feed (unchanged authorization); write is the new <c>PUT /api/branches/{id}/resto-service-types</c>
/// endpoint.
/// </summary>
public class RestoServiceSettingsTests : IntegrationTest
{
    public RestoServiceSettingsTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private static HttpRequestMessage PutRequest(Guid branchId, bool payo, bool billOut) =>
        new(HttpMethod.Put, $"/api/branches/{branchId}/resto-service-types")
        { Content = JsonContent.Create(new UpdateBranchRestoServiceTypesRequest { SupportsPayAsYouOrder = payo, SupportsBillOut = billOut }) };

    [Fact]
    public async Task Owner_can_configure_any_branch_and_the_list_reflects_it()
    {
        var owner = await RegisterLoginAndAuthorizeAsync();
        var bgc = await CreateBranchAsync("BGC", "BGC");

        var res = await Client.SendAsync(PutRequest(bgc.Id, payo: true, billOut: false));
        res.StatusCode.Should().Be(HttpStatusCode.OK);
        var updated = (await res.Content.ReadFromJsonAsync<BranchDto>(TestJson.Options))!;
        updated.SupportsPayAsYouOrder.Should().BeTrue();
        updated.SupportsBillOut.Should().BeFalse();

        var list = await Client.GetFromJsonAsync<IReadOnlyList<BranchDto>>("/api/branches?includeInactive=true", TestJson.Options);
        var row = list!.Single(b => b.Id == bgc.Id);
        row.SupportsPayAsYouOrder.Should().BeTrue();
        row.SupportsBillOut.Should().BeFalse();
    }

    [Fact]
    public async Task Admin_can_configure_any_branch()
    {
        await RegisterLoginAndAuthorizeAsync();
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var adminToken = await AddTenantUserTokenAsync("admin@testco.com", UserRole.Admin);

        Authorize(adminToken);
        var res = await Client.SendAsync(PutRequest(bgc.Id, payo: true, billOut: true));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Manager_can_configure_their_own_branch_but_not_another()
    {
        var owner = await RegisterLoginAndAuthorizeAsync();
        var main = await GetMainBranchIdAsync(owner);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var managerToken = await AddTenantUserTokenAsync("mgr@testco.com", UserRole.Manager, main);

        Authorize(managerToken);
        var own = await Client.SendAsync(PutRequest(main, payo: true, billOut: false));
        own.StatusCode.Should().Be(HttpStatusCode.OK);

        var other = await Client.SendAsync(PutRequest(bgc.Id, payo: true, billOut: false));
        other.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await other.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.BranchForbidden);
    }

    [Theory]
    [InlineData(UserRole.Cashier)]
    [InlineData(UserRole.InventoryStaff)]
    [InlineData(UserRole.KitchenStaff)]
    [InlineData(UserRole.Viewer)]
    public async Task Unrelated_roles_cannot_configure_a_branch_but_can_still_read_the_flags(UserRole role)
    {
        var owner = await RegisterLoginAndAuthorizeAsync();
        var main = await GetMainBranchIdAsync(owner);
        (await Client.SendAsync(PutRequest(main, payo: true, billOut: true))).EnsureSuccessStatusCode();

        Authorize(await AddTenantUserTokenAsync($"{role}@testco.com", role, main));

        var write = await Client.SendAsync(PutRequest(main, payo: false, billOut: false));
        write.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var list = await Client.GetFromJsonAsync<IReadOnlyList<BranchDto>>("/api/branches", TestJson.Options);
        list!.Single(b => b.Id == main).SupportsPayAsYouOrder.Should().BeTrue("the role can still read, just not write");
    }

    [Fact]
    public async Task An_unauthenticated_request_cannot_configure_a_branch()
    {
        var owner = await RegisterLoginAndAuthorizeAsync();
        var main = await GetMainBranchIdAsync(owner);

        Client.DefaultRequestHeaders.Authorization = null;
        var res = await Client.SendAsync(PutRequest(main, payo: true, billOut: true));

        res.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Omitting_one_flag_from_the_request_body_is_rejected_rather_than_defaulting_to_false()
    {
        var owner = await RegisterLoginAndAuthorizeAsync();
        var main = await GetMainBranchIdAsync(owner);
        (await Client.SendAsync(PutRequest(main, payo: true, billOut: true))).EnsureSuccessStatusCode();

        var partial = new HttpRequestMessage(HttpMethod.Put, $"/api/branches/{main}/resto-service-types")
        {
            Content = new StringContent("{\"SupportsPayAsYouOrder\": false}", Encoding.UTF8, "application/json"),
        };
        var res = await Client.SendAsync(partial);

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // Nothing changed: a rejected partial body must not have silently disabled SupportsBillOut.
        var list = await Client.GetFromJsonAsync<IReadOnlyList<BranchDto>>("/api/branches", TestJson.Options);
        var row = list!.Single(b => b.Id == main);
        row.SupportsPayAsYouOrder.Should().BeTrue();
        row.SupportsBillOut.Should().BeTrue();
    }
}
