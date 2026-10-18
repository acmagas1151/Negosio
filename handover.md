# Handover Summary

_Generated: 2026-10-17 — current as of `master` @ `6bb8baf`, pushed to `origin/master`._

## Project Context

- **Project:** Negosio — a multi-tenant retail/POS management platform (registers, inventory, staff, delivery/pickup fulfillment, reporting, and a restaurant service flow, RestoPOS, in progress across milestones M1–M7).
- **Tech stack:**
  - Backend: .NET 9 / ASP.NET Core Web API / EF Core 9 / SQL Server (LocalDB). Modular monolith: `Api → Infrastructure → Application → Domain`. Database-per-tenant (separate Platform DB + one DB per tenant, per-request connection routing). JWT auth with role-based policies (Owner/Admin/Manager/Cashier/InventoryStaff/KitchenStaff/Viewer). Currency fixed to PHP.
  - Frontend: React 19 / TypeScript (strict) / Vite / React Router 7 / TanStack Query v5 / Tailwind v4 / Recharts.
- **Working directory:** `C:\Users\Ace\Documents\Negosio`. Git repo on `master`, working tree clean, in sync with `origin/master`.
- **Full project history** lives in `C:\Users\Ace\Desktop\negosio-status.md` (phases #1–#19). This file covers only the most recent work in depth.

## Current Task

RestoPOS Milestone 6 is **committed on branch `resto_pos_m6`** (`f093009` code, `018805a` flake note), not merged, not pushed; `master` == `origin/master` == `6bb8baf`. **M7 Stage 1 (frontend foundations) is implemented and verified but UNCOMMITTED** on the same branch — see its entry below. M7 Stages 2-9 are proposed only (spec rev 3: `docs/superpowers/specs/2026-10-17-restopos-m7-frontend-design.md`). No merge, push or migration has happened.

## RestoPOS milestone status (per design spec `docs/superpowers/specs/2026-09-28-restopos-design.md`)

| Milestone | Scope | Status |
|---|---|---|
| M1 | Domain entities + migration only, no behavior | Done, merged, pushed |
| M2 | Order lifecycle services: open/round/release/item/void/cancel, settlement, unpaid closure, Return prohibition | Done, merged, pushed |
| M3 | PAYO release reliability: shared release core, background worker, pending/unacknowledged list endpoints | Done, merged, pushed |
| M4 | Authorization hardening (endpoint-level policies for the three Resto permissions) + branch service-type flag enforcement at the API boundary | Done, merged, pushed |
| M5 | KDS: polling read API, station filtering, conditional-update guard | Done, merged, pushed |
| M6 | Reporting/receipts: additive Resto report methods, receipt modifier rendering | **Done; committed on `resto_pos_m6` (`f093009`); not merged/pushed** |
| M7 | Frontend: menu/modifier picker, order taking, bill/settlement, unpaid-closure screen, KDS view, Staff Permissions UI for the three new permissions | Not started |

## Completed Work (most recent first)

### M7 Stage 2 — backend setup/menu/board/order-list/stock-check/settlement-hardening (B1–B10): PLAN REVISED (rev 2), nothing implemented
Plan: `docs/superpowers/plans/2026-10-17-restopos-m7-stage2-backend.md` (rev 2, 14 tasks). Review corrections applied: DB-level name uniqueness (D-23) with in-migration duplicate guards + read-only preflight SQL; branch from the **committed Stage 1 tip** (Stage 1 is still uncommitted, so execution is blocked until commits are authorized); settlement fixtures use exact-cover amounts and the plan states `PaymentResolver` allocates sequentially (reorders replay only if they resolve identically); concurrent-mismatch and replay-after-session-close/branch-authorization tests; stock check has purposes (Settlement/UnpaidClosure) and is not applicable to non-open orders; scoped pagination cursors (foreign cursor = 400, status-changed anchor valid); station impact reuses the extracted M5 KDS eligibility; atomic bulk assignment (D-28). **One migration `AddRestoProductStationsAndNameUniqueness` is only *authored* in the plan, never applied without explicit instruction.** Hazard: `appsettings.Development.json` has `Database:MigrateOnStartup: true` — do not run the dev API on that branch (or set `Database__MigrateOnStartup=false`). Existing tests deliberately touched: the multi-station `RestoKdsTests` case and the pending-migration count in `TenantMigrationTests` (6→7). Real-API Stage 1 permissions round trip and full-stack walkthroughs stay pending.

### RestoPOS M7 Stage 1 — frontend foundations (implemented, verified, COMMITTED on `resto_pos_m6` in three commits; unpushed)
Frontend only; no backend change, no migration. Plan: `docs/superpowers/plans/2026-10-17-restopos-m7-stage1-foundations.md`.
- **Scoped teal Resto theme:** `.theme-resto` token overrides in `index.css` (accent `#25B5AC` decorative only; buttons/links/focus `#0F766E`, 5.47:1; mint `#E6F7F5` selection), `RestoThemeScope` + `useThemeClass`, `Badge tone="brand"`. The shared `Modal` re-applies the theme class to its own body-level portal (no container, so nothing clips), proven by a real Resto->Retail in-app navigation after which a Retail modal is still blue. A Vitest guard checks the palette, the WCAG ratios and that the Retail `@theme` blue scale is untouched.
- **Staff Permissions fix:** the modal now sends all nine flags and gained a Restaurant group (void a sent item / cancel an order / close an unpaid bill). Before this, any save from the six-flag UI silently revoked Resto grants (the backend PUT is full-replace; verified in `StaffController`). Verified by the stub request body (all nine booleans, untouched Resto grants preserved). **Not run against the real API** (it would write to the dev database); covered by the unit-tested request builder plus the controller code reading.
- **Return hidden for Resto sales** in Sale detail and the POS return lookup (`isReturnAllowedForOrigin`, `RESTO_RETURN_NOTE`); the server stays authoritative.
- **Capability keys** `resto:operate`, `resto:kds`, `resto:setup`, `resto:menu:write` (mirroring `PosOperate`, `KdsOperate`, branch-owned setup, Owner/Admin-only tenant-wide definitions); `BranchDto` + staff types gained the missing backend fields; `/restaurant` placeholder route (no nav entry, DEV-only theme preview).
- **Two shared-Modal fixes discovered by the new strict verification (scope note — both are behaviour changes to every dialog):** (1) focus restoration was broken whenever the dialog's content took focus on mount (the Modal recorded the wrong element as the return target, so focus fell to `<body>` after close) — fixed by capturing the previously focused element in the render that opens the dialog; the baseline run recorded this as a failing check, the changed code passes it. (2) a tall dialog overflowed the locked page so its title and Save button became unreachable (the new Restaurant group made this visible; the old modal was already 770px in an 800px viewport) — the panel is now capped to the viewport with fixed header/footer and a scrolling body. Both verified at 1280x800 and 1024x768.
- **Tooling:** `tools/visual/` (isolated ports 5571/5573/9335, runner refuses busy ports and kills only what it started; stub API with fixtures for Sales, Sale detail, Staff, Products, Reports; strict CDP scenes; pixel diff). The POS Returns lookup **is** exercised in the browser (Retail sale can start a return; Resto sale cannot; guard removal makes the check fail). The rest of the POS terminal (cart/checkout/payment) is not covered by the visual run.
- **Verification:** unit-test harness (Vitest 5.0.5, Vite 8 compatible) 21/21; `tsc -b` clean; `vite build` OK; oxlint only the pre-existing `PosTerminal.tsx` refs warning; strict visual/behaviour run on isolated ports 90/90 (includes the POS Returns lookup check, mutation-tested); Retail screens pixel-identical (6 of 7; the 7th, the permissions modal, differs only by the 2px viewport clamp). Backend suite not re-run (frontend-only stage, per the plan).
- **Deferred to first consumer:** Resto API types/clients (Stage 4), nav entries (Stage 3), KitchenStaff redirect + KDS-only nav (Stage 7).

### RestoPOS Milestone 6 — reporting and receipt modifiers (committed on `resto_pos_m6` as `f093009`; not merged or pushed)
Branched from `master` @ `6bb8baf`. Inside the existing projects, no new projects, **no migration**. Nothing committed, merged or pushed.
- **Three additive report endpoints** under `api/reports/resto/` (`ReportsView` roles; Manager forced to own branch; branch + period filters only): `sales` (Pay-as-you-order / Bill-Out / **Unattributed** rows, voids, payment methods, integrity counts), `unpaid-closures` (paged; "unpaid bill value" = frozen net of non-voided released items, never revenue), `waste` (paged per (branch, variant), labelled inventory-tracked products only; no cross-variant total; no waste cost). Code: `ReportsService.Resto.cs` (the service is now `partial`; **existing KPI methods untouched**), `ReportsContracts.cs`, `ReportsController.cs`.
- **Metric rules:** sales dated by `CreatedAtUtc`, voids by `VoidedAtUtc`, closures by `UnpaidClosedAtUtc`, waste by the movement time, all Asia/Manila via `ReportPeriodResolver`. Totals are computed from the Sale rows themselves; service type comes from the RestoOrder->Sale link. The schema has **no unique index on `RestoOrders.SaleId`** (deferred, decision D-8), so a Resto sale with a missing or duplicate order link is reported as `Unattributed` and counted in `IntegrityIssues` - revenue can never be lost. `Payment.Amount` is the amount *applied* (change excluded), so the sum of payments equals net sales.
- **`Origin` on sale detail** (`SaleDetailDto.Origin`, required, string-serialized; frontend `SaleOrigin`). List and receipt payloads unchanged. Hiding the Return action is M7.
- **Modifier snapshots:** `ReceiptModifierDto` appended (optional) to `ReceiptLineDto` and `SaleItemDto`; one extra query via `SaleModifierLoader` (no Include). Menu rename/disable/delete never changes a receipt. The unit price already includes per-unit deltas, so `ReceiptPage.tsx` shows `+ Group: Option` with a muted **"incl. +X/unit"** label and changes no amount. Retail/old sales have an empty list and render identically. Text is rendered as React text (verified literal). Sale-detail modifier UI is M7.
- **Tests:** 20 `RestoReportsTests` + 10 `SaleOriginAndModifierTests` (30 new), fixture `RestoReportTestBase`. Cover both service types, rounds, modifiers, discount, split tender, cash overpay, void-day attribution, Manila midnight boundaries, missing/duplicate links, unpaid/waste, per-(branch, variant) reconciliation, deterministic paging with ties, role/branch/tenant isolation, and Overview reconciliation (Overview net = Resto net + Retail net).
- **Verification (this session):** unit **257/257**; integration **477/478**. The one failure is `DeliveryReceiptConcurrencyTests.Two_concurrent_mark_delivered_calls_on_the_same_delivery_only_one_succeeds`. Investigated: it also failed 1 of 12 runs of its class on clean `master` (`6bb8baf`) and 1 of 8 on the M6 build, and passed 20/20 when that single test was looped; M6 does not touch the delivery code. Conclusion: **pre-existing flaky test, independent of M6** - not fixed here. `tsc` clean, `npm run build` OK, `oxlint` only the pre-existing `PosTerminal.tsx` ref warning. Receipt visual check at Mm58 and Mm80 (headless Chrome): modifier rows wrap, no horizontal overflow, `<b>`/`<script>` names literal, voided banner intact, retail markup identical with or without the field.
- **Not done / deferred:** unique index on `RestoOrders.SaleId` (D-8); waste cost; cancelled-order counts; all report screens and sale-detail modifier UI (M7).

### RestoPOS Milestone 5 — Kitchen Display System (KDS)
Committed as `6bb8baf` on `resto_pos_m5`, fast-forward merged into local `master`, pushed.
Built inside the existing projects, no new projects, no new migration (M1 already added every column O9 needs).
- **New route, separate from `RestoOrdersController`:** `api/resto/kds` (`RestoKdsController`), gated by a new `KdsOperate` policy (Owner/Admin/Manager/Cashier/KitchenStaff — the first policy in the app that includes `KitchenStaff`). `GET tickets` (polling feed, keyset-paged, branch- and station-scoped) plus `POST items/{itemId}/acknowledge|ready|served` (O9).
- **O9 is deliberately different from every other Resto write:** no explicit aggregate lock (no `UPDLOCK,HOLDLOCK` on the order), no client RowVersion, no register-session requirement — matching spec 6.1/6.3/8.4 exactly. Each transition is one conditional `EF Core ExecuteUpdateAsync` (`RestoKdsTransitionCore`), reusing the same private-setter-property pattern already proven by `InventoryPosting.DeductForSaleAsync`. Zero rows affected is classified as 404 (missing/cross-branch) or a single consolidated `409 RestoKdsTransitionConflict` (voided, wrong state, or the order no longer `Open`/`Settled`).
- **The spec-9 void/KDS race, writable for the first time:** `VoidItemAsync`'s conditional claim was built in M2 to survive exactly this race, but O9 didn't exist to race against until now. Two deterministic orderings plus a supplementary real-concurrency test prove waste is always decided from whichever state actually won.
- **Item-level void after PAYO settlement is confirmed intentional, not a gap:** `VoidItemAsync`'s `RequireOpen` guard blocking item void once a PAYO order is `Settled` matches the approved first-release scope exactly (whole-line void before settlement; full-sale void only, via `VoidSaleService`, after payment). An earlier draft of this plan mis-called this a latent gap; corrected after a second review pass. Nothing changed here.
- **A real gap found while confirming the above, and fixed:** a full-sale void (not item void) on an already-released Resto ticket surfaced that `VoidSaleService` never touches `RestoOrder` at all — per spec R9, the order deliberately stays `Settled` after its Sale is voided. The KDS feed and every O9 transition originally had no idea the linked Sale had been voided, and would have kept admitting and progressing that ticket indefinitely. Fixed by requiring the linked Sale to still be `Completed` whenever the order is `Settled`, in both `RestoKdsQueries` and `RestoKdsTransitionCore` — entirely within M5's own new files, no change to `VoidSaleService` or `RestoOrderService`. A voided-sale ticket now disappears from the next feed poll and gets `409 RestoKdsTransitionConflict` (not `404`) on any further transition attempt. Guarantees the ticket can't be progressed further; does not guarantee instant kitchen notification, since M5 is polling-based by design (no push).
- **Service-level role check**, consistent with M4's `UpdateRestoServiceTypesAsync` — not relying solely on the endpoint policy.
- **Seven corrections applied across two review passes, before and during implementation:** an explicit `Round.Status == Released` filter (not just inferred from `KitchenStatus`); the race-test fixture redesigned to an open Bill-Out order with a released round (settling first would make void fail before it ever raced); the service-level role check above; the `200` response for a transition built from a filter-free lookup, never the active-feed query (so marking an item `Served` doesn't look like a failure just because it then leaves the feed); a readable table name and round number added to the DTO, plus an explicit cross-tenant test; a wording fix ("no explicit aggregate lock," not "no lock at all" — the `UPDATE` still takes its own row lock); and the voided-Sale exclusion above.
- **Tests:** unit 257/257; integration 447/448 on the full run (the one failure is the pre-existing `DeliveryReceiptConcurrencyTests` flake, confirmed 14/14 in isolation, unrelated). 23 new in `RestoKdsTests`, including both deterministic race orderings, the supplementary concurrent one, the full happy-path lifecycle, illegal/repeated transitions, every read filter, paging, the DTO content check, the full role matrix, no-session-required, cross-branch/cross-tenant isolation, and the voided-Sale exclusion. Two separate fixes confirmed load-bearing with mutation tests: reverting either makes its corresponding test fail, as expected.

### RestoPOS Milestone 4 — authorization hardening and branch service-type settings
Committed as `b7fa51a` on `resto_pos_m4`, fast-forward merged into local `master`, pushed (as part of the `6bb8baf` push). Built inside the existing projects, no new projects, no new migration (the two branch flags already existed from M1).
- **Three dedicated endpoint policies** (`RestoItemVoid`, `RestoOrderCancel`, `RestoUnpaidClose`), same role set as `PosOperate` (Owner/Admin/Manager/Cashier) — matching the `FulfillmentCancel`/`RefundManage` precedent: a sensitive, resolver-governed action gets its own named, pinned gate even when today's role list is identical to the broader operate policy. Finding: the role-level denial of KitchenStaff/InventoryStaff/Viewer was already correct before this milestone (via the class-level `PosOperate` policy) — M4 added the explicit per-action gate and, more importantly, the missing tests.
- **Branch Resto-service-type settings**, new: `PUT /api/branches/{id}/resto-service-types` (`RestoServiceSettingsManage` policy — Owner/Admin any branch, Manager their own only via `IBranchAccessResolver`, **plus a redundant service-level role check**, not just the endpoint policy). Both flags required in the request body (`required` properties) — omitting one is a 400, never a silent disable. Read: the two flags added to the existing `BranchDto` (`GET /api/branches` list + `GET /api/branches/{id}`), visible to every authenticated role, same exposure as `IsActive`/`ContactNumber`.
- **Enforcement at order creation:** unchanged — `RestoOrderService.OpenAsync` already checked the branch flags correctly from M2 (derives the branch from trusted context, not raw request input). M4's job here was proving it with tests, not changing it.
- **Disabling a service type never strands an existing order:** proved directly, not just argued — an order opened before a flag is disabled still completes every remaining step (add round/item, release, void, settle, cancel, unpaid-close) and, for Pay-as-you-order, is still released by both the manual action and the M3 background worker after the flag is off. The flag is read in exactly one place (`OpenAsync`); nothing else in the Resto lifecycle or the M3 worker consults it.
- **Draft-item void needs no special permission** (spec 8.1) — confirmed consistent with the code (`VoidItemAsync`'s resolver call is conditional on `KitchenStatus` being non-null) and added the missing test; an earlier draft of the M4 plan had mis-described this as an unconditional resolver call, caught and corrected during review before implementation.
- **Tests:** unit 257/257; integration 425/425 (one pre-existing `DeliveryReceiptConcurrencyTests` flake under full-suite load, confirmed passes 14/14 in isolation — unrelated to this work). New: `RestoAuthorizationTests` (25 — the full grant/approval/wrong-branch/cross-tenant/cross-branch/unrelated-role/draft-item matrix for all three sensitive actions), `RestoServiceSettingsTests` (9), `RestoServiceTypeEnforcementTests` (7 — enabled/disabled creation plus five separate disable-mid-flight exit paths: settlement, cancel, unpaid-close, manual PAYO release, worker PAYO release).
- **Files touched:** `AuthorizationPolicies.cs`, `RestoOrdersController.cs`, `BranchContracts.cs`, `BranchManagementService.cs`, `BranchQueryService.cs`, `BranchesController.cs` — nothing in `CheckoutService`, `VoidSaleService`, `ReturnService`, `RestoOrderService`, `RestoSettlementService`, or the M3 worker.

### RestoPOS Milestone 3 — PAYO release reliability and reconciliation
Committed as `9c8131d` on `resto_pos_m3`, fast-forward merged into `master`, pushed.
- **Shared release core** (`PayoRoundReleaseCore`): the only place a round transitions to `Released`. Used by both the manual release action and the worker. Locks the sale's register session, then the order (same order as settlement and void). The linked sale must still be `Completed` under the lock, so a voided sale is never released.
- **Background worker** (`PayoReleaseWorker`, API host `BackgroundService`): visits each active tenant on its own. A failing tenant is logged and backed off (exponential, in-memory); other tenants still run in the same cycle. A failing order gets the same treatment and does not block later orders.
- **Cross-cycle resume cursor** (`PayoReleaseCursorStore`): a real starvation bug was found and fixed here — without it, a page budget of 10 pages per cycle that ran into a head full of permanently refused orders would have hidden every later order forever, every cycle. The cursor persists in memory across cycles and only resets once a full pass reaches the end. Confirmed with a mutation test (reverting the fix makes the starvation test fail).
- **Endpoints:** `GET api/resto/orders/pending-releases` and `.../unacknowledged-tickets`. Keyset-paged (limit 50, cap 200), branch-scoped. The unacknowledged threshold is applied server-side; clients never send a time.
- **Config** `Resto:Reconciliation` (poll interval, release grace, batch size, alert threshold, backoff cap), bound through `IOptions` with `ValidateOnStart`.
- **Tests:** unit 257/257; integration 384/384, including restart recovery, concurrent duplicate releases, manual/automatic races, sale-eligibility, tenant isolation, a failing tenant not blocking a healthy one, per-order failure isolation (real constraint-violation failure), mid-batch cancellation and recovery (real row-lock block), and the starvation fix (mutation-tested).
- **Limitation (accepted):** backoff and the resume cursor are in-memory and reset on restart. The database stays the source of truth, so a restarted worker just starts over from the head of the queue.

### RestoPOS Milestone 2 — order lifecycle backend
Committed as `1020a3c` on `feature/resto_pos`, fast-forward merged into `master`, pushed. Built inside the existing projects, no new projects.
- **Orders:** open (Pay-as-you-order and Bill-Out, the latter needs a table), rounds, release, item add/void (whole-line, KDS-race-safe conditional claim), cancel. Line-level discounts only, set at add-time. Modifier summaries persisted on `SaleItemModifiers`.
- **Settlement** (`RestoSettlementService.SettleAsync`): locks the caller's register session, then the order. Totals from frozen line amounts. Creates one `Sale` with `Origin = Resto`, deducts stock once, marks the order `Settled`. Idempotent on `SettlementRequestId`.
- **Unpaid closure** (`RestoSettlementService.UnpaidCloseAsync`): Bill-Out only, needs ≥1 released round. No Sale or payment. Consumed items recorded as waste.
- **Returns on Resto sales are rejected** server-side (`ReturnNotAllowedForResto`).
- **Endpoints:** `api/resto/orders` (open, get, rounds, release, items, items/{id}/void, cancel, settle, unpaid-close).
- **Migration:** `20261006045817_AddRestoM2Lifecycle`, additive.
- **Permissions:** `RestoItemVoid`, `RestoOrderCancel`, `RestoUnpaidClose` grants (Staff Permissions API — grant toggles exist, but endpoint-level policy enforcement is M4's job).
- **Bug fixed along the way:** `SqlUniqueViolation.ExtractIndexName` read the table name instead of the index name from the SQL Server error message, so duplicate-key mapping never matched for several callers. Fixed in the shared helper.

### RestoPOS Milestone 1 — domain + migration only
Branch `feature/resto_pos`, merged and pushed. Nine new entities under `src/Negosio.Domain/Entities/Resto/`, six enums, `Sale.Origin`, two `Branch` service-type flags (`SupportsPayAsYouOrder`, `SupportsBillOut`, both default off), one migration. No services, no API, no UI.

### Earlier work (see status file for full detail)
Testing-round fixes (`03c9ee7`, `83f3d99`, `26643ce`), Reports + Fulfillment Polish, Fulfillment-cancel authorization, Fulfillment recovery/void fixes + Reports Phase C, Delivery + Pickup Fulfillment whole-sale model.

## Current State

**Verified on `resto_pos_m6` (M6 committed; M7 Stage 1 uncommitted on top):**
- Build: 0 errors. Backend unit: **257/257**. Backend integration: **477/478** (the failure is the pre-existing `DeliveryReceiptConcurrencyTests` mark-delivered flake - see the M6 entry; it also fails on clean `master`).
- Frontend: `tsc` clean, `npm run build` OK; receipt rendering visually verified at both thermal widths.

**Git state:**
- `master` == `origin/master` == `resto_pos_m5` == `6bb8baf`. Current branch **`resto_pos_m6`** is 2 commits ahead (`f093009` M6, `018805a` flake note) and carries **uncommitted M7 Stage 1** work (frontend only, under `web/negosio-web`: `package.json`/lock, `tsconfig.node.json`, `vitest.config.ts`, `src/index.css`, `src/theme/*`, `src/components/ui/{Modal,Badge}.tsx`, `src/lib/{returns,staffPermissions,useCan,contrast}*`, `src/api/types.ts`, `StaffPermissionsModal.tsx`, `SaleDetailPage.tsx`, `PosTerminal.tsx`, `App.tsx`, `src/pages/resto/RestoHomePage.tsx`, `tools/visual/*`) plus untracked docs (M7 spec, Stage 1 plan, wireframes). **Nothing committed for M7.**
- Branches kept (standing preference — don't delete after merge): `feature/resto_pos`, `resto_pos_m3`, `resto_pos_m4`, `resto_pos_m5`, `worktree-restopos-domain`, `worktree-reports-fulfillment-polish`.

**Local dev databases:**
- `20261006045817_AddRestoM2Lifecycle` is applied to all 40 tenant databases mapped in local `Negosio_Platform` (`(localdb)\MSSQLLocalDB`, server key `default`). M3 added no schema changes, so no further migration is pending from M2/M3.
- 14 `Negosio.BrunosCafe_*` databases exist on disk but are not mapped in `TenantDatabases` — orphans from earlier runs, deliberately left untouched. Deleting them needs the user's confirmation.
- Test accounts (from earlier seeding): `owner@testco.com` / `TestPass123!` (Owner) and `cashier@testco.com` / `CashierPass123!` (Cashier), "Demo Test Co" / Main Branch.

**Open items (carried over, not touched by RestoPOS work):**
- Possible duplicate sale-number race across registers — code review says it cannot happen (atomic per-branch counter). Waiting on a repro from the user.
- `Branch` and `DeliveryReceipt` contact-number fields only validate length, not format (same gap already fixed on the tenant business-contact field). Candidate follow-up.
- Keyboard accessibility on the clickable register-session-detail row (mouse-only today).

## Important Decisions

- **Authorization pattern is standardized** across the app: Owner/Admin/Manager act directly; a Cashier needs a per-user grant or live Manager/Admin/Owner approval; the approver is persisted. Applies to Void, Return, Discount, Open cash drawer, Fulfillment-cancel, Cash In/Out, and the three Resto permissions (service-level from M2, endpoint-level policies from M4).
- **A sensitive action gets its own named authorization policy even when its role set is identical to a broader one already in use** (`FulfillmentCancel`/`RefundManage` precedent, now also `RestoItemVoid`/`RestoOrderCancel`/`RestoUnpaidClose`). The resolver, not the policy's role list, is what actually narrows a Cashier down to grant-or-approval.
- **A write path checks its own role, not just the endpoint's `[Authorize]` policy** (`BranchManagementService.UpdateRestoServiceTypesAsync`, matching every Resto resolver's own first check) — defense in depth, not redundancy to remove.
- **RestoPOS lock order is always register session, then order** (settlement, void, and the M3 release core all follow this) — never the reverse, to avoid deadlocks.
- **The M3 starvation fix matters for M4+ too:** any future per-tenant background scan should use the same cross-cycle-cursor pattern, not just an in-cycle advance.
- **Don't delete branches after merging** (standing user preference, reconfirmed twice).
- **Commit/push/merge only when asked.** Every merge and push in M1–M3 was an explicit user instruction, given per-milestone, not a standing blanket approval.

## Files to Review

- `src/Negosio.Application/Resto/RestoKdsTransitionCore.cs` — the three O9 conditional updates.
- `src/Negosio.Application/Resto/RestoKdsQueries.cs` — the active-ticket feed and the filter-free single-row lookup (the Section 3.2 fix).
- `src/Negosio.Api/Authorization/AuthorizationPolicies.cs` — the four M4 policies plus M5's `KdsOperate` (the first to include `KitchenStaff`).
- `src/Negosio.Application/Branches/BranchManagementService.cs` — `UpdateRestoServiceTypesAsync`, the M4 settings write path.
- `src/Negosio.Application/Resto/PayoRoundReleaseCore.cs` — the one place a round releases.
- `src/Negosio.Application/Resto/RestoOrderService.cs` — order lifecycle (open/round/item/void/cancel). Item void after PAYO settlement is confirmed intentional (M5 plan Section 1.7) — not a gap, nothing to change here.
- `src/Negosio.Application/Resto/RestoKdsQueries.cs` + `RestoKdsTransitionCore.cs` — the voided-Sale exclusion (M5 plan Section 1.8): `VoidSaleService` never touches `RestoOrder`, so a voided Resto sale's tickets had to be excluded explicitly here.
- `docs/superpowers/specs/2026-09-28-restopos-design.md` — the design spec; M6 (reporting/receipts) is the next milestone to read.
- `docs/superpowers/plans/2026-10-17-restopos-m6-reporting-receipts.md` — M6's plan (implemented; sections 1-6 describe the verified design).
- `src/Negosio.Application/Reports/ReportsService.Resto.cs`, `src/Negosio.Application/Sales/SaleModifierLoader.cs`, `web/negosio-web/src/pages/ReceiptPage.tsx` — the M6 code.
- `C:\Users\Ace\Desktop\negosio-status.md` — full history across all phases.

## Next Steps

1. Await the user's instruction on M7 Stage 1 (commit) and on Stage 2 (backend setup APIs B1-B10; **the B5 migration is authored but never applied without explicit instruction**). Decisions recorded in the M7 spec: D-2 allow disabling with impact warning, D-19 enforce station mapping server-side, D-20 keep non-negative stock (stock corrections via the existing audited adjustment), D-21 settlement hardening with an exact payload-comparison rule, D-22 Owner/Admin-only tenant-wide menu definitions.
   Optional follow-ups: D-8 unique index on `RestoOrders.SaleId` (migration, needs approval); investigate the `DeliveryReceiptConcurrencyTests` mark-delivered flake (pre-existing, `docs/known-issues/`).
2. The open items below (duplicate sale-number repro, contact-number validation, keyboard accessibility) are small, standalone follow-ups that don't block RestoPOS.

## Prompt for Next Claude Session

```
I'm continuing work on Negosio, a multi-tenant retail POS platform (.NET 9 / EF Core 9 / SQL Server backend, React 19 / TypeScript / Vite frontend). Read C:\Users\Ace\Documents\Negosio\handover.md for the most recent state. Full history is in C:\Users\Ace\Desktop\negosio-status.md.

Before doing anything else:
1. Run `git status` and `git log -3`. Expect master == origin/master == 6bb8baf; branch resto_pos_m6 at 018805a with uncommitted M7 Stage 1 frontend work. If that's not true, stop and tell me.
2. Do not commit, push, or merge without asking me first. Do not delete any branch after merging.

Then: [describe the next plan — e.g. "RestoPOS Milestone 4: authorization hardening and branch service-type flags" or describe something else entirely].
```
