using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Query;
using Negosio.Application.Abstractions;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

internal enum RestoKdsTransitionOutcome
{
    Transitioned,
    NotFound,
    Conflict,
}

/// <summary>
/// The three O9 transitions (design spec 6.1/6.3). Each is one conditional <c>ExecuteUpdateAsync</c>, no explicit
/// aggregate lock (the statement still takes its own ordinary row lock, same as any SQL write — what's absent is
/// the <c>UPDLOCK,HOLDLOCK</c> order-level lock every other Resto write takes first) and no client RowVersion:
/// there is no aggregate loaded to version. The target query is deliberately a single-table <c>RestoOrderItems</c>
/// filter with correlated subqueries for the round/order checks, not a join — <c>ExecuteUpdateAsync</c>'s target
/// query is kept to the simplest shape the SQL Server provider is known to translate reliably.
/// </summary>
internal static class RestoKdsTransitionCore
{
    public static Task<RestoKdsTransitionOutcome> AcknowledgeAsync(
        ITenantDbContext db, Guid tenantId, Guid itemId, Guid? branchScope, Guid userId, DateTime now, CancellationToken cancellationToken) =>
        TransitionAsync(db, tenantId, itemId, branchScope, RestoKitchenStatus.Pending, s => s
            .SetProperty(i => i.KitchenStatus, RestoKitchenStatus.Acknowledged)
            .SetProperty(i => i.AcknowledgedAtUtc, now)
            .SetProperty(i => i.AcknowledgedByUserId, userId)
            .SetProperty(i => i.UpdatedAtUtc, now), cancellationToken);

    public static Task<RestoKdsTransitionOutcome> MarkReadyAsync(
        ITenantDbContext db, Guid tenantId, Guid itemId, Guid? branchScope, Guid userId, DateTime now, CancellationToken cancellationToken) =>
        TransitionAsync(db, tenantId, itemId, branchScope, RestoKitchenStatus.Acknowledged, s => s
            .SetProperty(i => i.KitchenStatus, RestoKitchenStatus.Ready)
            .SetProperty(i => i.ReadyAtUtc, now)
            .SetProperty(i => i.ReadyByUserId, userId)
            .SetProperty(i => i.UpdatedAtUtc, now), cancellationToken);

    public static Task<RestoKdsTransitionOutcome> MarkServedAsync(
        ITenantDbContext db, Guid tenantId, Guid itemId, Guid? branchScope, Guid userId, DateTime now, CancellationToken cancellationToken) =>
        TransitionAsync(db, tenantId, itemId, branchScope, RestoKitchenStatus.Ready, s => s
            .SetProperty(i => i.KitchenStatus, RestoKitchenStatus.Served)
            .SetProperty(i => i.ServedAtUtc, now)
            .SetProperty(i => i.ServedByUserId, userId)
            .SetProperty(i => i.UpdatedAtUtc, now), cancellationToken);

    private static async Task<RestoKdsTransitionOutcome> TransitionAsync(
        ITenantDbContext db,
        Guid tenantId,
        Guid itemId,
        Guid? branchScope,
        RestoKitchenStatus expected,
        Expression<Func<SetPropertyCalls<RestoOrderItem>, SetPropertyCalls<RestoOrderItem>>> setters,
        CancellationToken cancellationToken)
    {
        var affected = await EligibleItems(db, tenantId, itemId, branchScope, expected).ExecuteUpdateAsync(setters, cancellationToken);
        return affected > 0
            ? RestoKdsTransitionOutcome.Transitioned
            : await ClassifyFailureAsync(db, tenantId, itemId, branchScope, cancellationToken);
    }

    private static IQueryable<RestoOrderItem> EligibleItems(
        ITenantDbContext db, Guid tenantId, Guid itemId, Guid? branchScope, RestoKitchenStatus expected) =>
        db.RestoOrderItems.Where(i =>
            i.TenantId == tenantId
            && i.Id == itemId
            && i.VoidedAtUtc == null
            && i.KitchenStatus == expected
            && db.RestoOrderRounds.Any(r =>
                r.Id == i.RestoOrderRoundId
                && r.Status == RestoOrderRoundStatus.Released
                && db.RestoOrders.Any(o =>
                    o.Id == r.RestoOrderId
                    && (branchScope == null || o.BranchId == branchScope)
                    // Open: no Sale exists yet, nothing to check. Settled: VoidSaleService never touches RestoOrder
                    // (R9 — the order deliberately stays Settled after its Sale is voided), so a voided Sale must be
                    // excluded here explicitly, or a ticket for a transaction that no longer exists would keep
                    // progressing through the kitchen unnoticed.
                    && (o.Status == RestoOrderStatus.Open
                        || (o.Status == RestoOrderStatus.Settled
                            && (o.SaleId == null || db.Sales.Any(s => s.Id == o.SaleId && s.Status == SaleStatus.Completed)))))));

    /// <summary>
    /// Runs only when the conditional update affected zero rows. Decides 404 (item missing, or outside the
    /// caller's branch scope — never reveal a cross-branch item, the same discipline every other Resto branch
    /// check uses) vs 409 (the item exists and is in scope, but was ineligible for some other reason: already
    /// voided, not released yet, already past the expected status, or its order is no longer Open/Settled). The
    /// consolidated conflict code (M5 decision D2) does not distinguish those reasons further.
    /// </summary>
    private static async Task<RestoKdsTransitionOutcome> ClassifyFailureAsync(
        ITenantDbContext db, Guid tenantId, Guid itemId, Guid? branchScope, CancellationToken cancellationToken)
    {
        var branchId = await (
            from i in db.RestoOrderItems.AsNoTracking()
            join r in db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
            join o in db.RestoOrders.AsNoTracking() on r.RestoOrderId equals o.Id
            where i.TenantId == tenantId && i.Id == itemId
            select (Guid?)o.BranchId
        ).SingleOrDefaultAsync(cancellationToken);

        if (branchId is null || (branchScope is { } scope && branchId != scope))
        {
            return RestoKdsTransitionOutcome.NotFound;
        }

        return RestoKdsTransitionOutcome.Conflict;
    }
}
