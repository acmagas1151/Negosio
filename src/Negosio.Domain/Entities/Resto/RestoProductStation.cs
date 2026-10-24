using Negosio.Domain.Common;

namespace Negosio.Domain.Entities;

/// <summary>An explicit "this branch prepares this product at this station" row. Branch-owned (the product is
/// tenant-wide). No row means unassigned — or, when the branch has exactly one active station, the dynamic
/// single-station default.</summary>
public class RestoProductStation : Entity
{
    private RestoProductStation()
    {
    }

    private RestoProductStation(Guid tenantId, Guid branchId, Guid productId, Guid stationId)
    {
        TenantId = tenantId;
        BranchId = branchId;
        ProductId = productId;
        StationId = stationId;
    }

    public Guid TenantId { get; private set; }

    public Guid BranchId { get; private set; }

    public Guid ProductId { get; private set; }

    public Guid StationId { get; private set; }

    public static RestoProductStation Create(Guid tenantId, Guid branchId, Guid productId, Guid stationId) =>
        new(tenantId, branchId, productId, stationId);

    public void Reassign(Guid stationId)
    {
        StationId = stationId;
        Touch();
    }
}
