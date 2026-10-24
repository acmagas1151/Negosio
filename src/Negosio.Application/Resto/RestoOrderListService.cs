using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

public interface IRestoOrderListService
{
    /// <summary>
    /// Orders for the caller's branch, newest first, keyset-paged. <paramref name="afterId"/> is a cursor taken from the
    /// previous page; a cursor that is not in the caller's own scope is rejected (never silently ignored).
    /// </summary>
    Task<RestoKeysetPageDto<RestoOrderListRowDto>> ListAsync(
        Guid? branchId, RestoOrderStatus? status, bool mine, Guid? afterId, int? limit, CancellationToken cancellationToken = default);
}

public sealed class RestoOrderListService : IRestoOrderListService
{
    public const int DefaultLimit = 50;
    public const int MaxLimit = 200;

    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;

    public RestoOrderListService(ITenantDbContext db, ICurrentUser user, IBranchAccessResolver branchAccess)
    {
        _db = db;
        _user = user;
        _branchAccess = branchAccess;
    }

    public async Task<RestoKeysetPageDto<RestoOrderListRowDto>> ListAsync(
        Guid? branchId, RestoOrderStatus? status, bool mine, Guid? afterId, int? limit, CancellationToken cancellationToken = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "list orders");
        var scope = await _branchAccess.ResolveListFilterAsync(branchId, cancellationToken);
        var take = Math.Clamp(limit ?? DefaultLimit, 1, MaxLimit);

        // The caller's visible universe: tenant + branch + ownership. The cursor anchor is resolved inside THIS set, so a
        // cursor from another branch, another user's orders (mine=true) or another tenant can never influence results.
        var scoped = _db.RestoOrders.AsNoTracking().Where(o => o.TenantId == tenantId);
        if (scope is { } b)
        {
            scoped = scoped.Where(o => o.BranchId == b);
        }

        if (mine)
        {
            scoped = scoped.Where(o => o.OpenedByUserId == _user.UserId);
        }

        var query = scoped.Where(o => o.Status == (status ?? RestoOrderStatus.Open));

        if (afterId is { } cursor)
        {
            // Deliberately NOT filtered by status: an order that changed status while the user was paging (for example
            // it was cancelled) is still a perfectly good place to continue from.
            var anchor = await scoped.Where(o => o.Id == cursor)
                .Select(o => new { o.OpenedAtUtc, o.Id })
                .FirstOrDefaultAsync(cancellationToken)
                ?? throw new BusinessRuleException(ErrorCodes.RestoInvalidCursor, "That page position is no longer valid. Reload the list.");
            var anchorTime = anchor.OpenedAtUtc;
            var anchorId = anchor.Id;
            query = query.Where(o => o.OpenedAtUtc < anchorTime || (o.OpenedAtUtc == anchorTime && o.Id > anchorId));
        }

        var fetched = await query
            .OrderByDescending(o => o.OpenedAtUtc).ThenBy(o => o.Id)
            .Take(take + 1)
            .Select(o => new
            {
                o.Id, o.BranchId, o.ServiceType, o.Status, o.TableId, o.DisplayLabel, o.OpenedAtUtc, o.OpenedByUserId,
                o.SaleId, o.PricesIncludeTaxSnapshot,
            })
            .ToListAsync(cancellationToken);

        var hasMore = fetched.Count > take;
        var page = fetched.Take(take).ToList();

        var summaries = await RestoOrderTotals.LoadAsync(
            _db, tenantId, page.Select(o => (o.Id, o.PricesIncludeTaxSnapshot)).ToList(), cancellationToken);
        var names = await RestoOrderTotals.UserNamesAsync(_db, tenantId, page.Select(o => o.OpenedByUserId), cancellationToken);
        var tableIds = page.Where(o => o.TableId != null).Select(o => o.TableId!.Value).Distinct().ToList();
        var tableNames = tableIds.Count == 0
            ? new Dictionary<Guid, string>()
            : await _db.RestoTables.AsNoTracking()
                .Where(t => t.TenantId == tenantId && tableIds.Contains(t.Id))
                .ToDictionaryAsync(t => t.Id, t => t.Name, cancellationToken);

        var items = page.Select(o =>
        {
            var s = summaries[o.Id];
            return new RestoOrderListRowDto(
                o.Id, o.BranchId, o.ServiceType, o.Status, o.TableId,
                o.TableId is { } t ? tableNames.GetValueOrDefault(t) : null,
                o.DisplayLabel, o.OpenedAtUtc, o.OpenedByUserId, names.GetValueOrDefault(o.OpenedByUserId, string.Empty),
                s.SentItemCount, s.DraftItemCount, s.SentTotal, o.SaleId);
        }).ToList();

        return new RestoKeysetPageDto<RestoOrderListRowDto>(items, hasMore && items.Count > 0 ? items[^1].OrderId : null);
    }
}
