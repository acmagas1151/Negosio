using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

/// <summary>
/// One kitchen ticket: a released, non-voided item not yet <c>Served</c>. The shape a KDS screen needs without a
/// second round trip — product, modifiers, and enough order context (table or counter label, round number) to
/// show a readable card, not a row of ids.
/// </summary>
public sealed record RestoKdsTicketDto(
    Guid ItemId,
    Guid OrderId,
    Guid RoundId,
    int RoundNumber,
    Guid BranchId,
    Guid StationId,
    string StationName,
    string ProductName,
    string? VariantName,
    decimal Quantity,
    string? KitchenNote,
    RestoKitchenStatus KitchenStatus,
    DateTime ReleasedAtUtc,
    long AgeSeconds,
    IReadOnlyList<RestoModifierDto> Modifiers,
    Guid? TableId,
    string? TableName,
    string? DisplayLabel);
