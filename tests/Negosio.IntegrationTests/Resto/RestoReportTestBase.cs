using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Pos;
using Negosio.Application.Resto;
using Negosio.Application.Sales;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto;

/// <summary>
/// Fixtures for the RestoPOS report and receipt tests (M6). <see cref="BuildWorldAsync"/> produces one
/// controlled tenant covering every case the reports must separate: a Pay-as-you-order sale, a split-tender
/// Bill-Out sale with a discount and several modifiers over two rounds, a voided Resto sale, an unpaid
/// closure, an item-void waste event, an open order, and a Retail sale.
/// </summary>
public abstract class RestoReportTestBase : RestoTestBase
{
    protected RestoReportTestBase(NegosioApiFactory factory) : base(factory)
    {
    }

    protected sealed record ModifierSeed(Guid LargeId, Guid CheeseId, Guid EggId);

    protected sealed record World(
        Setup Setup,
        Guid ProductId,
        Guid OwnerUserId,
        ModifierSeed Mods,
        Guid PayoSaleId,
        Guid PayoOrderId,
        Guid BillOutSaleId,
        Guid BillOutOrderId,
        Guid VoidedSaleId,
        Guid VoidedOrderId,
        Guid ClosedOrderId,
        decimal ClosedUnpaidValue,
        Guid ItemVoidedItemId,
        Guid OpenOrderId,
        Guid RetailSaleId);

    /// <summary>Group "Size" (single: Large +20) and group "Add-ons" (multiple: Cheese +15, Egg +10), both attached to the product.</summary>
    protected Task<ModifierSeed> SeedModifiersAsync(Setup setup) => InScopeAsync(async db =>
    {
        var productId = await db.ProductVariants.Where(v => v.Id == setup.VariantId).Select(v => v.ProductId).SingleAsync();

        var size = ModifierGroup.Create(setup.TenantId, "Size", ModifierSelectionType.Single);
        var large = size.AddOption("Large", 20m);
        var addOns = ModifierGroup.Create(setup.TenantId, "Add-ons", ModifierSelectionType.Multiple);
        var cheese = addOns.AddOption("Cheese", 15m);
        var egg = addOns.AddOption("Egg", 10m);
        db.ModifierGroups.AddRange(size, addOns);
        db.ProductModifierGroups.Add(ProductModifierGroup.Create(setup.TenantId, productId, size.Id, isRequired: false, displayOrder: 1));
        db.ProductModifierGroups.Add(ProductModifierGroup.Create(setup.TenantId, productId, addOns.Id, isRequired: false, displayOrder: 2));
        await db.SaveChangesAsync();
        return new ModifierSeed(large.Id, cheese.Id, egg.Id);
    });

    protected async Task<RestoOrderDto> OpenPayoOrderAsync(Setup setup)
    {
        var open = await Client.PostAsJsonAsync("/api/resto/orders",
            new OpenRestoOrderRequest(RestoServiceType.PayAsYouOrder, setup.SessionId, setup.BranchId, null, "Counter"));
        open.EnsureSuccessStatusCode();
        return (await open.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
    }

    protected async Task<RestoOrderDto> AddItemWithAsync(
        RestoOrderDto order, Guid roundId, Setup setup, decimal quantity, Guid[] optionIds, CheckoutDiscountInput? discount = null)
    {
        var response = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", new AddRestoItemRequest(
            order.RowVersion, roundId, setup.VariantId, quantity, setup.StationId,
            optionIds, discount, Approval: null, KitchenNote: null));
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
    }

    protected async Task<RestoSettlementResultDto> SettleWithAsync(
        RestoOrderDto order, Setup setup, params CheckoutPaymentInput[] payments)
    {
        var response = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/settle",
            new SettleRestoOrderRequest(order.RowVersion, Guid.NewGuid(), setup.SessionId, payments));
        response.IsSuccessStatusCode.Should().BeTrue(await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<RestoSettlementResultDto>(TestJson.Options))!;
    }

    protected async Task<SaleDetailDto> GetSaleAsync(Guid saleId) =>
        (await Client.GetFromJsonAsync<SaleDetailDto>($"/api/sales/{saleId}", TestJson.Options))!;

    protected async Task VoidSaleAsync(Guid saleId)
    {
        var response = await Client.PostAsJsonAsync($"/api/sales/{saleId}/void", new VoidSaleRequest("Customer changed mind"));
        response.EnsureSuccessStatusCode();
    }

    protected async Task<RestoOrderDto> VoidItemAsync(RestoOrderDto order, Guid itemId)
    {
        var response = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items/{itemId}/void",
            new VoidRestoItemRequest(order.RowVersion, "Dropped plate", null));
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
    }

    protected async Task<RestoOrderDto> UnpaidCloseAsync(RestoOrderDto order)
    {
        var response = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/unpaid-close",
            new UnpaidCloseRestoOrderRequest(order.RowVersion, Guid.NewGuid(), "Walked out", null));
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<RestoOrderDto>(TestJson.Options))!;
    }

    /// <summary>Test-only: places a void in a specific instant — raw SQL, bypasses the domain.</summary>
    protected Task BackdateVoidedAtAsync(Guid saleId, DateTime voidedAtUtc) => InScopeAsync(async db =>
    {
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE Sales SET VoidedAtUtc = {voidedAtUtc} WHERE Id = {saleId}");
        return true;
    });

    protected Task BackdateUnpaidClosedAtAsync(Guid orderId, DateTime closedAtUtc) => InScopeAsync(async db =>
    {
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE RestoOrders SET UnpaidClosedAtUtc = {closedAtUtc} WHERE Id = {orderId}");
        return true;
    });

    /// <summary>Moves every waste movement that references <paramref name="referenceId"/>.</summary>
    protected Task BackdateWasteMovementsAsync(Guid referenceId, DateTime createdAtUtc) => InScopeAsync(async db =>
    {
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"UPDATE StockMovements SET CreatedAtUtc = {createdAtUtc} WHERE ReferenceId = {referenceId}");
        return true;
    });

    /// <summary>A second tracked product in the same category as the world's product.</summary>
    protected async Task<Guid> SeedSecondVariantAsync(World w)
    {
        var categoryId = await InScopeAsync(db => db.Products.Where(p => p.Id == w.ProductId).Select(p => p.CategoryId).SingleAsync());
        var (_, variantId) = await SeedStockedProductAsync(w.Setup.BranchId, categoryId, name: "Fries", sku: "SKU-2", openingStock: 50m);
        return variantId;
    }

    /// <summary>Writes a Resto waste ledger row for the world's variant at a second branch (ledger-level seed: opening a
    /// second concurrent register session for the same owner is not possible, and these tests exercise reporting only).</summary>
    protected async Task<(Guid BranchId, Guid VariantId)> SeedWasteAtSecondBranchAsync(World w, decimal sameQuantityAsMain)
    {
        var bgc = await CreateBranchAsync("BGC", "BGC");
        await InScopeAsync(async db =>
        {
            db.StockMovements.Add(StockMovement.Create(
                w.Setup.TenantId, bgc.Id, w.Setup.VariantId, StockMovementType.Waste,
                -sameQuantityAsMain, 10m, 10m - sameQuantityAsMain, "Seeded", w.OwnerUserId, "RestoOrderItem", Guid.NewGuid()));
            await db.SaveChangesAsync();
            return true;
        });
        return (bgc.Id, w.Setup.VariantId);
    }

    protected static string CustomDay(DateOnly day) => $"period=Custom&fromDate={day:yyyy-MM-dd}&toDate={day:yyyy-MM-dd}";

    protected async Task<World> BuildWorldAsync()
    {
        var setup = await SetupBillOutAsync(openingStock: 100m);
        var mods = await SeedModifiersAsync(setup);
        var productId = await InScopeAsync(db => db.ProductVariants.Where(v => v.Id == setup.VariantId).Select(v => v.ProductId).SingleAsync());
        var ownerId = await GetUserIdFromTokenAsync(setup.OwnerToken);

        // 1. Pay-as-you-order sale: qty 2, Large + Cheese, cash overpaid (change must not count as revenue).
        var payo = await OpenPayoOrderAsync(setup);
        payo = await AddRoundAsync(payo);
        payo = await AddItemWithAsync(payo, payo.Rounds.Single().Id, setup, 2m, new[] { mods.LargeId, mods.CheeseId });
        var payoSettled = await SettleWithAsync(payo, setup, new CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 1000m));

        // 2. Bill-Out sale: two released rounds, Egg then 3 × Cheese at 10% off, split cash + card.
        var bill = await OpenOrderAsync(setup);
        bill = await AddRoundAsync(bill);
        var round1 = bill.Rounds.Single().Id;
        bill = await AddItemWithAsync(bill, round1, setup, 1m, new[] { mods.EggId });
        bill = await ReleaseRoundAsync(bill, round1);
        bill = await AddRoundAsync(bill);
        var round2 = bill.Rounds.Single(r => r.Status == RestoOrderRoundStatus.Draft).Id;
        bill = await AddItemWithAsync(bill, round2, setup, 3m, new[] { mods.CheeseId },
            new CheckoutDiscountInput(DiscountType.Percentage, 10m));
        bill = await ReleaseRoundAsync(bill, round2);
        var billSettled = await SettleWithAsync(bill, setup,
            new CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 50m),
            new CheckoutPaymentInput(PaymentMethod.Card, Amount: 100000m, ReferenceNumber: "CARD-1"));

        // 3. A Resto sale that is then voided.
        var voided = await OpenOrderAsync(setup);
        voided = await AddRoundAsync(voided);
        var voidedRound = voided.Rounds.Single().Id;
        voided = await AddItemWithAsync(voided, voidedRound, setup, 1m, Array.Empty<Guid>());
        voided = await ReleaseRoundAsync(voided, voidedRound);
        var voidedSettled = await SettleWithAsync(voided, setup, new CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 1000m));
        await VoidSaleAsync(voidedSettled.SaleId);

        // 4. Unpaid closure: one acknowledged (consumed) item and one still-pending item.
        var closed = await OpenOrderAsync(setup);
        closed = await AddRoundAsync(closed);
        var closedRound = closed.Rounds.Single().Id;
        closed = await AddItemWithAsync(closed, closedRound, setup, 1m, Array.Empty<Guid>());
        closed = await AddItemWithAsync(closed, closedRound, setup, 2m, Array.Empty<Guid>());
        closed = await ReleaseRoundAsync(closed, closedRound);
        var closedItems = closed.Rounds.Single().Items;
        await AcknowledgeItemAsync(closedItems.First().Id, ownerId);
        closed = await GetOrderAsync(closed.Id);
        var unpaidValue = closed.Rounds.Single().Items.Sum(i => i.NetAmount);
        await UnpaidCloseAsync(closed);

        // 5. Item-void waste on an order that stays open (released, second item still pending).
        var open = await OpenOrderAsync(setup);
        open = await AddRoundAsync(open);
        var openRound = open.Rounds.Single().Id;
        open = await AddItemWithAsync(open, openRound, setup, 1m, Array.Empty<Guid>());
        open = await AddItemWithAsync(open, openRound, setup, 1m, Array.Empty<Guid>());
        open = await ReleaseRoundAsync(open, openRound);
        var voidTarget = open.Rounds.Single().Items.First().Id;
        await AcknowledgeItemAsync(voidTarget, ownerId);
        open = await GetOrderAsync(open.Id);
        await VoidItemAsync(open, voidTarget);

        // 6. A Retail sale.
        var retail = await CheckoutOkAsync(new CheckoutRequest(
            setup.BranchId, setup.SessionId, Guid.NewGuid(),
            new[] { new CheckoutItemInput(setup.VariantId, 1m, null) },
            new[] { new CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 500m) }));

        return new World(setup, productId, ownerId, mods,
            payoSettled.SaleId, payo.Id, billSettled.SaleId, bill.Id, voidedSettled.SaleId, voided.Id,
            closed.Id, unpaidValue, voidTarget, open.Id, retail.SaleId);
    }

    protected async Task<T> GetReportAsync<T>(string url)
    {
        var response = await Client.GetAsync(url);
        response.StatusCode.Should().Be(System.Net.HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return (await response.Content.ReadFromJsonAsync<T>(TestJson.Options))!;
    }
}
