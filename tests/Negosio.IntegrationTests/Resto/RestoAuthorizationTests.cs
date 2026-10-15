using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Application.Sales;
using Negosio.Application.Staff;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;
using Xunit;

namespace Negosio.IntegrationTests.Resto;

/// <summary>
/// M4: endpoint-level authorization for the three sensitive Resto actions — voiding a released item, cancelling an
/// unsent order, and closing a released order unpaid. Covers the grant-or-approval matrix, unrelated-role denial,
/// and cross-tenant/cross-branch isolation. The resolvers themselves (service-level enforcement) are M2 work; this
/// file is about the endpoint policy layer M4 adds and the scenarios it makes newly provable (Section 1.1 of the
/// M4 plan). <see cref="RestoOrderLifecycleTests"/> already covers a bare Cashier being denied void on a released
/// item with no grant and no approval — that scenario is not repeated here.
/// </summary>
public class RestoAuthorizationTests : RestoTestBase
{
    public RestoAuthorizationTests(NegosioApiFactory factory) : base(factory)
    {
    }

    // ---- Per-action order setup, each returning a ready-to-send request factory --------------------

    /// <summary>A Bill-Out order with one released item: KitchenStatus is Pending (not null), so VoidItem's
    /// resolver runs, and the order has a released round, so UnpaidClose is eligible too.</summary>
    private async Task<(RestoOrderDto Order, Func<VoidSaleApprovalInput?, HttpRequestMessage> MakeVoidRequest)> SetUpVoidAsync(Setup setup, Guid? tableId = null)
    {
        var order = await OpenOrderAsync(setup, tableId);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, setup, 1m);
        order = await ReleaseRoundAsync(order, roundId);
        var itemId = order.Rounds.Single().Items.Single().Id;
        return (order, approval => VoidItemRequest(order, itemId, approval));
    }

    /// <summary>A Bill-Out order with one item on a still-Draft round — never released, so Cancel is eligible.</summary>
    private async Task<(RestoOrderDto Order, Func<VoidSaleApprovalInput?, HttpRequestMessage> MakeCancelRequest)> SetUpCancelAsync(Setup setup, Guid? tableId = null)
    {
        var order = await OpenOrderAsync(setup, tableId);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, setup, 1m);
        return (order, approval => CancelRequest(order, approval));
    }

    /// <summary>A Bill-Out order with one released round, still Open (not settled) — eligible for unpaid closure.</summary>
    private async Task<(RestoOrderDto Order, Func<VoidSaleApprovalInput?, HttpRequestMessage> MakeUnpaidCloseRequest)> SetUpUnpaidCloseAsync(Setup setup, Guid? tableId = null)
    {
        var order = await OpenOrderAsync(setup, tableId);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, setup, 1m);
        order = await ReleaseRoundAsync(order, roundId);
        return (order, approval => UnpaidCloseRequest(order, approval));
    }

    // ---- Request builders ---------------------------------------------------------------------------

    private static HttpRequestMessage VoidItemRequest(RestoOrderDto order, Guid itemId, VoidSaleApprovalInput? approval) =>
        new(HttpMethod.Post, $"/api/resto/orders/{order.Id}/items/{itemId}/void")
        { Content = JsonContent.Create(new VoidRestoItemRequest(order.RowVersion, "Dropped plate", approval)) };

    private static HttpRequestMessage CancelRequest(RestoOrderDto order, VoidSaleApprovalInput? approval) =>
        new(HttpMethod.Post, $"/api/resto/orders/{order.Id}/cancel")
        { Content = JsonContent.Create(new CancelRestoOrderRequest(order.RowVersion, "Customer left", approval)) };

    private static HttpRequestMessage UnpaidCloseRequest(RestoOrderDto order, VoidSaleApprovalInput? approval) =>
        new(HttpMethod.Post, $"/api/resto/orders/{order.Id}/unpaid-close")
        { Content = JsonContent.Create(new UnpaidCloseRestoOrderRequest(order.RowVersion, Guid.NewGuid(), "Walked out", approval)) };

    private static Task<HttpResponseMessage> GrantAsync(
        HttpClient client, Guid userId, bool itemVoid = false, bool cancel = false, bool unpaidClose = false) =>
        client.SendAsync(new HttpRequestMessage(HttpMethod.Put, $"/api/staff/{userId}/permissions")
        {
            Content = JsonContent.Create(new ChangeStaffPermissionsRequest(
                false, false, false, false, false, false, itemVoid, cancel, unpaidClose))
        });

    // ---- Direct management access: one role per action, rotating across Owner/Admin/Manager --------

    [Fact]
    public async Task Owner_voids_a_released_item_directly()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpVoidAsync(setup);

        Authorize(setup.OwnerToken);
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Admin_cancels_an_unsent_order_directly()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpCancelAsync(setup);
        var adminToken = await AddTenantUserTokenAsync("admin@testco.com", UserRole.Admin);

        Authorize(adminToken);
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Manager_closes_an_order_unpaid_directly()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpUnpaidCloseAsync(setup);
        var managerToken = await AddTenantUserTokenAsync("manager@testco.com", UserRole.Manager, setup.BranchId);

        Authorize(managerToken);
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    // ---- Cashier with the matching grant acts directly, no approval needed -------------------------

    [Fact]
    public async Task Cashier_with_the_item_void_grant_voids_a_released_item_directly()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpVoidAsync(setup);
        var cashierId = await GetUserIdFromTokenAsync(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));

        Authorize(setup.OwnerToken);
        (await GrantAsync(Client, cashierId, itemVoid: true)).EnsureSuccessStatusCode();

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Cashier_with_the_cancel_grant_cancels_directly()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpCancelAsync(setup);
        var cashierId = await GetUserIdFromTokenAsync(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));

        Authorize(setup.OwnerToken);
        (await GrantAsync(Client, cashierId, cancel: true)).EnsureSuccessStatusCode();

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Cashier_with_the_unpaid_close_grant_closes_the_order_unpaid_directly()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpUnpaidCloseAsync(setup);
        var cashierId = await GetUserIdFromTokenAsync(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));

        Authorize(setup.OwnerToken);
        (await GrantAsync(Client, cashierId, unpaidClose: true)).EnsureSuccessStatusCode();

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    // ---- Cashier, no grant, no approval: approval required (Cancel/UnpaidClose; Void is already covered) -------

    [Fact]
    public async Task Cashier_without_a_grant_cannot_cancel_an_order_without_manager_approval()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpCancelAsync(setup);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoOrderCancelApprovalRequired);
    }

    [Fact]
    public async Task Cashier_without_a_grant_cannot_close_an_order_unpaid_without_manager_approval()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpUnpaidCloseAsync(setup);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoUnpaidCloseApprovalRequired);
    }

    // ---- Cashier, no grant, valid same-branch Manager approval: succeeds, approver persisted --------

    [Fact]
    public async Task Cashier_without_a_grant_voids_a_released_item_with_valid_manager_approval()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, makeRequest) = await SetUpVoidAsync(setup);
        var itemId = order.Rounds.Single().Items.Single().Id;
        var managerId = await CreateManagerAsync("mgr@testco.com", "Manager123!", setup.BranchId);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("mgr@testco.com", "Manager123!")));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
        var approverId = await InTenantScopeAsync(setup.TenantId, db => db.RestoOrderItems
            .Where(i => i.Id == itemId).Select(i => i.ApprovedByUserId).SingleAsync());
        approverId.Should().Be(managerId);
    }

    [Fact]
    public async Task Cashier_without_a_grant_cancels_an_order_with_valid_manager_approval()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, makeRequest) = await SetUpCancelAsync(setup);
        var managerId = await CreateManagerAsync("mgr@testco.com", "Manager123!", setup.BranchId);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("mgr@testco.com", "Manager123!")));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
        var approverId = await InTenantScopeAsync(setup.TenantId, db => db.RestoOrders
            .Where(o => o.Id == order.Id).Select(o => o.CancelApprovedByUserId).SingleAsync());
        approverId.Should().Be(managerId);
    }

    [Fact]
    public async Task Cashier_without_a_grant_closes_an_order_unpaid_with_valid_manager_approval()
    {
        var setup = await SetupBillOutAsync(10m);
        var (order, makeRequest) = await SetUpUnpaidCloseAsync(setup);
        var managerId = await CreateManagerAsync("mgr@testco.com", "Manager123!", setup.BranchId);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("mgr@testco.com", "Manager123!")));

        res.StatusCode.Should().Be(HttpStatusCode.OK);
        var approverId = await InTenantScopeAsync(setup.TenantId, db => db.RestoOrders
            .Where(o => o.Id == order.Id).Select(o => o.UnpaidClosureApprovedByUserId).SingleAsync());
        approverId.Should().Be(managerId);
    }

    // ---- Cashier, no grant, approval credentials that don't verify ----------------------------------

    [Fact]
    public async Task Wrong_manager_password_is_rejected_for_item_void()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpVoidAsync(setup);
        await CreateManagerAsync("mgr@testco.com", "Manager123!", setup.BranchId);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("mgr@testco.com", "WrongPassword!")));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.InvalidApproverCredentials);
    }

    [Fact]
    public async Task Wrong_manager_password_is_rejected_for_cancel()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpCancelAsync(setup);
        await CreateManagerAsync("mgr@testco.com", "Manager123!", setup.BranchId);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("mgr@testco.com", "WrongPassword!")));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.InvalidApproverCredentials);
    }

    [Fact]
    public async Task Wrong_manager_password_is_rejected_for_unpaid_close()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpUnpaidCloseAsync(setup);
        await CreateManagerAsync("mgr@testco.com", "Manager123!", setup.BranchId);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("mgr@testco.com", "WrongPassword!")));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.InvalidApproverCredentials);
    }

    // ---- Cashier, no grant, approval from a Manager assigned to a different branch -----------------
    // Distinct from the "acting user is on the wrong branch" cases below: here the ACTING Cashier is on the
    // order's own branch, but the credentials they submit belong to a Manager who is not.

    [Fact]
    public async Task A_manager_from_a_different_branch_cannot_approve_an_item_void()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpVoidAsync(setup);
        var otherBranch = await CreateBranchAsync("Branch B", "BRB");
        await CreateManagerAsync("other.mgr@testco.com", "Manager123!", otherBranch.Id);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("other.mgr@testco.com", "Manager123!")));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.VoidApproverWrongBranch);
    }

    [Fact]
    public async Task A_manager_from_a_different_branch_cannot_approve_a_cancel()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpCancelAsync(setup);
        var otherBranch = await CreateBranchAsync("Branch B", "BRB");
        await CreateManagerAsync("other.mgr@testco.com", "Manager123!", otherBranch.Id);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("other.mgr@testco.com", "Manager123!")));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.VoidApproverWrongBranch);
    }

    [Fact]
    public async Task A_manager_from_a_different_branch_cannot_approve_an_unpaid_close()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpUnpaidCloseAsync(setup);
        var otherBranch = await CreateBranchAsync("Branch B", "BRB");
        await CreateManagerAsync("other.mgr@testco.com", "Manager123!", otherBranch.Id);

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(makeRequest(new VoidSaleApprovalInput("other.mgr@testco.com", "Manager123!")));

        res.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await res.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.VoidApproverWrongBranch);
    }

    // ---- Explicit cross-branch: the ACTING user is assigned to a different branch than the order ---
    // (distinct from the wrong-branch-approver cases above). One explicit test per action, per the review.

    [Fact]
    public async Task A_manager_from_a_different_branch_cannot_void_the_item_at_all()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpVoidAsync(setup);
        var otherBranch = await CreateBranchAsync("Branch B", "BRB");
        var otherManagerToken = await AddTenantUserTokenAsync("other.mgr@testco.com", UserRole.Manager, otherBranch.Id);

        Authorize(otherManagerToken);
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task A_manager_from_a_different_branch_cannot_cancel_the_order_at_all()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpCancelAsync(setup);
        var otherBranch = await CreateBranchAsync("Branch B", "BRB");
        var otherManagerToken = await AddTenantUserTokenAsync("other.mgr@testco.com", UserRole.Manager, otherBranch.Id);

        Authorize(otherManagerToken);
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task A_manager_from_a_different_branch_cannot_close_the_order_unpaid_at_all()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpUnpaidCloseAsync(setup);
        var otherBranch = await CreateBranchAsync("Branch B", "BRB");
        var otherManagerToken = await AddTenantUserTokenAsync("other.mgr@testco.com", UserRole.Manager, otherBranch.Id);

        Authorize(otherManagerToken);
        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    // ---- Unrelated roles are denied at the endpoint, before any resolver runs -----------------------

    [Theory]
    [InlineData(UserRole.KitchenStaff)]
    [InlineData(UserRole.InventoryStaff)]
    [InlineData(UserRole.Viewer)]
    public async Task An_unrelated_role_is_denied_on_all_three_sensitive_endpoints(UserRole role)
    {
        // A Bill-Out table allows only one open order at a time, so each action opening its own order needs its
        // own table within the same tenant — not three orders sharing the setup's single table.
        var setup = await SetupBillOutAsync(10m);
        var (secondTableId, thirdTableId) = await InScopeAsync(async db =>
        {
            var second = RestoTable.Create(setup.TenantId, setup.BranchId, "Table 2");
            var third = RestoTable.Create(setup.TenantId, setup.BranchId, "Table 3");
            db.RestoTables.AddRange(second, third);
            await db.SaveChangesAsync();
            return (second.Id, third.Id);
        });

        var (_, makeVoidRequest) = await SetUpVoidAsync(setup);
        var (_, makeCancelRequest) = await SetUpCancelAsync(setup, secondTableId);
        var (_, makeUnpaidCloseRequest) = await SetUpUnpaidCloseAsync(setup, thirdTableId);

        Authorize(await AddTenantUserTokenAsync($"{role}@testco.com", role, setup.BranchId));

        (await Client.SendAsync(makeVoidRequest(null))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await Client.SendAsync(makeCancelRequest(null))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await Client.SendAsync(makeUnpaidCloseRequest(null))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    // ---- Cross-tenant: a token from an unrelated tenant can't even find the order -------------------

    [Fact]
    public async Task A_token_from_a_different_tenant_cannot_reach_the_order_at_all()
    {
        var setup = await SetupBillOutAsync(10m);
        var (_, makeRequest) = await SetUpVoidAsync(setup);

        var otherTenant = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest(
            businessName: "Unrelated Co", branchCode: "UNR", email: "owner.unrelated@example.com"));
        Authorize(otherTenant.AccessToken);

        var res = await Client.SendAsync(makeRequest(null));

        res.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    // ---- Draft-item void needs no special permission for any POS role (spec 8.1) -------------------

    [Fact]
    public async Task A_bare_cashier_with_no_grant_and_no_approval_voids_a_never_released_item()
    {
        var setup = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(setup);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, setup, 1m);
        var itemId = order.Rounds.Single().Items.Single().Id;

        Authorize(await AddTenantUserTokenAsync("cara@testco.com", UserRole.Cashier, setup.BranchId));
        var res = await Client.SendAsync(VoidItemRequest(order, itemId, approval: null));

        res.StatusCode.Should().Be(HttpStatusCode.OK, "a Draft item needs no grant and no approval for any POS role");
        var approverId = await InTenantScopeAsync(setup.TenantId, db => db.RestoOrderItems
            .Where(i => i.Id == itemId).Select(i => i.ApprovedByUserId).SingleAsync());
        approverId.Should().BeNull();
    }
}
