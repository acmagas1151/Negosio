# RestoPOS M5 — Kitchen Display System (KDS)

> **Status:** Implemented and fully tested on `resto_pos_m5`. Six corrections applied before implementation (Round.Status filter, the void-race fixture, a service-level role check, decoupling the POST response from the active-feed filter, DTO/test additions, a wording fix on locking), plus one further correction found and fixed after a second review pass (Section 1.8 — a voided Sale's tickets weren't excluded from the KDS). D1–D3 approved as recommended. Not committed.
> **Spec:** `docs/superpowers/specs/2026-09-28-restopos-design.md` — Section 6.1 (operation O9), Section 6.3 (O9's conditional-update contract), Section 8.4–8.5 (who may operate, KitchenStaff), milestone M5 (line 450).
> **Branch:** `resto_pos_m5`, branched from `master` at `b7fa51a` (M1–M4), no commits yet.

## 0. Live state verified

- `master` == `origin/master`? No — `origin/master` is still `9c8131d`; local `master` is ahead at `b7fa51a` (M4, merged last session, not yet pushed). `resto_pos_m5` is branched from local `master` at `b7fa51a`.
- Working tree clean except `handover.md` (my own doc edit, uncommitted, unrelated to code).

## 1. Current-code findings

### 1.1 The domain layer is already complete — from M1

`RestoOrderItem` already has `Acknowledge(userId, now)`, `MarkReady(userId, now)`, `MarkServed(userId, now)`, each with its own legal-transition guard (`InvalidOperationException` on an illegal jump, `VoidedAtUtc` check). `RestoKitchenStatus` is `Pending=1, Acknowledged=2, Ready=3, Served=4`. `RestoStation` is branch-scoped with `IsActive`. None of this needs to change. M5 is entirely new application/API-layer code around entities M1 already built — the first RestoPOS milestone with zero domain changes.

### 1.2 No KDS service, controller, or query exists today

Grep for `KdsController`/`IKdsService`/`KitchenDisplay` returns nothing. This milestone starts from a clean slate at the application/API layer.

### 1.3 O9's contract is different from every other Resto write, by design

Every other Resto write (`RestoOrderService`, `RestoSettlementService`, `PayoRoundReleaseCore`) takes the **order lock** first (`RestoOrderLocking.LockAndLoadAsync`, `UPDLOCK,HOLDLOCK`) and checks a client-supplied `RowVersion`. Spec 6.1/6.3 explicitly say O9 does **neither**:

> KDS transitions (O9) are `UPDATE ... WHERE Id = @id AND KitchenStatus = @expected AND VoidedAtUtc IS NULL AND <order status ∈ {Open, Settled}>`. They never take the order lock.

This is the first Resto write path with **no explicit aggregate lock** — not an oversight to fix, the actual spec. Precisely: there is no `UPDLOCK,HOLDLOCK` taken on the order up front (what every other Resto write does before it reads or writes anything), and no client `RowVersion` to compare. The single `UPDATE` statement itself still takes the database's own ordinary row-level lock for the instant it runs, like any SQL write — that's unavoidable and not what the spec is contrasting against. "No lock at all" (my own first-draft wording) overstated it; "no explicit aggregate lock" is accurate.

The precedent for this conditional-statement shape already exists twice in the codebase: `VoidItemAsync`'s own conditional claim (`ExecuteSqlInterpolatedAsync` with a `WHERE ... AND KitchenStatus = @observed`), and `InventoryPosting.DeductForSaleAsync`, which runs `ExecuteUpdateAsync` directly against `BranchInventory.QuantityOnHand` — **a private-setter property** — proving EF Core's `ExecuteUpdateAsync` already works against this codebase's entities without going through their domain methods. M5's O9 core will use `ExecuteUpdateAsync`, not raw SQL: it is type-safe, already established here, and avoids hand-writing three near-identical SQL strings.

**Correction found during review — the query must also require `Round.Status == Released`, not rely on `KitchenStatus` alone.** As written, `KitchenStatus` is non-null only because `RestoOrderRound.ReleaseCore` is the only place that sets it (`EnterKitchenQueue`, called in the release loop) — so, *today*, filtering on `KitchenStatus IN (Pending, Acknowledged, Ready)` already happens to exclude every Draft-round item (their `KitchenStatus` is always null) and every Voided-round item (`VoidWhole()` only runs on a Draft round, which never has a non-null `KitchenStatus` to begin with — confirmed by reading `RestoOrderRound.VoidWhole`'s guard). That means the current behavior is correct, but only as a *side effect* of an invariant that lives in a different file. An explicit `AND r.Status == RestoOrderRoundStatus.Released` in both the read query and the transition core's `WHERE` makes the rule self-documenting at the point that actually matters for KDS access, instead of leaning on an invariant from `RestoOrderRound` that a future change could silently break without anything here failing loudly. Added to both (Section 3.1, 3.2).

### 1.4 O9 needs no open register session — also by design, not a gap

Spec 8.4 lists which operations require "the caller to hold an open register session on the order's branch": opening, adding items, adding rounds, releasing rounds, settling. O9 is not on that list, and the operations table (6.1) marks its locks as "none." A kitchen display is a standalone screen, not a POS till logged into a register session — this milestone must not add a session check that the spec never asked for.

### 1.5 Authorization is pure role, not grant-or-approval — unlike the three M4 actions

Spec 8.5: *"Role-level capability for KDS transitions (M5). No behavior in M2. `UserPermissionGrantService` continues to restrict grant targets to Cashier; no change needed in M2."* There is no resolver, no grant, no approval flow for O9 — just a role check. This is simpler than `RestoItemVoid`/`RestoOrderCancel`/`RestoUnpaidClose` (M4), which all go through a grant-or-approval resolver. **The gap today:** `KitchenStaff` is not a member of `PosRoles` (`[Owner, Admin, Manager, Cashier]`), so there is currently no policy in the app that a `KitchenStaff` token can pass for anything Resto-related. M5 needs a new policy whose role list actually includes `KitchenStaff`.

### 1.6 A spec-9 test that only becomes writable now

Section 9 (M2's own testing requirements) lists: *"Void conditional-update race: a KDS transition races a void; exactly one wins, and waste is decided from the state that actually won."* `VoidItemAsync`'s conditional claim was built in M2 to survive this race, but there was nothing to race against until O9 exists. This is the first point in the project where that specific test can actually be written, and it is in scope for M5 (Section 6).

### 1.7 Item-level void after PAYO settlement — confirmed intentional scope, not a gap

An earlier draft of this section called `VoidItemAsync`'s `RequireOpen(order)` guard (blocking item-level void once a PAYO order is `Settled`) a "latent gap." **Correction: it isn't one.** It matches the approved first-release scope exactly: whole-line item void is only available before settlement; once a sale is paid, the only void path is a full-sale void through `VoidSaleService`. Supporting a paid item-level void would need a separate payment-adjustment design (partial refund of one line within an already-completed Sale) that was never proposed or approved. The guard stays exactly as it is — nothing to relax, here or later, without a new product decision.

This section is kept only because the investigation into it led directly to Section 1.8's real finding.

### 1.8 A real gap, found while confirming 1.7: a voided Sale's tickets were never excluded from the KDS

Checking what *does* happen to an in-progress kitchen ticket when its Sale is voided — not item-level void (1.7), but a full-sale void through the unmodified `VoidSaleService` on a Resto sale, which the spec explicitly allows (R9: *"The order stays Settled. Void does not reopen the order. Food was served; a new order is required."*) — surfaced a real omission in the read/write filters drafted above:

`VoidSaleService` never touches `RestoOrder` at all (confirmed by reading it — no `RestoOrder` reference anywhere in the file). So after voiding a Resto sale, the order stays exactly `Settled`, per R9. But Section 3.1/3.2's original `WHERE o.Status IN (Open, Settled)` has no idea the linked `Sale` was voided — it would keep admitting that ticket to both the active feed and every further O9 transition. A kitchen could keep progressing (`Acknowledge → Ready → Served`) a ticket for a sale that no longer exists, with nothing to stop it.

**Fix, confined entirely to M5's own new files:** for a `Settled` order, also require `Sale.Status == Completed` (via `o.SaleId`) — `Open` orders have no `SaleId` yet, so they're unaffected. Added to both `RestoKdsQueries` (the feed) and `RestoKdsTransitionCore.EligibleItems` (every transition). Once the Sale is voided, the item is excluded from the next feed poll, and any further transition attempt on it returns `409 RestoKdsTransitionConflict` (not `404` — the item still exists and is in branch; it's simply no longer eligible). Confirmed load-bearing with a mutation test: reverting the check made the new test (Section 6) fail exactly as expected, then restored.

**What this does and does not guarantee — stated honestly, not oversold:** M5 is polling-based by design (no push notifications to a KDS screen). This fix guarantees the ticket **cannot be progressed any further** the instant its Sale is voided, and that it **disappears on the kitchen's very next poll**. It does not guarantee the kitchen is notified *instantly* — there is necessarily up to one poll interval where a screen that already rendered the ticket might still display it, unacted-upon, until its next refresh. No push/alert mechanism exists in this milestone's design, and adding one is a frontend/M7-or-later concern, not an M5 backend gap.

## 2. API surface and authorization

### 2.1 New policy: `KdsOperate`

A pure role-claim policy, no resolver — matching Section 1.5. Role set (**D1, approved**): `[Owner, Admin, Manager, Cashier, KitchenStaff]`. `InventoryStaff` and `Viewer` stay excluded, matching every other Resto policy's exclusion of roles with no operational reason to touch an order.

### 2.2 Endpoints — a new, separate route root

`api/resto/kds`, not nested under `api/resto/orders/{id}/...`. Reasoning, not just preference: O9 never addresses an order by id (the KDS screen only ever knows item ids, from its own polling feed), carries no `RowVersion` body (there is nothing to compare against — no lock, no aggregate loaded), and is gated by a different policy (`KdsOperate`, not `PosOperate`). Folding it into `RestoOrdersController` would mean every other action on that controller's class-level `[Authorize(Policy = PosOperate)]` no longer describes the whole controller.

| Endpoint | Policy | Purpose |
|---|---|---|
| `GET api/resto/kds/tickets` | `KdsOperate` | Polling read: active tickets, optionally filtered by `stationId`; branch-scoped; keyset-paged (same `RestoKeysetPageDto<T>` shape as M3). |
| `POST api/resto/kds/items/{itemId}/acknowledge` | `KdsOperate` | O9: `Pending → Acknowledged`. |
| `POST api/resto/kds/items/{itemId}/ready` | `KdsOperate` | O9: `Acknowledged → Ready`. |
| `POST api/resto/kds/items/{itemId}/served` | `KdsOperate` | O9: `Ready → Served`. |

**Request/response shape for the three POSTs:** no body needed (no `RowVersion`, no reason, no approval — O9 carries none of that). Response: `200` with the updated ticket row on success; `404` if the item doesn't exist or is outside the caller's branch scope (the existing 404-not-403 convention — never reveal a resource across a branch boundary); `409 RestoKdsTransitionConflict` (Decision D2) if the conditional update affected zero rows for any other reason — already voided, already moved past this state (a double-tap, or another screen got there first), or the order is no longer `Open`/`Settled`.

### 2.3 Branch and station scoping

- **Branch:** `IBranchAccessResolver.AssignedBranchIdAsync()` — Owner/Admin: tenant-wide (optional `branchId` filter on the read); everyone else (including `KitchenStaff`): their own `User.BranchId` only, same mechanism as every other Resto branch check.
- **Station:** a plain request filter on the read endpoint (`?stationId=`). `RestoStation` has no link to a user account anywhere in the schema — there is no "my assigned station" concept, so station filtering is query-only, not identity-based.

## 3. Design

### 3.1 The read query: active tickets

`RestoKdsQueries.ActiveTicketsPageAsync` (new, `Application/Resto`, alongside `RestoReleaseQueries`) — item-level rows (one per `RestoOrderItem`, not per order), joined through `RestoOrderRounds` to `RestoOrders`, and left-joined to `RestoTables` for a readable table name, same join shape M3's `RestoReleaseQueries.TicketRow` already uses:

```
WHERE i.TenantId = @tenant
  AND i.VoidedAtUtc IS NULL
  AND r.Status = Released                                 -- explicit, not inferred from KitchenStatus (Section 1.3 correction)
  AND i.KitchenStatus IN (Pending, Acknowledged, Ready)   -- Served items drop off the feed
  AND (o.Status = Open
       OR (o.Status = Settled
           AND (o.SaleId IS NULL OR EXISTS (SELECT 1 FROM Sales s WHERE s.Id = o.SaleId AND s.Status = Completed))))
                                                           -- a voided Sale excludes the order's tickets too (Section 1.8)
  AND (@stationId IS NULL OR i.StationId = @stationId)
  AND (@branchScope IS NULL OR o.BranchId = @branchScope)
ORDER BY i.CreatedAtUtc, i.Id
```

**Not the same query as M3's unacknowledged-ticket alert, deliberately kept separate:** M3's `RestoReleaseQueries.UnacknowledgedPageAsync` serves a reconciliation alert (only `Pending` items, only past an age threshold, for ops monitoring). M5's feed serves an active kitchen queue (`Pending` **and** `Acknowledged` **and** `Ready`, no age filter, for a screen a cook is looking at right now). Merging them would couple two different consumers to one query's filter list for no benefit.

**Row shape** (`RestoKdsTicketDto`, new): `ItemId, OrderId, RoundId, RoundNumber, BranchId, StationId, StationName, ProductName, VariantName, Quantity, KitchenNote, KitchenStatus, ReleasedAtUtc (the round's), AgeSeconds, Modifiers (IReadOnlyList<RestoModifierDto>, reusing the existing M2 DTO), TableId, TableName, DisplayLabel` — enough for a KDS card without a second round trip. `TableId`/`TableName` come from the left-joined `RestoTable` (Bill-Out only — null for Pay-as-you-order, which shows its `DisplayLabel` counter name instead). `RoundNumber` (added per review — a raw `RoundId` guid tells a cook nothing; "Round 2" does).

### 3.2 The write core: one conditional `ExecuteUpdateAsync` per transition

`RestoKdsTransitionCore` (new, internal static, `Application/Resto`), one method per transition (the `SET` clause differs per transition — different timestamp/actor columns — so three small methods share a helper for the common `WHERE`, rather than one parametrized method hiding three different column sets):

```csharp
internal static async Task<RestoKdsTransitionOutcome> AcknowledgeAsync(
    ITenantDbContext db, Guid tenantId, Guid itemId, Guid? branchScope, Guid userId, DateTime now, CancellationToken ct)
{
    var affected = await EligibleItems(db, tenantId, itemId, branchScope, RestoKitchenStatus.Pending)
        .ExecuteUpdateAsync(s => s
            .SetProperty(i => i.KitchenStatus, RestoKitchenStatus.Acknowledged)
            .SetProperty(i => i.AcknowledgedAtUtc, now)
            .SetProperty(i => i.AcknowledgedByUserId, userId)
            .SetProperty(i => i.UpdatedAtUtc, now), ct);

    return affected > 0 ? RestoKdsTransitionOutcome.Transitioned : await ClassifyFailureAsync(db, tenantId, itemId, branchScope, ct);
}
```

`EligibleItems` is the shared `IQueryable<RestoOrderItem>` with the `VoidedAtUtc IS NULL`, `r.Status == Released` (Section 1.3 correction), `KitchenStatus = @expected`, order-status + Sale-eligibility (Section 1.8 correction), and branch-scope filters (Section 3.1's `WHERE`, without the station filter, which only applies to the read side). `ClassifyFailureAsync` runs only on the zero-rows path, to decide 404 vs 409 — it re-reads the item **through the same branch scope**, so a cross-branch item still reports 404, never leaking existence across a branch it shouldn't be visible in (the same discipline Section 2.2 names). A ticket excluded specifically because its Sale was voided also lands on this same 409 path, correctly — the item exists and is in branch, it's simply no longer eligible.

No explicit transaction: this is one statement, and nothing else needs to commit atomically with it (unlike settlement or void, which touch multiple tables). No explicit aggregate lock: per Section 1.3 (and its wording correction), this is the point of O9's design, not an omission — the `UPDATE` still takes its own ordinary row lock, same as any SQL write.

**Correction found during review — the success response must not be built from the same filter as the active feed.** `ExecuteUpdateAsync` returning `affected > 0` means the transition *already committed* — at that point, building the `200` response by re-running (a single-row version of) the Section 3.1 active-feed query would be wrong: marking an item `Served` is the one transition that, by design (D3), makes the item **stop matching** `KitchenStatus IN (Pending, Acknowledged, Ready)`. A response-builder that reused that filter would find zero rows for the very call that just succeeded, and could report a misleading failure for a write that already committed. The fix: a separate, filter-free lookup (`RestoKdsQueries.GetTicketRowAsync(db, tenantId, itemId)` — by id and tenant only, no `KitchenStatus`/`VoidedAtUtc`/round-status/order-status restriction at all) is what builds the `200` body, always, regardless of which status the item ends up in. The same rule covers a second case the review raised: if some *other* write races in between the commit and this read (e.g. another screen immediately progresses the same item further, or a void lands right after), the response-builder must still just report whatever is current — it never re-validates or re-throws for a transition that already committed successfully.

### 3.3 `IRestoKdsService` — the request-scoped wrapper

Resolves tenant and branch scope, calls the query/core functions above, maps `RestoKdsTransitionOutcome` to the HTTP-facing exception (`NotFoundException`/`ConflictException`), and projects the ticket row for a `200` response via the filter-free lookup above (never the active-feed query). **Also checks the caller's own role before doing anything else** — `_currentUser.Role is not (Owner, Admin, Manager, Cashier, KitchenStaff) → ForbiddenAppException`, the same defense-in-depth M4 added to `UpdateRestoServiceTypesAsync`. My first draft of this plan argued O9 didn't need this because its role list is "just whoever the policy already says, with no resolver to narrow further" — the review correctly pushed back: that's an argument for why the check is *simple*, not for skipping it. The point of the M4 precedent is that a direct service call (a future internal job, a refactor that drops the controller attribute, a test that bypasses HTTP) must not silently succeed for an unauthorized role just because today's only caller happens to be gated. Applied consistently here too.

## 4. Ordered tasks

### Task 1 — `KdsOperate` policy
**Files:** `src/Negosio.Api/Authorization/AuthorizationPolicies.cs`.
- Add `KdsOperate`, registered with a new role array (Decision D1) or an inline list — `[Owner, Admin, Manager, Cashier, KitchenStaff]`.
- **Acceptance:** `dotnet build`.

### Task 2 — Contracts
**Files:** new `src/Negosio.Application/Resto/RestoKdsContracts.cs`.
- `RestoKdsTicketDto` (Section 3.1's row shape, reusing `RestoModifierDto` from `RestoOrderContracts.cs`).
- No request DTOs for the three POSTs (no body).
- **Acceptance:** builds; no behavior yet.

### Task 3 — Read query and service (GET)
**Files:** new `src/Negosio.Application/Resto/RestoKdsQueries.cs`, new `src/Negosio.Application/Resto/RestoKdsService.cs` (interface + `ListActiveTicketsAsync`), DI registration in `DependencyInjection.cs`.
- Keyset-paged (same pattern as `RestoReleaseQueries`/`KeysetPage<TRow,TKey>`), `limit` default 50 / cap 200, branch-scoped, optional `stationId`, explicit `Round.Status == Released` (Section 1.3/3.1).
- Also add `RestoKdsQueries.GetTicketRowAsync(db, tenantId, itemId)` here — the filter-free single-row lookup Section 3.2 needs for POST responses (no `KitchenStatus`/round/order-status restriction).
- **Acceptance:** a focused test against a few seeded items in different stations/branches/statuses returns exactly the expected set and order.

### Task 4 — Write core and the three transitions
**Files:** new `src/Negosio.Application/Resto/RestoKdsTransitionCore.cs`, extend `RestoKdsService.cs` with `AcknowledgeAsync`/`MarkReadyAsync`/`MarkServedAsync`.
- `ExecuteUpdateAsync`-based, per Section 3.2, including the explicit `Round.Status == Released` filter. New error code `RestoKdsTransitionConflict` (`ErrorCodes.cs`, appended to the existing Resto block).
- Each service method starts with the role check from Section 3.3 (`Owner`/`Admin`/`Manager`/`Cashier`/`KitchenStaff` only), before calling the core.
- A successful transition (`affected > 0`) builds its `200` response via `GetTicketRowAsync` (Task 3), never by re-running the active-feed filter — the fix for the `Served`-item response case in Section 3.2.
- **Acceptance:** each transition's happy path and its two failure modes (404, 409) pass in isolation before wiring the controller; a direct service-method call (no HTTP) from an unauthorized role (e.g. `Viewer`) throws `ForbiddenAppException` on its own, without the controller attribute's help.

### Task 5 — Controller
**Files:** new `src/Negosio.Api/Controllers/RestoKdsController.cs`.
- `[Authorize(Policy = AuthorizationPolicies.KdsOperate)]` at the class level (Section 2.2's separate route, so this is the controller's *only* policy, unlike `RestoOrdersController`'s mix).
- **Acceptance:** `dotnet build`; manual-shape check against the matrix in Section 2.

### Task 6 — Tests
**Files:** new `tests/Negosio.IntegrationTests/Resto/RestoKdsTests.cs`, reusing `RestoTestBase`.
- Read: station filter, branch filter/scope, status-set filter (`Served`/voided/not-yet-released items excluded), round-status filter (a Draft round's item, which has no `KitchenStatus` yet, does not appear — proves the Section 1.3 correction, not just the pre-existing `KitchenStatus IS NULL` side effect), order-status filter (an `UnpaidClosed` order's leftover `Ready` item does not appear), paging.
- Each transition: happy path (`Pending→Acknowledged→Ready→Served`); illegal jump (e.g. `Pending→Served` directly) → 409; re-running an already-done transition → 409; a voided item → 409 (not 200 — the item is gone from the kitchen's perspective); cross-branch item → 404; **cross-tenant item → 404, as its own explicit test** (a token from an unrelated tenant, same pattern as M4's `RestoAuthorizationTests`, not inferred from the branch case — per review).
- **`Served` response is not swallowed by the active-feed filter (Section 3.2 correction):** mark an item `Served` → assert the `200` response itself still reports the ticket correctly, even though a follow-up `GET /tickets` call no longer lists it. This is the direct test for the fix in Section 3.2.
- Role matrix: `KitchenStaff` succeeds; `Owner`/`Admin`/`Manager`/`Cashier` succeed (**D1**); `InventoryStaff`/`Viewer` → 403 at the endpoint, **and** → `ForbiddenAppException` calling the service method directly (Section 3.3's service-level check, Task 4's own acceptance criterion already covers the direct-call half; this test covers the HTTP half).
- **No register session required:** a `KitchenStaff` token with no open session anywhere in the tenant still performs O9 successfully — the direct proof for Section 1.4.
- **The spec-9 race (Section 1.6), redesigned per review into two deterministic orderings rather than an uncontrolled `Task.WhenAll`:**
  - Fixture, corrected per review: an **open** Bill-Out order with a round that has been **released** (not settled — settling first would make every subsequent void attempt fail `RestoOrderNotOpen` before it ever reaches the conditional claim, per the Section 1.7 finding; that would make the "race" meaningless, since void never even gets there).
  - **Void-first ordering:** release the round (item `Pending`) → void the item directly → assert `200`, **no waste** (`Pending` is not consumed), `KitchenStatus` still `Pending`, `VoidedAtUtc` set → then call `Acknowledge` on the same item → assert `409 RestoKdsTransitionConflict` (it's already voided). This ordering needs no concurrency tooling: calling void before any KDS transition *is* the "void moved first" interleaving, deterministically.
  - **KDS-first ordering:** release the round (item `Pending`) → call `Acknowledge` to completion (succeeds, `KitchenStatus = Acknowledged`) → then void the same item → assert `200`, **waste charged for one unit** (`Acknowledged` counts as consumed per the waste policy), `VoidedAtUtc` set. This is the "kitchen moved first" interleaving — void's conditional claim reads the *current* state and charges waste accordingly, which is the spec's actual invariant ("waste is decided from the state that actually won"), proven without needing to force a race inside `VoidItemAsync`'s own retry loop specifically — what matters observably is that the **final state is correct for whichever order the two operations actually happened in**, and both orders are now covered, deterministically, with no flakiness risk.
  - A third, supplementary test runs both calls via real `Task.WhenAll` concurrency (no forced ordering) and asserts the **disjunction** of the two outcomes above (branching on whatever the final state turns out to be, then checking that branch's invariant) — a cheap extra confidence check under genuine concurrent load, not a replacement for the two deterministic tests above.
- **The Section 1.8 fix, verified directly:** settle a Bill-Out order with a released, acknowledged item, void its Sale through `VoidSaleService`, then assert (a) the item no longer appears on the next `GET tickets` call, and (b) a further transition attempt on it returns `409 RestoKdsTransitionConflict`, not `404` (the item still exists and is in branch; it's simply no longer eligible). Confirmed load-bearing with a mutation test.
- **Acceptance:** all of the above pass.

### Task 7 — Full-suite regression
- Unit and integration suites, full run. Confirm no change touches `RestoOrderService`, `RestoSettlementService`, `PayoRoundReleaseCore`, the M3 worker, or `VoidItemAsync` (the race test only adds a new test, not a code change to void).
- Update `handover.md` and the status file.

## 5. Decisions (approved as recommended)

| # | Question | Decision |
|---|---|---|
| D1 | Does `KdsOperate` include `Cashier`? | **Yes.** |
| D2 | One consolidated `RestoKdsTransitionConflict` for every non-404 failure (voided / wrong state / order inactive), or three distinct codes? | **Consolidated,** returned as HTTP `409`. |
| D3 | Do recently-`Served` items stay on the feed briefly (a "bump bar" grace window)? | **No, not in M5.** Served items drop off the active feed immediately (Section 3.1); revisit at M7 if wanted. |

## 6. What this milestone deliberately does not touch

- No new migration — every column O9 needs already exists from M1.
- No change to `RestoOrderService`, `RestoSettlementService`, `PayoRoundReleaseCore`, the M3 worker, or `VoidItemAsync` — the race tests (Task 6) exercise `VoidItemAsync`'s existing conditional claim, they do not modify it. The Section 1.8 fix (excluding a voided Sale's tickets) lives entirely inside M5's own new files (`RestoKdsQueries`, `RestoKdsTransitionCore`) and does not touch `VoidSaleService` either.
- Section 1.7's item-level-void-after-settlement behavior is confirmed intentional (approved first-release scope), not a gap — no change proposed, here or elsewhere, without a new product decision on payment adjustment.
- No frontend work, no Staff Permissions UI change for `KitchenStaff` (that role already exists; nothing new to grant — Section 1.5).
- M6 (reporting/receipts) and M7 (frontend) are untouched.

## 7. Implementation

D1–D3 approved, six review corrections applied above. Proceeding with Tasks 1–7 in order on `resto_pos_m5`, running focused tests during implementation and the full backend suite at the end. Nothing is committed, merged, or pushed without explicit instruction.
