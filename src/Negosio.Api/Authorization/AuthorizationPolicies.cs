using Microsoft.AspNetCore.Authorization;
using Negosio.Application.Catalog;
using Negosio.Domain.Enums;
using Negosio.Infrastructure.Security;

namespace Negosio.Api.Authorization;

public static class AuthorizationPolicies
{
    public const string OwnerOnly = "OwnerOnly";

    /// <summary>Create / update / deactivate categories, products and variants.</summary>
    public const string CatalogWrite = "CatalogWrite";

    /// <summary>Post inventory adjustments.</summary>
    public const string InventoryWrite = "InventoryWrite";

    // ---- Phase 3: Retail POS ----

    /// <summary>Create / update / deactivate POS registers.</summary>
    public const string RegisterManage = "RegisterManage";

    /// <summary>Operate the POS: open/close own session, look up catalog, run checkout.</summary>
    public const string PosOperate = "PosOperate";

    /// <summary>View sales history and receipts.</summary>
    public const string SalesView = "SalesView";

    /// <summary>Create returns / refunds — every POS role may attempt one; ReturnAuthorizationResolver
    /// (service-enforced) then requires Owner/Admin/Manager, a direct SalesReturn grant, or approval.</summary>
    public const string RefundManage = "RefundManage";

    /// <summary>Change tenant-wide settings (e.g. tax).</summary>
    public const string TenantSettingsWrite = "TenantSettingsWrite";

    // ---- Phase 4: Staff & access management ----

    /// <summary>Invite staff, assign roles, deactivate/reactivate staff.</summary>
    public const string StaffManage = "StaffManage";

    // ---- Phase 6: Void sales & cash operations ----

    /// <summary>Read the staff roster — Owner/Admin see the whole tenant, Manager sees only their branch (service-enforced).</summary>
    public const string StaffView = "StaffView";

    /// <summary>Grant/revoke the SalesVoid permission — Owner/Admin any Cashier, Manager only their own branch's Cashiers (service-enforced).</summary>
    public const string StaffPermissionManage = "StaffPermissionManage";

    // ---- Phase 5: Branch management ----

    /// <summary>Create / update / activate / deactivate branches.</summary>
    public const string BranchManage = "BranchManage";

    /// <summary>Force-close another user's register session (administrative override).</summary>
    public const string RegisterForceClose = "RegisterForceClose";

    // ---- Reports ----

    /// <summary>View sales/business reports — Owner/Admin tenant-wide, Manager their own branch only
    /// (service-enforced via IBranchAccessResolver, same as SaleQueryService/DashboardService).</summary>
    public const string ReportsView = "ReportsView";

    // ---- Receipt settings ----

    /// <summary>Manage receipt presentation settings — Owner/Admin the tenant default and any branch,
    /// Manager only their own branch (service-enforced via IBranchAccessResolver).</summary>
    public const string ReceiptSettingsManage = "ReceiptSettingsManage";

    /// <summary>Cancel or convert a Pending delivery or pickup — every POS role may attempt one;
    /// FulfillmentCancelAuthorizationResolver (service-enforced) then requires Owner/Admin/Manager, a
    /// direct FulfillmentCancel grant, or approval, matching the RefundManage/SalesVoid precedent.
    /// View/Create/MarkDelivered/MarkClaimed stay on the broader SalesView (PosRoles) policy — only
    /// cancellation/conversion ever needed its own gate.</summary>
    public const string FulfillmentCancel = "FulfillmentCancel";

    // ---- RestoPOS ----

    /// <summary>Void a RestoPOS item that has already been released to the kitchen — every POS role may attempt
    /// one; RestoItemVoidAuthorizationResolver (service-enforced) then requires Owner/Admin/Manager, a direct
    /// RestoItemVoid grant, or approval. Voiding a never-released (Draft) item needs no special permission and
    /// skips the resolver entirely (design spec 8.1) — this policy still gates the endpoint, matching
    /// FulfillmentCancel's rationale: a sensitive, resolver-governed action gets its own named, pinned gate even
    /// though today's role set is identical to PosOperate.</summary>
    public const string RestoItemVoid = "RestoItemVoid";

    /// <summary>Cancel an unsent (no round released) RestoPOS order — same shape as RestoItemVoid above, governed
    /// by RestoOrderCancelAuthorizationResolver.</summary>
    public const string RestoOrderCancel = "RestoOrderCancel";

    /// <summary>Close a released RestoPOS order unpaid (walkout) — same shape as RestoItemVoid above, governed by
    /// RestoUnpaidCloseAuthorizationResolver.</summary>
    public const string RestoUnpaidClose = "RestoUnpaidClose";

    /// <summary>Configure which RestoPOS service types (Pay-as-you-order / Bill-Out) a branch accepts — Owner/Admin
    /// any branch, Manager their own branch only (service-enforced via IBranchAccessResolver, same pattern as
    /// ReceiptSettingsManage).</summary>
    public const string RestoServiceSettingsManage = "RestoServiceSettingsManage";

    /// <summary>KDS ticket polling and the ack/ready/served transitions (design spec O9) — a pure role check, no
    /// resolver: spec 8.5 makes this role-level capability, not a grant-or-approval action like the three policies
    /// above. Includes KitchenStaff (the point of the role existing) plus every PosRoles member, so a small
    /// location can run the kitchen screen from the same staff who work the till.</summary>
    public const string KdsOperate = "KdsOperate";

    /// <summary>Branch-owned restaurant setup (tables, stations, product-to-station assignment) — Owner/Admin any
    /// branch, Manager their own branch only (service-enforced via IBranchAccessResolver).</summary>
    public const string RestoSetupManage = "RestoSetupManage";

    /// <summary>Tenant-wide shared menu definitions (modifier groups/options, product-modifier attachments) —
    /// Owner/Admin only, so a Manager can never change another branch's menu.</summary>
    public const string RestoMenuManage = "RestoMenuManage";

    private static readonly UserRole[] OwnerAdmin = [UserRole.Owner, UserRole.Admin];
    private static readonly UserRole[] ManagementRoles = [UserRole.Owner, UserRole.Admin, UserRole.Manager];
    private static readonly UserRole[] PosRoles = [UserRole.Owner, UserRole.Admin, UserRole.Manager, UserRole.Cashier];
    private static readonly UserRole[] KdsRoles = [UserRole.Owner, UserRole.Admin, UserRole.Manager, UserRole.Cashier, UserRole.KitchenStaff];

    public static AuthorizationOptions AddNegosioPolicies(this AuthorizationOptions options)
    {
        // Every endpoint requires an authenticated user unless it opts out with [AllowAnonymous].
        options.FallbackPolicy = new AuthorizationPolicyBuilder()
            .RequireAuthenticatedUser()
            .Build();

        options.AddPolicy(OwnerOnly, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, nameof(UserRole.Owner)));

        options.AddPolicy(CatalogWrite, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(CatalogAccess.CatalogWriterRoles)));

        options.AddPolicy(InventoryWrite, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(CatalogAccess.InventoryWriterRoles)));

        options.AddPolicy(RegisterManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(PosOperate, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(PosRoles)));

        options.AddPolicy(SalesView, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(PosRoles)));

        options.AddPolicy(RefundManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(PosRoles)));

        options.AddPolicy(TenantSettingsWrite, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(OwnerAdmin)));

        options.AddPolicy(StaffManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(OwnerAdmin)));

        options.AddPolicy(StaffView, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(StaffPermissionManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(ReportsView, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(ReceiptSettingsManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(FulfillmentCancel, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(PosRoles)));

        options.AddPolicy(BranchManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(OwnerAdmin)));

        options.AddPolicy(RegisterForceClose, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(OwnerAdmin)));

        options.AddPolicy(RestoItemVoid, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(PosRoles)));

        options.AddPolicy(RestoOrderCancel, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(PosRoles)));

        options.AddPolicy(RestoUnpaidClose, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(PosRoles)));

        options.AddPolicy(RestoServiceSettingsManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(KdsOperate, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(KdsRoles)));

        options.AddPolicy(RestoSetupManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(RestoMenuManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(OwnerAdmin)));

        return options;
    }

    private static IEnumerable<string> RoleNames(IEnumerable<UserRole> roles) =>
        roles.Select(r => r.ToString());
}
