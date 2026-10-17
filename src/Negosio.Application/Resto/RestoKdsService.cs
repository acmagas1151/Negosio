using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

public interface IRestoKdsService
{
    /// <summary>Active tickets (released, non-voided, not yet Served), oldest first. Branch-scoped; optional
    /// <paramref name="stationId"/> filter. <paramref name="limit"/> defaults to 50, capped at 200.</summary>
    Task<RestoKeysetPageDto<RestoKdsTicketDto>> ListActiveTicketsAsync(
        Guid? branchId, Guid? stationId, Guid? afterItemId, int? limit, CancellationToken cancellationToken = default);

    /// <summary>O9: Pending → Acknowledged.</summary>
    Task<RestoKdsTicketDto> AcknowledgeAsync(Guid itemId, CancellationToken cancellationToken = default);

    /// <summary>O9: Acknowledged → Ready.</summary>
    Task<RestoKdsTicketDto> MarkReadyAsync(Guid itemId, CancellationToken cancellationToken = default);

    /// <summary>O9: Ready → Served.</summary>
    Task<RestoKdsTicketDto> MarkServedAsync(Guid itemId, CancellationToken cancellationToken = default);
}

public sealed class RestoKdsService : IRestoKdsService
{
    public const int DefaultLimit = 50;
    public const int MaxLimit = 200;

    private static readonly UserRole[] KdsRoles =
        [UserRole.Owner, UserRole.Admin, UserRole.Manager, UserRole.Cashier, UserRole.KitchenStaff];

    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IBranchAccessResolver _branchAccess;
    private readonly TimeProvider _timeProvider;

    public RestoKdsService(ITenantDbContext db, ICurrentUser currentUser, IBranchAccessResolver branchAccess, TimeProvider timeProvider)
    {
        _db = db;
        _currentUser = currentUser;
        _branchAccess = branchAccess;
        _timeProvider = timeProvider;
    }

    public async Task<RestoKeysetPageDto<RestoKdsTicketDto>> ListActiveTicketsAsync(
        Guid? branchId, Guid? stationId, Guid? afterItemId, int? limit, CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenant();
        var scope = await _branchAccess.ResolveListFilterAsync(branchId, cancellationToken);
        var now = _timeProvider.GetUtcNow().UtcDateTime;

        var page = await RestoKdsQueries.ActiveTicketsPageAsync(
            _db, tenantId, scope, stationId, afterItemId, ClampLimit(limit), cancellationToken);
        var items = page.Rows.Select(r => ToDto(r, now)).ToList();
        return new RestoKeysetPageDto<RestoKdsTicketDto>(items, page.HasMore ? page.LastKey : null);
    }

    public Task<RestoKdsTicketDto> AcknowledgeAsync(Guid itemId, CancellationToken cancellationToken = default) =>
        TransitionAsync(itemId, RestoKdsTransitionCore.AcknowledgeAsync, cancellationToken);

    public Task<RestoKdsTicketDto> MarkReadyAsync(Guid itemId, CancellationToken cancellationToken = default) =>
        TransitionAsync(itemId, RestoKdsTransitionCore.MarkReadyAsync, cancellationToken);

    public Task<RestoKdsTicketDto> MarkServedAsync(Guid itemId, CancellationToken cancellationToken = default) =>
        TransitionAsync(itemId, RestoKdsTransitionCore.MarkServedAsync, cancellationToken);

    private async Task<RestoKdsTicketDto> TransitionAsync(
        Guid itemId,
        Func<ITenantDbContext, Guid, Guid, Guid?, Guid, DateTime, CancellationToken, Task<RestoKdsTransitionOutcome>> transition,
        CancellationToken cancellationToken)
    {
        var tenantId = RequireTenant();
        var branchScope = await _branchAccess.AssignedBranchIdAsync(cancellationToken);
        var now = _timeProvider.GetUtcNow().UtcDateTime;

        var outcome = await transition(_db, tenantId, itemId, branchScope, _currentUser.UserId, now, cancellationToken);
        switch (outcome)
        {
            case RestoKdsTransitionOutcome.NotFound:
                throw new NotFoundException(ErrorCodes.RestoItemNotFound, "Item not found.");
            case RestoKdsTransitionOutcome.Conflict:
                throw new ConflictException(ErrorCodes.RestoKdsTransitionConflict,
                    "This ticket has changed since you last saw it. Refresh and try again.");
        }

        // Transitioned: the update already committed. The response is built from a filter-free lookup (never the
        // active-feed query), so marking the item Served still returns it correctly even though it has just left
        // the feed (Section 3.2/D3) — and a later concurrent change cannot turn this committed transition into a
        // misleading failure, since this read never re-validates the state it already changed.
        var row = await RestoKdsQueries.GetTicketRowAsync(_db, tenantId, itemId, cancellationToken)
            ?? throw new NotFoundException(ErrorCodes.RestoItemNotFound, "Item not found.");
        return ToDto(row, _timeProvider.GetUtcNow().UtcDateTime);
    }

    private static RestoKdsTicketDto ToDto(RestoKdsQueries.TicketRow row, DateTime now) => new(
        row.ItemId, row.OrderId, row.RoundId, row.RoundNumber, row.BranchId, row.StationId, row.StationName,
        row.ProductName, row.VariantName, row.Quantity, row.KitchenNote, row.KitchenStatus, row.ReleasedAtUtc,
        Math.Max(0, (long)(now - row.ReleasedAtUtc).TotalSeconds), row.Modifiers, row.TableId, row.TableName, row.DisplayLabel);

    private static int ClampLimit(int? limit) => limit is null or <= 0 ? DefaultLimit : Math.Min(limit.Value, MaxLimit);

    private Guid RequireTenant()
    {
        if (!_currentUser.IsAuthenticated)
        {
            throw new UnauthorizedAppException("Not authenticated.");
        }

        // Defense in depth, consistent with M4's UpdateRestoServiceTypesAsync: the KdsOperate endpoint policy is
        // the first gate, but a direct service call (no HTTP, e.g. a future job, a refactor that drops the
        // controller attribute, a test) must not silently succeed for a role the policy would have refused.
        if (!KdsRoles.Contains(_currentUser.Role))
        {
            throw new ForbiddenAppException(ErrorCodes.Forbidden, "This role cannot use the kitchen display.");
        }

        return _currentUser.TenantId;
    }
}
