using FluentAssertions;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;
using Xunit;

namespace Negosio.UnitTests.Resto;

public class RestoSetupEntityTests
{
    private static readonly Guid TenantId = Guid.NewGuid();

    [Fact]
    public void SetPriceDelta_accepts_zero_and_positive_values_and_touches_the_entity()
    {
        var option = ModifierGroup.Create(TenantId, "Size", ModifierSelectionType.Single).AddOption("Large", 10m);
        var before = option.UpdatedAtUtc;

        option.SetPriceDelta(0m);
        option.PriceDelta.Should().Be(0m);
        option.SetPriceDelta(15.5m);
        option.PriceDelta.Should().Be(15.5m);
        option.UpdatedAtUtc.Should().BeOnOrAfter(before);
    }

    [Fact]
    public void SetPriceDelta_rejects_a_negative_value()
    {
        var option = ModifierGroup.Create(TenantId, "Size", ModifierSelectionType.Single).AddOption("Large", 10m);

        var act = () => option.SetPriceDelta(-0.01m);

        act.Should().Throw<ArgumentOutOfRangeException>();
        option.PriceDelta.Should().Be(10m);
    }

    [Fact]
    public void ProductModifierGroup_Update_changes_required_and_order()
    {
        var row = ProductModifierGroup.Create(TenantId, Guid.NewGuid(), Guid.NewGuid(), isRequired: false, displayOrder: 3);

        row.Update(isRequired: true, displayOrder: 1);

        row.IsRequired.Should().BeTrue();
        row.DisplayOrder.Should().Be(1);
    }

    [Fact]
    public void RestoProductStation_Reassign_moves_the_mapping_to_another_station()
    {
        var station = Guid.NewGuid();
        var row = RestoProductStation.Create(TenantId, Guid.NewGuid(), Guid.NewGuid(), station);

        var other = Guid.NewGuid();
        row.Reassign(other);

        row.StationId.Should().Be(other);
    }
}
