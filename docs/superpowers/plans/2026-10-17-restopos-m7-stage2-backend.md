# RestoPOS M7 — Stage 2: Setup, Menu, Board, Order-List, Stock-Check and Settlement-Hardening APIs (B1–B10)

> **Status: IMPLEMENTED on branch `resto_pos_m7_stage2` (uncommitted) — see "Execution record" at the end of this file for the actual results and every deviation from this plan.** The migration is authored, reviewed as SQL text and guarded, and has **never been applied to any persistent database**. Commits, merges and pushes remain separately controlled.
> **Rev 2 (review corrections applied):** (1) database uniqueness constraints + duplicate-data guard/preflight (D-23) and a branch from the **committed Stage 1 tip**; (2) settlement fixtures use bill-covering amounts and the plan states that `PaymentResolver` allocates **sequentially** (order-dependent); (3) concurrent *mismatch* test and replay-after-session-close / branch-authorization tests added; (4) stock check has explicit **purposes** (Settlement / UnpaidClosure) and defined behaviour for non-open orders; (5) pagination anchors are scoped by tenant + branch + ownership and an out-of-scope cursor is a `400`; (6) Task 4's cross-task test moved to the attachment task; (7) station impact reuses the **M5 KDS eligibility** (extracted, parity-tested); (8) bulk assignment is **atomic** with documented conflict behaviour. A second existing test (`TenantMigrationTests`' pending-migration count) is also touched and listed.
> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans`. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Give the Resto UI everything it needs from the backend: branch-owned setup (tables, stations, product→station assignment), Owner/Admin-owned tenant-wide menu definitions (modifier groups/options, product attachments), a single orderable menu read, a table board, an order list that survives refresh, a stock check that explains shortages for both settlement and unpaid closure, and settlement retries that behave correctly under uncertainty.

**Architecture:** New services in `Negosio.Application/Resto` (one per concern, each doing its own role check as defense in depth, like `RestoKdsService`), thin controllers in `Negosio.Api/Controllers`, two new authorization policies, one new entity + **one additive migration** (the B5 table, four name-uniqueness indexes, and duplicate guards), and two small behaviour changes to M2 code (D-19 station enforcement in `AddItemAsync`; B9 replay/mismatch in `RestoSettlementService`). One small refactor of M5 code (`RestoKdsQueries` eligibility extracted) is covered by the existing 23 KDS tests plus a parity test.

**Tech Stack:** .NET 9, ASP.NET Core, EF Core 9 (SQL Server), FluentValidation, xUnit + FluentAssertions integration tests on `NegosioApiFactory` (throw-away databases).

**Specs:** `docs/superpowers/specs/2026-10-17-restopos-m7-frontend-design.md` (rev 4) §3–§4.1 and decisions D-1, D-2, D-19–D-22; frontend consumers in Stages 3–7.

## Global Constraints
- **Exactly one migration, authored and applied only to disposable test databases — never to a persistent (development, staging or production) database by this plan:** `AddRestoProductStationsAndNameUniqueness` = the `RestoProductStations` table (B5) + four unique indexes (tables, stations, modifier groups, modifier options) + four duplicate-data guards that fail the migration cleanly before any index is created. Integration tests are safe: `NegosioApiFactory` provisions throw-away `Negosio_Test_*` databases and migrates only those.
- **Do not start the dev API on this branch** (`dotnet run`, VS, or `ASPNETCORE_ENVIRONMENT=Development`): `appsettings.Development.json` sets `Database:MigrateOnStartup: true`, which would run `MigrateAsync()` on **every mapped dev tenant database** (`Program.cs:ApplyMigrationsAsync`) and apply the migration. If the API must run, set `Database__MigrateOnStartup=false` in the environment first. Full-stack verification (including the pending Stage 1 real-API permissions round trip) waits for the explicit apply instruction.
- **Branch precondition:** Stage 2 branches from the **committed Stage 1 tip** (Task 0). If Stage 1 is not committed yet, **stop and ask** — do not branch from `018805a` and do not commit Stage 1 on your own.
- Authorization follows ownership: branch-owned data (tables, stations, station assignments) — Owner/Admin any branch, **Manager own branch only** (`IBranchAccessResolver`); tenant-wide shared definitions (modifier groups/options, product↔modifier attachments) — **Owner/Admin only**. Reads: POS roles; stations also KitchenStaff (KDS filter).
- Every query is tenant-scoped; Manager/Cashier/KitchenStaff are forced to their assigned branch; cross-tenant/cross-branch resources are `404` (hide existence) except where noted.
- Disabling never deletes and never strands an existing order or ticket (D-2: allow, with the impact read).
- Money/quantities: reuse `Money.Round`, `SaleTotals`, `PaymentResolver`; never recompute historical amounts.
- Failures are reported verbatim and investigated; the known `DeliveryReceiptConcurrencyTests` flake (`docs/known-issues/…`) is reported as such, never used to excuse an unexplained failure.
- Existing endpoints keep their behaviour **except** the two deliberate changes: D-19 (`AddItem` enforces the resolved station) and B9 (`Settle` replay/mismatch). Existing tests touched, deliberately and listed in Task 14: exactly two (the multi-station `RestoKdsTests` case, and the pending-migration count in `TenantMigrationTests`).
- Collation assumption (documented, tested): name uniqueness is case-insensitive because tenant databases use the server's default case-insensitive collation. A case-sensitive deployment collation would weaken both the unique indexes' and the service pre-checks' case-insensitivity.

## Endpoint contract summary

| Task | Method + route | Policy / roles | Controller |
|---|---|---|---|
| B1 | `GET api/resto/tables?branchId&isActive` | `PosOperate` (Owner/Admin/Manager/Cashier) | `RestoTablesController` |
| B1 | `POST api/resto/tables` · `PUT api/resto/tables/{id}` · `POST …/{id}/deactivate` · `POST …/{id}/reactivate` · `GET …/{id}/impact` | `RestoSetupManage` (Owner/Admin/Manager; Manager own branch) | same |
| B7 | `GET api/resto/tables/board?branchId` | `PosOperate` | same |
| B2 | `GET api/resto/stations?branchId&isActive` | `KdsOperate` (adds KitchenStaff) | `RestoStationsController` |
| B2 | `POST/PUT/deactivate/reactivate/impact` as B1 | `RestoSetupManage` | same |
| B3 | `GET api/resto/modifier-groups?isActive` | `PosOperate` | `RestoModifiersController` |
| B3 | `POST api/resto/modifier-groups` · `PUT …/{id}` (rename) · `POST …/{id}/deactivate|reactivate` · `POST …/{id}/options` · `PUT …/{id}/options/{optionId}` · `POST …/{id}/options/{optionId}/deactivate|reactivate` | `RestoMenuManage` (Owner/Admin) | same |
| B4 | `GET api/resto/products/{productId}/modifier-groups` | `RestoSetupManage` | `RestoProductSetupController` |
| B4 | `PUT api/resto/products/{productId}/modifier-groups` | `RestoMenuManage` | same |
| B5 | `GET api/resto/branches/{branchId}/station-assignments` (paged) · `GET …/summary` | `RestoSetupManage` | same |
| B5 | `PUT api/resto/branches/{branchId}/products/{productId}/station` · `POST api/resto/branches/{branchId}/station-assignments/bulk` (atomic) | `RestoSetupManage` | same |
| B6 | `GET api/resto/menu?branchId&search&categoryId&page&pageSize` | `PosOperate` | `RestoMenuController` |
| B8 | `GET api/resto/orders?branchId&status&mine&afterId&limit` | `PosOperate` (class policy) | `RestoOrdersController` |
| B10 | `GET api/resto/orders/{id}/stock-check?purpose=Settlement\|UnpaidClosure` | `PosOperate` | `RestoOrdersController` |
| B9 | `POST api/resto/orders/{id}/settle` (behaviour only) | `PosOperate` | unchanged |

## New error codes (`ErrorCodes.cs`)
`RestoTableNameTaken`="RESTO_TABLE_NAME_TAKEN", `RestoStationNameTaken`="RESTO_STATION_NAME_TAKEN", `RestoModifierGroupNotFound`="RESTO_MODIFIER_GROUP_NOT_FOUND", `RestoModifierGroupNameTaken`="RESTO_MODIFIER_GROUP_NAME_TAKEN", `RestoModifierOptionNameTaken`="RESTO_MODIFIER_OPTION_NAME_TAKEN", `RestoStationBranchMismatch`="RESTO_STATION_BRANCH_MISMATCH", `RestoStationNotAssigned`="RESTO_STATION_NOT_ASSIGNED", `RestoStationMismatch`="RESTO_STATION_MISMATCH", `RestoStationAssignmentConflict`="RESTO_STATION_ASSIGNMENT_CONFLICT", `RestoSettlementPayloadMismatch`="RESTO_SETTLEMENT_PAYLOAD_MISMATCH", `RestoInvalidCursor`="RESTO_INVALID_CURSOR". (Existing and reused: `RestoTableNotFound`, `RestoStationNotFound`, `RestoStationInactive`, `RestoModifierOptionNotFound`, `RestoOrderNotFound`, `ProductNotFound`, `BranchForbidden`, `Forbidden`, `InsufficientInventory`.)

## Decisions (D-23, D-27, D-28 changed/added in rev 2)
| # | Decision | Status / recommendation |
|---|---|---|
| D-23 | Duplicate names (tables/stations per branch, groups tenant-wide, options per group) | **DECIDED (review): enforce in the database** — four unique indexes in the single migration, **plus** the service pre-check (friendly 409) **plus** unique-violation → same 409 for races. Existing data is protected by a **duplicate guard inside the migration** (fails cleanly before any index is created) and a **read-only preflight script** to run before applying |
| D-24 | Modifier group selection type editable after creation? | **Immutable in v1** (rename/enable/disable only): changing it could invalidate attached products; create a new group instead |
| D-25 | Option ordering | None added: options are ordered by creation time, then id (no new column). Reordering = later feature |
| D-26 | `stock-check` scope | **Purpose-based (rev 2):** `Settlement` = exactly the settlement-eligible set (non-voided items in non-voided rounds, tracked products; drafts included); `UnpaidClosure` = the *consumed* set the closure would write off (non-voided items in released rounds with a consumed kitchen status, tracked products). Only **Open** orders are checkable; a settled/closed/cancelled order returns `Applicable=false` so already-deducted stock is never shown as a new shortage |
| D-27 | Pagination cursor that is not in the caller's scope | **`400 RESTO_INVALID_CURSOR`** (never silently "first page", which would duplicate rows). A cursor whose order merely changed status during paging is valid |
| D-28 | Bulk assignment failure semantics | **Atomic**: one transaction, chunked inside it, commit once; any failure (including a concurrent assignment) rolls everything back and returns `409 RESTO_STATION_ASSIGNMENT_CONFLICT` ("nothing was changed — retry"). The result reports a count only after the commit |

---

## File structure
| File | Action | Responsibility |
|---|---|---|
| `src/Negosio.Domain/Entities/Resto/RestoProductStation.cs` | create | branch-owned product→station mapping |
| `src/Negosio.Domain/Entities/Resto/ModifierOption.cs`, `ProductModifierGroup.cs` | modify | `SetPriceDelta`; `Update(isRequired, displayOrder)` |
| `src/Negosio.Infrastructure/Persistence/Configurations/RestoProductStationConfiguration.cs` | create | table `RestoProductStations`, unique `(TenantId, BranchId, ProductId)` |
| `…/Configurations/RestoTableConfiguration.cs`, `RestoStationConfiguration.cs`, `ModifierGroupConfiguration.cs` (also configures options) | modify | four unique name indexes |
| `src/Negosio.Application/Abstractions/ITenantDbContext.cs`, `src/Negosio.Infrastructure/Persistence/Tenant/TenantDbContext.cs` | modify | `DbSet<RestoProductStation>` |
| `src/Negosio.Infrastructure/Persistence/Migrations/Tenant/*_AddRestoProductStationsAndNameUniqueness*.cs` + snapshot | create (generated, then hand-edited for the guards) | **authored, not applied** |
| `docs/superpowers/plans/sql/2026-10-18-resto-uniqueness-preflight.sql` | create | read-only duplicate finder (not executed by this plan) |
| `src/Negosio.Application/Common/ErrorCodes.cs` | modify | new codes |
| `src/Negosio.Api/Authorization/AuthorizationPolicies.cs` | modify | `RestoSetupManage`, `RestoMenuManage` |
| `src/Negosio.Application/Resto/RestoSetupContracts.cs`, `RestoSetupValidators.cs`, `RestoSetupAccess.cs` | create | DTOs, validation, role helpers |
| `src/Negosio.Application/Resto/RestoStationResolver.cs` | create | the one station-resolution rule (B5/B6/D-19) |
| `src/Negosio.Application/Resto/RestoKdsQueries.cs` | modify | extract the M5 eligibility into `EligibleItems(...)` (no behaviour change) |
| `…/RestoTableService.cs`, `RestoStationService.cs`, `RestoModifierService.cs`, `RestoProductSetupService.cs`, `RestoMenuService.cs`, `RestoTableBoardService.cs`, `RestoOrderListService.cs`, `RestoOrderTotals.cs`, `RestoStockCheckService.cs`, `RestoSettlementPayloadComparer.cs` | create | one concern each |
| `src/Negosio.Application/Resto/RestoOrderService.cs`, `RestoSettlementService.cs` | modify | D-19 (`AddItemAsync`), B9 (`SettleAsync`) |
| `src/Negosio.Application/DependencyInjection.cs` | modify | register services |
| `src/Negosio.Api/Controllers/RestoTablesController.cs`, `RestoStationsController.cs`, `RestoModifiersController.cs`, `RestoProductSetupController.cs`, `RestoMenuController.cs` | create | thin controllers |
| `src/Negosio.Api/Controllers/RestoOrdersController.cs` | modify | list + stock-check actions |
| `tests/Negosio.IntegrationTests/Resto/Setup/*.cs`, `tests/Negosio.IntegrationTests/Platform/SchemaUniquenessMigrationGuardTests.cs` | create | tests + base class |
| `tests/Negosio.IntegrationTests/Resto/RestoKdsTests.cs`, `tests/Negosio.IntegrationTests/Platform/TenantMigrationTests.cs` | modify | the two deliberately updated existing tests |

---

### Task 0: Branch from the committed Stage 1 tip, safety rails, baseline

- [ ] **Step 1: Precondition (stop if false).** Stage 1 (frontend foundations) must be **committed** on the branch you start from. From the repo root:

```bash
git status --short            # must be clean (no uncommitted Stage 1 files)
git log --oneline -6          # must show the Stage 1 commit(s) on top of 018805a
```
If Stage 1 is still uncommitted, **stop and ask** the user to authorize the Stage 1 commits (or to name another base). Do not commit it yourself and do not branch from `018805a`.
- [ ] **Step 2: Branch.** `git switch -c resto_pos_m7_stage2` (from that Stage 1 tip). Existing branches are untouched.
- [ ] **Step 3: Safety rail.** `grep -n MigrateOnStartup src/Negosio.Api/appsettings*.json` shows `true` only in Development. In your shell: `export Database__MigrateOnStartup=false`. Never run the API on this branch.
- [ ] **Step 4: Baseline.** `dotnet build` (0 errors); `dotnet test tests/Negosio.UnitTests` (257/257); record the focused baseline: `dotnet test tests/Negosio.IntegrationTests --filter "FullyQualifiedName~Negosio.IntegrationTests.Resto|FullyQualifiedName~Negosio.IntegrationTests.Reports|FullyQualifiedName~Negosio.IntegrationTests.Sales|FullyQualifiedName~TenantMigrationTests"` — pass/fail verbatim. (The full run happens at the Task 14 checkpoint.)

---

### Task 1: Shared plumbing — error codes, policies, contracts, access helper, test base

**Files:** modify `ErrorCodes.cs`, `AuthorizationPolicies.cs`; create `RestoSetupContracts.cs`, `RestoSetupAccess.cs`, `tests/…/Resto/Setup/RestoSetupTestBase.cs`.

- [ ] **Step 1: Error codes** — append inside `ErrorCodes` after `RestoKdsTransitionConflict` (names/values in "New error codes" above).
- [ ] **Step 2: Policies** — in `AuthorizationPolicies.cs`:

```csharp
    /// <summary>Branch-owned restaurant setup (tables, stations, product→station assignment) — Owner/Admin any
    /// branch, Manager their own branch only (service-enforced via IBranchAccessResolver).</summary>
    public const string RestoSetupManage = "RestoSetupManage";

    /// <summary>Tenant-wide shared menu definitions (modifier groups/options, product↔modifier attachments) —
    /// Owner/Admin only, so a Manager can never change another branch's menu.</summary>
    public const string RestoMenuManage = "RestoMenuManage";
```
```csharp
        options.AddPolicy(RestoSetupManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(ManagementRoles)));

        options.AddPolicy(RestoMenuManage, policy =>
            policy.RequireAuthenticatedUser()
                  .RequireClaim(JwtTokenGenerator.RoleClaimType, RoleNames(OwnerAdmin)));
```
- [ ] **Step 3: Access helper** (`RestoSetupAccess.cs`):

```csharp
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
```
- [ ] **Step 4: Contracts** (`RestoSetupContracts.cs`) — **all** DTOs/requests/enums for Tasks 3–13:

```csharp
using Negosio.Application.Common;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

// ---- Tables (B1) / Board (B7) ----
public sealed record RestoTableDto(Guid Id, Guid BranchId, string BranchName, string Name, bool IsActive, DateTime CreatedAtUtc, DateTime UpdatedAtUtc);
public sealed record RestoTableListQuery(Guid? BranchId = null, bool? IsActive = null);
public sealed record CreateRestoTableRequest(Guid? BranchId, string Name);
public sealed record RenameRestoTableRequest(string Name);
public sealed record RestoTableImpactDto(Guid TableId, bool HasOpenOrder, Guid? OpenOrderId);

public enum RestoTableOccupancy { Available = 1, Open = 2, Disabled = 3 }
public sealed record RestoTableOpenOrderDto(
    Guid OrderId, DateTime OpenedAtUtc, Guid OpenedByUserId, string OpenedByName,
    int SentItemCount, int DraftItemCount, decimal SentTotal, int ReleasedRoundCount);
public sealed record RestoTableBoardRowDto(Guid TableId, string Name, bool IsActive, RestoTableOccupancy Occupancy, RestoTableOpenOrderDto? OpenOrder);
public sealed record RestoTableBoardDto(Guid BranchId, IReadOnlyList<RestoTableBoardRowDto> Tables);

// ---- Stations (B2) ----
public sealed record RestoStationDto(Guid Id, Guid BranchId, string BranchName, string Name, bool IsActive, DateTime CreatedAtUtc, DateTime UpdatedAtUtc);
public sealed record RestoStationListQuery(Guid? BranchId = null, bool? IsActive = null);
public sealed record CreateRestoStationRequest(Guid? BranchId, string Name);
public sealed record RenameRestoStationRequest(string Name);
public sealed record RestoStationImpactDto(Guid StationId, int DraftItemCount, int LiveTicketCount, int AssignedProductCount);

// ---- Modifiers (B3) and attachments (B4) ----
public sealed record ModifierOptionDto(Guid Id, string Name, decimal PriceDelta, bool IsActive);
public sealed record ModifierGroupDto(Guid Id, string Name, ModifierSelectionType SelectionType, bool IsActive, IReadOnlyList<ModifierOptionDto> Options, int AttachedProductCount);
public sealed record ModifierGroupListQuery(bool? IsActive = null);
public sealed record CreateModifierOptionRequest(string Name, decimal PriceDelta);
public sealed record CreateModifierGroupRequest(string Name, ModifierSelectionType SelectionType, IReadOnlyList<CreateModifierOptionRequest>? Options);
public sealed record RenameModifierGroupRequest(string Name);
public sealed record UpdateModifierOptionRequest(string Name, decimal PriceDelta);
public sealed record ProductModifierGroupInput(Guid ModifierGroupId, bool IsRequired, int DisplayOrder);
public sealed record SetProductModifierGroupsRequest(IReadOnlyList<ProductModifierGroupInput> Groups);
public sealed record ProductModifierGroupDto(Guid ModifierGroupId, string GroupName, ModifierSelectionType SelectionType, bool GroupIsActive, bool IsRequired, int DisplayOrder);

// ---- Station assignment (B5) ----
public enum RestoStationState { Assigned = 1, AssignedDisabled = 2, Unassigned = 3 }
public enum RestoStationSource { Explicit = 1, SingleStationDefault = 2, None = 3 }
public sealed record RestoStationResolution(Guid? StationId, string? StationName, RestoStationState State, RestoStationSource Source);
public sealed record RestoProductStationRowDto(
    Guid ProductId, string ProductName, string? CategoryName, Guid? StationId, string? StationName,
    RestoStationState State, RestoStationSource Source);
public sealed record RestoStationAssignmentQuery(string? Search = null, RestoStationState? State = null, int Page = 1,
    int PageSize = PagedResult<RestoProductStationRowDto>.DefaultPageSize);
public sealed record SetProductStationRequest(Guid? StationId);          // null clears the explicit row
public sealed record BulkAssignStationRequest(Guid StationId);           // assigns every active product that has no explicit row, atomically
public sealed record BulkAssignStationResultDto(int AssignedCount);
public sealed record RestoStationAssignmentSummaryDto(
    int ActiveStationCount, int ActiveProductCount, int ExplicitCount, int AssignedDisabledCount,
    int UnassignedCount, int RelyingOnSingleStationDefaultCount);

// ---- Menu (B6) ----
public enum RestoStockState { Untracked = 1, InStock = 2, Low = 3, Out = 4 }
public enum RestoNotOrderableReason { StationUnassigned = 1, StationDisabled = 2, OutOfStock = 3, RequiredModifierUnavailable = 4 }
public sealed record RestoMenuOptionDto(Guid Id, string Name, decimal PriceDelta);
public sealed record RestoMenuModifierGroupDto(Guid Id, string Name, ModifierSelectionType SelectionType, bool IsRequired, int DisplayOrder, IReadOnlyList<RestoMenuOptionDto> Options);
public sealed record RestoMenuItemDto(
    Guid ProductId, Guid ProductVariantId, string ProductName, string? VariantName, string? Sku, Guid CategoryId,
    decimal SellingPrice, bool TrackInventory, decimal QuantityAvailable, RestoStockState StockState,
    Guid? StationId, string? StationName, RestoStationState StationState, RestoStationSource StationSource,
    bool IsOrderable, RestoNotOrderableReason? NotOrderableReason, IReadOnlyList<RestoMenuModifierGroupDto> ModifierGroups);
public sealed record RestoMenuQuery(Guid? BranchId = null, string? Search = null, Guid? CategoryId = null, int Page = 1,
    int PageSize = PagedResult<RestoMenuItemDto>.DefaultPageSize);

// ---- Order list (B8) ----
public sealed record RestoOrderListRowDto(
    Guid OrderId, Guid BranchId, RestoServiceType ServiceType, RestoOrderStatus Status, Guid? TableId, string? TableName,
    string? DisplayLabel, DateTime OpenedAtUtc, Guid OpenedByUserId, string OpenedByName,
    int SentItemCount, int DraftItemCount, decimal SentTotal, Guid? SaleId);

// ---- Stock check (B10) ----
public enum RestoStockCheckPurpose { Settlement = 1, UnpaidClosure = 2 }
public enum RestoStockCheckNotApplicableReason { OrderNotOpen = 1, NotBillOut = 2, NoReleasedRound = 3 }
public sealed record RestoStockCheckLineDto(Guid ProductVariantId, string ProductName, string? VariantName, decimal Required, decimal OnHand, decimal Shortfall);
public sealed record RestoStockCheckDto(
    Guid OrderId, RestoStockCheckPurpose Purpose, bool Applicable, RestoStockCheckNotApplicableReason? NotApplicableReason,
    bool HasShortage, IReadOnlyList<RestoStockCheckLineDto> Lines);
```
(`RestoKeysetPageDto<T>` already exists in `RestoReleaseContracts.cs` and is reused for B8.)
- [ ] **Step 5: Test base** (`tests/…/Resto/Setup/RestoSetupTestBase.cs`):

```csharp
using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.Setup;

/// <summary>Builds on <see cref="RestoReportTestBase"/> so the PAYO/settlement/sale helpers added in M6 are available.</summary>
public abstract class RestoSetupTestBase : RestoReportTestBase
{
    protected RestoSetupTestBase(NegosioApiFactory factory) : base(factory) { }

    protected Task<Guid> ProductIdAsync(Setup s) =>
        InScopeAsync(db => db.ProductVariants.Where(v => v.Id == s.VariantId).Select(v => v.ProductId).SingleAsync());

    /// <summary>Token for a user of <paramref name="role"/> in the CURRENT tenant, assigned to <paramref name="branchId"/>.</summary>
    protected Task<string> TokenAsync(string email, UserRole role, Guid? branchId) => AddTenantUserTokenAsync(email, role, branchId);

    protected async Task<HttpResponseMessage> SendAsync(HttpMethod method, string url, string token, object? body = null)
    {
        var request = new HttpRequestMessage(method, url);
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        if (body is not null) request.Content = JsonContent.Create(body);
        return await Client.SendAsync(request);
    }

    protected async Task<T> ReadAsync<T>(HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync();
        response.IsSuccessStatusCode.Should().BeTrue(text);
        return System.Text.Json.JsonSerializer.Deserialize<T>(text, TestJson.Options)!;
    }

    protected static async Task ShouldFailAsync(HttpResponseMessage response, HttpStatusCode status, string? code = null)
    {
        var text = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(status, text);
        if (code is not null) text.Should().Contain(code);
    }
}
```
- [ ] **Step 6:** `dotnet build` → 0 errors.
- [ ] **Step 7: Commit (only if instructed):** `chore(resto): shared plumbing for the M7 setup APIs (codes, policies, contracts, test base)`.

---

### Task 2: Schema — the one migration (B5 table + name uniqueness + duplicate guards), **authored; applied only to disposable test databases, not to any persistent database**

**Files:** create `RestoProductStation.cs`, `RestoProductStationConfiguration.cs`, the generated migration, the preflight SQL artifact, `SchemaUniquenessMigrationGuardTests.cs`; modify four configurations, `ITenantDbContext`, `TenantDbContext`, `TenantMigrationTests.cs`.

- [ ] **Step 1: Entity** (`src/Negosio.Domain/Entities/Resto/RestoProductStation.cs`):

```csharp
using Negosio.Domain.Common;

namespace Negosio.Domain.Entities;

/// <summary>An explicit "this branch prepares this product at this station" row. Branch-owned (the product is tenant-wide).
/// No row means unassigned — or, when the branch has exactly one active station, the dynamic single-station default.</summary>
public class RestoProductStation : Entity
{
    private RestoProductStation() { }

    private RestoProductStation(Guid tenantId, Guid branchId, Guid productId, Guid stationId)
    {
        TenantId = tenantId; BranchId = branchId; ProductId = productId; StationId = stationId;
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
```
- [ ] **Step 2: Mapping configuration + DbSets:**

```csharp
public sealed class RestoProductStationConfiguration : IEntityTypeConfiguration<RestoProductStation>
{
    public void Configure(EntityTypeBuilder<RestoProductStation> builder)
    {
        builder.ToTable("RestoProductStations");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id).ValueGeneratedNever();
        builder.Property(x => x.TenantId).IsRequired();
        builder.Property(x => x.BranchId).IsRequired();
        builder.Property(x => x.ProductId).IsRequired();
        builder.Property(x => x.StationId).IsRequired();
        builder.Property(x => x.CreatedAtUtc).IsRequired();
        builder.Property(x => x.UpdatedAtUtc).IsRequired();

        builder.HasOne<Branch>().WithMany().HasForeignKey(x => x.BranchId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<Product>().WithMany().HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<RestoStation>().WithMany().HasForeignKey(x => x.StationId).OnDelete(DeleteBehavior.Restrict);

        builder.HasIndex(x => new { x.TenantId, x.BranchId, x.ProductId }).IsUnique()
            .HasDatabaseName("IX_RestoProductStations_TenantId_BranchId_ProductId");
        builder.HasIndex(x => new { x.TenantId, x.StationId }).HasDatabaseName("IX_RestoProductStations_TenantId_StationId");
    }
}
```
Add `DbSet<RestoProductStation> RestoProductStations { get; }` to `ITenantDbContext` and `public DbSet<RestoProductStation> RestoProductStations => Set<RestoProductStation>();` to `TenantDbContext`.
- [ ] **Step 3: Name uniqueness (D-23)** — add to the existing configurations (keep their current non-unique indexes):

```csharp
// RestoTableConfiguration.Configure
builder.HasIndex(t => new { t.TenantId, t.BranchId, t.Name }).IsUnique()
    .HasDatabaseName("UX_RestoTables_TenantId_BranchId_Name");
// RestoStationConfiguration.Configure
builder.HasIndex(s => new { s.TenantId, s.BranchId, s.Name }).IsUnique()
    .HasDatabaseName("UX_RestoStations_TenantId_BranchId_Name");
// ModifierGroupConfiguration — group entity
builder.HasIndex(g => new { g.TenantId, g.Name }).IsUnique()
    .HasDatabaseName("UX_ModifierGroups_TenantId_Name");
// ModifierGroupConfiguration — the option configuration class in the same file
builder.HasIndex(o => new { o.TenantId, o.ModifierGroupId, o.Name }).IsUnique()
    .HasDatabaseName("UX_ModifierOptions_TenantId_ModifierGroupId_Name");
```
- [ ] **Step 4: Generate the migration (reads the model only; touches no database).** With the safety variable set, from the repo root:

```bash
export Database__MigrateOnStartup=false
dotnet ef migrations add AddRestoProductStationsAndNameUniqueness \
  --context TenantDbContext \
  --project src/Negosio.Infrastructure --startup-project src/Negosio.Api \
  --output-dir Persistence/Migrations/Tenant \
  --namespace Negosio.Infrastructure.Persistence.Migrations.Tenant
```
(Exactly this `--output-dir/--namespace` pair — the memory gotcha: `Persistence/Tenant/Migrations` shadows the `Tenant` domain type.)
- [ ] **Step 5: Hand-edit `Up` — add the duplicate guards FIRST**, before any `CreateIndex`, so existing duplicate data fails the migration with a clear message instead of a cryptic index error (the migration runs in a transaction, so nothing is applied on failure):

```csharp
            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [RestoTables] GROUP BY [TenantId], [BranchId], [Name] HAVING COUNT(*) > 1)
    THROW 51001, 'Cannot add UX_RestoTables_TenantId_BranchId_Name: duplicate table names exist in this branch. Run the preflight script and rename the duplicates first.', 1;");
            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [RestoStations] GROUP BY [TenantId], [BranchId], [Name] HAVING COUNT(*) > 1)
    THROW 51002, 'Cannot add UX_RestoStations_TenantId_BranchId_Name: duplicate station names exist in this branch. Run the preflight script and rename the duplicates first.', 1;");
            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [ModifierGroups] GROUP BY [TenantId], [Name] HAVING COUNT(*) > 1)
    THROW 51003, 'Cannot add UX_ModifierGroups_TenantId_Name: duplicate modifier group names exist. Run the preflight script and rename the duplicates first.', 1;");
            migrationBuilder.Sql(@"
IF EXISTS (SELECT 1 FROM [ModifierOptions] GROUP BY [TenantId], [ModifierGroupId], [Name] HAVING COUNT(*) > 1)
    THROW 51004, 'Cannot add UX_ModifierOptions_TenantId_ModifierGroupId_Name: duplicate option names exist in a group. Run the preflight script and rename the duplicates first.', 1;");
```
`Down` stays as generated (drops the four unique indexes and the table); it is exercised by `TenantMigrationTests` and the guard test.
- [ ] **Step 6: Review the generated diff** — `Up` must contain only: the four guards, `CreateTable RestoProductStations` (+ its FKs and two indexes), and the four unique `CreateIndex` calls; the snapshot changes only by that entity and those indexes. **If anything else appears (snapshot drift), stop and report.** Produce the SQL for review **without a database**: `dotnet ef migrations script 20261006045817_AddRestoM2Lifecycle AddRestoProductStationsAndNameUniqueness --context TenantDbContext --project src/Negosio.Infrastructure --startup-project src/Negosio.Api` — paste the script into the review. **Do not run it anywhere.**
- [ ] **Step 7: Preflight artifact** — create `docs/superpowers/plans/sql/2026-10-18-resto-uniqueness-preflight.sql` (read-only; **not executed by this plan**):

```sql
-- Run against EACH tenant database BEFORE the migration is applied. Read-only. Any row returned must be renamed by a human
-- (never auto-deleted) before applying; otherwise the migration's own guard will refuse to proceed.
SELECT 'RestoTables' AS [Table], TenantId, BranchId AS ScopeId, Name, COUNT(*) AS Copies
FROM RestoTables GROUP BY TenantId, BranchId, Name HAVING COUNT(*) > 1
UNION ALL
SELECT 'RestoStations', TenantId, BranchId, Name, COUNT(*) FROM RestoStations GROUP BY TenantId, BranchId, Name HAVING COUNT(*) > 1
UNION ALL
SELECT 'ModifierGroups', TenantId, CAST(NULL AS uniqueidentifier), Name, COUNT(*) FROM ModifierGroups GROUP BY TenantId, Name HAVING COUNT(*) > 1
UNION ALL
SELECT 'ModifierOptions', TenantId, ModifierGroupId, Name, COUNT(*) FROM ModifierOptions GROUP BY TenantId, ModifierGroupId, Name HAVING COUNT(*) > 1;
```
Document, in the same file's header comment, the **apply procedure for later** (needs the explicit instruction): (1) enumerate `Negosio_Platform.dbo.TenantDatabases`, run the preflight in each tenant database; (2) resolve every returned row by renaming; (3) only then apply (the migration also guards); (4) post-check that the four `UX_*` indexes and `RestoProductStations` exist.
- [ ] **Step 8: Update the one existing test the new migration changes** — `TenantMigrationTests.Existing_pre_pickup_delivery_data_survives_the_pickup_migration_forward_and_back` asserts `GetPendingMigrationsAsync()` `.Should().HaveCount(6)` after rolling back; with one more migration it is **7**. Change the count to `HaveCount(7)` and extend the adjacent comment to mention this migration. (Rolling back also executes the new migration's `Down`, so this existing test now exercises it.)
- [ ] **Step 9: Guard test** (`tests/…/Platform/SchemaUniquenessMigrationGuardTests.cs`) — proves existing duplicates fail the migration cleanly and clean data migrates. Pattern copied from `TenantMigrationTests`:

```csharp
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Negosio.Application.Abstractions;
using Negosio.Domain.Entities;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Platform;

public class SchemaUniquenessMigrationGuardTests : IntegrationTest
{
    private const string PreviousMigration = "20261006045817_AddRestoM2Lifecycle";

    public SchemaUniquenessMigrationGuardTests(NegosioApiFactory factory) : base(factory) { }

    [Fact]
    public async Task Existing_duplicate_names_make_the_migration_fail_cleanly_and_nothing_is_applied_until_they_are_fixed()
    {
        var login = await RegisterLoginAndAuthorizeAsync();
        var tenantId = login.User.TenantId;
        var branchId = await GetMainBranchIdAsync(login);

        using var scope = Factory.Services.CreateScope();
        var factory = scope.ServiceProvider.GetRequiredService<ITenantDbContextFactory>();

        // Roll the tenant schema back to just before this migration (runs its Down), then seed duplicate names.
        await using (var db = await factory.CreateAsync(tenantId))
        {
            await db.Database.GetService<IMigrator>().MigrateAsync(PreviousMigration);
            db.RestoTables.Add(RestoTable.Create(tenantId, branchId, "Window"));
            db.RestoTables.Add(RestoTable.Create(tenantId, branchId, "window"));   // case-insensitive duplicate
            await db.SaveChangesAsync();
        }

        await using (var db = await factory.CreateAsync(tenantId))
        {
            var act = async () => await db.Database.MigrateAsync();
            (await act.Should().ThrowAsync<Exception>()).Which.ToString().Should().Contain("duplicate table names");

            // nothing was applied: the migration is still pending, the new table and the unique index do not exist
            (await db.Database.GetPendingMigrationsAsync()).Should().ContainSingle(m => m.EndsWith("_AddRestoProductStationsAndNameUniqueness"));
            (await db.Database.SqlQueryRaw<int>(
                "SELECT COUNT(*) AS [Value] FROM sys.objects WHERE name IN ('RestoProductStations', 'UX_RestoTables_TenantId_BranchId_Name')").SingleAsync())
                .Should().Be(0);

            // after the duplicates are renamed the same migration applies cleanly
            await db.Database.ExecuteSqlRawAsync("UPDATE RestoTables SET Name = 'Window 2' WHERE Name = 'window' AND Id NOT IN (SELECT TOP 1 Id FROM RestoTables WHERE Name = 'Window')");
            await db.Database.MigrateAsync();
            (await db.Database.GetPendingMigrationsAsync()).Should().BeEmpty();
        }
    }
}
```
(If the rename statement picks the wrong row because both names compare equal under the case-insensitive collation, rename by `Id` instead: select the two ids first and update the second — the intent is "make them distinct".)
- [ ] **Step 10:** `dotnet build`; run `SchemaUniquenessMigrationGuardTests` and `TenantMigrationTests` → green. (They migrate only throw-away databases.)
- [ ] **Acceptance:** one migration containing exactly the expected operations; guard test proves a clean failure with nothing applied; preflight script and later apply procedure written; the existing migration test updated (6→7); **no real database touched**.
- [ ] **Step 11: Commit (only if instructed):** `feat(resto): RestoProductStation entity and name-uniqueness constraints with an authored migration (not applied)`.

---

### Task 3: B1 — Tables

**Files:** create `RestoTableService.cs`, `RestoTablesController.cs`, validators (in `RestoSetupValidators.cs`), `tests/…/Setup/RestoTableSetupTests.cs`; modify `DependencyInjection.cs`.

- [ ] **Step 1: Validators** (`RestoSetupValidators.cs`):

```csharp
using FluentValidation;

namespace Negosio.Application.Resto;

public sealed class CreateRestoTableRequestValidator : AbstractValidator<CreateRestoTableRequest>
{
    public CreateRestoTableRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}
public sealed class RenameRestoTableRequestValidator : AbstractValidator<RenameRestoTableRequest>
{
    public RenameRestoTableRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
}
// B2/B3/B4/B5 validators are added to this file in their own tasks (same shape).
```
- [ ] **Step 2: Failing tests** (`RestoTableSetupTests.cs`):

```csharp
using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Negosio.Application.Common;
using Negosio.Application.Resto;
using Negosio.Domain.Enums;
using Negosio.IntegrationTests.Infrastructure;

namespace Negosio.IntegrationTests.Resto.Setup;

public class RestoTableSetupTests : RestoSetupTestBase
{
    public RestoTableSetupTests(NegosioApiFactory factory) : base(factory) { }

    [Fact]
    public async Task Owner_creates_lists_renames_disables_and_reenables_a_table()
    {
        var s = await SetupBillOutAsync(10m);   // main branch + "Table 1"
        var created = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken,
            new CreateRestoTableRequest(s.BranchId, "Terrace 1")));
        created.Name.Should().Be("Terrace 1");
        created.IsActive.Should().BeTrue();

        var list = await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/tables?branchId={s.BranchId}", s.OwnerToken));
        list.Select(t => t.Name).Should().BeEquivalentTo(new[] { "Table 1", "Terrace 1" });

        var renamed = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{created.Id}", s.OwnerToken, new RenameRestoTableRequest("Terrace A")));
        renamed.Name.Should().Be("Terrace A");

        var off = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{created.Id}/deactivate", s.OwnerToken));
        off.IsActive.Should().BeFalse();
        (await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{created.Id}/deactivate", s.OwnerToken))).IsActive.Should().BeFalse(); // idempotent
        var active = await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/tables?branchId={s.BranchId}&isActive=true", s.OwnerToken));
        active.Should().NotContain(t => t.Id == created.Id);

        (await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{created.Id}/reactivate", s.OwnerToken))).IsActive.Should().BeTrue();
    }

    [Fact]
    public async Task Duplicate_table_name_in_a_branch_is_rejected_case_insensitively_but_allowed_in_another_branch()
    {
        var s = await SetupBillOutAsync(10m);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, "table 1")),
            HttpStatusCode.Conflict, ErrorCodes.RestoTableNameTaken);
        var other = await CreateBranchAsync("BGC", "BGC");
        (await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(other.Id, "Table 1"))).StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task Rename_to_an_existing_name_is_rejected()
    {
        var s = await SetupBillOutAsync(10m);
        var second = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, "Terrace 1")));
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{second.Id}", s.OwnerToken, new RenameRestoTableRequest("TABLE 1")),
            HttpStatusCode.Conflict, ErrorCodes.RestoTableNameTaken);
    }

    [Fact]
    public async Task The_database_itself_rejects_a_duplicate_so_two_simultaneous_creates_yield_one_table()
    {
        var s = await SetupBillOutAsync(10m);
        for (var round = 0; round < 5; round++)
        {
            var name = "Race " + round;
            var results = await Task.WhenAll(
                SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, name)),
                SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, name)));
            results.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(HttpStatusCode.Created, HttpStatusCode.Conflict);
            var body = await results.Single(r => r.StatusCode == HttpStatusCode.Conflict).Content.ReadAsStringAsync();
            body.Should().Contain(ErrorCodes.RestoTableNameTaken);
            (await InScopeAsync(db => Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.CountAsync(db.RestoTables.Where(t => t.Name == name)))).Should().Be(1);
        }
    }

    [Fact]
    public async Task Disabling_an_occupied_table_never_strands_its_open_order()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(s);                         // Bill-Out on Table 1
        var impact = await ReadAsync<RestoTableImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/tables/{s.TableId}/impact", s.OwnerToken));
        impact.HasOpenOrder.Should().BeTrue();
        impact.OpenOrderId.Should().Be(order.Id);

        await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, $"/api/resto/tables/{s.TableId}/deactivate", s.OwnerToken));

        // the existing order still works end to end…
        var round = await AddRoundAsync(order);
        round = await AddItemAsync(round, round.Rounds.Single().Id, s, 1m);
        round = await ReleaseRoundAsync(round, round.Rounds.Single().Id);
        (await SettleAsync(round, s, Guid.NewGuid())).SaleId.Should().NotBeEmpty();

        // …but no new visit can start on the disabled table
        Authorize(s.OwnerToken);
        var again = await Client.PostAsJsonAsync("/api/resto/orders", new OpenRestoOrderRequest(RestoServiceType.BillOut, s.SessionId, s.BranchId, s.TableId, "Table 1"));
        await ShouldFailAsync(again, HttpStatusCode.BadRequest, ErrorCodes.RestoTableNotFound);
    }

    [Theory]
    [InlineData(UserRole.Manager, true)]
    [InlineData(UserRole.Cashier, false)]
    [InlineData(UserRole.KitchenStaff, false)]
    [InlineData(UserRole.InventoryStaff, false)]
    [InlineData(UserRole.Viewer, false)]
    public async Task Only_management_roles_may_write_tables(UserRole role, bool allowed)
    {
        var s = await SetupBillOutAsync(10m);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
        var response = await SendAsync(HttpMethod.Post, "/api/resto/tables", token, new CreateRestoTableRequest(s.BranchId, "Booth " + role));
        if (allowed) response.StatusCode.Should().Be(HttpStatusCode.Created);
        else response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Cashier_reads_tables_of_own_branch_only_and_a_manager_cannot_write_another_branch()
    {
        var s = await SetupBillOutAsync(10m);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        Authorize(s.OwnerToken);
        var bgcTable = await ReadAsync<RestoTableDto>(await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(bgc.Id, "BGC 1")));

        var cashier = await TokenAsync("cash@example.com", UserRole.Cashier, s.BranchId);
        var visible = await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/tables?branchId={bgc.Id}", cashier)); // asked for BGC, forced to main
        visible.Should().OnlyContain(t => t.BranchId == s.BranchId);

        var manager = await TokenAsync("mgr@example.com", UserRole.Manager, s.BranchId);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/tables", manager, new CreateRestoTableRequest(bgc.Id, "Hijack")), HttpStatusCode.Forbidden, ErrorCodes.BranchForbidden);
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{bgcTable.Id}", manager, new RenameRestoTableRequest("Hijack")), HttpStatusCode.NotFound, ErrorCodes.RestoTableNotFound);
    }

    [Fact]
    public async Task Another_tenant_cannot_see_or_change_these_tables()
    {
        var s = await SetupBillOutAsync(10m);
        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        (await ReadAsync<List<RestoTableDto>>(await SendAsync(HttpMethod.Get, "/api/resto/tables", other.AccessToken))).Should().BeEmpty();
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/tables/{s.TableId}", other.AccessToken, new RenameRestoTableRequest("x")), HttpStatusCode.NotFound, ErrorCodes.RestoTableNotFound);
    }

    [Fact]
    public async Task Blank_and_overlong_names_are_validation_errors()
    {
        var s = await SetupBillOutAsync(10m);
        (await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, "  "))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await SendAsync(HttpMethod.Post, "/api/resto/tables", s.OwnerToken, new CreateRestoTableRequest(s.BranchId, new string('x', 101)))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
```
- [ ] **Step 3:** run `dotnet test --filter FullyQualifiedName~RestoTableSetupTests` → red.
- [ ] **Step 4: Service** (`RestoTableService.cs`) — pre-check for the friendly error **and** unique-violation handling for races:

```csharp
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;
using Negosio.Application.Branches;
using Negosio.Application.Common;
using Negosio.Domain.Entities;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

public interface IRestoTableService
{
    Task<IReadOnlyList<RestoTableDto>> ListAsync(RestoTableListQuery query, CancellationToken ct = default);
    Task<RestoTableDto> CreateAsync(CreateRestoTableRequest request, CancellationToken ct = default);
    Task<RestoTableDto> RenameAsync(Guid id, RenameRestoTableRequest request, CancellationToken ct = default);
    Task<RestoTableDto> DeactivateAsync(Guid id, CancellationToken ct = default);
    Task<RestoTableDto> ReactivateAsync(Guid id, CancellationToken ct = default);
    Task<RestoTableImpactDto> ImpactAsync(Guid id, CancellationToken ct = default);
}

public sealed class RestoTableService : IRestoTableService
{
    private const int MaxRows = 500;
    private const string UniqueIndex = "UX_RestoTables_TenantId_BranchId_Name";
    private readonly ITenantDbContext _db;
    private readonly ICurrentUser _user;
    private readonly IBranchAccessResolver _branchAccess;
    private readonly IValidator<CreateRestoTableRequest> _create;
    private readonly IValidator<RenameRestoTableRequest> _rename;

    public RestoTableService(ITenantDbContext db, ICurrentUser user, IBranchAccessResolver branchAccess,
        IValidator<CreateRestoTableRequest> create, IValidator<RenameRestoTableRequest> rename)
    { _db = db; _user = user; _branchAccess = branchAccess; _create = create; _rename = rename; }

    public async Task<IReadOnlyList<RestoTableDto>> ListAsync(RestoTableListQuery query, CancellationToken ct = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "view tables");
        var branchId = await _branchAccess.ResolveListFilterAsync(query.BranchId, ct);

        var tables = _db.RestoTables.AsNoTracking().Where(t => t.TenantId == tenantId);
        if (branchId is { } b) tables = tables.Where(t => t.BranchId == b);
        if (query.IsActive is { } active) tables = tables.Where(t => t.IsActive == active);

        return await ToDtos(tables.OrderBy(t => t.Name).ThenBy(t => t.Id).Take(MaxRows)).ToListAsync(ct);
    }

    public async Task<RestoTableDto> CreateAsync(CreateRestoTableRequest request, CancellationToken ct = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        await _create.ValidateAndThrowAppAsync(request, ct);
        var branchId = await _branchAccess.ResolveTargetBranchAsync(request.BranchId, cancellationToken: ct);

        var name = request.Name.Trim();
        if (await _db.RestoTables.AnyAsync(t => t.TenantId == tenantId && t.BranchId == branchId && t.Name == name, ct))
            throw NameTaken();

        var table = RestoTable.Create(tenantId, branchId, name);
        _db.RestoTables.Add(table);
        await SaveAsync(ct);
        return await GetDtoAsync(tenantId, table.Id, ct);
    }

    public async Task<RestoTableDto> RenameAsync(Guid id, RenameRestoTableRequest request, CancellationToken ct = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        await _rename.ValidateAndThrowAppAsync(request, ct);
        var table = await LoadAsync(tenantId, id, ct);

        var name = request.Name.Trim();
        if (await _db.RestoTables.AnyAsync(t => t.TenantId == tenantId && t.BranchId == table.BranchId && t.Id != id && t.Name == name, ct))
            throw NameTaken();

        table.Rename(name);
        await SaveAsync(ct);
        return await GetDtoAsync(tenantId, id, ct);
    }

    public Task<RestoTableDto> DeactivateAsync(Guid id, CancellationToken ct = default) => SetActiveAsync(id, false, ct);
    public Task<RestoTableDto> ReactivateAsync(Guid id, CancellationToken ct = default) => SetActiveAsync(id, true, ct);

    private async Task<RestoTableDto> SetActiveAsync(Guid id, bool active, CancellationToken ct)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        var table = await LoadAsync(tenantId, id, ct);
        if (table.IsActive != active)
        {
            if (active) table.Enable(); else table.Disable();
            await _db.SaveChangesAsync(ct);
        }
        return await GetDtoAsync(tenantId, id, ct);
    }

    public async Task<RestoTableImpactDto> ImpactAsync(Guid id, CancellationToken ct = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage tables");
        await LoadAsync(tenantId, id, ct);
        var orderId = await _db.RestoOrders.AsNoTracking()
            .Where(o => o.TenantId == tenantId && o.TableId == id && o.Status == RestoOrderStatus.Open)
            .Select(o => (Guid?)o.Id).FirstOrDefaultAsync(ct);
        return new RestoTableImpactDto(id, orderId is not null, orderId);
    }

    private static ConflictException NameTaken() =>
        new(ErrorCodes.RestoTableNameTaken, "A table with that name already exists at this branch.");

    /// <summary>The pre-check gives the friendly message; this catches the race where two requests both pass it.</summary>
    private async Task SaveAsync(CancellationToken ct)
    {
        try
        {
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (SqlUniqueViolation.TryGetConstraintName(ex, out var name)
                                           && name?.Contains(UniqueIndex, StringComparison.OrdinalIgnoreCase) == true)
        {
            throw NameTaken();
        }
    }

    /// <summary>Tenant + branch-scope guard: a Manager asking for another branch's table gets 404, never a hint it exists.</summary>
    private async Task<RestoTable> LoadAsync(Guid tenantId, Guid id, CancellationToken ct)
    {
        var table = await _db.RestoTables.SingleOrDefaultAsync(t => t.TenantId == tenantId && t.Id == id, ct)
            ?? throw new NotFoundException(ErrorCodes.RestoTableNotFound, "Table not found.");
        var assigned = await _branchAccess.AssignedBranchIdAsync(ct);
        if (assigned is { } scoped && scoped != table.BranchId)
            throw new NotFoundException(ErrorCodes.RestoTableNotFound, "Table not found.");
        return table;
    }

    private Task<RestoTableDto> GetDtoAsync(Guid tenantId, Guid id, CancellationToken ct) =>
        ToDtos(_db.RestoTables.AsNoTracking().Where(t => t.TenantId == tenantId && t.Id == id)).SingleAsync(ct);

    private IQueryable<RestoTableDto> ToDtos(IQueryable<RestoTable> q) =>
        q.Select(t => new RestoTableDto(
            t.Id, t.BranchId,
            _db.Branches.Where(b => b.Id == t.BranchId).Select(b => b.Name).FirstOrDefault() ?? string.Empty,
            t.Name, t.IsActive, t.CreatedAtUtc, t.UpdatedAtUtc));
}
```
(`SqlUniqueViolation.TryGetConstraintName` does not exist yet: add it as a small `internal static` helper in `Negosio.Application/Common` that walks `ex.InnerException` for a `Microsoft.Data.SqlClient.SqlException` with `Number` 2601/2627 and returns the index/constraint name parsed from its message. Check whether Application already references SqlClient; if not, put the helper in Infrastructure behind an interface or match on the message text via `ex.InnerException?.Message`. Unit-test it with a fabricated message.)
- [ ] **Step 5: Controller** (`RestoTablesController.cs`) — the `board` action is added in Task 10:

```csharp
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Negosio.Api.Authorization;
using Negosio.Application.Resto;

namespace Negosio.Api.Controllers;

[ApiController]
[Route("api/resto/tables")]
public sealed class RestoTablesController : ControllerBase
{
    private readonly IRestoTableService _tables;
    public RestoTablesController(IRestoTableService tables) => _tables = tables;

    [HttpGet]
    [Authorize(Policy = AuthorizationPolicies.PosOperate)]
    [ProducesResponseType(typeof(IReadOnlyList<RestoTableDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IReadOnlyList<RestoTableDto>>> List([FromQuery] RestoTableListQuery query, CancellationToken ct)
        => Ok(await _tables.ListAsync(query, ct));

    [HttpPost]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    [ProducesResponseType(typeof(RestoTableDto), StatusCodes.Status201Created)]
    public async Task<ActionResult<RestoTableDto>> Create([FromBody] CreateRestoTableRequest request, CancellationToken ct)
    {
        var created = await _tables.CreateAsync(request, ct);
        return Created($"/api/resto/tables/{created.Id}", created);
    }

    [HttpPut("{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableDto>> Rename(Guid id, [FromBody] RenameRestoTableRequest request, CancellationToken ct)
        => Ok(await _tables.RenameAsync(id, request, ct));

    [HttpPost("{id:guid}/deactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableDto>> Deactivate(Guid id, CancellationToken ct) => Ok(await _tables.DeactivateAsync(id, ct));

    [HttpPost("{id:guid}/reactivate")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableDto>> Reactivate(Guid id, CancellationToken ct) => Ok(await _tables.ReactivateAsync(id, ct));

    [HttpGet("{id:guid}/impact")]
    [Authorize(Policy = AuthorizationPolicies.RestoSetupManage)]
    public async Task<ActionResult<RestoTableImpactDto>> Impact(Guid id, CancellationToken ct) => Ok(await _tables.ImpactAsync(id, ct));
}
```
- [ ] **Step 6: DI** — `services.AddScoped<IRestoTableService, RestoTableService>();` next to the other Resto registrations (validators register via the existing assembly scan).
- [ ] **Step 7:** table tests green; `dotnet test --filter FullyQualifiedName~Negosio.IntegrationTests.Resto` still green.
- [ ] **Acceptance:** CRUD + idempotent (de)activation; duplicates rejected case-insensitively by pre-check **and** by the database under a race; disabled table keeps its open order operable and rejects new visits; role/branch/tenant matrix; impact correct.
- [ ] **Step 8: Commit (only if instructed):** `feat(resto): table setup API (B1)`.

---

### Task 4: B2 — Stations (+ the M5 eligibility extraction)

**Files:** create `RestoStationService.cs`, `RestoStationsController.cs`, `RestoStationSetupTests.cs`; modify `RestoKdsQueries.cs`; extend validators + DI.

- [ ] **Step 1: Validators** — `CreateRestoStationRequestValidator`, `RenameRestoStationRequestValidator` (`Name` not empty, ≤ 100).
- [ ] **Step 2: Extract the M5 KDS eligibility (no behaviour change)** in `RestoKdsQueries.cs`. Turn the feed's inline query into a reusable base that carries the scalar columns the feed already projects:

```csharp
    /// <summary>One eligible kitchen item: released, not voided, not yet Served, on an Open order or a Settled order whose
    /// Sale is still Completed. THE single definition of "a ticket the kitchen may still act on" — the polling feed and the
    /// station impact read both start from it, so they cannot drift.</summary>
    internal sealed record EligibleRow(
        Guid Id, Guid OrderId, Guid RoundId, int RoundNumber, Guid BranchId, Guid StationId, string StationName,
        string ProductName, string? VariantName, decimal Quantity, string? KitchenNote, RestoKitchenStatus KitchenStatus,
        DateTime ReleasedAtUtc, DateTime CreatedAtUtc, Guid? TableId, string? DisplayLabel);

    internal static IQueryable<EligibleRow> EligibleItems(ITenantDbContext db, Guid tenantId) =>
        from i in db.RestoOrderItems.AsNoTracking()
        join r in db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
        join o in db.RestoOrders.AsNoTracking() on r.RestoOrderId equals o.Id
        where i.TenantId == tenantId
            && i.VoidedAtUtc == null
            && r.Status == RestoOrderRoundStatus.Released
            && (i.KitchenStatus == RestoKitchenStatus.Pending
                || i.KitchenStatus == RestoKitchenStatus.Acknowledged
                || i.KitchenStatus == RestoKitchenStatus.Ready)
            // (keep the existing M5 comment about Settled + voided Sale here, verbatim)
            && (o.Status == RestoOrderStatus.Open
                || (o.Status == RestoOrderStatus.Settled
                    && (o.SaleId == null || db.Sales.Any(s => s.Id == o.SaleId && s.Status == SaleStatus.Completed))))
        select new EligibleRow(
            i.Id, o.Id, r.Id, r.RoundNumber, o.BranchId, i.StationId, i.StationNameSnapshot, i.ProductNameSnapshot,
            i.VariantNameSnapshot, i.Quantity, i.KitchenNote, i.KitchenStatus!.Value, r.ReleasedAtUtc!.Value,
            i.CreatedAtUtc, o.TableId, o.DisplayLabel);
```
and change `ActiveTicketsPageAsync` to `var query = EligibleItems(db, tenantId);` followed by the **unchanged** scope/station/cursor filters, ordering and paging (adjust the property names to what the existing code projects; the actual current query is the source of truth — copy its predicate exactly). Run the **23 `RestoKdsTests`** immediately: they must stay green (they are the regression net for this refactor).
- [ ] **Step 3: Failing tests** (`RestoStationSetupTests.cs`) — the same CRUD / duplicate / race / role / branch / tenant tests as Task 3 (routes `/api/resto/stations`, DTO `RestoStationDto`, errors `RestoStationNameTaken`, `RestoStationNotFound`, race test against `UX_RestoStations_TenantId_BranchId_Name`), **plus**:

```csharp
    [Fact]
    public async Task KitchenStaff_can_list_stations_of_their_branch_but_not_write()
    {
        var s = await SetupBillOutAsync(10m);
        var kitchen = await TokenAsync("kit@example.com", UserRole.KitchenStaff, s.BranchId);
        var list = await ReadAsync<List<RestoStationDto>>(await SendAsync(HttpMethod.Get, "/api/resto/stations", kitchen));
        list.Should().ContainSingle(x => x.Id == s.StationId);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/stations", kitchen, new CreateRestoStationRequest(s.BranchId, "Bar")), HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task A_disabled_station_rejects_new_items_but_its_existing_ticket_stays_on_the_kds_and_can_be_served()
    {
        var s = await SetupBillOutAsync(20m);
        var order = await OpenOrderAsync(s);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 1m);
        order = await ReleaseRoundAsync(order, roundId);
        var itemId = order.Rounds.Single().Items.Single().Id;

        await ReadAsync<RestoStationDto>(await SendAsync(HttpMethod.Post, $"/api/resto/stations/{s.StationId}/deactivate", s.OwnerToken));

        var feed = await ReadAsync<RestoKeysetPageDto<RestoKdsTicketDto>>(await SendAsync(HttpMethod.Get, "/api/resto/kds/tickets", s.OwnerToken));
        feed.Items.Should().Contain(t => t.ItemId == itemId);
        (await SendAsync(HttpMethod.Post, $"/api/resto/kds/items/{itemId}/acknowledge", s.OwnerToken)).IsSuccessStatusCode.Should().BeTrue();

        order = await AddRoundAsync(await GetOrderAsync(order.Id));
        Authorize(s.OwnerToken);
        var add = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", new AddRestoItemRequest(
            order.RowVersion, order.Rounds.Single(r => r.Status == RestoOrderRoundStatus.Draft).Id, s.VariantId, 1m, s.StationId,
            Array.Empty<Guid>(), null, null, null));
        await ShouldFailAsync(add, HttpStatusCode.BadRequest, ErrorCodes.RestoStationInactive);
    }

    [Fact]
    public async Task Station_impact_live_tickets_equal_the_kds_feed_including_voided_sale_and_served_exclusions()
    {
        var w = await BuildWorldAsync();      // open order, settled order, a Resto sale that was VOIDED, an unpaid closure, a voided item
        var feed = await ReadAsync<RestoKeysetPageDto<RestoKdsTicketDto>>(await SendAsync(HttpMethod.Get, "/api/resto/kds/tickets?limit=200", w.Setup.OwnerToken));
        var impact = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{w.Setup.StationId}/impact", w.Setup.OwnerToken));

        impact.LiveTicketCount.Should().Be(feed.Items.Count);           // same eligibility rule, by construction and by test
        feed.Items.Should().NotContain(t => t.OrderId == w.VoidedOrderId);   // the voided Sale's tickets are excluded from both
        impact.LiveTicketCount.Should().BeGreaterThan(0);
    }

    [Fact]
    public async Task Station_impact_counts_draft_items_and_serving_a_ticket_removes_it_from_the_live_count()
    {
        var s = await SetupBillOutAsync(20m);
        var order = await OpenOrderAsync(s);
        order = await AddRoundAsync(order);
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 1m);                 // draft
        var d = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{s.StationId}/impact", s.OwnerToken));
        (d.DraftItemCount, d.LiveTicketCount).Should().Be((1, 0));

        order = await ReleaseRoundAsync(order, roundId);                   // now a live ticket
        var live = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{s.StationId}/impact", s.OwnerToken));
        (live.DraftItemCount, live.LiveTicketCount).Should().Be((0, 1));

        var itemId = order.Rounds.Single().Items.Single().Id;
        foreach (var step in new[] { "acknowledge", "ready", "served" })
            (await SendAsync(HttpMethod.Post, $"/api/resto/kds/items/{itemId}/{step}", s.OwnerToken)).EnsureSuccessStatusCode();
        var served = await ReadAsync<RestoStationImpactDto>(await SendAsync(HttpMethod.Get, $"/api/resto/stations/{s.StationId}/impact", s.OwnerToken));
        served.LiveTicketCount.Should().Be(0);
    }
```
(`AssignedProductCount` is asserted in Task 7 once assignments exist.)
- [ ] **Step 4: Service** (`RestoStationService.cs`) — identical structure to `RestoTableService` (entity/DTO/error codes/policy sets swapped; unique index `UX_RestoStations_TenantId_BranchId_Name`; **`ListAsync` role set = `RestoSetupAccess.Kds`**), plus the impact read built on the shared eligibility:

```csharp
    public async Task<RestoStationImpactDto> ImpactAsync(Guid id, CancellationToken ct = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Management, "manage stations");
        await LoadAsync(tenantId, id, ct);

        var draft = await (
            from i in _db.RestoOrderItems.AsNoTracking()
            join r in _db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
            join o in _db.RestoOrders.AsNoTracking() on r.RestoOrderId equals o.Id
            where i.TenantId == tenantId && i.StationId == id && i.VoidedAtUtc == null
                && r.Status == RestoOrderRoundStatus.Draft && o.Status == RestoOrderStatus.Open
            select i.Id).CountAsync(ct);

        // The kitchen's own definition of a live ticket (M5), shared — never re-implemented here.
        var live = await RestoKdsQueries.EligibleItems(_db, tenantId).CountAsync(e => e.StationId == id, ct);

        var assigned = await _db.RestoProductStations.CountAsync(m => m.TenantId == tenantId && m.StationId == id, ct);
        return new RestoStationImpactDto(id, draft, live, assigned);
    }
```
- [ ] **Step 5: Controller** (`RestoStationsController.cs`) — as tables; `GET` uses `[Authorize(Policy = AuthorizationPolicies.KdsOperate)]`; DI `services.AddScoped<IRestoStationService, RestoStationService>();`.
- [ ] **Step 6:** station tests green; **`RestoKdsTests` (all 23) green** after the refactor.
- [ ] **Acceptance:** as Task 3, plus KitchenStaff read-only access; a disabled station blocks only new items; impact live count equals the KDS feed (parity test); M5 behaviour unchanged.
- [ ] **Step 7: Commit (only if instructed):** two commits — `refactor(resto): extract the KDS ticket eligibility into one shared query (no behaviour change)` then `feat(resto): station setup API (B2)`.

---

### Task 5: B3 — Modifier groups and options (Owner/Admin writes)

**Files:** modify `ModifierOption.cs`; create `RestoModifierService.cs`, `RestoModifiersController.cs`, `RestoModifierSetupTests.cs`; extend validators + DI.

- [ ] **Step 1: Domain** — add to `ModifierOption`:

```csharp
    public void SetPriceDelta(decimal priceDelta)
    {
        if (priceDelta < 0m)
        {
            throw new ArgumentOutOfRangeException(nameof(priceDelta), "A modifier's price delta cannot be negative.");
        }

        PriceDelta = priceDelta;
        Touch();
    }
```
(A unit test in `tests/Negosio.UnitTests`: `-0.01` throws; `0` and `15.5` accepted; `UpdatedAtUtc` moves.)
- [ ] **Step 2: Validators** — `CreateModifierGroupRequestValidator` (Name 1–100; `SelectionType` `IsInEnum`; each initial option: Name 1–100, `PriceDelta` ≥ 0 and within the column precision — confirm in `ModifierGroupConfiguration`), `RenameModifierGroupRequestValidator`, `CreateModifierOptionRequestValidator`, `UpdateModifierOptionRequestValidator`.
- [ ] **Step 3: Failing tests** (`RestoModifierSetupTests.cs`). **Every test here is independent of the attachment endpoint** (the end-to-end "price change / disable never alters a settled sale" test lives in Task 6, where attachments exist):

```csharp
    [Fact]
    public async Task Owner_builds_a_group_with_options_and_lists_it()
    {
        var s = await SetupBillOutAsync(10m);
        var group = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Size", ModifierSelectionType.Single,
                new[] { new CreateModifierOptionRequest("Regular", 0m), new CreateModifierOptionRequest("Large", 20m) })));
        group.Options.Select(o => (o.Name, o.PriceDelta)).Should().BeEquivalentTo(new[] { ("Regular", 0m), ("Large", 20m) });
        var list = await ReadAsync<List<ModifierGroupDto>>(await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups", s.OwnerToken));
        list.Should().ContainSingle(g => g.Id == group.Id).Which.AttachedProductCount.Should().Be(0);
    }

    [Fact]
    public async Task Rename_reprice_and_toggle_work_and_selection_type_is_never_changed()
    {
        var s = await SetupBillOutAsync(10m);
        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Add-ons", ModifierSelectionType.Multiple, new[] { new CreateModifierOptionRequest("Cheese", 15m) })));
        var option = g.Options.Single();

        var renamed = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}", s.OwnerToken, new RenameModifierGroupRequest("Extras")));
        renamed.Name.Should().Be("Extras");
        renamed.SelectionType.Should().Be(ModifierSelectionType.Multiple);          // D-24: immutable

        var updated = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}/options/{option.Id}", s.OwnerToken, new UpdateModifierOptionRequest("Extra cheese", 18m)));
        updated.Options.Single().Should().Match<ModifierOptionDto>(o => o.Name == "Extra cheese" && o.PriceDelta == 18m);

        (await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options/{option.Id}/deactivate", s.OwnerToken))).Options.Single().IsActive.Should().BeFalse();
        (await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/deactivate", s.OwnerToken))).IsActive.Should().BeFalse();
        (await ReadAsync<List<ModifierGroupDto>>(await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups?isActive=true", s.OwnerToken))).Should().BeEmpty();
        (await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/reactivate", s.OwnerToken))).IsActive.Should().BeTrue();
    }

    [Theory]
    [InlineData(UserRole.Manager)]
    [InlineData(UserRole.Cashier)]
    [InlineData(UserRole.KitchenStaff)]
    public async Task Only_Owner_and_Admin_may_write_tenant_wide_definitions_but_pos_roles_can_read_them(UserRole role)
    {
        var s = await SetupBillOutAsync(10m);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", token, new CreateModifierGroupRequest("Add-ons", ModifierSelectionType.Multiple, null)))
            .StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await SendAsync(HttpMethod.Get, "/api/resto/modifier-groups", token))
            .StatusCode.Should().Be(role == UserRole.KitchenStaff ? HttpStatusCode.Forbidden : HttpStatusCode.OK);
    }

    [Fact]
    public async Task Admin_may_write_definitions()
    {
        var s = await SetupBillOutAsync(10m);
        var admin = await TokenAsync("admin@example.com", UserRole.Admin, null);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", admin, new CreateModifierGroupRequest("Sauce", ModifierSelectionType.Single, null)))
            .StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task Names_are_unique_case_insensitively_per_tenant_for_groups_and_per_group_for_options_including_under_a_race()
    {
        var s = await SetupBillOutAsync(10m);
        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("Size", ModifierSelectionType.Single, null)));
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("size", ModifierSelectionType.Multiple, null)), HttpStatusCode.Conflict, ErrorCodes.RestoModifierGroupNameTaken);
        await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options", s.OwnerToken, new CreateModifierOptionRequest("Large", 10m)));
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options", s.OwnerToken, new CreateModifierOptionRequest("LARGE", 5m)), HttpStatusCode.Conflict, ErrorCodes.RestoModifierOptionNameTaken);

        // two simultaneous creates of the same group name: the database allows exactly one
        var results = await Task.WhenAll(
            SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("Race", ModifierSelectionType.Single, null)),
            SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("Race", ModifierSelectionType.Single, null)));
        results.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(HttpStatusCode.Created, HttpStatusCode.Conflict);
    }

    [Fact]
    public async Task Negative_price_and_blank_names_are_validation_errors()
    {
        var s = await SetupBillOutAsync(10m);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Bad", ModifierSelectionType.Single, new[] { new CreateModifierOptionRequest("Neg", -1m) })))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken, new CreateModifierGroupRequest("  ", ModifierSelectionType.Single, null)))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
```
- [ ] **Step 4: Service** (`RestoModifierService.cs`):

```csharp
public interface IRestoModifierService
{
    Task<IReadOnlyList<ModifierGroupDto>> ListAsync(ModifierGroupListQuery query, CancellationToken ct = default);
    Task<ModifierGroupDto> CreateGroupAsync(CreateModifierGroupRequest request, CancellationToken ct = default);
    Task<ModifierGroupDto> RenameGroupAsync(Guid groupId, RenameModifierGroupRequest request, CancellationToken ct = default);
    Task<ModifierGroupDto> SetGroupActiveAsync(Guid groupId, bool active, CancellationToken ct = default);
    Task<ModifierGroupDto> AddOptionAsync(Guid groupId, CreateModifierOptionRequest request, CancellationToken ct = default);
    Task<ModifierGroupDto> UpdateOptionAsync(Guid groupId, Guid optionId, UpdateModifierOptionRequest request, CancellationToken ct = default);
    Task<ModifierGroupDto> SetOptionActiveAsync(Guid groupId, Guid optionId, bool active, CancellationToken ct = default);
}
```
Rules (each method follows the Task 3 shape — role check, validation, tenant-scoped load, friendly pre-check, `SaveAsync` helper mapping the two unique indexes `UX_ModifierGroups_TenantId_Name` → `RestoModifierGroupNameTaken` and `UX_ModifierOptions_TenantId_ModifierGroupId_Name` → `RestoModifierOptionNameTaken`): **reads** `RestoSetupAccess.Pos`; **writes** `RestoSetupAccess.OwnerAdmin` (`"change the shared menu definitions"`). `CreateGroupAsync`: group-name pre-check `AnyAsync(g => g.TenantId == tenantId && g.Name == name)`; `ModifierGroup.Create`; for each initial option check intra-request ci-uniqueness then `group.AddOption(name, delta)` and **also** `_db.ModifierOptions.Add(option)` (the key is set client-side, so make the Added state explicit). `RenameGroupAsync`: uniqueness excluding self. `AddOptionAsync`/`UpdateOptionAsync`: load the group `Include(g => g.Options)`; per-group ci name check excluding self; `option.Rename(name)` then `option.SetPriceDelta(request.PriceDelta)`. Active toggles are idempotent. **Selection type is never changed (D-24).** `ListAsync` projects `AttachedProductCount = _db.ProductModifierGroups.Count(p => p.TenantId == tenantId && p.ModifierGroupId == g.Id)` and orders options by `CreatedAtUtc, Id` (D-25). A group id from another tenant → `NotFoundException(ErrorCodes.RestoModifierGroupNotFound, …)`; an option id not in the group → `RestoModifierOptionNotFound`.
- [ ] **Step 5: Controller** (`RestoModifiersController.cs`, route `api/resto/modifier-groups`): `GET` `[Authorize(Policy = PosOperate)]`; every write `[Authorize(Policy = RestoMenuManage)]`; routes exactly as in the contract table. `services.AddScoped<IRestoModifierService, RestoModifierService>();`.
- [ ] **Step 6:** tests green; the `SetPriceDelta` unit test green.
- [ ] **Acceptance:** Owner/Admin-only writes (Manager/Cashier 403, KitchenStaff 403 even for reads); names unique ci by pre-check and by the database under a race; selection type immutable; nothing here depends on Task 6.
- [ ] **Step 7: Commit (only if instructed):** `feat(resto): modifier group/option management API (B3)`.

---

### Task 6: B4 — Product ↔ modifier-group attachments (and the end-to-end snapshot proof)

**Files:** modify `ProductModifierGroup.cs` (add `Update`); create `RestoProductSetupService.cs` (attachments part), `RestoProductSetupController.cs`, `RestoProductModifierAttachmentTests.cs`; extend validators + DI. (Task 7 adds the station-assignment half to the same service/controller.)

- [ ] **Step 1: Domain** — add to `ProductModifierGroup` (it currently has only `Create`):

```csharp
    public void Update(bool isRequired, int displayOrder)
    {
        IsRequired = isRequired;
        DisplayOrder = displayOrder;
        Touch();
    }
```
- [ ] **Step 2: Validator** — `SetProductModifierGroupsRequestValidator`: `Groups` not null, ≤ 20 entries, no duplicate `ModifierGroupId`, `DisplayOrder ≥ 0`.
- [ ] **Step 3: Failing tests** (`RestoProductModifierAttachmentTests.cs`):

```csharp
    [Fact]
    public async Task Set_replaces_the_attachment_list_and_required_groups_are_enforced_at_add_item()
    {
        var s = await SetupBillOutAsync(20m);
        var productId = await ProductIdAsync(s);
        var size = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Size", ModifierSelectionType.Single, new[] { new CreateModifierOptionRequest("Large", 20m) })));
        var put = await ReadAsync<List<ProductModifierGroupDto>>(await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken,
            new SetProductModifierGroupsRequest(new[] { new ProductModifierGroupInput(size.Id, IsRequired: true, DisplayOrder: 1) })));
        put.Should().ContainSingle(x => x.ModifierGroupId == size.Id && x.IsRequired);

        var order = await AddRoundAsync(await OpenOrderAsync(s));
        Authorize(s.OwnerToken);
        var res = await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items", new AddRestoItemRequest(order.RowVersion, order.Rounds.Single().Id, s.VariantId, 1m, s.StationId, Array.Empty<Guid>(), null, null, null));
        await ShouldFailAsync(res, HttpStatusCode.BadRequest, ErrorCodes.RestoRequiredModifierMissing);

        (await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken, new SetProductModifierGroupsRequest(Array.Empty<ProductModifierGroupInput>()))).IsSuccessStatusCode.Should().BeTrue();
        (await ReadAsync<List<ProductModifierGroupDto>>(await SendAsync(HttpMethod.Get, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken))).Should().BeEmpty();
    }

    [Fact]
    public async Task Unknown_duplicate_and_foreign_tenant_groups_and_products_are_rejected()
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Size", ModifierSelectionType.Single, null)));

        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken,
            new SetProductModifierGroupsRequest(new[] { new ProductModifierGroupInput(Guid.NewGuid(), false, 1) })),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierGroupNotFound);

        (await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken,
            new SetProductModifierGroupsRequest(new[] { new ProductModifierGroupInput(g.Id, false, 1), new ProductModifierGroupInput(g.Id, true, 2) })))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", other.AccessToken,
            new SetProductModifierGroupsRequest(Array.Empty<ProductModifierGroupInput>())), HttpStatusCode.NotFound, ErrorCodes.ProductNotFound);
        var foreign = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", other.AccessToken,
            new CreateModifierGroupRequest("Foreign", ModifierSelectionType.Single, null)));
        await ShouldFailAsync(await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken,
            new SetProductModifierGroupsRequest(new[] { new ProductModifierGroupInput(foreign.Id, false, 1) })),
            HttpStatusCode.NotFound, ErrorCodes.RestoModifierGroupNotFound);
    }

    [Theory]
    [InlineData(UserRole.Manager, HttpStatusCode.OK)]
    [InlineData(UserRole.Cashier, HttpStatusCode.Forbidden)]
    public async Task A_manager_can_read_attachments_but_nobody_below_owner_or_admin_can_write_them(UserRole role, HttpStatusCode readStatus)
    {
        var s = await SetupBillOutAsync(10m);
        var productId = await ProductIdAsync(s);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);

        (await SendAsync(HttpMethod.Get, $"/api/resto/products/{productId}/modifier-groups", token)).StatusCode.Should().Be(readStatus);
        (await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", token,
            new SetProductModifierGroupsRequest(Array.Empty<ProductModifierGroupInput>()))).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Attaching_a_required_group_never_changes_an_existing_draft_item_and_the_round_can_still_be_released()
    {
        var s = await SetupBillOutAsync(20m);
        var productId = await ProductIdAsync(s);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 2m);
        var before = order.Summary;

        var size = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Size", ModifierSelectionType.Single, new[] { new CreateModifierOptionRequest("Large", 20m) })));
        (await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken,
            new SetProductModifierGroupsRequest(new[] { new ProductModifierGroupInput(size.Id, true, 1) }))).EnsureSuccessStatusCode();

        var after = await GetOrderAsync(order.Id);
        after.Summary.Should().Be(before);
        after.Rounds.Single().Items.Single().Modifiers.Should().BeEmpty();
        (await ReleaseRoundAsync(after, roundId)).Rounds.Single().Status.Should().Be(RestoOrderRoundStatus.Released);
    }

    // ---- moved here from Task 5: it needs the attachment endpoint ----

    [Fact]
    public async Task A_disabled_option_blocks_new_items_and_a_price_change_never_alters_a_settled_sale()
    {
        var s = await SetupBillOutAsync(20m);
        var productId = await ProductIdAsync(s);
        var g = await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, "/api/resto/modifier-groups", s.OwnerToken,
            new CreateModifierGroupRequest("Add-ons", ModifierSelectionType.Multiple, new[] { new CreateModifierOptionRequest("Cheese", 15m) })));
        (await SendAsync(HttpMethod.Put, $"/api/resto/products/{productId}/modifier-groups", s.OwnerToken,
            new SetProductModifierGroupsRequest(new[] { new ProductModifierGroupInput(g.Id, false, 1) }))).EnsureSuccessStatusCode();
        var cheese = g.Options.Single();

        var order = await OpenPayoOrderAsync(s);
        order = await AddRoundAsync(order);
        order = await AddItemWithAsync(order, order.Rounds.Single().Id, s, 1m, new[] { cheese.Id });
        var settled = await SettleWithAsync(order, s, new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 500m));
        var before = await GetSaleAsync(settled.SaleId);

        await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Put, $"/api/resto/modifier-groups/{g.Id}/options/{cheese.Id}", s.OwnerToken, new UpdateModifierOptionRequest("Cheese", 99m)));
        await ReadAsync<ModifierGroupDto>(await SendAsync(HttpMethod.Post, $"/api/resto/modifier-groups/{g.Id}/options/{cheese.Id}/deactivate", s.OwnerToken));

        var after = await GetSaleAsync(settled.SaleId);
        after.Sale.GrandTotal.Should().Be(before.Sale.GrandTotal);
        after.Items.Single().Modifiers!.Single().PriceDelta.Should().Be(15m);   // frozen snapshot

        var next = await AddRoundAsync(await OpenPayoOrderAsync(s));
        Authorize(s.OwnerToken);
        var add = await Client.PostAsJsonAsync($"/api/resto/orders/{next.Id}/items", new AddRestoItemRequest(next.RowVersion, next.Rounds.Single().Id, s.VariantId, 1m, s.StationId, new[] { cheese.Id }, null, null, null));
        await ShouldFailAsync(add, HttpStatusCode.BadRequest, ErrorCodes.RestoModifierOptionNotFound);
    }
```
- [ ] **Step 4: Service** — `SetProductModifierGroupsAsync(Guid productId, SetProductModifierGroupsRequest request, ct)` (role `OwnerAdmin`; `GetProductModifierGroupsAsync` role `Management`): verify the product exists in the tenant (`ErrorCodes.ProductNotFound` NotFound); load the requested groups (`TenantId == tenant && ids.Contains(Id)`) → count must equal distinct requested ids else `RestoModifierGroupNotFound`; an **inactive** group may stay attached but **cannot be newly attached** (`RestoModifierGroupNotFound`, message "inactive"); load existing rows; **full replace** by diffing: remove rows not requested, `Update(isRequired, displayOrder)` on kept rows, add new rows via `ProductModifierGroup.Create`. Save once; return the list ordered by `DisplayOrder, GroupName`.
- [ ] **Step 5: Controller** (`RestoProductSetupController.cs`, route base `api/resto`): `GET products/{productId}/modifier-groups` (`RestoSetupManage`), `PUT products/{productId}/modifier-groups` (`RestoMenuManage`). DI `services.AddScoped<IRestoProductSetupService, RestoProductSetupService>();`.
- [ ] **Step 6:** tests green.
- [ ] **Acceptance:** replace semantics; required enforced by the existing add-item path; Owner/Admin-only writes; no effect on existing draft items; **definition edits (price/disable) never alter a settled sale** (end-to-end).
- [ ] **Step 7: Commit (only if instructed):** `feat(resto): product modifier-group attachment API (B4)`.

---

### Task 7: B5 — Station resolver and assignment endpoints (atomic bulk)

**Files:** create `RestoStationResolver.cs`; extend `RestoProductSetupService/Controller`, validators; tests `RestoStationAssignmentTests.cs`. (The entity, mapping and migration already exist from Task 2.)

- [ ] **Step 1: Resolver** (`RestoStationResolver.cs`) — the one rule shared by B5, B6 and D-19:

```csharp
using Microsoft.EntityFrameworkCore;
using Negosio.Application.Abstractions;

namespace Negosio.Application.Resto;

internal static class RestoStationResolver
{
    public static async Task<IReadOnlyDictionary<Guid, RestoStationResolution>> ResolveAsync(
        ITenantDbContext db, Guid tenantId, Guid branchId, IReadOnlyCollection<Guid> productIds, CancellationToken ct)
    {
        var stations = await db.RestoStations.AsNoTracking()
            .Where(s => s.TenantId == tenantId && s.BranchId == branchId)
            .Select(s => new { s.Id, s.Name, s.IsActive }).ToListAsync(ct);
        var byId = stations.ToDictionary(s => s.Id);
        var active = stations.Where(s => s.IsActive).ToList();

        var ids = productIds.Distinct().ToList();
        var explicitRows = await db.RestoProductStations.AsNoTracking()
            .Where(m => m.TenantId == tenantId && m.BranchId == branchId && ids.Contains(m.ProductId))
            .Select(m => new { m.ProductId, m.StationId }).ToListAsync(ct);
        var explicitByProduct = explicitRows.ToDictionary(r => r.ProductId, r => r.StationId);

        var result = new Dictionary<Guid, RestoStationResolution>(ids.Count);
        foreach (var productId in ids)
        {
            if (explicitByProduct.TryGetValue(productId, out var stationId) && byId.TryGetValue(stationId, out var st))
            {
                result[productId] = new(st.Id, st.Name,
                    st.IsActive ? RestoStationState.Assigned : RestoStationState.AssignedDisabled, RestoStationSource.Explicit);
            }
            else if (active.Count == 1)
            {
                result[productId] = new(active[0].Id, active[0].Name, RestoStationState.Assigned, RestoStationSource.SingleStationDefault);
            }
            else
            {
                result[productId] = new(null, null, RestoStationState.Unassigned, RestoStationSource.None);
            }
        }

        return result;
    }
}
```
- [ ] **Step 2: Failing tests** (`RestoStationAssignmentTests.cs`) — full code for these (each uses `SetupBillOutAsync` + extra products via `CreateSimpleProductAsync`):
  1. *Dynamic fallback appears and disappears:* one station → assignment rows are `Assigned/SingleStationDefault`, summary `RelyingOnSingleStationDefaultCount == ActiveProductCount`, `UnassignedCount == 0`; create a second active station → the same product becomes `Unassigned/None`, `UnassignedCount == ActiveProductCount`, `RelyingOnSingleStationDefaultCount == 0`.
  2. *Explicit wins:* `PUT …/products/{id}/station {stationId: bar}` → `Assigned/Explicit`; disable `bar` → `AssignedDisabled/Explicit` (**not** Unassigned) with the station name still shown; reactivate → `Assigned`.
  3. *Clear:* `PUT {stationId: null}` removes the row; clearing again is a no-op `200`.
  4. *Validation:* station of another **branch** → `400 RESTO_STATION_BRANCH_MISMATCH`; station/product of another **tenant** → `404`; inactive station cannot be newly assigned → `400 RESTO_STATION_INACTIVE`; unknown product → `404 PRODUCT_NOT_FOUND`.
  5. *Authorization:* Manager of branch A assigns in branch A (200) and gets `403 BRANCH_FORBIDDEN` for branch B; Cashier/KitchenStaff 403.
  6. *Bulk:* with 6 products and two stations, `POST …/station-assignments/bulk {stationId: kitchen}` persists explicit rows for exactly the active products without a row (`AssignedCount`), leaves existing explicit rows (one product pre-assigned to Bar) untouched, and a second call returns `AssignedCount == 0`; afterwards the summary shows `UnassignedCount == 0`.
  7. *Bulk is atomic and concurrency-safe:* run **two bulk calls simultaneously** (`Task.WhenAll`) for the same station and 6 products; the final row count for the branch **equals the number of products exactly (no duplicates, no partial set)**; each response is either `200` (with a count) or `409 RESTO_STATION_ASSIGNMENT_CONFLICT` whose message says nothing was changed; at least one response is `200`; if one is `409`, a follow-up bulk call returns the remaining count (0 if the winner assigned everything) and the final total still equals the product count; a `200` count never exceeds the rows actually persisted by that call.
  8. *Concurrent explicit set vs bulk:* a `PUT …/station` for a product racing a bulk never leaves two rows for that product (the unique index) — final count per product ≤ 1.
  9. *Paging/filter:* `State=Unassigned` filter and `search`; deterministic order `ProductName, ProductId` (walk all pages, no duplicates/gaps); `pageSize` clamp.
  10. *Station impact:* `AssignedProductCount` equals the number of explicit rows for the station (completes Task 4's note).
- [ ] **Step 3: Validators** — `SetProductStationRequestValidator`, `BulkAssignStationRequestValidator` (`StationId` not empty).
- [ ] **Step 4: Service** — add to `IRestoProductSetupService`/`RestoProductSetupService`:

```csharp
    Task<RestoStationAssignmentSummaryDto> GetAssignmentSummaryAsync(Guid branchId, CancellationToken ct = default);
    Task<PagedResult<RestoProductStationRowDto>> ListAssignmentsAsync(Guid branchId, RestoStationAssignmentQuery query, CancellationToken ct = default);
    Task<RestoProductStationRowDto> SetProductStationAsync(Guid branchId, Guid productId, SetProductStationRequest request, CancellationToken ct = default);
    Task<BulkAssignStationResultDto> BulkAssignAsync(Guid branchId, BulkAssignStationRequest request, CancellationToken ct = default);
```
Rules: role `Management`; `branchId = await _branchAccess.ResolveTargetBranchAsync(branchId, allowInactive: true, cancellationToken: ct)` (Manager other branch → `BranchForbidden`). **Set:** product exists in tenant (else NotFound); `StationId == null` → remove the row if present; else load the station by `TenantId + Id` (NotFound `RestoStationNotFound`), `station.BranchId != branchId` → `BusinessRuleException(RestoStationBranchMismatch)`, `!station.IsActive` → `BusinessRuleException(RestoStationInactive)`; upsert (`Reassign` or `Create`); catch the unique violation (`SqlUniqueViolation.TryGetConstraintName`, name contains `IX_RestoProductStations_TenantId_BranchId_ProductId`) → `ConflictException(RestoStationAssignmentConflict, "Another assignment was saved at the same time. Refresh and try again.")`. **Bulk (atomic, D-28):**

```csharp
        var station = await LoadAssignableStationAsync(tenantId, branchId, request.StationId, ct);   // same checks as Set
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        var total = 0;
        try
        {
            while (true)
            {
                var batch = await _db.Products.AsNoTracking()
                    .Where(p => p.TenantId == tenantId && p.IsActive
                        && !_db.RestoProductStations.Any(m => m.TenantId == tenantId && m.BranchId == branchId && m.ProductId == p.Id))
                    .OrderBy(p => p.Id).Select(p => p.Id).Take(500).ToListAsync(ct);
                if (batch.Count == 0) break;
                foreach (var productId in batch)
                    _db.RestoProductStations.Add(RestoProductStation.Create(tenantId, branchId, productId, station.Id));
                await _db.SaveChangesAsync(ct);            // chunked for memory, but NOT committed until the end
                total += batch.Count;
            }

            await tx.CommitAsync(ct);                      // all-or-nothing
        }
        catch (DbUpdateException ex) when (SqlUniqueViolation.TryGetConstraintName(ex, out var name)
                                           && name?.Contains("IX_RestoProductStations_TenantId_BranchId_ProductId", StringComparison.OrdinalIgnoreCase) == true)
        {
            await tx.RollbackAsync(ct);
            throw new ConflictException(ErrorCodes.RestoStationAssignmentConflict,
                "Another assignment was saved at the same time, so nothing was changed. Try again.");
        }

        return new BulkAssignStationResultDto(total);      // reported only after the commit
```
No partial progress is ever visible or implied: any failure rolls back every chunk. (If the app uses a retrying execution strategy, wrap the transaction in `CreateExecutionStrategy().ExecuteAsync`; check how `RestoSettlementService` opens its transaction and copy that pattern. Detach the tracked entities between chunks if memory matters.) **Summary** (set-based, no product materialization):

```csharp
        var activeStations = await _db.RestoStations.CountAsync(s => s.TenantId == tenantId && s.BranchId == branchId && s.IsActive, ct);
        var activeProducts = await _db.Products.CountAsync(p => p.TenantId == tenantId && p.IsActive, ct);
        var explicitRows = _db.RestoProductStations.Where(m => m.TenantId == tenantId && m.BranchId == branchId
            && _db.Products.Any(p => p.Id == m.ProductId && p.IsActive));
        var explicitCount = await explicitRows.CountAsync(ct);
        var disabledCount = await explicitRows.CountAsync(m => !_db.RestoStations.Any(s => s.Id == m.StationId && s.IsActive), ct);
        var unassigned = activeProducts - explicitCount;
        return new RestoStationAssignmentSummaryDto(activeStations, activeProducts, explicitCount, disabledCount,
            activeStations == 1 ? 0 : unassigned, activeStations == 1 ? unassigned : 0);
```
(With exactly one active station, products without a row are *Assigned via default*, so `UnassignedCount` is 0 and they count under `RelyingOnSingleStationDefaultCount`.) **List:** paged over active tenant products left-joined to the branch's rows and stations; `State/Source` computed with the same rule as the resolver (the single-active-station id fetched once); apply the `State` filter before paging; order `ProductName, ProductId`; after paging, enrich category names with one query.
- [ ] **Step 5: Controller** — extend `RestoProductSetupController`: `GET api/resto/branches/{branchId}/station-assignments` (`search`, `state`, `page`, `pageSize`), `GET …/station-assignments/summary`, `PUT api/resto/branches/{branchId}/products/{productId}/station`, `POST api/resto/branches/{branchId}/station-assignments/bulk` — all `RestoSetupManage`.
- [ ] **Step 6:** `dotnet test --filter "FullyQualifiedName~RestoStationAssignmentTests|FullyQualifiedName~RestoStationSetupTests"` green.
- [ ] **Acceptance:** the three states and two sources behave exactly as spec §4.1; tenant/branch relationship enforced server-side; fallback is dynamic (no rows written until explicit set/bulk); **bulk is atomic and concurrency-safe with an accurate conflict response**.
- [ ] **Step 7: Commit (only if instructed):** `feat(resto): station assignment API with atomic bulk assign (B5)`.

---

### Task 8: D-19 — enforce the resolved station when an item is added

**Files:** modify `RestoOrderService.AddItemAsync`; modify `RestoKdsTests.cs`; create `RestoStationEnforcementTests.cs`.

- [ ] **Step 1: Failing tests** (`RestoStationEnforcementTests.cs`):
  1. *Single-station branch keeps working unchanged:* the existing helpers (`AddItemAsync(order, round, setup, qty)`) succeed.
  2. *Two active stations, no mapping:* adding an item → `400 RESTO_STATION_NOT_ASSIGNED`.
  3. *Explicit mapping, wrong station sent:* → `400 RESTO_STATION_MISMATCH`; right station → success and the item's `StationName` is the mapped station.
  4. *Mapped station later disabled:* add → `400 RESTO_STATION_INACTIVE` (the mismatch check passes because the request equals the mapping; then the existing inactive check fires).
  5. *Earlier items are unaffected* by later mapping changes (they keep their `StationId`/`StationNameSnapshot`).
- [ ] **Step 2: Implement** in `AddItemAsync`, immediately after `product` is loaded and **before** the station lookup:

```csharp
        var resolution = (await RestoStationResolver.ResolveAsync(_db, tenantId, order.BranchId, new[] { product.Id }, cancellationToken))[product.Id];
        if (resolution.State == RestoStationState.Unassigned)
        {
            throw new BusinessRuleException(ErrorCodes.RestoStationNotAssigned,
                "This item has no kitchen station assigned. Ask a manager to assign one in Restaurant setup.");
        }

        if (resolution.StationId != request.StationId)
        {
            throw new BusinessRuleException(ErrorCodes.RestoStationMismatch,
                "That item is prepared at a different station. Refresh the menu and try again.");
        }
```
(The existing station-exists / inactive checks that follow stay as they are.)
- [ ] **Step 3: Update the one existing multi-station test** — `RestoKdsTests` (~lines 270–300) creates a second station "Bar" and adds the *same* product to it. Under D-19 a product has exactly one station, so seed a **second product** assigned to Bar (and, because two active stations now exist, an explicit mapping of the first product to Kitchen): insert the two `RestoProductStation` rows via `InScopeAsync`, add the Bar item with the second product's variant. Say so in the commit message ("test updated: D-19 gives each product one station"). All other Resto tests use one station and need no change.
- [ ] **Step 4:** `dotnet test --filter "FullyQualifiedName~Negosio.IntegrationTests.Resto"` → all green (record the count).
- [ ] **Acceptance:** wrong/unassigned stations can never be written; single-station branches behave exactly as before; one existing test updated deliberately and documented.
- [ ] **Step 5: Commit (only if instructed):** `feat(resto): enforce the resolved product station when adding an item (D-19)`.

---

### Task 9: B6 — Menu

**Files:** create `RestoMenuService.cs`, `RestoMenuController.cs`, `RestoMenuTests.cs`; DI.

- [ ] **Step 1: Failing tests** (`RestoMenuTests.cs`) — full code for: (a) item projection (price, non-default variant name, category id); (b) **stock states** — untracked → `Untracked`; tracked qty 0 → `Out` + `IsOrderable=false` + `OutOfStock`; qty ≤ reorder level → `Low` (still orderable); (c) **station states** feed `StationUnassigned` / `StationDisabled`; single-station default orderable with `SingleStationDefault`; (d) **modifiers**: only active groups/options, groups ordered `DisplayOrder, GroupName`, options by creation; required group with zero active options (or an inactive required group) → `RequiredModifierUnavailable`; (e) search/category filters and deterministic paging (`ProductName, VariantName, VariantId`; walk all pages); (f) **branch isolation**: Cashier asking for another branch gets their own branch's stock/stations; another tenant sees nothing; KitchenStaff 403; (g) an inactive product or variant is absent.
- [ ] **Step 2: Service** (`RestoMenuService.cs`):

```csharp
public interface IRestoMenuService
{
    Task<PagedResult<RestoMenuItemDto>> ListAsync(RestoMenuQuery query, CancellationToken ct = default);
}

public sealed class RestoMenuService : IRestoMenuService
{
    private sealed record Row(Guid ProductId, Guid VariantId, string ProductName, bool IsDefault, string VariantName, string? Sku,
        Guid CategoryId, decimal SellingPrice, bool TrackInventory, decimal OnHand, decimal ReorderLevel);

    // ctor: ITenantDbContext _db, ICurrentUser _user, IBranchAccessResolver _branchAccess

    public async Task<PagedResult<RestoMenuItemDto>> ListAsync(RestoMenuQuery query, CancellationToken ct = default)
    {
        var tenantId = RestoSetupAccess.RequireTenant(_user);
        RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "view the menu");
        var branchId = await _branchAccess.ResolveTargetBranchAsync(query.BranchId, cancellationToken: ct);

        var q = from v in _db.ProductVariants.AsNoTracking().Where(v => v.TenantId == tenantId && v.IsActive)
                join p in _db.Products.AsNoTracking().Where(p => p.TenantId == tenantId && p.IsActive) on v.ProductId equals p.Id
                select new { p, v };
        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var term = query.Search.Trim();
            q = q.Where(x => x.p.Name.Contains(term) || (x.v.Sku != null && x.v.Sku.Contains(term)) || (x.v.Barcode != null && x.v.Barcode.Contains(term)));
        }
        if (query.CategoryId is { } categoryId) q = q.Where(x => x.p.CategoryId == categoryId);

        var rows = q.OrderBy(x => x.p.Name).ThenBy(x => x.v.Name).ThenBy(x => x.v.Id)
            .Select(x => new Row(
                x.p.Id, x.v.Id, x.p.Name, x.v.IsDefault, x.v.Name, x.v.Sku, x.p.CategoryId, x.v.SellingPrice, x.p.TrackInventory,
                _db.BranchInventories.Where(i => i.TenantId == tenantId && i.BranchId == branchId && i.ProductVariantId == x.v.Id)
                    .Select(i => (decimal?)i.QuantityOnHand).FirstOrDefault() ?? 0m,
                _db.BranchInventories.Where(i => i.TenantId == tenantId && i.BranchId == branchId && i.ProductVariantId == x.v.Id)
                    .Select(i => (decimal?)i.ReorderLevel).FirstOrDefault() ?? 0m));

        var page = await PagedResult<Row>.CreateAsync(rows, query.Page, query.PageSize, ct);
        var productIds = page.Items.Select(r => r.ProductId).Distinct().ToList();

        var stations = await RestoStationResolver.ResolveAsync(_db, tenantId, branchId, productIds, ct);

        var attachments = await (from a in _db.ProductModifierGroups.AsNoTracking()
                                 join g in _db.ModifierGroups.AsNoTracking() on a.ModifierGroupId equals g.Id
                                 where a.TenantId == tenantId && productIds.Contains(a.ProductId)
                                 select new { a.ProductId, g.Id, g.Name, g.SelectionType, g.IsActive, a.IsRequired, a.DisplayOrder }).ToListAsync(ct);
        var groupIds = attachments.Where(a => a.IsActive).Select(a => a.Id).Distinct().ToList();
        var options = await _db.ModifierOptions.AsNoTracking()
            .Where(o => o.TenantId == tenantId && o.IsActive && groupIds.Contains(o.ModifierGroupId))
            .OrderBy(o => o.CreatedAtUtc).ThenBy(o => o.Id)
            .Select(o => new { o.ModifierGroupId, Dto = new RestoMenuOptionDto(o.Id, o.Name, o.PriceDelta) }).ToListAsync(ct);
        var optionsByGroup = options.ToLookup(o => o.ModifierGroupId, o => o.Dto);

        var items = page.Items.Select(r =>
        {
            var station = stations[r.ProductId];
            var mine = attachments.Where(a => a.ProductId == r.ProductId).OrderBy(a => a.DisplayOrder).ThenBy(a => a.Name).ToList();
            var groups = mine.Where(a => a.IsActive)
                .Select(a => new RestoMenuModifierGroupDto(a.Id, a.Name, a.SelectionType, a.IsRequired, a.DisplayOrder, optionsByGroup[a.Id].ToList()))
                .ToList();
            // A required group that is inactive, or active with no active option, can never be satisfied — AddItem would always refuse.
            var requiredBroken = mine.Any(a => a.IsRequired && (!a.IsActive || optionsByGroup[a.Id].Count() == 0));

            var stock = !r.TrackInventory ? RestoStockState.Untracked
                : r.OnHand <= 0m ? RestoStockState.Out
                : r.OnHand <= r.ReorderLevel ? RestoStockState.Low : RestoStockState.InStock;

            RestoNotOrderableReason? reason =
                station.State == RestoStationState.Unassigned ? RestoNotOrderableReason.StationUnassigned
                : station.State == RestoStationState.AssignedDisabled ? RestoNotOrderableReason.StationDisabled
                : requiredBroken ? RestoNotOrderableReason.RequiredModifierUnavailable
                : stock == RestoStockState.Out ? RestoNotOrderableReason.OutOfStock
                : null;

            return new RestoMenuItemDto(r.ProductId, r.VariantId, r.ProductName, r.IsDefault ? null : r.VariantName, r.Sku, r.CategoryId,
                r.SellingPrice, r.TrackInventory, r.OnHand, stock, station.StationId, station.StationName, station.State, station.Source,
                reason is null, reason, groups);
        }).ToList();

        return new PagedResult<RestoMenuItemDto>(items, page.Page, page.PageSize, page.TotalCount, page.TotalPages);
    }
}
```
The precedence of `reason` is deliberate and tested (setup problems outrank stock). Stock hints are **not guarantees** (D-3); the XML doc on `RestoMenuItemDto` says so. (Verify the actual `PagedResult` factory/constructor signature and `BranchInventory` property names against the codebase when implementing; behaviour and assertions are fixed.)
- [ ] **Step 3: Controller** (`RestoMenuController.cs`, `GET api/resto/menu`, `[Authorize(Policy = PosOperate)]`) + DI.
- [ ] **Step 4:** tests green; inspect the generated SQL once (enable `LogTo` in a scratch run) to confirm no per-row subquery explosion on a 50-row page.
- [ ] **Acceptance:** one call returns everything the order screen needs; setup problems and stock explained with reasons; modifiers correct; isolation; deterministic paging.
- [ ] **Step 5: Commit (only if instructed):** `feat(resto): orderable menu read (B6)`.

---

### Task 10: B7 — Table board

**Files:** create `RestoOrderTotals.cs` (shared helper, also used by Task 11), `RestoTableBoardService.cs`; extend `RestoTablesController` (`GET board`), DI; tests `RestoTableBoardTests.cs`.

- [ ] **Step 1: Shared helper** (`RestoOrderTotals.cs`) — one calculation for "sent" counts and totals, used by the board and the order list:

```csharp
using Negosio.Application.Pos;
using Negosio.Domain.Enums;

namespace Negosio.Application.Resto;

internal static class RestoOrderTotals
{
    internal sealed record ItemRow(Guid OrderId, RestoOrderRoundStatus RoundStatus, decimal Gross, decimal Discount, decimal Tax, decimal Net);

    internal sealed record Summary(int SentItemCount, int DraftItemCount, int ReleasedRoundCount, decimal SentTotal);

    /// <summary>Counts and totals over the order's NON-VOIDED items: "sent" = items in Released rounds. The total uses
    /// <see cref="SaleTotals"/> with the order's own tax snapshot — the same calculator settlement uses.</summary>
    public static Summary Summarize(IReadOnlyCollection<ItemRow> items, int releasedRoundCount, bool pricesIncludeTax)
    {
        var sent = items.Where(i => i.RoundStatus == RestoOrderRoundStatus.Released).ToList();
        var lines = sent.Select(i => new SaleLineCalculator.Line(i.Gross, i.Discount, i.Tax, i.Net));
        var total = SaleTotals.Compute(lines, pricesIncludeTax, deliveryCharge: 0m).GrandTotal;
        return new Summary(sent.Count, items.Count(i => i.RoundStatus == RestoOrderRoundStatus.Draft), releasedRoundCount, total);
    }
}
```
(Confirm the `SaleTotals.Compute` / `SaleLineCalculator.Line` signatures against the code; the board total must equal the order summary's total for the same items — that equality is asserted in the tests.)
- [ ] **Step 2: Failing tests** (`RestoTableBoardTests.cs`): (a) empty branch → empty list; (b) available table → `Available`, no order; (c) open Bill-Out order with one released and one draft item → `Open`, `SentItemCount`, `DraftItemCount`, `ReleasedRoundCount`, `SentTotal` equal to the order's `Summary` once only released items remain (and to the settle total after sending everything); (d) **a disabled table WITH an open order still appears as `Open`** while a disabled table without one is listed as `Disabled`; (e) settled / unpaid-closed / cancelled orders free the table; (f) PAYO orders never appear; (g) Cashier scoped to own branch; Owner must pass `branchId`; another tenant empty; KitchenStaff 403.
- [ ] **Step 3: Service** — `GetAsync(Guid? branchId)`: role `Pos`; `branchId = ResolveTargetBranchAsync(branchId, allowInactive: true)`; load all tables of the branch (≤ 500); load `Open` orders with `TableId != null`; load their rounds and non-voided items in two queries; per order `RestoOrderTotals.Summarize(...)`; one `Users` query for `OpenedByName`; rows: `Disabled` if `!IsActive` and no open order, `Open` if an open order exists (even on a disabled table), else `Available`; ordered `Name, TableId`.
- [ ] **Step 4: Controller action** `[HttpGet("board")] [Authorize(Policy = PosOperate)]` on `RestoTablesController`.
- [ ] **Step 5:** tests green.
- [ ] **Acceptance:** occupancy derived from Open orders only; totals use the server's calculator; disabled-but-occupied tables remain reachable; isolation proven.
- [ ] **Step 6: Commit (only if instructed):** `feat(resto): table board read (B7)`.

---

### Task 11: B8 — Order list (scoped cursors)

**Files:** create `RestoOrderListService.cs`; modify `RestoOrdersController` (`GET /`), DI; tests `RestoOrderListTests.cs`.

- [ ] **Step 1: Failing tests** (`RestoOrderListTests.cs`):
  1. default `status=Open`, newest first; `mine=true` returns only the caller's orders; `status=Settled|UnpaidClosed|Cancelled` filter.
  2. **Keyset paging with ties:** create 5 orders with identical `OpenedAtUtc` (backdate via SQL) → pages of 2 via `afterId` return all 5 exactly once in the database's own `(OpenedAtUtc desc, Id)` order; `NextAfterId == null` on the last page; `limit` defaults to 50 and is capped at 200.
  3. **An anchor whose status changed mid-paging is still valid:** page 1 (`limit=2`, newest first) → cancel the last order of page 1 (`POST …/cancel`, Owner direct) → request page 2 with that order as `afterId` → `200`, the remaining orders appear once each, none repeats page 1, the cancelled one is absent (status filter).
  4. **Out-of-scope cursors are rejected, never silently ignored:** a Cashier of branch A passing the id of an order in branch B (insert one with `InScopeAsync` using `RestoOrder.OpenPayAsYouOrder(tenant, bgcBranchId, s.SessionId, ownerId, "BGC counter", false, 0m)`) → `400 RESTO_INVALID_CURSOR`, and the same Cashier's normal first page is unchanged; `mine=true` with the id of another user's order → `400`; another tenant's order id → `400`; a random guid → `400`.
  5. PAYO counter orders are listed with `TableId == null`; row counts/totals equal the board's for the same orders.
  6. Cashier forced to own branch; another tenant empty; **refresh story:** the list returns the id of an order created earlier and `GET /api/resto/orders/{id}` opens it; KitchenStaff 403.
- [ ] **Step 2: Service** — `ListAsync(Guid? branchId, RestoOrderStatus? status, bool mine, Guid? afterId, int? limit, ct)`: role `Pos`; `scope = ResolveListFilterAsync(branchId)`; base query = tenant + scope; `take = clamp(limit ?? 50, 1, 200)`. **The cursor anchor uses the same scope and ownership filters but NOT the status filter:**

```csharp
        var scoped = _db.RestoOrders.AsNoTracking().Where(o => o.TenantId == tenantId);
        if (scope is { } b) scoped = scoped.Where(o => o.BranchId == b);
        if (mine) scoped = scoped.Where(o => o.OpenedByUserId == _user.UserId);

        var q = scoped.Where(o => o.Status == (status ?? RestoOrderStatus.Open));

        if (afterId is { } cursor)
        {
            // Same tenant, branch and ownership scope as the page itself — a foreign cursor can never influence these results —
            // but not the status filter, so an order that changed status while the user was paging is still a valid anchor.
            var anchor = await scoped.Where(o => o.Id == cursor).Select(o => new { o.OpenedAtUtc, o.Id }).FirstOrDefaultAsync(ct)
                ?? throw new BusinessRuleException(ErrorCodes.RestoInvalidCursor, "That page position is no longer valid. Reload the list.");
            q = q.Where(o => o.OpenedAtUtc < anchor.OpenedAtUtc || (o.OpenedAtUtc == anchor.OpenedAtUtc && o.Id.CompareTo(anchor.Id) > 0));
        }

        var rows = await q.OrderByDescending(o => o.OpenedAtUtc).ThenBy(o => o.Id).Take(take + 1).Select(...).ToListAsync(ct);
```
(Use the same Guid comparison the KDS keyset queries use — copy their exact expression so SQL Server's GUID ordering matches `OrderBy(o => o.Id)`.) After the page is chosen, load the page's items (two queries) and compute `SentItemCount/DraftItemCount/SentTotal` via `RestoOrderTotals.Summarize` (shared with Task 10). Return `RestoKeysetPageDto<RestoOrderListRowDto>(items, hasMore ? lastId : null)`.
- [ ] **Step 3: Controller** — in `RestoOrdersController` (inject `IRestoOrderListService`; DI):

```csharp
    /// <summary>Orders for the caller's branch, newest first. Defaults to Open; <c>mine</c> limits to the caller's own.
    /// Keyset-paged: pass <c>nextAfterId</c> back as <c>afterId</c>; a cursor outside the caller's scope is a 400.
    /// <c>limit</c> defaults to 50, capped at 200.</summary>
    [HttpGet]
    [ProducesResponseType(typeof(RestoKeysetPageDto<RestoOrderListRowDto>), StatusCodes.Status200OK)]
    public async Task<ActionResult<RestoKeysetPageDto<RestoOrderListRowDto>>> List(
        [FromQuery] Guid? branchId, [FromQuery] RestoOrderStatus? status, [FromQuery] bool mine,
        [FromQuery] Guid? afterId, [FromQuery] int? limit, CancellationToken ct)
        => Ok(await _orderList.ListAsync(branchId, status, mine, afterId, limit, ct));
```
- [ ] **Step 4:** tests green; the order-lifecycle tests still green.
- [ ] **Acceptance:** an order can always be found again after a refresh; stable keyset paging with ties; **cursors are scoped by tenant, branch and ownership and an out-of-scope cursor is a 400**; an anchor whose status changed is valid.
- [ ] **Step 5: Commit (only if instructed):** `feat(resto): order list with scoped cursors (B8)`.

---

### Task 12: B9 — Settlement retry hardening (the exact comparison rule)

**Files:** create `RestoSettlementPayloadComparer.cs`; modify `RestoSettlementService.cs`; tests `RestoSettlementRetryTests.cs`. (`RestoOrderLocking` is **not** changed.)

**Rule, stated precisely:** a retry is a replay only if the retried payments, **resolved by `PaymentResolver` against the settled sale's frozen grand total**, equal the recorded payments as a multiset of `(method, applied amount, trimmed reference, tendered, change)`. **`PaymentResolver` allocates sequentially** (each payment is clamped to what is still outstanding — verified in `PaymentResolver.cs`), so *input order matters*: a reordered request replays only when it **resolves identically** (e.g. amounts that exactly cover the bill); a reorder that changes the allocation is a mismatch. This is the correct behaviour — the comparison is on what would be recorded, not on the raw payload.

- [ ] **Step 1: Failing tests** (`RestoSettlementRetryTests.cs`) — complete code:

```csharp
public class RestoSettlementRetryTests : RestoSetupTestBase
{
    public RestoSettlementRetryTests(NegosioApiFactory f) : base(f) { }

    private async Task<(Setup s, RestoOrderDto order)> ReadyOrderAsync(decimal qty = 1m)
    {
        var s = await SetupPayoAsync(20m);
        var o = await AddRoundAsync(await OpenPayoOrderAsync(s));
        o = await AddItemAsync(o, o.Rounds.Single().Id, s, qty);
        return (s, o);
    }

    private Task<HttpResponseMessage> PostSettle(RestoOrderDto order, Setup s, Guid key, params Negosio.Application.Pos.CheckoutPaymentInput[] payments) =>
        Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/settle",
            new Negosio.Application.Resto.SettleRestoOrderRequest(order.RowVersion, key, s.SessionId, payments));

    [Fact]
    public async Task Identical_replay_with_a_stale_row_version_returns_the_original_sale()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        var pay = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 1000m);
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, pay));
        var again = await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, pay)); // o.RowVersion is now stale
        again.SaleId.Should().Be(first.SaleId);
        again.WasExisting.Should().BeTrue();
    }

    [Fact]
    public async Task Split_payments_that_exactly_cover_the_bill_replay_in_any_order()
    {
        var (s, o) = await ReadyOrderAsync();
        var total = o.Summary.GrandTotal;                         // the bill the split must cover exactly
        var cashPart = Math.Round(total / 2m, 2);
        var cardPart = total - cashPart;
        var key = Guid.NewGuid();
        var cash = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: cashPart);
        var card = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Card, Amount: cardPart, ReferenceNumber: "C-1");
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, cash, card));
        // exact amounts: the allocation does not depend on order, so the reordered retry resolves identically
        (await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, card, cash))).SaleId.Should().Be(first.SaleId);
    }

    [Fact]
    public async Task A_reorder_that_changes_the_sequential_allocation_is_a_mismatch()
    {
        var (s, o) = await ReadyOrderAsync();
        var total = o.Summary.GrandTotal;
        var key = Guid.NewGuid();
        // original: cash 10 first (applied 10), then a card clamped to the remaining bill
        var cash = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 10m);
        var card = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Card, Amount: total, ReferenceNumber: "C-1");
        await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, cash, card));
        // reordered: the card is clamped to the WHOLE bill first, so the cash is applied as 0 — a different allocation
        await ShouldFailAsync(await PostSettle(o, s, key, card, cash), HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);
    }
    // If the existing request validator rejects the reordered request (400) instead of reaching the comparison, replace the pair with
    // another order-dependent pair that passes validation — the point is "reorder that resolves differently ⇒ 409 mismatch".
    // Before writing the final assertion, confirm PaymentResolver's actual clamping semantics (and whether a payment can resolve to 0).

    [Theory]
    [InlineData("method")] [InlineData("reference")] [InlineData("tendered")] [InlineData("split")]
    public async Task Same_key_with_changed_payments_is_rejected_and_nothing_changes(string change)
    {
        var (s, o) = await ReadyOrderAsync();
        var total = o.Summary.GrandTotal;
        var key = Guid.NewGuid();
        var original = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: total + 25m);   // overpaid in cash
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, original));

        var retry = change switch
        {
            "method" => new[] { new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Card, Amount: total) },
            "reference" => new[] { new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: total + 25m, ReferenceNumber: "X") },
            "tendered" => new[] { new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: total + 100m) },
            _ => new[] { new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 10m), new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Card, Amount: total) },
        };
        await ShouldFailAsync(await PostSettle(o, s, key, retry), HttpStatusCode.Conflict, ErrorCodes.RestoSettlementPayloadMismatch);

        var sale = await GetSaleAsync(first.SaleId);
        sale.Payments.Should().ContainSingle().Which.Method.Should().Be(PaymentMethod.Cash);
        (await InScopeAsync(db => db.Sales.CountAsync())).Should().Be(1);
    }

    [Fact]
    public async Task A_different_key_on_a_settled_order_is_still_already_settled()
    {
        var (s, o) = await ReadyOrderAsync();
        var pay = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 1000m);
        await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, Guid.NewGuid(), pay));
        await ShouldFailAsync(await PostSettle(o, s, Guid.NewGuid(), pay), HttpStatusCode.Conflict, ErrorCodes.RestoOrderAlreadySettled);
    }

    [Fact]
    public async Task Concurrent_identical_duplicates_create_exactly_one_sale_and_both_callers_get_it()
    {
        for (var round = 0; round < 8; round++)          // repeat: the race window is narrow
        {
            var (s, o) = await ReadyOrderAsync();
            var key = Guid.NewGuid();
            var pay = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 1000m);
            var results = await Task.WhenAll(PostSettle(o, s, key, pay), PostSettle(o, s, key, pay));

            results.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.OK, string.Join(" | ", await Task.WhenAll(results.Select(r => r.Content.ReadAsStringAsync()))));
            var bodies = await Task.WhenAll(results.Select(r => r.Content.ReadFromJsonAsync<RestoSettlementResultDto>(TestJson.Options)));
            bodies.Select(b => b!.SaleId).Distinct().Should().HaveCount(1);
            bodies.Count(b => !b!.WasExisting).Should().Be(1);
            (await InScopeAsync(db => db.Sales.CountAsync(x => x.ClientRequestId == key))).Should().Be(1);
        }
    }

    [Fact]
    public async Task Concurrent_same_key_requests_with_different_valid_payloads_create_one_sale_and_the_loser_gets_the_mismatch()
    {
        for (var round = 0; round < 8; round++)
        {
            var (s, o) = await ReadyOrderAsync();
            var total = o.Summary.GrandTotal;
            var key = Guid.NewGuid();
            var payCash = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: total);
            var payCard = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Card, Amount: total, ReferenceNumber: "C-" + round);

            var results = await Task.WhenAll(PostSettle(o, s, key, payCash), PostSettle(o, s, key, payCard));   // both valid, different

            results.Select(r => r.StatusCode).OrderBy(c => c).Should().Equal(HttpStatusCode.OK, HttpStatusCode.Conflict);   // one winner, one loser
            (await results.Single(r => r.StatusCode == HttpStatusCode.Conflict).Content.ReadAsStringAsync())
                .Should().Contain(ErrorCodes.RestoSettlementPayloadMismatch);
            (await InScopeAsync(db => db.Sales.CountAsync(x => x.ClientRequestId == key))).Should().Be(1);

            // the recorded payment is the winner's, never a mix
            var winnerIsCash = results[0].StatusCode == HttpStatusCode.OK;
            var saleId = (await results.Single(r => r.StatusCode == HttpStatusCode.OK).Content.ReadFromJsonAsync<RestoSettlementResultDto>(TestJson.Options))!.SaleId;
            (await GetSaleAsync(saleId)).Payments.Should().ContainSingle()
                .Which.Method.Should().Be(winnerIsCash ? PaymentMethod.Cash : PaymentMethod.Card);
        }
    }

    [Fact]
    public async Task Replay_still_works_after_the_original_register_session_closed_and_still_enforces_branch_authorization()
    {
        var (s, o) = await ReadyOrderAsync();
        var key = Guid.NewGuid();
        var pay = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 1000m);
        var first = await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, pay));

        // close the session the sale was taken in — a replay must not depend on it
        (await Client.PostAsJsonAsync($"/api/register-sessions/{s.SessionId}/close", new Negosio.Application.Registers.CloseRegisterSessionRequest(1000m))).EnsureSuccessStatusCode();

        var replay = await ReadAsync<RestoSettlementResultDto>(await PostSettle(o, s, key, pay));
        replay.SaleId.Should().Be(first.SaleId);
        replay.WasExisting.Should().BeTrue();

        // a user from ANOTHER branch must not be able to replay (or probe) this order
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var outsider = await TokenAsync("outsider@example.com", UserRole.Cashier, bgc.Id);
        await ShouldFailAsync(await SendAsync(HttpMethod.Post, $"/api/resto/orders/{o.Id}/settle", outsider,
            new Negosio.Application.Resto.SettleRestoOrderRequest(o.RowVersion, key, s.SessionId, new[] { pay })),
            HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);
    }
}
```
  Expect the concurrent tests, the reorder-mismatch test and the "changed payments" theory to **fail today** (409 concurrency conflict / silent replay) — record that as the red baseline. (Confirm the actual request/DTO names — `SettleRestoOrderRequest`, `RestoSettlementResultDto.WasExisting`, the register close route — against the code when writing.)
- [ ] **Step 2: Comparer** (`RestoSettlementPayloadComparer.cs`):

```csharp
using Negosio.Application.Common;
using Negosio.Application.Pos;
using Negosio.Domain.Entities;

namespace Negosio.Application.Resto;

internal static class RestoSettlementPayloadComparer
{
    /// <summary>True when the retried payments, resolved against the settled sale's frozen grand total, equal what was
    /// recorded. PaymentResolver allocates SEQUENTIALLY, so a reordered retry matches only if it resolves to the same
    /// recorded payments; the comparison itself sorts the resolved values, so identical resolutions match in any order.</summary>
    public static bool Matches(IReadOnlyList<CheckoutPaymentInput> retried, Sale sale)
    {
        List<ResolvedPayment> resolved;
        try
        {
            resolved = PaymentResolver.Resolve(retried, sale.GrandTotal);
        }
        catch (BusinessRuleException)
        {
            return false;   // a payload that cannot even pay the sale cannot equal the recorded one
        }

        var wanted = resolved
            .Select(p => Key((int)p.Method, p.Amount, p.ReferenceNumber, p.ReceivedAmount, p.ChangeAmount))
            .OrderBy(k => k).ToList();
        var recorded = sale.Payments
            .Select(p => Key((int)p.Method, p.Amount, p.ReferenceNumber, p.ReceivedAmount, p.ChangeAmount))
            .OrderBy(k => k).ToList();
        return wanted.SequenceEqual(recorded);
    }

    private static (int Method, decimal Amount, string? Reference, decimal? Received, decimal? Change) Key(
        int method, decimal amount, string? reference, decimal? received, decimal? change) =>
        (method, Money.Round(amount),
            string.IsNullOrWhiteSpace(reference) ? null : reference.Trim(),
            received is null ? null : Money.Round(received.Value),
            change is null ? null : Money.Round(change.Value));
}
```
(Confirm the `Payment` and `ResolvedPayment` property names in the code — `Method`, `Amount`, `ReferenceNumber`, `ReceivedAmount`, `ChangeAmount` are the ones `ReceiptService` reads — and that the value-tuple ordering compiles; if not, order by a formatted string key.)
- [ ] **Step 3: Rework `SettleAsync`** — (1) keep the pre-lock path's `GuardBranchAsync(prior.BranchId)` first, then replace its `Settled` block with `return await ReplayOrRejectAsync(tenantId, prior.SettlementRequestId, prior.SaleId, request, cancellationToken);`; (2) call `RestoOrderLocking.LockAndLoadAsync(..., expectedRowVersion: null, ...)` so the row-version test no longer runs inside the helper (the helper still enforces tenant/branch scope); (3) immediately after loading the locked order:

```csharp
        if (order.Status == RestoOrderStatus.Settled)
        {
            // A duplicate that waited on the lock lands here: replay (or reject a changed payload) BEFORE any row-version test.
            return await ReplayOrRejectAsync(tenantId, order.SettlementRequestId, order.SaleId, request, cancellationToken);
        }

        if (order.Status != RestoOrderStatus.Open)
        {
            throw new BusinessRuleException(ErrorCodes.RestoOrderNotOpen, "This order is no longer open.");
        }

        if (!order.RowVersion.AsSpan().SequenceEqual(request.ExpectedRowVersion))
        {
            throw new ConflictException(ErrorCodes.RestoOrderConcurrencyConflict,
                "This order was changed by someone else. Refresh and try again.");
        }
```
and add the helper:

```csharp
    private async Task<RestoSettlementResultDto> ReplayOrRejectAsync(
        Guid tenantId, Guid? recordedKey, Guid? saleId, SettleRestoOrderRequest request, CancellationToken cancellationToken)
    {
        if (recordedKey != request.SettlementRequestId || saleId is not { } id)
        {
            throw new ConflictException(ErrorCodes.RestoOrderAlreadySettled, "This order has already been settled.");
        }

        var sale = await _db.Sales.AsNoTracking().Include(s => s.Payments)
            .SingleAsync(s => s.TenantId == tenantId && s.Id == id, cancellationToken);
        if (!RestoSettlementPayloadComparer.Matches(request.Payments, sale))
        {
            throw new ConflictException(ErrorCodes.RestoSettlementPayloadMismatch,
                "This order was already settled with different payments. Nothing was changed; refresh to see what was recorded.");
        }

        return ToResult(sale);
    }
```
Because the transaction is `await using`, returning/throwing inside it rolls back harmlessly. Keep the existing unique-violation race handler untouched. Tenant and branch scope are enforced on both paths (pre-lock `GuardBranchAsync`; in-lock `LockAndLoadAsync`), which the outsider test proves. (Check `RestoOrderLocking.LockAndLoadAsync`'s signature — whether `expectedRowVersion` is nullable — and make it nullable only if needed, without changing any other caller's behaviour.)
- [ ] **Step 4:** all `RestoSettlementRetryTests` green; **`RestoSettlementTests` and `RestoPayoReleaseTests` unchanged and green**; run the two concurrency tests 5 more times looking for flakiness.
- [ ] **Acceptance:** replay (including while the first request is still running) returns the original sale; any change to method/amount/reference/tendered — or a reorder that changes the sequential allocation — is a 409 mismatch with nothing changed; different key → already-settled; **exactly one Sale under concurrent identical *and* concurrent conflicting duplicates (the loser gets the mismatch)**; replay works after the session closes; branch authorization holds on replay.
- [ ] **Step 5: Commit (only if instructed):** `fix(resto): settlement retries replay or reject changed payments (B9)`.

---

### Task 13: B10 — Stock check (settlement and unpaid-closure purposes)

**Files:** create `RestoStockCheckService.cs`; modify `RestoOrdersController` (`GET {id}/stock-check`), DI; tests `RestoStockCheckTests.cs`.

**Contract:** `GET api/resto/orders/{id}/stock-check?purpose=Settlement|UnpaidClosure` (default `Settlement`). Only **Open** orders are checkable.
- `Settlement` → exactly what `Settle` would deduct: non-voided items in non-voided rounds of tracked products (drafts included — D-26).
- `UnpaidClosure` → exactly what `UnpaidClose` would write off as waste: non-voided items in **Released** rounds whose kitchen status is consumed (`RestoWastePolicy.IsConsumed`) of tracked products. Applicable only for an Open **Bill-Out** order with ≥ 1 released round.
- Anything else returns `Applicable=false` with a reason and no lines (`OrderNotOpen` for settled/closed/cancelled orders — already-deducted stock is **never** presented as a new shortage; `NotBillOut`; `NoReleasedRound`).

- [ ] **Step 1: Failing tests** (`RestoStockCheckTests.cs`):

```csharp
    [Fact]
    public async Task Settlement_shortage_is_reported_then_recovered_by_a_stock_adjustment_and_settlement_then_succeeds()
    {
        var s = await SetupPayoAsync(openingStock: 5m);
        var o = await AddRoundAsync(await OpenPayoOrderAsync(s));
        o = await AddItemAsync(o, o.Rounds.Single().Id, s, 3m);
        o = await AddItemAsync(o, o.Rounds.Single().Id, s, 3m);          // 6 required, 5 on hand

        var check = await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{o.Id}/stock-check", s.OwnerToken));
        check.Purpose.Should().Be(RestoStockCheckPurpose.Settlement);
        check.Applicable.Should().BeTrue();
        check.HasShortage.Should().BeTrue();
        var line = check.Lines.Single();
        (line.Required, line.OnHand, line.Shortfall).Should().Be((6m, 5m, 1m));

        Authorize(s.OwnerToken);
        var key = Guid.NewGuid();
        var pay = new Negosio.Application.Pos.CheckoutPaymentInput(PaymentMethod.Cash, ReceivedAmount: 5000m);
        await ShouldFailAsync(await Client.PostAsJsonAsync($"/api/resto/orders/{o.Id}/settle", new SettleRestoOrderRequest(o.RowVersion, key, s.SessionId, new[] { pay })),
            HttpStatusCode.Conflict, ErrorCodes.InsufficientInventory);
        (await GetOrderAsync(o.Id)).Status.Should().Be(RestoOrderStatus.Open);

        var productId = await ProductIdAsync(s);
        (await Client.PostAsJsonAsync("/api/inventory/adjustments", new AdjustInventoryRequest(s.BranchId, productId, null, 1m, "Stock count correction", null, null))).EnsureSuccessStatusCode();
        (await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{o.Id}/stock-check", s.OwnerToken))).HasShortage.Should().BeFalse();
        (await Client.PostAsJsonAsync($"/api/resto/orders/{o.Id}/settle", new SettleRestoOrderRequest((await GetOrderAsync(o.Id)).RowVersion, key, s.SessionId, new[] { pay }))).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Unpaid_closure_shortage_uses_the_consumed_set_and_has_its_own_recovery_path()
    {
        var s = await SetupBillOutAsync(openingStock: 5m);
        var ownerId = await GetUserIdFromTokenAsync(s.OwnerToken);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 6m);                 // will be consumed (acknowledged): 6 > 5 on hand
        order = await AddItemAsync(order, roundId, s, 20m);                // stays Pending: NOT consumed, NOT waste
        order = await ReleaseRoundAsync(order, roundId);
        await AcknowledgeItemAsync(order.Rounds.Single().Items.First().Id, ownerId);

        var closure = await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check?purpose=UnpaidClosure", s.OwnerToken));
        closure.Applicable.Should().BeTrue();
        var line = closure.Lines.Single();
        (line.Required, line.OnHand, line.Shortfall).Should().Be((6m, 5m, 1m));      // the pending 20 is not counted

        var settlement = await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check?purpose=Settlement", s.OwnerToken));
        settlement.Lines.Single().Required.Should().Be(26m);                           // a different set: everything billable

        // closure really is blocked by the same shortage…
        Authorize(s.OwnerToken);
        var closureId = Guid.NewGuid();
        var current = await GetOrderAsync(order.Id);
        await ShouldFailAsync(await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/unpaid-close", new UnpaidCloseRestoOrderRequest(current.RowVersion, closureId, "Walked out", null)),
            HttpStatusCode.Conflict, ErrorCodes.InsufficientInventory);
        (await GetOrderAsync(order.Id)).Status.Should().Be(RestoOrderStatus.Open);

        // …and the audited adjustment unblocks it, retried with the SAME closure id
        var productId = await ProductIdAsync(s);
        (await Client.PostAsJsonAsync("/api/inventory/adjustments", new AdjustInventoryRequest(s.BranchId, productId, null, 1m, "Stock count correction", null, null))).EnsureSuccessStatusCode();
        (await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check?purpose=UnpaidClosure", s.OwnerToken))).HasShortage.Should().BeFalse();
        (await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/unpaid-close", new UnpaidCloseRestoOrderRequest((await GetOrderAsync(order.Id)).RowVersion, closureId, "Walked out", null))).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Settled_closed_and_cancelled_orders_are_not_applicable_so_deducted_stock_is_never_a_new_shortage()
    {
        var w = await BuildWorldAsync();       // settled Bill-Out and PAYO orders, an unpaid-closed order, an open order
        foreach (var settledOrderId in new[] { w.BillOutOrderId, w.PayoOrderId, w.ClosedOrderId })
        foreach (var purpose in new[] { "Settlement", "UnpaidClosure" })
        {
            var check = await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{settledOrderId}/stock-check?purpose={purpose}", w.Setup.OwnerToken));
            check.Applicable.Should().BeFalse();
            check.NotApplicableReason.Should().Be(RestoStockCheckNotApplicableReason.OrderNotOpen);
            check.HasShortage.Should().BeFalse();
            check.Lines.Should().BeEmpty();
        }
    }

    [Fact]
    public async Task Unpaid_closure_purpose_is_not_applicable_to_pay_as_you_order_or_to_a_bill_with_nothing_sent()
    {
        var s = await SetupPayoAsync(10m);
        var payo = await AddRoundAsync(await OpenPayoOrderAsync(s));
        var payoCheck = await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{payo.Id}/stock-check?purpose=UnpaidClosure", s.OwnerToken));
        (payoCheck.Applicable, payoCheck.NotApplicableReason).Should().Be((false, RestoStockCheckNotApplicableReason.NotBillOut));

        var s2 = await SetupBillOutAsync(10m);
        var bill = await AddRoundAsync(await OpenOrderAsync(s2));     // draft only, nothing released
        var billCheck = await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{bill.Id}/stock-check?purpose=UnpaidClosure", s2.OwnerToken));
        (billCheck.Applicable, billCheck.NotApplicableReason).Should().Be((false, RestoStockCheckNotApplicableReason.NoReleasedRound));
    }

    [Fact]
    public async Task Untracked_and_voided_items_are_excluded_and_repeated_variants_are_summed()
    {
        var s = await SetupBillOutAsync(openingStock: 50m);
        var extras = await CreateCategoryAsync("Extras");
        var water = await CreateSimpleProductAsync(extras.Id, "Water", sku: "W-1", trackInventory: false);
        var waterSetup = s with { VariantId = water.Variants.Single().Id };

        var order = await AddRoundAsync(await OpenOrderAsync(s));
        var roundId = order.Rounds.Single().Id;
        order = await AddItemAsync(order, roundId, s, 2m);            // tracked, line 1
        order = await AddItemAsync(order, roundId, s, 3m);            // tracked, same variant, line 2
        order = await AddItemAsync(order, roundId, waterSetup, 4m);   // untracked
        order = await AddItemAsync(order, roundId, s, 10m);           // voided below
        var voidId = order.Rounds.Single().Items.Last().Id;
        Authorize(s.OwnerToken);
        (await Client.PostAsJsonAsync($"/api/resto/orders/{order.Id}/items/{voidId}/void",
            new VoidRestoItemRequest(order.RowVersion, "Wrong item", null))).EnsureSuccessStatusCode();

        var check = await ReadAsync<RestoStockCheckDto>(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check", s.OwnerToken));

        var line = check.Lines.Should().ContainSingle().Subject;
        line.ProductVariantId.Should().Be(s.VariantId);
        line.Required.Should().Be(5m);              // 2 + 3; the voided 10 and the untracked water are excluded
        check.HasShortage.Should().BeFalse();
    }

    [Fact]
    public async Task A_branch_scoped_user_cannot_check_another_branchs_order_and_another_tenant_gets_404()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(s);
        var bgc = await CreateBranchAsync("BGC", "BGC");
        var bgcCashier = await TokenAsync("bgc@example.com", UserRole.Cashier, bgc.Id);
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check", bgcCashier),
            HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);

        var other = await RegisterLoginAndAuthorizeAsync(NewRegisterRequest("Other Cafe", "FoodAndBeverage", "OTH", "other@example.com"));
        await ShouldFailAsync(await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check", other.AccessToken),
            HttpStatusCode.NotFound, ErrorCodes.RestoOrderNotFound);
    }

    [Theory]
    [InlineData(UserRole.KitchenStaff)]
    [InlineData(UserRole.InventoryStaff)]
    [InlineData(UserRole.Viewer)]
    public async Task Roles_without_pos_access_are_forbidden(UserRole role)
    {
        var s = await SetupBillOutAsync(10m);
        var order = await OpenOrderAsync(s);
        var token = await TokenAsync($"{role}@example.com".ToLowerInvariant(), role, s.BranchId);
        (await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check", token)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Stock_check_never_mutates_the_order_or_the_stock()
    {
        var s = await SetupBillOutAsync(10m);
        var order = await AddRoundAsync(await OpenOrderAsync(s));
        order = await AddItemAsync(order, order.Rounds.Single().Id, s, 2m);
        var onHandBefore = await GetInventoryQuantityAsync(s.BranchId, s.VariantId);

        foreach (var purpose in new[] { "Settlement", "UnpaidClosure", "Settlement" })
        {
            (await SendAsync(HttpMethod.Get, $"/api/resto/orders/{order.Id}/stock-check?purpose={purpose}", s.OwnerToken)).EnsureSuccessStatusCode();
        }

        (await GetOrderAsync(order.Id)).RowVersion.Should().Equal(order.RowVersion);
        (await GetInventoryQuantityAsync(s.BranchId, s.VariantId)).Should().Be(onHandBefore);
    }
```
(Helper names such as `BuildWorldAsync`, `GetUserIdFromTokenAsync`, `AcknowledgeItemAsync`, `CreateCategoryAsync`, the world's order-id members and the inventory-adjustment route/DTO are used as in `RestoReportTestBase`/`RestoTestBase`/`RestoKdsTests`; where one is missing, add a tiny helper to `RestoSetupTestBase` rather than changing the assertion.)
- [ ] **Step 2: Service** (`RestoStockCheckService.cs`):

```csharp
public async Task<RestoStockCheckDto> GetAsync(Guid orderId, RestoStockCheckPurpose purpose, CancellationToken ct = default)
{
    var tenantId = RestoSetupAccess.RequireTenant(_user);
    RestoSetupAccess.RequireRole(_user, RestoSetupAccess.Pos, "check stock");

    var order = await _db.RestoOrders.AsNoTracking()
        .Where(o => o.TenantId == tenantId && o.Id == orderId)
        .Select(o => new { o.Id, o.BranchId, o.Status, o.ServiceType }).SingleOrDefaultAsync(ct)
        ?? throw new NotFoundException(ErrorCodes.RestoOrderNotFound, "Order not found.");
    var assigned = await _branchAccess.AssignedBranchIdAsync(ct);
    if (assigned is { } scoped && scoped != order.BranchId)
        throw new NotFoundException(ErrorCodes.RestoOrderNotFound, "Order not found.");

    RestoStockCheckDto NotApplicable(RestoStockCheckNotApplicableReason why) =>
        new(orderId, purpose, Applicable: false, why, HasShortage: false, Lines: Array.Empty<RestoStockCheckLineDto>());

    // Already-decided orders already deducted (or never will deduct) their stock: never report that as a new shortage.
    if (order.Status != RestoOrderStatus.Open) return NotApplicable(RestoStockCheckNotApplicableReason.OrderNotOpen);

    var items =
        from i in _db.RestoOrderItems.AsNoTracking()
        join r in _db.RestoOrderRounds.AsNoTracking() on i.RestoOrderRoundId equals r.Id
        join v in _db.ProductVariants.AsNoTracking() on i.ProductVariantId equals v.Id
        join p in _db.Products.AsNoTracking() on v.ProductId equals p.Id
        where r.RestoOrderId == orderId && i.VoidedAtUtc == null && p.TrackInventory
        select new { Item = i, Round = r, Variant = v, Product = p };

    if (purpose == RestoStockCheckPurpose.UnpaidClosure)
    {
        if (order.ServiceType != RestoServiceType.BillOut) return NotApplicable(RestoStockCheckNotApplicableReason.NotBillOut);
        var hasReleased = await _db.RestoOrderRounds.AnyAsync(r => r.RestoOrderId == orderId && r.Status == RestoOrderRoundStatus.Released, ct);
        if (!hasReleased) return NotApplicable(RestoStockCheckNotApplicableReason.NoReleasedRound);

        // Exactly what UnpaidCloseAsync writes off: released rounds, non-voided items, consumed kitchen status (RestoWastePolicy).
        items = items.Where(x => x.Round.Status == RestoOrderRoundStatus.Released
            && (x.Item.KitchenStatus == RestoKitchenStatus.Acknowledged
                || x.Item.KitchenStatus == RestoKitchenStatus.Ready
                || x.Item.KitchenStatus == RestoKitchenStatus.Served));
    }
    else
    {
        // Exactly what SettleAsync bills and deducts: non-voided items in non-voided rounds (drafts included — D-26).
        items = items.Where(x => x.Round.Status != RestoOrderRoundStatus.Voided);
    }

    var required = await items
        .GroupBy(x => new { x.Item.ProductVariantId, ProductName = x.Product.Name, x.Variant.IsDefault, VariantName = x.Variant.Name })
        .Select(g => new { g.Key.ProductVariantId, g.Key.ProductName, g.Key.IsDefault, g.Key.VariantName, Required = g.Sum(x => x.Item.Quantity) })
        .ToListAsync(ct);

    var variantIds = required.Select(x => x.ProductVariantId).ToList();
    var onHand = await _db.BranchInventories.AsNoTracking()
        .Where(i => i.TenantId == tenantId && i.BranchId == order.BranchId && variantIds.Contains(i.ProductVariantId))
        .ToDictionaryAsync(i => i.ProductVariantId, i => i.QuantityOnHand, ct);

    var lines = required.OrderBy(x => x.ProductName).ThenBy(x => x.VariantName).ThenBy(x => x.ProductVariantId)
        .Select(x =>
        {
            var have = onHand.GetValueOrDefault(x.ProductVariantId, 0m);
            return new RestoStockCheckLineDto(x.ProductVariantId, x.ProductName, x.IsDefault ? null : x.VariantName, x.Required, have, Math.Max(0m, x.Required - have));
        }).ToList();

    return new RestoStockCheckDto(orderId, purpose, Applicable: true, NotApplicableReason: null, lines.Any(l => l.Shortfall > 0m), lines);
}
```
(`IRestoStockCheckService.GetAsync(Guid orderId, RestoStockCheckPurpose purpose, CancellationToken ct = default)`. Before finalising, read `RestoSettlementService`/`UnpaidCloseAsync` and `RestoWastePolicy.IsConsumed` and make the two filters match their real predicates exactly — including whether Settle counts drafts and whether Served counts as consumed; tests (settlement shortage predicts the real `INSUFFICIENT_INVENTORY`; closure shortage predicts the real closure failure) are the proof.)
- [ ] **Step 3: Controller** — in `RestoOrdersController` (inject `IRestoStockCheckService`; DI): `[HttpGet("{id:guid}/stock-check")] public async Task<ActionResult<RestoStockCheckDto>> StockCheck(Guid id, [FromQuery] RestoStockCheckPurpose purpose = RestoStockCheckPurpose.Settlement, CancellationToken ct = default) => Ok(await _stockCheck.GetAsync(id, purpose, ct));`
- [ ] **Step 4:** tests green (both recovery stories end to end).
- [ ] **Acceptance:** the settlement check predicts `Settle` exactly and the closure check predicts `UnpaidClose` exactly; both recoveries (audited adjustment → retry with the same key) work end to end; non-open/inapplicable orders are explicit and never show a phantom shortage; read-only; isolation proven.
- [ ] **Step 5: Commit (only if instructed):** `feat(resto): order stock check for settlement and unpaid closure (B10)`.

---

### Task 14: Checkpoint, verification and documentation

- [ ] **Step 1: Static:** `dotnet build` (0 errors, no new warnings in touched files); `dotnet test tests/Negosio.UnitTests` (257 + the new `SetPriceDelta`/unique-violation-helper tests).
- [ ] **Step 2: Full regression checkpoint (required by the verification plan at the end of Stage 2):** `dotnet test tests/Negosio.IntegrationTests` — the whole suite (≈ 30+ minutes; run it in the background and read the result when it finishes). **Report every failure verbatim and investigate it.** If `DeliveryReceiptConcurrencyTests.Two_concurrent_mark_delivered_calls_on_the_same_delivery_only_one_succeeds` is the only failure, state that it is the documented pre-existing flake (`docs/known-issues/…`) and show that it is unrelated; any other failure is treated as a possible regression until shown otherwise. Never claim "all green" with a failure outstanding.
- [ ] **Step 3: Existing-behaviour proof:** list the pre-existing tests touched — exactly two: the multi-station `RestoKdsTests` case (Task 8) and `TenantMigrationTests`' pending-migration count 6→7 (Task 2) — and confirm no other existing test file changed. Confirm the 23 `RestoKdsTests` passed unchanged after the Task 4 refactor.
- [ ] **Step 4: Migration audit:** confirm `git status` shows the new migration files and the snapshot; that **no persistent database was touched** (no `dotnet ef database update`, no API run, no preflight executed; the only databases migrated are the disposable `Negosio_Test_*` ones the test factory creates and drops); attach the offline idempotent SQL script text and the preflight artifact to the review. State plainly: *authored, reviewed, guarded; applied to disposable test databases only; not applied to any persistent database.*
- [ ] **Step 5: Documentation:** update `handover.md`, `C:\Users\Ace\Desktop\negosio-status.md`, the M7 spec (Stage 2 status, endpoint list as built, any deviation from this plan) and this plan's banner; keep completed and proposed work clearly separate. Record: the real-API Stage 1 permissions round trip and all full-stack walkthroughs remain **pending** until the migration-apply instruction, and that applying requires the preflight first.
- [ ] **Step 6: Commit (only if instructed).** Suggested split is noted per task; docs last.

## Acceptance (Stage 2)
- All ten backend tasks behave as specified, with the role/tenant/branch matrix proven by tests (Owner/Admin-only shared definitions: Manager gets 403; Manager own-branch-only setup; KitchenStaff read-only stations).
- D-2 (impact reads, never stranding; live tickets equal the KDS feed), D-19, D-20 (both recoveries proven end to end), D-21 (exact rule; sequential-allocation behaviour stated and tested; concurrent identical **and** conflicting retries; replay after session close; branch authorization on replay), D-22, D-23 (database uniqueness + guards), D-27 (scoped cursors), D-28 (atomic bulk).
- Exactly one migration authored (`AddRestoProductStationsAndNameUniqueness`), reviewed as SQL text, guarded against existing duplicates, preflight written — applied to disposable test databases only, **not applied to any persistent database**.
- Full backend suite run at the checkpoint with every failure reported accurately.

## Self-review
- **Spec/review coverage:** B1 T3 · B2 T4 · B3 T5 · B4 T6 · B5 T2+T7 (+D-19 T8) · B6 T9 · B7 T10 · B8 T11 · B9 T12 · B10 T13 · checkpoint T14. Review items 1–8 map to: T0/T2 (+D-23), T12 fixtures, T12 concurrency + session-close tests, T13 purposes, T11 cursors, T5/T6 test move, T4 eligibility extraction, T7 atomic bulk.
- **Placeholders:** none in behaviour or assertions. Where a helper/DTO name or exact signature must be confirmed against the code (e.g. `SqlUniqueViolation`, `PagedResult` factory, `LockAndLoadAsync` nullability, the world fixture's members), the step says so explicitly; compile feedback during execution may adjust syntax, never behaviour.
- **Type consistency:** DTO/enum names are defined once in Task 1 and used verbatim afterwards. Policy names `RestoSetupManage`/`RestoMenuManage`; service interfaces `IRestoTableService`, `IRestoStationService`, `IRestoModifierService`, `IRestoProductSetupService`, `IRestoMenuService`, `IRestoTableBoardService`, `IRestoOrderListService`, `IRestoStockCheckService`.
- **Risks called out:** `MigrateOnStartup` in Development (guarded); the GUID keyset comparison must be copied from the KDS queries; EF navigation-add of options (explicit `Add`); the D-19 test update; the `TenantMigrationTests` count; B9 touches the M2 settlement path (guarded by the unchanged `RestoSettlementTests`/`RestoPayoReleaseTests`); the M5 eligibility extraction (guarded by the 23 KDS tests + parity test); case-insensitive collation assumption.


---

## Execution record (2026-10-18)

**Branch:** `resto_pos_m7_stage2`, created from the committed Stage 1 tip `7b4aad2` (Stage 1 committed as `4359dd3` Modal/theme/Vitest, `2458330` permissions/Return/capabilities, `7b4aad2` tooling + docs; each commit was built, type-checked, linted and tested on its own via a stash of everything later). Nothing from Stage 2 is committed.

**Safety:** `Database__MigrateOnStartup=false` was exported for every shell that ran a .NET command; the dev API was never started; `dotnet ef` was used only to generate the migration and a SQL script (no `database update`). Integration tests migrate throw-away `Negosio_Test_*` databases only.

**Results** are recorded in `handover.md` (test counts, the full-suite run and any failures, reported as they were).

### Deviations from the plan (all deliberate; none changes a decision)
1. **`RestoKdsQueries.EligibleRow` is a class with `init` properties, not a positional record.** The positional-record projection could not be translated once the feed ordered by `CreatedAtUtc` (10 KDS tests failed with a 500; the 23 existing KDS tests caught it). The eligibility predicate itself is unchanged and shared with the station impact read.
2. **D-19 check order:** the existing station-exists and station-inactive checks run **before** the resolved-station checks, so a disabled mapped station is reported as `RESTO_STATION_INACTIVE` rather than as a mismatch.
3. **Menu branch scoping:** a branch-scoped user (Cashier) who names another branch gets `403 BRANCH_FORBIDDEN` (the `ResolveTargetBranchAsync` rule used by the other write/target endpoints), not a silent fall-back to their own branch. Omitting `branchId` gives their own branch. The table board behaves the same way.
4. **Conflict mapping inspects the whole exception chain.** A real run of the concurrent-bulk test produced a SQL deadlock (1205) that EF wraps in an `InvalidOperationException`; the plan only caught `DbUpdateException`. Both the single-set and the bulk path now treat a unique violation on the assignment index **or** a deadlock victim as `409 RESTO_STATION_ASSIGNMENT_CONFLICT` with everything rolled back.
5. **B9 has one more guard than planned:** after taking the register-session lock, the order is re-read and a Settled order is answered by the replay rules *before* the session-open check, so a duplicate that waited for the lock still replays after the session was closed in the meantime.
6. **B9 audit finding (existing behaviour):** the old unique-violation handler returned *whichever Sale held the settlement key* (looked up by client request id across the tenant) without checking branch, order or payload. Two requests for one order cannot reach it (the order lock serialises them), so it was reachable only when the key had been used by a different order or a Retail checkout — where it returned that other Sale's details. It now replays only this order's own Sale (payload-compared) and otherwise answers `409 RESTO_SETTLEMENT_PAYLOAD_MISMATCH` ("settlement id already used for a different transaction") without exposing the other Sale.
7. **Red baseline for B9** was captured after the fact: with the old `RestoSettlementService` temporarily restored, 10 of the 15 `RestoSettlementRetryTests` failed (including the key-reuse test); the new code was then put back.
8. **Tests:** the Setup test namespace is `Negosio.IntegrationTests.Resto.RestoSetup` (a namespace named `Setup` collides with the `Setup` record in `RestoTestBase`); the settlement tests use fixtures that exactly cover the bill; the unpaid-closure stock test uses concrete quantities (6 consumed, 20 pending) instead of conditionals; one stock-check test needed a table created in the same tenant rather than a second registration with the same owner email.
9. **`SqlUniqueViolation` already existed** in `Negosio.Application/Common`; nothing was added. The generated snapshot keeps its previous `Migrations.TenantDb` namespace (only the content changed).
10. **SQL artifacts moved** from `docs/superpowers/plans/artifacts/` to `docs/superpowers/plans/sql/` because `.gitignore` ignores any `artifacts/` directory (they would never have been committed).
11. **Deadlock/unique classification extracted and tightened** to `RestoSqlConflicts` (public so it is unit-tested): SQL error 1205 only, detected by the `SqlException` type name plus its `Number`, anywhere in the exception chain; unique violations only for the named index. The bulk path rolls back before returning the conflict and ignores a failed rollback of a transaction the server already rolled back. 10 unit tests cover it. A deterministic forced-1205 integration test was not built (it needs a fault-injection seam); a new integration test instead proves a bulk waits for an uncommitted competing assignment and then skips it.

### Final verification (final working tree)
Unit 271/271. Integration 578: 577 passed, 1 failed = the documented `DeliveryReceiptConcurrencyTests` flake (same message; 6/6 when re-run alone; no Delivery code changed). Details in `handover.md`.
