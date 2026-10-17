using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;

namespace Negosio.Application.Sales;

/// <summary>Loads the persisted modifier snapshots for a set of sale lines in one query (no Include, so no row
/// multiplication). Retail lines and sales that predate modifiers simply have no rows. Read-only: nothing here
/// recomputes a price or consults the live menu.</summary>
internal static class SaleModifierLoader
{
    public static async Task<IReadOnlyDictionary<Guid, IReadOnlyList<ReceiptModifierDto>>> LoadAsync(
        ITenantDbContext db, Guid tenantId, IReadOnlyCollection<Guid> saleItemIds, CancellationToken cancellationToken)
    {
        if (saleItemIds.Count == 0)
        {
            return new Dictionary<Guid, IReadOnlyList<ReceiptModifierDto>>();
        }

        var rows = await db.SaleItemModifiers.AsNoTracking()
            .Where(m => m.TenantId == tenantId && saleItemIds.Contains(m.SaleItemId))
            .OrderBy(m => m.SortOrder).ThenBy(m => m.Id)
            .Select(m => new { m.SaleItemId, m.ModifierGroupNameSnapshot, m.ModifierOptionNameSnapshot, m.PriceDeltaSnapshot })
            .ToListAsync(cancellationToken);

        return rows
            .GroupBy(r => r.SaleItemId)
            .ToDictionary(
                g => g.Key,
                g => (IReadOnlyList<ReceiptModifierDto>)g
                    .Select(r => new ReceiptModifierDto(r.ModifierGroupNameSnapshot, r.ModifierOptionNameSnapshot, r.PriceDeltaSnapshot))
                    .ToList());
    }

    public static IReadOnlyList<ReceiptModifierDto> For(
        IReadOnlyDictionary<Guid, IReadOnlyList<ReceiptModifierDto>> byItem, Guid saleItemId) =>
        byItem.TryGetValue(saleItemId, out var modifiers) ? modifiers : Array.Empty<ReceiptModifierDto>();
}
