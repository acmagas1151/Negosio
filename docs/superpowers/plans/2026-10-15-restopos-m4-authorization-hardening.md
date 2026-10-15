# RestoPOS M4 — Authorization Hardening and Branch Service-Type Settings

> **Status:** Approved, with four tightenings applied (service-level role check on the settings write, separate exit-path tests per action, explicit per-action cross-branch tests, the draft-item resolver inconsistency resolved) and the `required`-fields contract detail. Ready to implement. Nothing implemented yet. Not committed.
> **Spec:** `docs/superpowers/specs/2026-09-28-restopos-design.md` — Section 8 (permissions/authorization), milestone M4 (line 448).
> **Branch:** `resto_pos_m4`, branched from `master` at `9c8131d` (M1–M3), no commits yet.

## 0. Live state verified

- `git status`: working tree clean except `handover.md` (my own prior doc edit, uncommitted, unrelated to code).
- `master` == `origin/master` == `resto_pos_m4` == `9c8131d`. No newer or uncommitted M4 code exists anywhere — nothing to preserve beyond the doc edit.

## 1. Current-code findings

### 1.1 Endpoint authorization today

`RestoOrdersController` has one class-level `[Authorize(Policy = PosOperate)]` and **no per-method policy** on any action. `PosOperate` maps to `PosRoles = [Owner, Admin, Manager, Cashier]` (`AuthorizationPolicies.cs`). This already blocks `KitchenStaff`, `InventoryStaff`, and `Viewer` from every Resto endpoint today — there is no existing leak to an unrelated role. What's missing is the **named, dedicated policy per sensitive action** that the spec calls for and that the codebase already uses for identically-shaped actions:

- `RefundManage` and `FulfillmentCancel` are each their own policy, **mapped to the same `PosRoles` set as `PosOperate`** — not a tighter role list. The doc comment on `FulfillmentCancel` states the reason explicitly: giving a sensitive, resolver-governed action its own named policy keeps it pinned and auditable even though today's role set is identical to the broader operate policy; only the resolver (grant-or-approval) narrows further. `RestoItemVoid`, `RestoOrderCancel`, and `RestoUnpaidClose` have no such dedicated policy yet — they ride on `PosOperate` by accident of being under the same controller, not by a deliberate, named gate.

Service-level enforcement is already correct and complete (built in M2):
- `RestoItemVoidAuthorizationResolver`, `RestoOrderCancelAuthorizationResolver`, `RestoUnpaidCloseAuthorizationResolver` each: Owner/Admin/Manager act directly; Cashier needs the matching grant or a live Manager/Admin/Owner approval (`VoidSaleApprovalInput` → `IApproverVerificationService.VerifyAsync`, branch-scoped). Wrong role entirely → `ForbiddenAppException`. No grant and no approval → `BusinessRuleException` with the action's own `*ApprovalRequired` code (400). Wrong-branch approver → `VoidApproverWrongBranch` (400). Invalid approver credentials → `InvalidApproverCredentials` (400).
- `CancelAsync`/`UnpaidCloseAsync` (`RestoSettlementService.cs`/`RestoOrderService.cs`) unconditionally call their resolver with `order.BranchId` and the request's `Approval`, mirroring `VoidSaleService`'s pattern.
- **`VoidItemAsync` calls its resolver conditionally, and this is correct, not a bug:** `var approverId = observed is null ? (Guid?)null : await _itemVoidAuth.ResolveAsync(...)`, where `observed` is the item's `KitchenStatus` read under the lock. A **Draft** item (never released, `KitchenStatus` still null) is voided with no resolver call at all — no grant, no approval, `ApprovedByUserId` stays null — by any of the four POS roles. Only an item that was *released* (`KitchenStatus` not null — `Pending`/`Acknowledged`/`Ready`/`Served`) goes through `IRestoItemVoidAuthorizationResolver`. This exactly matches spec 8.1's own rule ("Voiding a Draft (never released) item needs no special permission for any POS role") — the spec and the code already agree; **my first draft of this plan mis-stated the code as calling the resolver unconditionally. Corrected here.** M4 does not change this method; it only adds the missing test for both branches (Section 5).
- Draft-item editing rule (adding/removing items while a round is still Draft) is otherwise untouched and out of scope: `AddItemAsync` already refuses `RestoRoundNotDraft` once a round is released; whole-line void is the only post-release mutation. M4 does not touch this.

**Gap that matters:** the test suite proves almost none of this for Resto. Grep shows only one authorization test exists for the three actions combined — `A_cashier_without_a_grant_cannot_void_a_consumed_item_without_manager_approval` (item void, no-grant/no-approval path only). There is **no test anywhere** for: a direct-grant success, a valid-approval success, an invalid-approver-credentials rejection, a wrong-branch-approver rejection, or *any* authorization path for Cancel or UnpaidClose. There is also no test proving `KitchenStaff`/`InventoryStaff`/`Viewer` are denied on a Resto endpoint specifically (today's denial is real, just unverified).

### 1.2 Branch service-type flags today

`Branch.SupportsPayAsYouOrder` / `Branch.SupportsBillOut` (both default `false`) are read in **exactly one place**: `RestoOrderService.OpenAsync`, after resolving the branch through `IBranchAccessResolver` (so the branch is already trusted context, not raw client input) and checking `branch.IsActive`:

```csharp
var enabled = request.ServiceType switch {
    RestoServiceType.PayAsYouOrder => branch.SupportsPayAsYouOrder,
    RestoServiceType.BillOut => branch.SupportsBillOut,
    _ => false,
};
if (!enabled) throw new BusinessRuleException(ErrorCodes.RestoServiceTypeNotEnabled, ...);
```

No other Resto operation — `AddRoundAsync`, `AddItemAsync`, `ReleaseRoundAsync`, `VoidItemAsync`, `CancelAsync`, `SettleAsync`, `UnpaidCloseAsync`, or the M3 worker (`PayoReleaseWorkerService`, `PayoRoundReleaseCore`) — reads these flags at all. This means the "disable strands existing orders" risk the brief warns about **structurally cannot happen today**, because there is nothing to strand: the flag gate exists only at the one door (`Open`), never inside the building. M4 does not need to add any guard elsewhere; it needs to **prove** this with a test, because nothing does today.

**Gap that matters:** `BranchDto` does not expose either flag, and `Branch.ConfigureRestoServiceTypes(bool, bool)` (the only mutator) is called **only from test fixtures** (`InScopeAsync(db => { branch.ConfigureRestoServiceTypes(...); ... })`). There is no read or write contract at the application/API boundary at all. A tenant cannot turn PAYO or Bill-Out on today without a developer running SQL.

### 1.3 Branch-management patterns available to reuse

| Pattern | Policy | Roles | Scoping |
|---|---|---|---|
| Branch identity (name/address/code) | `BranchManage` | Owner/Admin only | Tenant-wide (Owner/Admin see every branch) |
| Receipt presentation settings (tenant default + per-branch override) | `ReceiptSettingsManage` (write), `SalesView` (read) | Owner/Admin/Manager | Owner/Admin: any branch. Manager: own branch only, via `IBranchAccessResolver.ResolveTargetBranchAsync` (403 `BranchForbidden` on mismatch) |

Resto service-type flags are an **operational, branch-scoped setting** ("which order types does this location take today"), not a branch-identity field — closer in kind to receipt settings than to name/address. Branch-identity edits already go through a separate, narrower endpoint than operational settings; reusing that same narrow endpoint for operational toggles would force every Resto-setting change through an Owner/Admin-only door even where the codebase's own precedent (receipt settings) lets a Manager run their own branch. Recommendation (Section 3) follows the receipt-settings shape, not the branch-identity one.

## 2. Endpoint / role permission matrix

| Endpoint | Current policy | M4 policy | Owner/Admin | Manager (own branch) | Manager (other branch) | Cashier | KitchenStaff / InventoryStaff / Viewer |
|---|---|---|---|---|---|---|---|
| `POST /api/resto/orders` (Open) | `PosOperate` | *(unchanged)* | ✅ | ✅ | 404 (not their order yet — n/a, branch resolved from context) | ✅ | 403 |
| `GET /api/resto/orders/{id}` | `PosOperate` | *(unchanged)* | ✅ | ✅ | 404 | ✅ | 403 |
| `POST .../rounds` (AddRound) | `PosOperate` | *(unchanged)* | ✅ | ✅ | 404 | ✅ | 403 |
| `POST .../rounds/{id}/release` | `PosOperate` | *(unchanged)* | ✅ | ✅ | 404 | ✅ | 403 |
| `POST .../items` (AddItem) | `PosOperate` | *(unchanged)* | ✅ | ✅ | 404 | ✅ | 403 |
| `POST .../items/{id}/void` | `PosOperate` | **`RestoItemVoid`** (new, same role set) | ✅ direct | ✅ direct | 404 | grant → direct; no grant → approval required (400) → valid approval (same branch) → ✅; wrong-branch approver → 400; invalid approver creds → 400 | 403 |
| `POST .../cancel` | `PosOperate` | **`RestoOrderCancel`** (new) | ✅ direct | ✅ direct | 404 | same shape as void | 403 |
| `POST .../settle` | `PosOperate` | *(unchanged — not one of the three permissions; any POS role with an open session on the branch)* | ✅ | ✅ | 404 | ✅ | 403 |
| `POST .../unpaid-close` | `PosOperate` | **`RestoUnpaidClose`** (new) | ✅ direct | ✅ direct | 404 | same shape as void | 403 |
| `GET .../pending-releases` | `PosOperate` | *(unchanged)* | ✅ all/scoped | ✅ own branch only | own-branch rows only (not an error — just filtered) | ✅ own branch only | 403 |
| `GET .../unacknowledged-tickets` | `PosOperate` | *(unchanged)* | same as above | same | same | same | 403 |
| `PUT /api/branches/{id}/resto-service-types` (new) | — | **`RestoServiceSettingsManage`** (new) | ✅ any branch | ✅ own branch only | 403 `BranchForbidden` | 403 | 403 |
| `GET /api/branches` (existing list — flags added to `BranchDto`) | *(none — fallback `[Authorize]`, any authenticated role)* | *(unchanged)* | ✅ | ✅ | ✅ (sees own branch only, existing behavior) | ✅ | ✅ (read-only, not sensitive — matches existing `IsActive`/`ContactNumber` exposure) |

**404 vs 403 convention preserved:** a branch-scoped user acting on an order outside their branch gets 404 (existing `RestoOrderService`/`VoidSaleService` precedent — never reveal the order exists). A branch-scoped user *configuring settings* for a branch outside their own gets 403 `BranchForbidden` (existing `IBranchAccessResolver`/`ReceiptSettingsService` precedent — the branch itself isn't secret, the right to configure it is what's denied).

## 3. Branch-setting and disable behavior

### 3.1 Contracts

- **Read:** `SupportsPayAsYouOrder`, `SupportsBillOut` added to the existing `BranchDto` (`src/Negosio.Application/Branches/BranchContracts.cs`), surfaced through the existing `GET /api/branches` (list) and `GET /api/branches/{id}` — no new read endpoint. Same exposure level as today's other non-sensitive flags.
- **Write:** new request type with **both fields required**, not a plain positional record with two `bool`s:
  ```csharp
  public sealed record UpdateBranchRestoServiceTypesRequest
  {
      public required bool SupportsPayAsYouOrder { get; init; }
      public required bool SupportsBillOut { get; init; }
  }
  ```
  A plain `record UpdateBranchRestoServiceTypesRequest(bool SupportsPayAsYouOrder, bool SupportsBillOut)` would let a client omit one field from the JSON body and have System.Text.Json silently default it to `false` — which would *disable* a service type the caller never meant to touch, through a PUT that is supposed to be a full, explicit replacement of both flags. `required` on both properties makes System.Text.Json (the default `[FromBody]` deserializer) throw a 400 if either is missing, so a partial body is rejected instead of silently acting as a partial disable. New `IBranchManagementService.UpdateRestoServiceTypesAsync(Guid branchId, UpdateBranchRestoServiceTypesRequest, ct)`, new endpoint `PUT /api/branches/{id}/resto-service-types`. No FluentValidation rule is needed beyond that — every boolean combination, including both `false` (today's default), is a valid state.
- **Scoping and defense in depth:** the controller's `[Authorize(Policy = RestoServiceSettingsManage)]` is the first gate, but `UpdateRestoServiceTypesAsync` **also** checks the caller's role itself before touching the branch — it does not rely solely on the endpoint policy:
  ```csharp
  if (_currentUser.Role is not (UserRole.Owner or UserRole.Admin or UserRole.Manager))
  {
      throw new ForbiddenAppException(ErrorCodes.Forbidden, "This role cannot configure Resto service types.");
  }
  ```
  This mirrors the pattern every Resto authorization resolver already uses (its own role check as the first line, independent of whatever policy sits on the endpoint that called it) — the same reasoning the user asked us to apply here. After that, the service calls `IBranchAccessResolver.ResolveTargetBranchAsync(branchId)` to scope the write — Owner/Admin: any existing branch; Manager: only their own (403 `BranchForbidden` otherwise).

### 3.2 Enforcement at order creation

No code change needed in `RestoOrderService.OpenAsync` — the check already exists, already derives the branch from trusted context (`IBranchAccessResolver`, not raw `request.BranchId`), and already rejects a disabled type with `RestoServiceTypeNotEnabled` (400). This milestone's job here is **test coverage**, not new logic (Section 5).

### 3.3 Disabling a service type — why nothing strands

Because the flag is read in exactly one place (`OpenAsync`, Section 1.2), disabling `SupportsBillOut` or `SupportsPayAsYouOrder` for a branch:
- **Blocks:** any new `Open` request for that service type on that branch.
- **Never touches:** any `RestoOrder` row that already exists. Every other operation (`AddRound`, `AddItem`, `ReleaseRound`, `VoidItem`, `Cancel`, `Settle`, `UnpaidClose`) loads the order by id and acts on its persisted `ServiceType`/`Status` — it never re-checks the branch's current flag. The M3 worker (`PayoReleaseWorkerService.ReleaseDueRoundsAsync`) queries settled PAYO orders by `RestoOrderStatus`/`RestoOrderRoundStatus` only — it has no branch-flag dependency at all.
- **This is the existing design, not a new guard to add.** The plan's job is to add an integration test that actually exercises it: open while enabled → disable → prove every remaining lifecycle step and the M3 worker still complete the order normally (Section 5.3).

## 4. Ordered tasks

Each task is small and independently testable; run the focused tests after each, the full backend suite at the end.

### Task 1 — Three dedicated endpoint policies
**Files:** `src/Negosio.Api/Authorization/AuthorizationPolicies.cs`, `src/Negosio.Api/Controllers/RestoOrdersController.cs`.
- Add `RestoItemVoid`, `RestoOrderCancel`, `RestoUnpaidClose` constants, each registered with `RoleNames(PosRoles)` — identical role set to `PosOperate`, matching the `FulfillmentCancel`/`RefundManage` precedent exactly (Section 1.1).
- Add `[Authorize(Policy = AuthorizationPolicies.RestoItemVoid)]` to `VoidItem`, `...RestoOrderCancel` to `Cancel`, `...RestoUnpaidClose` to `UnpaidClose`. Every other action keeps the class-level `PosOperate` only.
- **Acceptance:** `dotnet build`; every existing Resto integration test still passes (role set is unchanged, so no existing test should need updating).

### Task 2 — Branch Resto-service-type read/write contract
**Files:** `src/Negosio.Application/Branches/BranchContracts.cs`, `src/Negosio.Application/Branches/BranchManagementService.cs`, `src/Negosio.Api/Authorization/AuthorizationPolicies.cs`, `src/Negosio.Api/Controllers/BranchesController.cs`.
- `BranchDto`: add `bool SupportsPayAsYouOrder, bool SupportsBillOut`; update the `Projection` expression in `BranchManagementService` and the equivalent projection in `IBranchQueryService`'s implementation (list feed) to include both.
- `BranchManagementService`: add `IBranchAccessResolver` to the constructor (not currently injected); add `UpdateRestoServiceTypesAsync(Guid branchId, UpdateBranchRestoServiceTypesRequest request, CancellationToken ct)` — **first** an explicit role check (`Owner`/`Admin`/`Manager` only, `ForbiddenAppException` otherwise — service-level enforcement, not a rely-on-the-controller-policy assumption), **then** resolve the target branch via `ResolveTargetBranchAsync`, load the tracked `Branch`, call `branch.ConfigureRestoServiceTypes(request.SupportsPayAsYouOrder, request.SupportsBillOut)`, save, return the projected `BranchDto`.
- `AuthorizationPolicies`: add `RestoServiceSettingsManage`, registered with `RoleNames(ManagementRoles)` (Owner/Admin/Manager — matches `ReceiptSettingsManage`).
- `BranchesController`: add `[HttpPut("{id:guid}/resto-service-types")] [Authorize(Policy = RestoServiceSettingsManage)]`.
- **Acceptance:** Owner/Admin can read and write any branch's flags; Manager can read (via the list, already branch-filtered) and write only their own branch (403 on another); Cashier and below get 403 on write, can still read via the list.

### Task 3 — Authorization test matrix for the three sensitive actions
**Files:** new `tests/Negosio.IntegrationTests/Resto/RestoAuthorizationTests.cs`, reusing `RestoTestBase` fixtures (`SetupBillOutAsync`/`SetupPayoAsync`, `AddTenantUserTokenAsync`, `CreateManagerAsync`, `CreateBranchAsync`).
- For each of `VoidItem` (on a **released** item, so the resolver actually runs — see the draft-item row below for the other branch), `Cancel`, `UnpaidClose` (one representative order setup per action, matching the action's own lifecycle preconditions):
  - Owner/Admin/Manager act directly (no grant, no approval) → 200.
  - Cashier with the matching grant (`UserPermissionGrantService` seed, existing pattern from `VoidSaleService` tests) → 200, no approval needed.
  - Cashier with no grant, no approval → 400, `*ApprovalRequired` code (already covered for void; add for cancel/unpaid-close).
  - Cashier with no grant, valid Manager approval (same branch) → 200, approver persisted (`ApprovedByUserId`/equivalent).
  - Cashier with no grant, approval credentials that don't verify (wrong password) → 400 `InvalidApproverCredentials`.
  - Cashier with no grant, approval from a Manager assigned to a **different** branch → 400 `VoidApproverWrongBranch` (this is the resolver rejecting the *approver's* branch — distinct from the next bullet, which is the *acting user's own* branch being wrong for the order).
  - `KitchenStaff`, `InventoryStaff`, `Viewer` → 403 on all three endpoints (new; proves Section 1.1's existing-but-unverified denial).
  - **Explicit cross-branch test, one per action (not inferred from an unrelated existing test):** a Manager and a Cashier each assigned to a *second* branch (`CreateBranchAsync` + `AddTenantUserTokenAsync`/`CreateManagerAsync` on that branch) attempt the action against the first branch's order → 404 `RestoOrderNotFound`, for all three of `VoidItem`, `Cancel`, `UnpaidClose`. This is a different failure mode from the wrong-branch-*approver* case above and needs its own assertion per action, not a shared one.
- **Draft-item void is its own test, separate from the released-item matrix above:** a Cashier with **no** grant and **no** approval voids an item that was never released (`KitchenStatus` still null) → 200, no `*ApprovalRequired` error, `ApprovedByUserId` stays null. This is the other half of the conditional-resolver behavior documented in Section 1.1 and must not regress — it is the one case in this whole matrix where a bare Cashier succeeds with nothing extra.
- Cross-tenant: a token from a second, unrelated tenant attempting any of the three actions on the first tenant's order → 404 (existing tenant-isolation precedent — the per-request tenant DB routing means a cross-tenant id simply doesn't resolve; one test is enough to pin it, not three).
- **Acceptance:** every row above is a passing assertion; none of it changes production code further (Task 1 is what makes these pass, except the draft-item case, which already passes today and is pure regression coverage).

### Task 4 — Branch-settings authorization tests
**Files:** new `tests/Negosio.IntegrationTests/Branches/RestoServiceSettingsTests.cs` (or add to existing `BranchManagementTests.cs` if one exists — check during implementation).
- Owner/Admin: write succeeds for any branch; read (via list) reflects the write.
- Manager: write succeeds for own branch; write on another branch → 403 `BranchForbidden`.
- Cashier/InventoryStaff/KitchenStaff/Viewer: write → 403; read via list still succeeds (flags visible, not writable).
- Unauthenticated: 401 on write.
- **Acceptance:** matrix above passes.

### Task 5 — Enabled/disabled order creation and disable-safety tests
**Files:** new or extended `tests/Negosio.IntegrationTests/Resto/RestoServiceTypeEnforcementTests.cs`.
- Branch with `SupportsBillOut=false`: `Open` a Bill-Out order → 400 `RestoServiceTypeNotEnabled`. Enable it → same request → 201. Same pair for PAYO/`SupportsPayAsYouOrder`.
- **Disable-mid-flight (Bill-Out), settlement exit path:** enable, open a Bill-Out order, add a round with **two** items (not one — so that after the void test below removes one, at least one billable item remains and settlement doesn't fail on `RestoNoBillableItems` for an unrelated reason), disable `SupportsBillOut` for the branch, then on the *existing* order: add a further round, add an item to it, release both rounds, void one item (still leaving a billable one), settle. Each step succeeds exactly as it would with the flag still on. A *new* `Open` request on the same branch for the same type still gets 400.
- **Disable-mid-flight (Bill-Out), cancellation exit path — its own test, not inferred from the settlement one:** enable, open a Bill-Out order, add a round with an item but do **not** release it, disable `SupportsBillOut`, then cancel the existing order → 200 (cancellation only requires no round has been released — Section 1.1 — and never reads the branch flag). A new `Open` request for the same type on the same branch still gets 400.
- **Disable-mid-flight (Bill-Out), unpaid-closure exit path — also its own test:** enable, open a Bill-Out order, add and release a round with an item, disable `SupportsBillOut`, then unpaid-close the existing order → 200 (needs only ≥1 released round — `RestoOrderCancelHasReleasedRound`/`RestoUnpaidCloseRequiresReleasedRound` guard, not the branch flag).
- **Disable-mid-flight (PAYO) + M3 recovery:** enable PAYO, open + settle a PAYO order (round stays `Draft`, unreleased), disable `SupportsPayAsYouOrder`, then prove both recovery paths still work on the existing order: (a) the manual release endpoint succeeds; (b) in a second, identical setup, `IPayoReleaseWorkerService.ReleaseDueRoundsAsync` (called directly, same pattern as `RestoPayoReleaseTests`) still releases it. This is the direct proof for the brief's "do not break M3 reconciliation" requirement.
- **Acceptance:** all five disable-mid-flight cases above (settlement, cancellation, unpaid-closure, manual release, worker release) pass, each as its own test; no production code changes beyond Tasks 1–2 are needed to make them pass (this task is pure verification of existing behavior, per Section 1.2/3.3).

### Task 6 — Full-suite regression and Retail/Return check
- Run the complete unit and integration suites. Confirm the pre-existing Retail checkout suite and the `ReturnNotAllowedForResto` test are unaffected (no production change touches `CheckoutService`, `VoidSaleService`, or `ReturnService` in this milestone).
- Update `handover.md` and the status file with the final counts and merge state. No commit/merge/push without explicit instruction.

## 5. Tests (consolidated from Tasks 3–6)

- Direct management access (Owner/Admin/Manager) for Void (released item)/Cancel/UnpaidClose.
- Cashier grant → direct success, for each of the three actions.
- Cashier, no grant → approval-required response, for each of the three actions.
- Cashier, no grant, valid approval → success, approver persisted, for each of the three actions.
- Cashier, no grant, invalid approval credentials → rejected.
- Cashier, no grant, approval from the wrong branch's manager → rejected (`VoidApproverWrongBranch`).
- **Draft-item void by a bare Cashier (no grant, no approval) → success**, with no approver recorded — the one deliberate exception in this matrix, confirmed consistent between spec 8.1 and the conditional-resolver code (Section 1.1).
- Unrelated-role denial (KitchenStaff/InventoryStaff/Viewer) on all three sensitive endpoints.
- Cross-tenant access attempt on a Resto order → 404 (one test, any of the three actions).
- **Cross-branch access attempt on a Resto order, one explicit test per action** (Void, Cancel, UnpaidClose) — not inferred from an existing, differently-scoped test.
- Branch-settings read (any authenticated role) and write (Owner/Admin any branch, Manager own branch, others denied) — including the wrong-branch 403 and the service-level role check (Section 3.1) rejecting a role that somehow reached the service directly.
- Branch-settings write with one of the two boolean fields omitted from the request body → 400 (the `required`-properties contract, Section 3.1) — proves a partial update can't silently disable a service type.
- Order creation with the relevant service type enabled vs. disabled, for both PAYO and Bill-Out.
- **Three separate existing-order exit paths after disabling a service type:** settlement, cancellation, and unpaid-closure (Bill-Out), each its own test — not one test standing in for all three.
- M3 recovery (manual and worker) of an existing PAYO order after its branch's service type is disabled.
- Unchanged Retail checkout and Return-prohibition-for-Resto behavior (regression, full suite).

## 6. Product decisions (D1–D3 approved as recommended)

| # | Question | Recommendation | Cost if wrong |
|---|---|---|---|
| D1 | Who may configure `SupportsPayAsYouOrder`/`SupportsBillOut` per branch? | **Owner/Admin/Manager** (`RestoServiceSettingsManage`, matching the `ReceiptSettingsManage` precedent), Manager scoped to their own branch. Not folded into the Owner/Admin-only `BranchManage` policy, because that would stop a Manager from ever toggling it for their own location. | If the user wants this Owner/Admin-only instead (treating it as a bigger business decision than receipt text), it's a one-line change to the policy's role list (Task 2) — low cost either way. |
| D2 | Should the two flags be readable by every authenticated role (via the existing branch list), or only by management roles? | **Readable by every role**, matching today's exposure of `IsActive`/`ContactNumber`/`AssignedStaffCount` on the same DTO — not sensitive, and the frontend (M7) will need a Cashier to see which service types are available when opening an order. | Restricting it later just removes two fields from a DTO; no migration, no data risk. |
| D3 | Does `GET /api/branches/{id}` (currently `BranchManage`-only, i.e. Owner/Admin) also need the two flags, or is the list endpoint (open to every role) enough? | **Add to both** — it's the same projection either way, and `{id}` is already used by the branch-identity edit screen; leaving it off there would make that screen's "current state" incomplete for no reason. | Trivial either way; this is a one-line addition, not a real design fork. |

**D1–D3 approved as recommended:** Managers configure their own branch (not Owner/Admin-only), all authenticated roles read the flags through the existing scoped reads, and both branch projections (`GET /api/branches` list and `GET /api/branches/{id}`) carry the two flags.

## 7. What this milestone deliberately does not touch

- No new migration — `SupportsPayAsYouOrder`/`SupportsBillOut` already exist from M1.
- No new dependencies.
- No refactor of `RestoOrderService`, `RestoSettlementService`, `PayoRoundReleaseCore`, or the M3 worker — their authorization and branch-flag behavior is already correct; this milestone adds the missing endpoint-level gates, the missing settings contract, and the missing tests.
- No frontend work and no Staff Permissions UI changes — both are explicitly M7, per the spec's milestone table.
- KDS (M5) and reporting/receipts (M6) are untouched.

## 8. Implementation

Proceeding with Tasks 1–6 in order on `resto_pos_m4`, running focused tests during implementation and the full unit and integration suites at the end. Nothing is committed, merged, or pushed without explicit instruction.
