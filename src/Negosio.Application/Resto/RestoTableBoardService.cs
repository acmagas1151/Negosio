using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

public interface IRestoTableBoardService
{
    /// <summary>Every table of one branch with whether it is free, in use (with its open Bill-Out order) or disabled.</summary>
    Task<RestoTableBoardDto> GetAsync(Guid? branchId, CancellationToken cancellationToken = default);
}

public sealed class RestoTableBoardService : IRestoTableBoardService
{
    private const int MaxTables = 500;

    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;

    public RestoTableBoardService(ITenantDbContext db, ICurrentUser user, IBranchAccessResolver branchAccess)
    {
        _db = db;
        _user = user;
        _branchAccess = branchAccess;
    }

    public async Task<RestoTableBoardDto> GetAsync(Guid? branchId, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "view the table board");
        var branch = await _branchAccess.ResolveTargetBranchAsync(branchId, allowInactive: true, cancellationToken);

        var tables = await _db.RestoTables.AsNoTracking()
            .Where(t => t.TenantId == tenantId && t.BranchId == branch)
            .OrderBy(t => t.Name).ThenBy(t => t.Id)
            .Take(MaxTables)
            .Select(t => new { t.Id, t.Name, t.IsActive })
            .ToListAsync(cancellationToken);

        // Occupancy comes only from OPEN orders: a settled, closed or cancelled order frees its table. A disabled table
        // that still has an open order stays reachable (it is "in use"), exactly like the order itself (D-2).
        var open = await _db.RestoOrders.AsNoTracking()
            .Where(o => o.TenantId == tenantId && o.BranchId == branch && o.Status == RestoOrderStatus.Open && o.TableId != null)
            .Select(o => new { o.Id, TableId = o.TableId!.Value, o.OpenedAtUtc, o.OpenedByUserId, o.PricesIncludeTaxSnapshot })
            .ToListAsync(cancellationToken);

        var summaries = await RestoOrderTotals.LoadAsync(
            _db, tenantId, open.Select(o => (o.Id, o.PricesIncludeTaxSnapshot)).ToList(), cancellationToken);
        var names = await RestoOrderTotals.UserNamesAsync(_db, tenantId, open.Select(o => o.OpenedByUserId), cancellationToken);
        var byTable = open.GroupBy(o => o.TableId).ToDictionary(g => g.Key, g => g.OrderBy(o => o.OpenedAtUtc).ThenBy(o => o.Id).First());

        var rows = tables.Select(t =>
        {
            if (byTable.TryGetValue(t.Id, out var order))
            {
                var s = summaries[order.Id];
                return new RestoTableBoardRowDto(t.Id, t.Name, t.IsActive, RestoTableOccupancy.Open, new RestoTableOpenOrderDto(
                    order.Id, order.OpenedAtUtc, order.OpenedByUserId, names.GetValueOrDefault(order.OpenedByUserId, string.Empty),
                    s.SentItemCount, s.DraftItemCount, s.SentTotal, s.ReleasedRoundCount));
            }

            return new RestoTableBoardRowDto(
                t.Id, t.Name, t.IsActive, t.IsActive ? RestoTableOccupancy.Available : RestoTableOccupancy.Disabled, null);
        }).ToList();

        return new RestoTableBoardDto(branch, rows);
    }
}
