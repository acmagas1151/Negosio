using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Common;
using Negosio.Application.Sales;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;
using Negosio.IntegrationTests.Resto;

namespace Negosio.IntegrationTests.Sales;

/// <summary>M6: <c>Origin</c> on the sale detail, and persisted modifier snapshots on the receipt and sale detail.</summary>
public class SaleOriginAndModifierTests : RestoReportTestBase
{
    public SaleOriginAndModifierTests(NegosioApiFactory factory) : base(factory)
    {
    }

    private async Task<ReceiptDto> GetReceiptAsync(Guid saleId) =>
        (await Client.GetFromJsonAsync<ReceiptDto>($"/api/sales/{saleId}/receipt", TestJson.Options))!;

    // ---- Origin ---------------------------------------------------------------------------------

    [Fact]
    public async Task Sale_detail_reports_origin_for_retail_and_resto_sales()
    {
        var w = await BuildWorldAsync();

        (await GetSaleAsync(w.RetailSaleId)).Origin.Should().Be(SaleOrigin.Retail);
        (await GetSaleAsync(w.PayoSaleId)).Origin.Should().Be(SaleOrigin.Resto);
        (await GetSaleAsync(w.BillOutSaleId)).Origin.Should().Be(SaleOrigin.Resto);
    }

    [Fact]
    public async Task Void_response_carries_the_same_origin()
    {
        var w = await BuildWorldAsync();

        var response = await Client.PostAsJsonAsync($"/api/sales/{w.PayoSaleId}/void", new VoidSaleRequest("Changed mind"));
        response.EnsureSuccessStatusCode();
        var detail = (await response.Content.ReadFromJsonAsync<SaleDetailDto>(TestJson.Options))!;

        detail.Status().Should().Be(SaleStatus.Voided);
        detail.Origin.Should().Be(SaleOrigin.Resto);
    }

    [Fact]
    public async Task Origin_is_serialized_as_a_string_on_detail_and_absent_from_list_and_receipt_payloads()
    {
        var w = await BuildWorldAsync();

        var detail = await Client.GetStringAsync($"/api/sales/{w.PayoSaleId}");
        using (var doc = JsonDocument.Parse(detail))
        {
            doc.RootElement.GetProperty("origin").GetString().Should().Be("Resto");
        }

        (await Client.GetStringAsync("/api/sales?pageSize=50")).Should().NotContain("\"origin\"");
        (await Client.GetStringAsync($"/api/sales/{w.PayoSaleId}/receipt")).Should().NotContain("\"origin\"");
    }

    [Fact]
    public async Task Returns_on_a_resto_sale_are_still_rejected_so_resto_stays_void_only()
    {
        var w = await BuildWorldAsync();
        var detail = await GetSaleAsync(w.PayoSaleId);

        var response = await Client.PostAsJsonAsync($"/api/sales/{w.PayoSaleId}/returns", new CreateReturnRequest(
            new[] { new ReturnLineInput(detail.Items.First().Id, 1m) }, "Nope", PaymentMethod.Cash, null));

        response.IsSuccessStatusCode.Should().BeFalse();
        (await response.Content.ReadAsStringAsync()).Should().Contain(ErrorCodes.ReturnNotAllowedForResto);
    }

    // ---- Modifier snapshots on receipt and sale detail --------------------------------------------

    [Fact]
    public async Task Receipt_lists_modifiers_beneath_their_line_in_order_without_changing_any_amount()
    {
        var w = await BuildWorldAsync();
        var detail = await GetSaleAsync(w.PayoSaleId);
        var item = detail.Items.Single();

        var receipt = await GetReceiptAsync(w.PayoSaleId);
        var line = receipt.Lines.Single();

        line.Modifiers.Should().NotBeNull();
        line.Modifiers!.Select(m => (m.GroupName, m.OptionName, m.PriceDelta))
            .Should().Equal(("Size", "Large", 20m), ("Add-ons", "Cheese", 15m));

        // The unit price already contains the deltas (75 base + 35); nothing is added or recomputed.
        line.Quantity.Should().Be(2m);
        line.UnitPrice.Should().Be(110m);
        line.NetAmount.Should().Be(item.NetAmount);
        receipt.Subtotal.Should().Be(detail.Subtotal);
        receipt.GrandTotal.Should().Be(detail.Sale.GrandTotal);

        // The sale detail carries the same snapshots.
        item.Modifiers!.Select(m => m.OptionName).Should().Equal("Large", "Cheese");
    }

    [Fact]
    public async Task Per_unit_delta_with_quantity_and_discount_leaves_the_frozen_line_total_untouched()
    {
        var w = await BuildWorldAsync();
        var detail = await GetSaleAsync(w.BillOutSaleId);
        var receipt = await GetReceiptAsync(w.BillOutSaleId);

        var cheeseLine = receipt.Lines.Single(l => l.Quantity == 3m);
        cheeseLine.Modifiers!.Should().ContainSingle().Which.PriceDelta.Should().Be(15m); // per unit, not × 3
        cheeseLine.UnitPrice.Should().Be(90m);
        cheeseLine.NetAmount.Should().Be(detail.Items.Single(i => i.Quantity == 3m).NetAmount);
        receipt.Lines.Single(l => l.Quantity == 1m).Modifiers!.Single().OptionName.Should().Be("Egg");
    }

    [Fact]
    public async Task Renaming_disabling_or_deleting_menu_options_never_changes_a_historical_receipt()
    {
        var w = await BuildWorldAsync();
        var before = await GetReceiptAsync(w.PayoSaleId);

        await InScopeAsync(async db =>
        {
            var large = await db.ModifierOptions.SingleAsync(o => o.Id == w.Mods.LargeId);
            large.Rename("Huge");
            large.Disable();
            var cheese = await db.ModifierOptions.SingleAsync(o => o.Id == w.Mods.CheeseId);
            db.ModifierOptions.Remove(cheese);
            await db.SaveChangesAsync();
            return true;
        });

        var after = await GetReceiptAsync(w.PayoSaleId);
        after.Lines.Single().Modifiers.Should().BeEquivalentTo(before.Lines.Single().Modifiers, o => o.WithStrictOrdering());
        after.Lines.Single().Modifiers!.Select(m => m.OptionName).Should().Equal("Large", "Cheese");
    }

    [Fact]
    public async Task Retail_and_modifierless_lines_render_with_an_empty_modifier_list()
    {
        var w = await BuildWorldAsync();

        var retail = await GetReceiptAsync(w.RetailSaleId);
        retail.Lines.Should().OnlyContain(l => l.Modifiers != null && l.Modifiers.Count == 0);
        (await GetSaleAsync(w.RetailSaleId)).Items.Should().OnlyContain(i => i.Modifiers != null && i.Modifiers.Count == 0);

        // A Resto sale line that had no modifiers behaves the same.
        var voided = await GetReceiptAsync(w.VoidedSaleId);
        voided.Lines.Should().OnlyContain(l => l.Modifiers != null && l.Modifiers.Count == 0);
    }

    [Fact]
    public async Task A_voided_resto_receipt_still_renders_its_modifiers()
    {
        var w = await BuildWorldAsync();
        await VoidSaleAsync(w.PayoSaleId);

        var receipt = await GetReceiptAsync(w.PayoSaleId);

        receipt.Status.Should().Be(SaleStatus.Voided);
        receipt.Lines.Single().Modifiers!.Select(m => m.OptionName).Should().Equal("Large", "Cheese");
    }

    [Fact]
    public async Task Modifier_text_is_returned_verbatim_so_the_client_can_escape_it()
    {
        var setup = await SetupBillOutAsync(20m);
        var optionId = await InScopeAsync(async db =>
        {
            var productId = await db.ProductVariants.Where(v => v.Id == setup.VariantId).Select(v => v.ProductId).SingleAsync();
            var group = Negosio.Domain.Entities.ModifierGroup.Create(setup.TenantId, "<b>Sauce</b>", ModifierSelectionType.Single);
            var option = group.AddOption("<script>alert(1)</script> with a very long unbroken name AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", 0m);
            db.ModifierGroups.Add(group);
            db.ProductModifierGroups.Add(Negosio.Domain.Entities.ProductModifierGroup.Create(setup.TenantId, productId, group.Id, false, 1));
            await db.SaveChangesAsync();
            return option.Id;
        });
        var order = await OpenPayoOrderAsync(setup);
        order = await AddRoundAsync(order);
        order = await AddItemWithAsync(order, order.Rounds.Single().Id, setup, 1m, new[] { optionId });
        var settled = await SettleWithAsync(order, setup, new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 500m));

        var modifier = (await GetReceiptAsync(settled.SaleId)).Lines.Single().Modifiers!.Single();

        modifier.GroupName.Should().Be("<b>Sauce</b>");
        modifier.OptionName.Should().StartWith("<script>alert(1)</script>");
        modifier.PriceDelta.Should().Be(0m);
    }
}

internal static class SaleDetailTestExtensions
{
    public static SaleStatus Status(this SaleDetailDto detail) => detail.Sale.Status;
}
