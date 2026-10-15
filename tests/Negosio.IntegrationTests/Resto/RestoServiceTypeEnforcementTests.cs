using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;
using Xunit;

namespace Negosio.IntegrationTests.Resto;

/// <summary>
/// M4: enforcement of a branch's RestoPOS service-type flags at order creation, and proof that disabling a
/// service type never strands an order that already exists — every remaining lifecycle step, including the M3
/// manual and automatic PAYO release paths, still completes normally (M4 plan, Sections 1.2/3.3).
/// </summary>
public class RestoServiceTypeEnforcementTests : RestoTestBase
{
    public RestoServiceTypeEnforcementTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private Task<HttpResponseMessage> SetServiceTypesAsync(Setup setup, bool payo, bool billOut)
    {
        Authorize(setup.OwnerToken);
        return Client.SendAsync(new HttpRequestMessage(HttpMethod.Put, $"/api/branches/{setup.BranchId}/resto-service-types")
        {
            Content = JsonContent.Create(new UpdateBranchRestoServiceTypesRequest { SupportsPayAsYouOrder = payo, SupportsBillOut = billOut }),
        });
    }

    [Fact]
    public async Task Opening_a_bill_out_order_is_rejected_when_disabled_and_allowed_once_enabled()
    {
        var setup = await SetupBillOutAsync(10m);
        (await SetServiceTypesAsync(setup, payo: true, billOut: false)).EnsureSuccessStatusCode();

        var denied = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.BillOut, setup.SessionId, setup.BranchId, setup.TableId, "Table 1"));
        denied.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await denied.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoServiceTypeNotEnabled);

        (await SetServiceTypesAsync(setup, payo: true, billOut: true)).EnsureSuccessStatusCode();
        var allowed = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.BillOut, setup.SessionId, setup.BranchId, setup.TableId, "Table 1"));
        allowed.StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task Opening_a_payo_order_is_rejected_when_disabled_and_allowed_once_enabled()
    {
        var setup = await SetupPayoAsync(10m);
        (await SetServiceTypesAsync(setup, payo: false, billOut: true)).EnsureSuccessStatusCode();

        var denied = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.PayAsYouOrder, setup.SessionId, setup.BranchId, null, "Counter"));
        denied.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await denied.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoServiceTypeNotEnabled);

        (await SetServiceTypesAsync(setup, payo: true, billOut: true)).EnsureSuccessStatusCode();
        var allowed = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.PayAsYouOrder, setup.SessionId, setup.BranchId, null, "Counter"));
        allowed.StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task An_existing_bill_out_order_can_still_be_fully_settled_after_bill_out_is_disabled()
    {
        var setup = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(setup);
        order = await AddRoundAsync(order);
        var firstRoundId = order.Rounds.Single().Id;
        // Two items, so voiding one below still leaves a billable line for settlement.
        order = await AddItemAsync(order, firstRoundId, setup, 1m);
        order = await AddItemAsync(order, firstRoundId, setup, 1m);

        (await SetServiceTypesAsync(setup, payo: true, billOut: false)).EnsureSuccessStatusCode();

        // A new order of the now-disabled type on the same branch is still rejected...
        var deniedNew = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.BillOut, setup.SessionId, setup.BranchId, setup.TableId, "Table 1"));
        deniedNew.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await deniedNew.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoServiceTypeNotEnabled);

        // ...but the EXISTING order proceeds through every remaining step as if nothing changed.
        order = await AddRoundAsync(order);
        var secondRoundId = order.Rounds.Single(r => r.Id != firstRoundId).Id;
        order = await AddItemAsync(order, secondRoundId, setup, 1m);
        order = await ReleaseRoundAsync(order, firstRoundId);
        order = await GetOrderAsync(order.Id);
        order = await ReleaseRoundAsync(order, secondRoundId);

        var itemToVoid = order.Rounds.Single(r => r.Id == firstRoundId).Items.First().Id;
        var voided = await Client.SendAsync(new HttpRequestMessage(HttpMethod.Post, $"/api/resto/orders/{order.Id}/items/{itemToVoid}/void")
        { Content = JsonContent.Create(new VoidRestoItemRequest(order.RowVersion, "Entered twice", Approval: null)) });
        voided.EnsureSuccessStatusCode();
        order = await GetOrderAsync(order.Id);

        var settled = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/settle", SettleBody(order, setup, Guid.NewGuid()));
        settled.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task An_existing_bill_out_order_can_still_be_cancelled_after_bill_out_is_disabled()
    {
        var setup = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(setup);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, setup, 1m); // round stays Draft, never released

        (await SetServiceTypesAsync(setup, payo: true, billOut: false)).EnsureSuccessStatusCode();

        var cancelled = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/cancel",
            new CancelRestoOrderRequest(order.RowVersion, "Customer left", Approval: null));
        cancelled.StatusCode.Should().Be(HttpStatusCode.OK);

        var deniedNew = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.BillOut, setup.SessionId, setup.BranchId, setup.TableId, "Table 1"));
        deniedNew.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await deniedNew.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.RestoServiceTypeNotEnabled);
    }

    [Fact]
    public async Task An_existing_bill_out_order_can_still_be_closed_unpaid_after_bill_out_is_disabled()
    {
        var setup = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(setup);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, setup, 1m);
        order = await ReleaseRoundAsync(order, roundId);

        (await SetServiceTypesAsync(setup, payo: true, billOut: false)).EnsureSuccessStatusCode();

        var closed = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/unpaid-close",
            new UnpaidCloseRestoOrderRequest(order.RowVersion, Guid.NewGuid(), "Walked out", Approval: null));
        closed.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task An_existing_payo_order_can_still_be_released_manually_after_payo_is_disabled()
    {
        var setup = await SetupPayoAsync(10m);
        var order = await SettlePayoOrderAsync(setup); // settled; its single round stays Draft
        var roundId = order.Rounds.Single().Id;

        (await SetServiceTypesAsync(setup, payo: false, billOut: true)).EnsureSuccessStatusCode();

        var released = await Client.PostAsJsonAsync(
            $"/api/resto/orders/{order.Id}/rounds/{roundId}/release", new RestoStructuralRequest(order.RowVersion));
        released.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task An_existing_payo_order_is_still_released_by_the_m3_worker_after_payo_is_disabled()
    {
        var setup = await SetupPayoAsync(10m);
        var order = await SettlePayoOrderAsync(setup);
        var roundId = order.Rounds.Single().Id;

        (await SetServiceTypesAsync(setup, payo: false, billOut: true)).EnsureSuccessStatusCode();

        using var scope = Factory.Services.CreateScope();
        var worker = scope.ServiceProvider.GetRequiredService<IPayoReleaseWorkerService>();
        var result = await worker.ReleaseDueRoundsAsync(setup.TenantId);

        result.Released.Should().Be(1, "the worker never reads the branch's service-type flags at all");
        var status = await InTenantScopeAsync(setup.TenantId, db => db.RestoOrderRounds
            .Where(r => r.Id == roundId).Select(r => r.Status).SingleAsync());
        status.Should().Be(RestoOrderRoundStatus.Released);
    }
}
