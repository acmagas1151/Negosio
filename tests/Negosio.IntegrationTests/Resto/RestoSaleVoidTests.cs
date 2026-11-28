using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Registers;
using Negosio.Application.Sales;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto;

/// <summary>
/// The approved behaviour is that a Resto sale is an ordinary Sale and can be voided as a whole through the generic
/// void flow (spec section 2.2 / 5: "Void of a settled Sale (paid void)"). <c>VoidSaleService</c> deliberately has no
/// <c>SaleOrigin</c> check. These tests pin the parts of that flow that matter for a restaurant sale: stock is reversed,
/// the RestoOrder is left alone (R9), and the generic session-open and same-day rules still apply.
/// </summary>
public class RestoSaleVoidTests : RestoTestBase
{
    public RestoSaleVoidTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private Task<decimal> StockOnHandAsync(Setup setup) => InScopeAsync(db => db.BranchInventories.AsNoTracking()
        .Where(b => b.BranchId == setup.BranchId && b.ProductVariantId == setup.VariantId)
        .Select(b => b.QuantityOnHand).SingleAsync());

    [Fact]
    public async Task Voiding_a_settled_resto_sale_restores_stock_and_leaves_the_order_settled()
    {
        var setup = await SetupPayoAsync(openingStock: 10m);
        var order = await SettlePayoOrderAsync(setup, quantity: 2m);
        (await StockOnHandAsync(setup)).Should().Be(8m, "settlement deducts the sold quantity");

        var response = await Client.PostAsJsonAsync($"/api/sales/{order.SaleId}/void", new VoidSaleRequest("Customer cancelled after payment"));
        response.EnsureSuccessStatusCode();

        (await StockOnHandAsync(setup)).Should().Be(10m, "the generic void reverses every tracked line");
        var movements = await InScopeAsync(db => db.StockMovements.AsNoTracking()
            .Where(m => m.BranchId == setup.BranchId && m.ProductVariantId == setup.VariantId && m.Type == StockMovementType.SaleVoid)
            .ToListAsync());
        movements.Should().ContainSingle().Which.Quantity.Should().Be(2m);

        var after = await GetOrderAsync(order.Id);
        after.Status.Should().Be(RestoOrderStatus.Settled, "VoidSaleService never touches RestoOrder (R9)");
        after.SaleId.Should().Be(order.SaleId);
    }

    [Fact]
    public async Task Voiding_a_resto_sale_after_its_register_session_closed_is_rejected_and_stock_stays_deducted()
    {
        var setup = await SetupPayoAsync(openingStock: 10m);
        var order = await SettlePayoOrderAsync(setup);

        (await Client.PostAsJsonAsync($"/api/register-sessions/{setup.SessionId}/close", new CloseRegisterSessionRequest(1000m)))
            .EnsureSuccessStatusCode();

        var response = await Client.PostAsJsonAsync($"/api/sales/{order.SaleId}/void", new VoidSaleRequest("Too late"));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.VoidSessionClosed);
        (await StockOnHandAsync(setup)).Should().Be(9m);
    }

    [Fact]
    public async Task Voiding_a_resto_sale_from_a_prior_day_is_rejected()
    {
        var setup = await SetupPayoAsync(openingStock: 10m);
        var order = await SettlePayoOrderAsync(setup);
        await BackdateSaleCompletedAtAsync(order.SaleId!.Value, DateTime.UtcNow.AddDays(-1));

        var response = await Client.PostAsJsonAsync($"/api/sales/{order.SaleId}/void", new VoidSaleRequest("Too late"));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadFromJsonAsync<ApiErrorBody>())!.Code.Should().Be(ErrorCodes.VoidCutoffExpired);
        (await StockOnHandAsync(setup)).Should().Be(9m);
    }
}
