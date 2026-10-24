# RestoPOS M7 — Stage 3: Setup UI (plan for review)

> **Status: DECISIONS D-29..D-34 RESOLVED (below); IMPLEMENTED on `resto_pos_m7_stage2` working tree (uncommitted) — see "Execution record" at the end.** Original text follows. Nothing is committed, merged or pushed by this plan, and no migration is applied to a persistent database.
> **Depends on:** Stage 1 (committed: theme scope, Modal, `resto:*` capabilities, BranchDto flags) and Stage 2 (implemented, uncommitted on `resto_pos_m7_stage2`: the setup APIs). Spec: `docs/superpowers/specs/2026-10-17-restopos-m7-frontend-design.md` §2, §5, §6, §7.1, Stage 3 row of §8, and decisions D-2, D-19–D-23.

**Goal:** An Owner/Admin can configure a restaurant end to end (service types, tables, stations, modifier groups and options, product attachments, product-to-station assignment) and a Manager can run their own branch's part of it — with copy that says exactly what the backend really does, a checklist of what still blocks ordering, and shared definitions shown read-only (with an explanation) to anyone who cannot edit them.

**Out of scope for Stage 3:** ordering, the table board, settlement, KDS, reports (Stages 4–8). Stage 3 adds no backend change; if the plan below finds a backend gap it is listed under "Gaps found", not fixed silently.

## 1. What the backend gives the UI (as built in Stage 2)

| Screen need | Endpoint | Who can call it |
|---|---|---|
| Branch service-type flags (read) | `GET api/branches` (`supportsPayAsYouOrder`, `supportsBillOut`) | everyone; branch-scoped users see only their branch |
| Branch service-type flags (write, full replace) | `PUT api/branches/{id}/resto-service-types` | Owner/Admin any branch; Manager own branch |
| Tables | `GET/POST api/resto/tables`, `PUT {id}` rename, `POST {id}/deactivate|reactivate`, `GET {id}/impact` | list: POS roles; writes + impact: Owner/Admin/Manager (Manager own branch only) |
| Stations | same shape under `api/resto/stations`; list also open to KitchenStaff | writes + impact: Owner/Admin/Manager |
| Modifier groups/options | `GET api/resto/modifier-groups` (POS roles); `POST`, `PUT {id}` rename, `POST {id}/deactivate|reactivate`, `POST {id}/options`, `PUT {id}/options/{optionId}`, option `deactivate|reactivate` | writes: **Owner/Admin only** |
| Product attachments | `GET api/resto/products/{productId}/modifier-groups` (Owner/Admin/Manager); `PUT` full replace | write: **Owner/Admin only** |
| Station assignment | `GET api/resto/branches/{branchId}/station-assignments` (paged; `search`, `state`, `page`, `pageSize`), `…/summary`, `PUT …/products/{productId}/station` (`stationId: null` clears), `POST …/station-assignments/bulk` (atomic) | Owner/Admin/Manager (Manager own branch) |
| Product list for attachments | existing `GET api/products` (`catalogApi`) | existing |

Rules the UI must not contradict (all verified in Stage 2 tests): group selection type is immutable after creation; names are unique case-insensitively (tables/stations per branch, groups per tenant, options per group → `409 …_NAME_TAKEN`); disabling never deletes and never strands an open order or live ticket; an inactive group cannot be newly attached; an inactive station cannot be newly assigned; a station of another branch is a 400; `AssignedDisabled` (explicit mapping to a disabled station) is **not** the same as `Unassigned`; with exactly one active station, unmapped products use it as a dynamic default (nothing persisted); bulk assign is all-or-nothing and a `409 RESTO_STATION_ASSIGNMENT_CONFLICT` means nothing changed.

## 2. Routes, navigation and access

| Route | Screen | Capability | Notes |
|---|---|---|---|
| `/restaurant/setup` | Setup hub: branch picker, finish-setup checklist, links | `resto:setup` | Owner/Admin/Manager |
| `/restaurant/setup/service-types` | Per-branch Pay-as-you-order / Bill-Out switches | `resto:setup` | Manager: own branch only |
| `/restaurant/setup/tables` | Tables | `resto:setup` | |
| `/restaurant/setup/stations` | Stations (+ single-station warning) | `resto:setup` | |
| `/restaurant/setup/assignments` | Product → station assignment | `resto:setup` | |
| `/restaurant/setup/menu` | Modifier groups/options + product attachments | `resto:setup` to view, `resto:menu:write` to edit | Manager sees it read-only with an explanation |

- Branch is chosen with a `?branchId=` URL param (Owner/Admin: a picker; Manager/Cashier: fixed to their branch and the picker is replaced by a label). The URL param is validated against `GET api/branches`; an unknown id falls back to the first branch.
- **Navigation:** a single "Restaurant setup" entry (capability `resto:setup`) under the Settings group in `lib/nav.ts`, visible to Owner/Admin/Manager **regardless of business type** (spec §5: how a tenant turns Resto on). No Restaurant operating group yet (that arrives with Stage 4). `RestoHomePage` (Stage 1 placeholder) links to setup for users who have `resto:setup`.
- All pages sit inside `DashboardLayout` with the page body wrapped in `RestoThemeScope` (the Stage 1 pattern); modals inherit the theme through the Stage 1 `Modal` change.
- `RequireCapability` guards every route; a role without the capability gets the existing forbidden view. KitchenStaff/InventoryStaff/Viewer never see the entry.

## 3. Client architecture (new files)

| File | Purpose |
|---|---|
| `api/restoTypes.ts` | DTOs/enums mirroring `RestoSetupContracts.cs` exactly (string enums as the API serializes them). Separate from `types.ts` per spec D-16 |
| `api/restoSetup.ts` | `restoSetupApi`: tables, stations, modifiers, attachments, assignments; reuses `apiRequest` and `qs` |
| `lib/restoErrors.ts` | One map from backend error codes to user messages (`RESTO_TABLE_NAME_TAKEN`, `RESTO_STATION_NAME_TAKEN`, `RESTO_MODIFIER_GROUP_NAME_TAKEN`, `RESTO_MODIFIER_OPTION_NAME_TAKEN`, `RESTO_STATION_BRANCH_MISMATCH`, `RESTO_STATION_INACTIVE`, `RESTO_STATION_ASSIGNMENT_CONFLICT`, `RESTO_MODIFIER_GROUP_NOT_FOUND`, `BRANCH_FORBIDDEN`, 403/404 generic) plus the field-error mapping already used by `formErrors.ts` |
| `lib/restoQueryKeys.ts` | Key factory `['resto', tenantId, branchId, 'setup', kind, …params]`; tenant-wide kinds (modifier groups, attachments) omit the branch |
| `lib/restoSetupChecklist.ts` | **Pure** function: `(branches, tables, stations, summary) → checklist items` (what blocks ordering and why) — unit-tested |
| `lib/restoSetupCopy.ts` | The disable/impact wording as pure functions of the impact DTO — unit-tested so the copy cannot drift from the rules |
| `hooks/useRestoBranch.ts` | Resolves the working branch from `?branchId=`, the branches list and the user's role |
| `components/resto/setup/*` | `RestoSetupTabs`, `BranchPicker`, `SetupChecklist`, `NamedListManager` (shared by tables and stations), `ServiceTypesPanel`, `ModifierGroupsPanel`, `ModifierGroupModal`, `OptionRow`, `ProductAttachmentsModal`, `StationAssignmentTable`, `SingleStationWarningModal`, `ReadOnlyNotice` |
| `pages/resto/Setup*.tsx` | One thin page per route above |

Conventions reused, not reinvented: `usePagedQuery` for the paged assignment table (URL-synced filters/page), `Table`, `Modal`, `ConfirmDialog`, `Badge` (tone `brand` for Resto states), `useToast`, `useCan`, `ErrorState`/`SkeletonText`, `EmptyState`. Mutations replace nothing locally: they invalidate the specific setup keys and rely on the returned DTO. No optimistic updates (these are admin screens; correctness over speed).

## 4. Screens and behaviour

### 4.1 Hub + finish-setup checklist
Shows, for the chosen branch, items computed by `restoSetupChecklist` from real reads: service types enabled (at least one), ≥ 1 active table (only if Bill-Out is enabled), ≥ 1 active station, products without a usable station (`UnassignedCount` and `AssignedDisabledCount` from the summary — a single-station default counts as fine), and a read-only hint when modifier groups exist but none is attached. Each item states *why it blocks ordering* and links to the fixing screen. Loading, error (retry) and "nothing configured yet" states are explicit; the checklist never claims "ready" while any read failed.

### 4.2 Service types
Two switches; Save sends **both** flags (the endpoint is full replace). Copy: "Turning a type off only stops new orders of that type at this branch. Orders already open can still be completed." Manager: editable only for their own branch (the picker is fixed); Owner/Admin any branch. A server 403/`BRANCH_FORBIDDEN` is shown plainly. Disabling the only enabled type is allowed but shows the checklist warning immediately.

### 4.3 Tables and stations (`NamedListManager`)
List with name, state badge, branch; create, rename, disable/enable; filter (All/Active/Disabled). Names validated client-side for blank/100 chars, with the server's `409 …_NAME_TAKEN` mapped to the field. **Before disabling** the UI loads `…/impact` and shows the exact consequences:
- table: "This table has an open order. It stays open and can be completed, but no new visit can start here." / no open order: "No new visit can start here."
- station: "N draft items and M tickets still on the kitchen display stay as they are; no new items can be sent here. K products are assigned to it and will show as *assigned to a disabled station* until reassigned."
Enabling needs no warning. Stations additionally show the assigned-product count from impact on demand.

### 4.4 Single-station warning (stations)
When creating a station while the branch has exactly one active station **and** `RelyingOnSingleStationDefaultCount > 0`, a modal explains that adding the second station makes those N products unassigned until mapped, and offers: **Assign N products to "<existing>" and then add** (bulk call, then create — see D-30), **Add without assigning**, or **Cancel**. A bulk `409` shows "Nothing was changed" and stops before creating anything.

### 4.5 Product → station assignment
Paged table (name, category, station, state badge `Assigned` / `Assigned to a disabled station` / `Unassigned`, source "default" or "set") with search and a state filter, URL-synced via `usePagedQuery`. Per-row station select (active stations only; the row's current disabled station is shown but not selectable) and "Clear". A summary strip shows the counts; "Assign all unassigned to…" runs the atomic bulk with a confirm dialog that states the count and that nothing changes if it fails. With a single active station the table explains that the default applies and nothing needs to be set.

### 4.6 Modifier groups, options and attachments (`/restaurant/setup/menu`)
- **Groups panel:** list with selection type (shown, not editable after creation), option count, attached-product count, active state. Create group (name, Single/Multiple, optional initial options with price delta ≥ 0), rename, disable/enable, add/rename/re-price/disable options. Copy: "Changing a price or turning something off does not change orders already placed or sales already paid."
- **Attachments:** a product picker (search via the existing products list) opens `ProductAttachmentsModal` showing the product's attached groups with a *Required* toggle and Up/Down order buttons (keyboard-operable; no drag-only interaction), an "Add group" select listing only **active** unattached groups, and Remove. Save sends the full list (replace semantics). An attached group that has since been disabled stays listed with a "disabled" badge and can be kept or removed but not newly attached.
- **Read-only for Manager:** `resto:menu:write` absent ⇒ every control is replaced by the data plus a `ReadOnlyNotice`: "Shared menu options apply to every branch, so only an Owner or Admin can change them." The attachments view still loads (`GET` is allowed for managers).

### 4.7 States (every screen)
Skeleton while loading; empty states with a next-step button; error with retry that does not discard unsaved form input; forbidden via `RequireCapability`; a 404 on a row (deleted elsewhere/another branch) refreshes the list and says so. Buttons disable while a mutation is pending and dialogs cannot be closed mid-submit (the existing `Modal` pattern).

## 5. Tasks (ordered; each ends with its checks)

1. **Foundations** — `restoTypes.ts`, `restoSetup.ts`, `restoQueryKeys.ts`, `restoErrors.ts`, `useRestoBranch`, `RestoSetupTabs`, route + nav entry, `RestoHomePage` link. Unit tests: query-key scoping (tenant/branch), error-code mapping table-driven over every code, branch resolution (fixed for Manager, picker for Owner/Admin, invalid id falls back).
2. **Pure logic** — `restoSetupChecklist.ts` and `restoSetupCopy.ts` with table-driven Vitest cases (every checklist state; every impact wording incl. singular/plural and zero cases).
3. **Service types + hub/checklist** screens.
4. **Tables and stations** via `NamedListManager` (+ impact-driven disable dialog).
5. **Single-station warning** and the station creation flow.
6. **Station assignment** table, per-row set/clear, bulk.
7. **Modifier groups/options** panel and modals.
8. **Product attachments** modal and the Manager read-only mode.
9. **Verification pass** (below), docs (`handover.md`, status file, spec Stage 3 status), no commits.

## 6. Verification plan

- **Static:** `tsc -b`, `oxlint` (0 new warnings), `vite build`, `vitest run` (all existing 21 tests + the new ones).
- **Unit (Vitest):** query keys, error mapping, checklist, copy, branch resolution, plus the assignment-state labelling helper (`Assigned`/`AssignedDisabled`/`Unassigned`/source).
- **Browser (headless Chrome via `tools/visual`, isolated ports, strict assertions):** extend `stub-api.mjs` with fixtures for every setup endpoint (including 409 name-taken, impact variants, a failing bulk, a Manager and an Owner session). Scenes assert, failing when a selector or fixture is missing: Owner sees all controls; **Manager sees the menu screen read-only with the notice and no write buttons, and can edit tables/stations/assignments for their own branch only**; Cashier/KitchenStaff get the forbidden view; disable dialogs show the exact impact copy; the single-station warning appears only in the right state and the bulk-then-create sequence calls the stub in order; name-taken maps to the field; modal checks (Tab/Shift+Tab one step each and wrap, Escape, scroll lock, focus restore) on at least the attachments and warning modals; theme token actually in effect inside every modal; 1280×800 and 1024×768 fit checks (Save/footer reachable). Retail screenshots re-run as a no-regression set (the Stage 1 `retail-*` scenes must still pass).
- **Mutation test:** remove the `resto:menu:write` gate from the attachments modal and show the Manager read-only scene fails; restore it.
- **Not verifiable until the migration is applied to a persistent dev database (needs your explicit instruction):** real-API round trips for the new setup endpoints, and the pending Stage 1 permissions round trip. The stub encodes the Stage 2 contract as tested in the backend suite; the plan treats stub-only coverage as a stated limit, not proof of end-to-end behaviour.
- Reports: every failure reported as it happened, nothing described as passing that was not run.

## 7. Decisions (resolved by review; D-30 and D-32 clarified)

| # | Decision | Resolution |
|---|---|---|
| D-29 | Branch choice | `?branchId=` URL param with a picker for Owner/Admin and a fixed label for Manager. Refresh and shared links keep the context |
| D-30 | New station when products rely on the single-station default | **Accepted as two calls, with an explicit order and recovery — see "D-30 exact flow" below** |
| D-31 | Attachments entry point | Product picker + modal on the Restaurant menu setup screen |
| D-32 | Reordering | Up/Down buttons (accessible labels, disabled at the boundaries). **Clarified below** |
| D-33 | Navigation | One "Restaurant setup" entry under Settings; tabs inside |
| D-34 | Managers | Shared menu definitions read-only with an explanation; Managers still edit their own branch's tables, stations and assignments |

### D-30 exact flow (call order and recovery)
The bulk assignment targets the **existing** station (its id is known), so the order is not backwards: the products are pinned to the station that is *already* their default **before** the second station exists, so they never become unassigned.

Situation: the branch has exactly one active station `S1` and `N > 0` active products rely on the dynamic default (`summary.RelyingOnSingleStationDefaultCount > 0`).

1. **Warning dialog** (shown before anything is sent). It explains that today those N products go to `S1` only because it is the branch's single station; once a second active station exists they would have **no** station until assigned. Choices: **Assign N products to "S1", then add "<new>"**, **Add "<new>" without assigning** (the products become *Unassigned*, the checklist then flags them), **Cancel**. If the user chooses an option the dialog moves to the step view below; nothing has been sent before that.
2. **Step A — `POST …/station-assignments/bulk {stationId: S1}`** (atomic). Outcomes:
   - success (`assignedCount` may be less than N if some were assigned meanwhile — that is fine): continue to step B.
   - `409 RESTO_STATION_ASSIGNMENT_CONFLICT` ("nothing was changed"), any other error, or no network: **nothing changed and the station was not created.** The dialog stays on step A showing the reason with **Try again** and **Cancel**. Step B is never attempted.
3. **Step B — `POST api/resto/stations {branchId, name}`.** Outcomes:
   - `201`: done. The dialog reports both results ("N products assigned to S1; station <new> added") and closes on request.
   - `409 RESTO_STATION_NAME_TAKEN` / `400` validation: step A **stays done** (it is valid and harmless: those products were already going to S1). The dialog says exactly that — "Assignment saved. The station was not added: <reason>" — and returns to the name field with **Add station** (retries step B only; **step A is not repeated**) and **Close**.
   - network error / 5xx / timeout (outcome **unknown**): the dialog says it could not confirm whether the station was added, **re-reads the station list**, and if a station with that name now exists reports success, otherwise offers **Add station** again. It never claims success without having seen the station.
4. **Honest summary at all times.** The dialog shows a two-row progress list (Assign products → Add station) with each row in one of *waiting / working / done / failed / unknown*. "Done" is only ever shown for a row whose response (or re-read) confirmed it; full success needs both rows done. The branch's setup data is refetched after every terminal state.
5. If the user chose **Add without assigning**, only step B exists and the summary says N products are now unassigned.

### D-32 — what is reordered, and how it is persisted
Up/Down reorders **the modifier groups attached to one product** (the order the groups appear when that product is ordered). It does **not** reorder the options inside a group — options are ordered by creation time (Stage 2 decision D-25: no ordering column), so the UI offers no option reordering and says nothing that implies it.
Persistence is supported by the Stage 2 backend: `PUT api/resto/products/{productId}/modifier-groups` is a full replace whose items carry `displayOrder`; the service stores it on `ProductModifierGroup.DisplayOrder`, `GET` and the menu read return groups ordered by `DisplayOrder` then name, and the Stage 2 test `Updating_an_attachment_changes_required_and_order_in_place` proves a re-order persists. The UI sends contiguous `displayOrder` values `1..n` matching the on-screen order on every save.

## 8. Gaps found while planning (no backend change proposed unless you ask)
- There is no endpoint that lists *all* attachments across products; the attached-product count per group is available (`AttachedProductCount`) but "which products" needs a per-product read. Acceptable for Stage 3 (product-first editing); a group-first "where is this used" view would need a new read.
- The assignment list is per branch and active products only; inactive products are intentionally absent.
- Station impact needs `resto:setup` (not KitchenStaff), which matches who can disable stations.

## 9. Risks
- Shared `Modal`/`Badge` regressions → covered by re-running the Stage 1 Retail scenes.
- Copy drifting from real behaviour → copy is generated by tested pure functions of the impact DTOs, not hand-written per screen.
- Stub-only verification until the migration is applied to a persistent dev database; stated, not hidden.
- Large setup tenants: the assignment table is paged server-side; modifier groups are capped at 500 by the API (the UI shows a notice if the cap is reached).


---

## Execution record (2026-10-18)

**Built (frontend only, uncommitted):** routes `/restaurant/setup` (+ `/service-types`, `/tables`, `/stations`, `/assignments`, `/menu`) behind `resto:setup`; one "Restaurant setup" entry under Settings (not gated by business type); `api/restoTypes.ts`, `api/restoSetup.ts`; `lib/restoErrors|restoQueryKeys|restoBranch|restoSetupChecklist|restoSetupCopy|restoStationFlow|restoAttachments.ts`; `hooks/useRestoBranch.ts`; `components/resto/setup/*` (layout + tabs + branch bar, checklist, service types, named-list manager for tables/stations with impact-driven disable dialog, the D-30 station flow, assignment table + atomic bulk, modifier groups/options, product attachments modal with Up/Down ordering, read-only notice); six thin pages. The scoped Resto teal theme is used throughout (every screen inside `RestoThemeScope`; modals inherit it through the Stage 1 `Modal`).

**Checks run (all against the STUB API; no real API, no database, no migration):**
- `tsc -b` clean; `oxlint` 1 warning, the pre-existing one in `PosTerminal.tsx` (0 new); `vite build` ok; Vitest **54 passed** (the previous 21 + 33 new pure-logic tests: error mapping, query-key scoping, branch resolution, checklist rules, disable copy, the D-30 step/summary logic, attachment ordering).
- Stub-browser run `tools/visual/setup-scenes.mjs`: **231/231 checks passed** on the final code (after the follow-up below) (headless Chrome, isolated ports 5571/5573/9335). Covers: Owner overview/theme/nav; order-type save sends both flags; tables (duplicate name on the field, occupied vs free disable copy); the whole D-30 matrix (warning sent nothing; assign-then-add call order; assign failure leaves create unattempted and retry works; create failure after assign keeps the assignment, says so, and the retry does NOT repeat the bulk; unknown create outcome shows "Not confirmed" and a dropped response after success is recognised without a duplicate; "Add without assigning"; no warning with two stations); station-disable copy; assignment states incl. "assigned to a disabled station" vs "unassigned", disabled station not selectable, atomic bulk failure leaves server state untouched; modifier groups/options CRUD incl. client price validation; attachments (stored order, boundary buttons disabled, only active groups addable, full-replace PUT with contiguous display orders, order persisted across reload); Manager read-only menu (no write controls, no write requests made) while still editing own-branch tables/stations; branch picker + URL persistence + no stale data between branches; Cashier/KitchenStaff blocked; 1024x768 (no horizontal scroll, dialogs inside the viewport with footers reachable); full focus-trap/Escape/scroll-lock/focus-restore/theme-token contract on the table-disable dialog and attachments modal; Retail modal after leaving Resto still blue.
- Regression: the Stage 1 + Retail scenes `tools/visual/scenes.mjs` still **90/90**.
- Mutation tests (both caught, then restored): forcing `canWrite` true on the menu page fails the Manager read-only checks; letting the station flow continue to "create" after a failed assign fails six D-30 checks.

**Not verified (stated, not hidden):** any real-API behaviour of these screens (the stub encodes the contract the Stage 2 backend tests prove; it is not evidence about the real API); the Stage 1 permissions real-API round trip; the setup screens against a migrated persistent dev database. All remain pending until you instruct the migration to be applied there.

### Deviations from this plan
1. **Pure-logic tests live in one file** (`lib/restoSetup.test.ts`), not one file per lib, and include `restoStationFlow` and `restoBranch`, which the plan did not list as separate modules.
2. **First stub run: 177/185.** Four failures were stub artefacts (Chrome silently retried a POST whose socket the stub destroyed, hiding the simulated network failure — simulated failures are now a 504) and four were test bugs (`innerText` applies the badges' CSS upper-casing). No product defect was found by that run.
3. **Superseded by the follow-up below:** assignment paging and the attachments discard prompt are now covered in the browser.
4. **The tenant-wide menu screen still resolves a branch** (it needs the branch list to know the caller's context) but hides the branch bar.
5. **The station warning is computed from a fresh summary read at submit time**, not from cached data, so it cannot be stale.

### Follow-up (2026-10-18): pagination, discard confirmation, factual recovery wording
- **Assignment pagination (browser, stub):** 30 extra products added via `/__products/<n>`; page size, next/previous, `page` kept in the URL across reload, search/filter change resets to page 1, branch kept, bulk assign acts only on the checked rows, and an emptied last page shows "This page is now empty" with a "Go to the last page" button instead of the misleading "No products match".
- **Discard confirmation:** every exit from the attachments modal (Cancel, X, Escape, backdrop) asks "Discard your changes to <product>?" when edits are unsaved; "Keep editing" (default focus) returns, Escape on the question means keep editing, "Discard changes" closes and the server data is unchanged; a clean modal closes without a prompt. The question is inline in the same dialog (no nested dialog, so the focus trap is unchanged).
- **Factual station-recovery wording:** an uncertain create now says only what is known — "No response was received for adding “X”, and it is not in the station list right now. It may still be added, so check the list before trying again." (or "…the station list could not be checked, so it is not known whether it was added."). A reconciled create says "“X” is now in the station list. The confirmation did not reach this screen, so the list was checked." A name clash after an earlier unanswered attempt is treated as "landed" only if the name was absent when the dialog opened. Assign-unknown says it is not known whether it was applied and that the station was not added.
- **Checks (stub only):** stub-browser **231/231**; Retail/Stage 1 regression **90/90**; Vitest **54/54**; tsc, oxlint (only the pre-existing warning) and build clean. Mutation tests caught and restored: removing the discard guard fails the discard matrix; reverting the clash-reconciliation rule fails the recovery checks.
- Deviation 3 above is closed. Real-API acceptance remains pending.
