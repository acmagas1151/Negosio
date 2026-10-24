using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;

namespace Negosio.Application.Resto;

/// <summary>
/// THE one rule for "which kitchen station prepares this product at this branch" — shared by the assignment screens
/// (B5), the orderable menu (B6) and the add-item enforcement (D-19), so they can never disagree.
/// An explicit row wins (its station may be disabled: <see cref="RestoStationState.AssignedDisabled"/>, which is NOT the
/// same as unassigned). With no row, a branch that has exactly one ACTIVE station uses it as a dynamic default (never
/// persisted). Otherwise the product is unassigned.
/// </summary>
internal static class RestoStationResolver
{
    public static async Task<IReadOnlyDictionary<Guid, RestoStationResolution>> ResolveAsync(
        ITenantDbContext db, Guid tenantId, Guid branchId, IReadOnlyCollection<Guid> productIds, CancellationToken cancellationToken)
    {
        var stations = await db.RestoStations.AsNoTracking()
            .Where(s => s.TenantId == tenantId && s.BranchId == branchId)
            .Select(s => new { s.Id, s.Name, s.IsActive })
            .ToListAsync(cancellationToken);
        var byId = stations.ToDictionary(s => s.Id);
        var active = stations.Where(s => s.IsActive).ToList();

        var ids = productIds.Distinct().ToList();
        var explicitByProduct = await db.RestoProductStations.AsNoTracking()
            .Where(m => m.TenantId == tenantId && m.BranchId == branchId && ids.Contains(m.ProductId))
            .Select(m => new { m.ProductId, m.StationId })
            .ToDictionaryAsync(m => m.ProductId, m => m.StationId, cancellationToken);

        var result = new Dictionary<Guid, RestoStationResolution>(ids.Count);
        foreach (var productId in ids)
        {
            if (explicitByProduct.TryGetValue(productId, out var stationId) && byId.TryGetValue(stationId, out var station))
            {
                result[productId] = new RestoStationResolution(
                    station.Id, station.Name,
                    station.IsActive ? RestoStationState.Assigned : RestoStationState.AssignedDisabled,
                    RestoStationSource.Explicit);
            }
            else if (active.Count == 1)
            {
                result[productId] = new RestoStationResolution(
                    active[0].Id, active[0].Name, RestoStationState.Assigned, RestoStationSource.SingleStationDefault);
            }
            else
            {
                result[productId] = new RestoStationResolution(null, null, RestoStationState.Unassigned, RestoStationSource.None);
            }
        }

        return result;
    }
}
