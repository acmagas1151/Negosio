using Negosio.Application.Abstractions;
using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

/// <summary>Service-level role checks (defense in depth — the controller policies are the first gate, exactly as
/// RestoKdsService and the M4 settings write path do).</summary>
internal static class RestoSetupAccess
{
    public static readonly UserRole[] Management = [UserRole.Owner, UserRole.Admin, UserRole.Manager];
    public static readonly UserRole[] OwnerAdmin = [UserRole.Owner, UserRole.Admin];
    public static readonly UserRole[] Pos = [UserRole.Owner, UserRole.Admin, UserRole.Manager, UserRole.Cashier];
    public static readonly UserRole[] Kds = [UserRole.Owner, UserRole.Admin, UserRole.Manager, UserRole.Cashier, UserRole.KitchenStaff];

    public static Guid RequireTenant(ICurrentUser user)
    {
        if (!user.IsAuthenticated)
        {
            throw new UnauthorizedAppException("Not authenticated.");
        }

        return user.TenantId;
    }

    public static void RequireRole(ICurrentUser user, UserRole[] allowed, string what)
    {
        if (!allowed.Contains(user.Role))
        {
            throw new ForbiddenAppException(ErrorCodes.Forbidden, $"Your role cannot {what}.");
        }
    }
}
