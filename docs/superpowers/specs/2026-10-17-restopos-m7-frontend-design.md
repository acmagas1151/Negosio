# RestoPOS Milestone 7 — Frontend Integration: Specification and Staged Plan

> **Status: rev 4 — decisions D-2, D-19..D-23 recorded; Stage 1 IMPLEMENTED, verified and committed (commits 4359dd3, 2458330 and the tooling/docs commit on resto_pos_m6; unpushed, see `plans/2026-10-17-restopos-m7-stage1-foundations.md`); Stage 2 (backend) IMPLEMENTED and uncommitted on resto_pos_m7_stage2 (migration authored, not applied); Stage 3 (setup UI) IMPLEMENTED against a stub API and uncommitted; Stages 4-9 remain PROPOSED.** Rev 3 text follows: approved with revisions; Rev 3 applies the review: Owner/Admin-only tenant-wide menu definitions; a fully specified station-assignment model (migration **approved as a design, not applied**); stock-shortfall recovery path (B10); unresolved-settlement handling plus server hardening (B9); KDS paging that never swaps a complete queue for a partial one; explicit disabled-station decision; Modal theming without a container; navigation that cannot strand orders or setup; per-stage test scope. No migration, commit, merge or push happens without explicit instruction.
> Wireframes: `docs/superpowers/specs/assets/m7-mockups/` (`table-service`, `counter-ordering`, `kds` — each as `.html` + rendered `.png`, 1280×800 landscape tablet).

**Goal:** A complete restaurant UI over the M1–M6 backend — setup, counter (Pay-as-you-order) and table (Bill-Out) service, modifiers, settlement, approvals, unpaid closure, kitchen display, recovery alerts, Resto reports, Return hidden for Resto sales — in a scoped teal theme, with Retail unchanged and blue.

**Out of scope (explicit):** offline order acceptance, split bills, table merge/transfer, reservations, QR ordering, bill-level discounts, partial-quantity voids, floor-plan drawing, kitchen printers, push/live updates, any Clinic/Diagnostic feature.

---

## 1. Verified current state

### 1.1 Git
`resto_pos_m6` @ `018805a` (M6 `f093009` + flake note), 2 commits ahead of `master`/`origin/master` @ `6bb8baf`. Not merged, not pushed. Working tree clean except this spec and its assets. All other branch refs untouched.

### 1.2 Frontend (verified in `web/negosio-web/src`)
| Area | Fact | Implication |
|---|---|---|
| Stack | React 19, TS strict, Vite, React Router 7, TanStack Query v5, Tailwind v4, lucide. Lint = oxlint. **No test runner.** **No polling anywhere** (`refetchInterval` unused) | KDS/alerts introduce polling; test approach is a decision (D-11) |
| Routing | Flat `protectedRoutes` + `RequireCapability` in `App.tsx`; `/pos` outside the dashboard layout | Same pattern for Resto; full-screen shells for service screens |
| Nav | `lib/nav.ts` + `Sidebar.tsx` (capability filter); `PosTopNav` has its own list. **`businessType` gates nothing** (display only) | Restaurant nav needs business-type gating (D-12) |
| Authorization | `useCan`/`useCapabilities` mirror backend role sets; no Resto capability; `KitchenStaff` exists as a role but **no reachable screen**; `PosOperate` excludes KitchenStaff, so a kitchen user cannot call `/api/pos/*` | KDS must not depend on POS context/session endpoints |
| API client | `api/client.ts` `apiRequest`, `ApiError{status,code,fieldErrors}`; per-domain modules; types monolithic in `api/types.ts` | New `api/resto*.ts` modules |
| Query keys | Unscoped (`['branches']`, `['sales']`…) but `queryClient.clear()` runs on logout (`AuthContext.tsx:30`); POS keys include `branchId` | Resto keys are tenant+branch scoped (§6.2) |
| Persisted client state | `posStorage` keeps an **opaque checkout-attempt id** under `tenant/branch/register/session` keys, never payment details | Same pattern for settlement/closure keys |
| Payment UI | `PaymentModal` is single-tender and entangled with delivery/pickup props | Resto gets its own `RestoPaymentModal` reusing `lib/pos` helpers + `PaymentMethodIcon`; Retail's modal is not edited |
| Approvals | `DiscountApprovalModal`/`VoidSaleModal`: approver email+password held in component state, retry the same call with `approval` attached | Reuse the convention (§6.5) |
| Reports | `ReportFilterBar`, `useReportFilters` (period/branch/register/cashier, URL-synced), tabbed `FulfillmentReportsPage` | Resto reports: branch+period only (M6 contract), same URL-sync convention |
| Receipts | `/sales/:id/receipt` (`ReceiptPage`) renders M6 modifier snapshots | Reused as-is |
| Theme | `index.css` `@theme` tokens; `primary-*` is the blue scale; 50 files use `primary-*` utilities, **0 hardcode blue/sky/indigo**; `Badge` tone is named `blue` | Token override re-skins everything |
| **Modal portal** | `components/ui/Modal.tsx` uses `createPortal` to `document.body`, with its own focus trap, Escape, body scroll-lock and focus restore | **A plain `.theme-resto` wrapper would NOT cover modals** → Modal wraps its own body-level portal in the active theme class (§2.2); its accessibility logic is untouched |
| Return | Offered in `pages/SaleDetailPage.tsx` (`canStartReturn`) and `components/pos/PosTerminal.tsx` (`returnTarget`); `SaleDetailDto.origin` now exists (M6) | Hide when `origin === 'Resto'`; server stays authoritative (`RETURN_NOT_ALLOWED_FOR_RESTO`) |
| **Existing hazard** | Staff Permissions modal PUTs 6 flags; backend request has 3 more Resto flags **defaulting to false** (`StaffContracts.cs:63-65`); TS types lack them | Saving permissions currently resets Resto grants. Fix first (Stage 1) |
| Types gap | TS `BranchDto` lacks `supportsPayAsYouOrder`/`supportsBillOut` | Stage 1 |

### 1.3 Backend rules that the UI must reflect (verified)
- **Service types:** `OpenAsync` enforces the branch flags (`RESTO_SERVICE_TYPE_NOT_ENABLED`) and `branch.IsActive`; **nothing else reads the flags**, so disabling a type blocks only new orders; existing orders stay fully operable (M4 tests).
- **Station:** `AddItem` rejects an inactive station (`RESTO_STATION_INACTIVE`). **No other code checks `IsActive`**: items already on a disabled station can still be released, appear on the KDS (the feed does not filter by station active), and be served. There is no guard against disabling a station that has draft items or live tickets.
- **Table:** only `OpenAsync` checks `IsActive`; an order already on a disabled table continues. One *Open* order per table is a DB constraint (`RESTO_TABLE_OCCUPIED`). Bill-Out requires a table; Pay-as-you-order must not have one.
- **Modifiers:** group/option must be active at add time (`RESTO_MODIFIER_OPTION_NOT_FOUND`), attached to the product, `Single` groups allow one option, required groups must be chosen (`RESTO_REQUIRED_MODIFIER_MISSING`). Deltas are ≥ 0 and per unit; the unit price sent to the bill already includes them. Snapshots are frozen; menu edits never alter existing items/receipts. Modifiers cannot be added after release.
- **Rounds:** Pay-as-you-order has **one** round (`RESTO_PAYO_SINGLE_ROUND`); Bill-Out has many. Items only enter a **Draft** round (`RESTO_ROUND_NOT_DRAFT`). There is **no endpoint to edit quantity/notes or void an empty round**; "remove" of an unsent line = whole-line void of a draft item (no permission needed; no waste). Kitchen note is set at add time only; discounts are line-level, set at add time (a Cashier without a grant gets `DISCOUNT_APPROVAL_REQUIRED` and retries with an approver; Owner/Admin/Manager apply directly).
- **Settlement:** locks the caller's own open register session on the order's branch (`RESTO_SESSION_REQUIRED`); Bill-Out settle refuses while any Draft round holds items (`RESTO_DRAFT_ROUNDS_PENDING`); idempotent on `SettlementRequestId`; payments may be several (`PaymentResolver`, cash change excluded from `Payment.Amount`); stock shortfall at settle → `INSUFFICIENT_INVENTORY` (nothing is checked when items are added).
- **After PAYO settle** the single round stays Draft until released (manual `rounds/{id}/release`, or the background worker). Release requires the sale still Completed (`RESTO_RELEASE_SALE_NOT_COMPLETED`).
- **Cancel** only with no Released round (`RESTO_ORDER_CANCEL_HAS_RELEASED_ROUND`); **unpaid close** only Bill-Out with ≥1 Released round (`RESTO_UNPAID_CLOSE_BILL_OUT_ONLY`, `…REQUIRES_RELEASED_ROUND`); item void/cancel/unpaid-close need grant or approval (`RESTO_*_APPROVAL_REQUIRED`).
- **Paid sale:** full-sale void only (`POST /api/sales/{id}/void`); the RestoOrder stays Settled; the sale's tickets leave the KDS feed on the next poll and any KDS action on them returns `409 RESTO_KDS_TRANSITION_CONFLICT`. Item-level void after PAYO settlement is intentionally not available.
- **KDS:** keyset-paged (`limit` ≤ 200, `nextAfterId`), oldest first; no register session; role-based (`KdsOperate`: Owner/Admin/Manager/Cashier/KitchenStaff); branch-scoped users are forced to their branch.
- **Settlement retries (verified in `RestoSettlementService`/`RestoOrderLocking`):** a retry **after** the first request committed replays the original Sale (existing test) — but it **ignores the retried payments entirely** (no comparison with what was recorded); a different key on a settled order → `RESTO_ORDER_ALREADY_SETTLED`. A same-key retry **while the first is still running** does not replay: after waiting on the order lock it fails the row-version check (`409 RESTO_ORDER_CONCURRENCY_CONFLICT`) or `RESTO_ORDER_NOT_OPEN`. So neither a "changed payments" retry nor an in-flight duplicate is handled the way a client needs (→ B9).
- **Stock:** `INSUFFICIENT_INVENTORY` at settlement/waste carries only a generic message (no item, no quantity) and rolls the whole transaction back; the order stays Open and intact. Nothing is checked when items are added or sent, so **Bill-Out food can be prepared and eaten before settlement fails**. Unpaid-closure waste uses the same guard, so it fails the same way when stock is short (spec decision D1: block).
- **Shared vs branch data:** `ModifierGroup`/`ModifierOption`/`ProductModifierGroup` are **tenant-wide** (entity docs); `RestoTable`/`RestoStation` are branch-owned. Managers are branch-scoped.
- **Business type** is fixed at registration; no endpoint changes it today.

---

## 2. Visual direction and theme

**Direction:** light turquoise/teal — white panels, subtle borders, pale mint selections, darker teal for buttons, dark readable text. Colour direction only: no external branding or login layout; Negosio's layout and components are kept. Clean table **cards** (no illustrations).

### 2.1 Tokens (verified contrast, WCAG 2.x)
| Role | Hex | Verified ratio | Use |
|---|---|---|---|
| Accent (turquoise) | `#25B5AC` | 2.54:1 on white; dark text `#0F172A` on it ≈ 7:1 | **Decorative/fill only** (brand dot, card edge, progress). Never text, never white-on-accent, never the focus ring |
| Button / link / focus | `#0F766E` | white on it **5.47:1**; as text/ring on white 5.47:1 | primary buttons, links, **focus ring** |
| Pressed/hover, text on mint | `#115E59` | white 7.58:1; on mint 6.86:1 | hover, small text on mint |
| Mint selection | `#E6F7F5` | `#0F766E` on mint 4.95:1; `#0F172A` 16.1:1 | selected card/row, draft round header |
| Mint border | `#99DFD8` / `#CCEFEB` | non-text | selected borders, chips |
| Semantic | success `#047857`, warning `#B45309`, danger `#B91C1C` | ≥ 4.8:1 on their light fills | unchanged from Retail |

Scale mapping onto the existing tokens under the Resto scope: `primary-50 #E6F7F5`, `100 #CCEFEB`, `200 #99DFD8`, `300 #66CFC6`, `400 #25B5AC`, `500 #0F766E` (focus ring uses 500), `600 #0F766E`, `700 #115E59`.
Existing app-wide note: `text-muted #94A3B8` is 2.56:1 — **not used for essential Resto information** (statuses, ages, totals).

### 2.2 Scoping mechanism
- A `RestoThemeScope` component renders `<div class="theme-resto">` and provides the theme class name through a small React context. Only Resto layouts/pages mount it. Retail and shared screens (Sales, Sale detail, Receipt, Reports other than Restaurant) never do, so they stay blue.
- `components/ui/Modal.tsx` reads that context and, when a theme class is present, wraps **its existing body-level portal output** in `<div class="theme-resto">` (CSS variables inherit through `position: fixed`). No container element is introduced, so overflow, `transform` or stacking contexts of the Resto layout can never clip or re-stack a dialog; the portal stays a direct child of `body` at `z-50`. Retail (no context) renders exactly as today. This is the one shared-component edit. **Stage 1 verifies on a Retail modal and a Resto modal:** focus moves in on open and is trapped (Tab / Shift+Tab), Escape closes, body scroll is locked and restored, focus returns to the trigger, and tall content scrolls inside the viewport.
- `Badge` gets an additive `tone="brand"` (same classes as `blue`) so Resto code does not say "blue" for a teal badge.
- Status is never colour-only: every status chip carries text and an icon (✓ Sent, ✎ Unsent, ○ Available, ● Open, ⊘ Disabled, ⏱ age, ✕ voided, ⚠ stale).
- Touch: ≥ 44 px targets on service/KDS screens (52 px on KDS actions), visible 3 px focus ring, logical tab order, arrow-key movement across table/menu card grids, Enter/Space activate, Esc closes modals.
- Layouts verified at 1280×800, 1024×768 (landscape tablet) and 1440×900.

---

## 3. Screen → endpoint coverage matrix

Legend: ✅ exists · ⚠ incomplete · ❌ missing (proposed backend task in §4).

| # | Screen / action | Endpoint(s) | Status | Notes |
|---|---|---|---|---|
| 1 | Branch service types (read) | `GET api/branches` (flags in `BranchDto`) | ✅ | TS type lacks the flags (Stage 1) |
| 2 | Branch service types (write) | `PUT api/branches/{id}/resto-service-types` | ✅ | Owner/Admin any branch, Manager own; both flags required |
| 3 | Tables: list / create / rename / enable-disable | — | ❌ B1 | entity only |
| 4 | Stations: list / create / rename / enable-disable | — | ❌ B2 | needed by setup **and** KDS filter (read open to KDS roles) |
| 5 | Modifier groups & options: CRUD, enable-disable | — | ❌ B3 | tenant-wide definitions → Owner/Admin writes only |
| 6 | Attach modifier groups to a product (required, order) | — | ❌ B4 | tenant-wide (affects every branch) → Owner/Admin writes only |
| 7 | **Product → station assignment** | — | ❌ B5 (**migration**) | `AddRestoItemRequest.StationId` is required but nothing defines the station for a product |
| 8 | Menu for ordering (price, stock state, station, modifiers) | `GET api/pos/catalog` has price/stock only | ⚠ → B6 | no modifiers, no station, N+1 otherwise |
| 9 | Table board with occupancy | — | ❌ B7 | |
| 10 | Active-order list / reopen after refresh | `GET api/resto/orders/{id}` only | ❌ B8 | counter orders have no table, so id-less resume is impossible today |
| 11 | Order detail (rounds, items, modifiers, summary, `rowVersion`) | `GET api/resto/orders/{id}` | ✅ | |
| 12 | Open order | `POST api/resto/orders` | ✅ | session must be the caller's own |
| 13 | Add round / add item (+modifiers, note, line discount) | `POST …/rounds`, `POST …/items` | ✅ | |
| 14 | Remove draft item | `POST …/items/{id}/void` | ✅ | no approval for draft |
| 15 | Send round (Bill-Out) / release (PAYO) | `POST …/rounds/{id}/release` | ✅ | |
| 16 | Preview bill | `RestoOrderDto.summary` | ✅ | server totals only |
| 17 | Settle (one bill → one Sale) | `POST …/settle` | ✅ | idempotency key required |
| 18 | Void released item | `POST …/items/{id}/void` | ✅ | grant or approval |
| 19 | Cancel order | `POST …/cancel` | ✅ | only before any release |
| 20 | Unpaid closure | `POST …/unpaid-close` | ✅ | Bill-Out, ≥1 released round |
| 21 | Void a paid Resto sale | `POST api/sales/{id}/void` | ✅ | |
| 22 | Sale detail origin / modifiers | `GET api/sales/{id}` | ✅ | M6; UI not yet |
| 23 | Receipt | `GET api/sales/{id}/receipt` | ✅ | M6 |
| 24 | KDS feed | `GET api/resto/kds/tickets` | ✅ | keyset paged |
| 25 | KDS transitions | `POST api/resto/kds/items/{id}/acknowledge|ready|served` | ✅ | 409 on conflict |
| 26 | Pending releases / unacknowledged tickets | `GET api/resto/orders/pending-releases`, `…/unacknowledged-tickets` | ✅ | class policy `PosOperate` (no KitchenStaff) |
| 27 | Resto reports | `GET api/reports/resto/{sales,unpaid-closures,waste}` | ✅ | M6; no TS module yet |
| 28 | Staff Resto permission grants | `PUT api/staff/{id}/permissions` (9 flags) | ✅ backend / ⚠ TS | TS lacks 3 flags (hazard) |
| 29 | KitchenStaff entry | role in JWT; `KdsOperate` | ✅ backend / ❌ UI | nav/landing missing |
| 30 | Branch context for a kitchen user | `GET api/branches` (scoped to assignment) | ✅ | not `/api/pos/context` |
| 31 | Settlement retry that is safe for unresolved attempts (same key, changed payments, in-flight duplicate) | `POST …/settle` | ⚠ → B9 | see §1.3 |
| 32 | Which items are short on stock for a bill, before/after settle fails | — | ❌ B10 | error text names no item |

## 4. Proposed backend work (explicit tasks)

All tenant-scoped, soft-deactivate (never delete). **Authorization follows ownership:** branch-owned data (tables, stations, station assignments) — Owner/Admin any branch, Manager own branch only (`IBranchAccessResolver`); **tenant-wide shared definitions (modifier groups/options, product↔modifier attachments) — Owner/Admin only**, so a Manager can never silently change another branch's menu (unless branch-specific ownership is explicitly designed later). Validators like existing Resto requests, integration tests on `RestoTestBase` (role matrix, cross-tenant, cross-branch, deterministic paging, "disable never strands an existing order").

| Task | Endpoints | Roles | Tests (min) |
|---|---|---|---|
| **B1 Tables** | `GET api/resto/tables?branchId`, `POST`, `PUT {id}` (rename), `POST {id}/deactivate|reactivate` | read: POS roles; write: Owner/Admin/Manager | CRUD, duplicate name per branch, occupied table can be disabled and its order still completes, disabled table rejects new visit |
| **B2 Stations** | same shape; read also for `KdsOperate` roles | write: Owner/Admin/Manager | disabled station rejects `AddItem`, existing ticket still on KDS and servable |
| **B3 Modifiers** | `GET/POST/PUT api/resto/modifier-groups`, option add/rename/price/disable-enable | read: POS roles + Manager; **write: Owner/Admin only** | single/multiple rules unchanged, disabled option blocks new items, frozen snapshots unchanged (links to M6) |
| **B4 Attach** | `PUT api/resto/products/{productId}/modifier-groups` (set, required flag, order) | **Owner/Admin only** | required group enforced at add-item |
| **B5 Station assignment** | `PUT api/resto/branches/{branchId}/products/{productId}/station` (set / clear) + resolved station in the menu | Owner/Admin any branch; **Manager own branch only** (the mapping is branch-owned) | see §4.1; **additive table → migration: design approved, application awaits your explicit instruction** |
| **B6 Menu** | `GET api/resto/menu?branchId` → products/variants with price, stock state, `stationId`, active modifier groups/options, `isOrderable` + reason | POS roles | inactive/unassigned/out-of-stock states, modifiers ordered, branch isolation |
| **B7 Table board** | `GET api/resto/tables/board?branchId` → tables + open order id/status/age/billed total/has-draft | POS roles | occupancy derived from Open orders only, settled/closed free the table |
| **B8 Order list** | `GET api/resto/orders?branchId&status&mine&afterId&limit` (keyset) | POS roles; `mine` default for Cashier in UI | survives refresh (reopen by list), branch/tenant isolation, ordering stable |
| **B9 Settlement retry hardening** | no new route; `POST …/settle` behaviour | existing | (a) after taking the order lock, an order already settled **with the same key** returns the original result (replay) instead of `409`/`NOT_OPEN`, checked before the row-version test; (b) a same-key replay whose payments differ from the recorded Sale (method + applied amount, order-insensitive) is rejected `409 RESTO_SETTLEMENT_PAYLOAD_MISMATCH` instead of silently returning the old result; (c) concurrent duplicate same-key requests → exactly one Sale, both callers get the same result. Small M2 behaviour change, no schema change — **decision D-21** |
| **B10 Stock check** | `GET api/resto/orders/{id}/stock-check` → for the order's settle-eligible items: tracked variants, required qty, on-hand, shortfall | POS roles (+ inventory adjusters see it for recovery) | read-only; matches what settlement would deduct (non-voided items, tracked products only); never mutates; branch/tenant isolation |

### 4.0 B9 exact retry-payload comparison rule (for Stage 2)
A retry is a **replay** only if, after resolving the retried payments against the order's frozen grand total with the same `PaymentResolver`, the multiset of `(Method, applied Amount, normalized ReferenceNumber, ReceivedAmount, ChangeAmount)` equals the multiset recorded on the settled Sale's payments (the stored multiset is compared order-insensitively, but `PaymentResolver` allocates **sequentially**, so a reordered retry is a replay only when it *resolves* to the same recorded payments — e.g. amounts that exactly cover the bill; a reorder that changes the allocation is a mismatch; amounts compared at `Money.Round` precision; reference numbers compared trimmed, case-sensitive; `ReceivedAmount`/`ChangeAmount` are null for non-cash on both sides). Equal ⇒ return the original result (`WasExisting = true`). Different ⇒ `409 RESTO_SETTLEMENT_PAYLOAD_MISMATCH` and nothing changes. The check runs after the order lock is taken and before the row-version test, so a duplicate that was waiting on the lock replays instead of failing with a concurrency conflict. Tests: identical replay, reordered payments (still a replay), changed amount / method / reference / tendered cash (each a mismatch), concurrent duplicates (one Sale, both callers get it), different key on a settled order (still `RESTO_ORDER_ALREADY_SETTLED`).

### 4.1 Station-assignment model (B5) — for approval
- **Table `RestoProductStation`** (tenant-owned): `Id`, `TenantId`, `BranchId`, `ProductId`, `StationId`, timestamps; **unique `(TenantId, BranchId, ProductId)`**; FKs to `Products`, `RestoStations`, `Branches` (restrict).
- **Server-side relationship validation (assignment write):** the product belongs to the caller's tenant; the station belongs to the **same tenant and the same branch** as the mapping; the branch is in the caller's scope (Manager own branch); an inactive station cannot be newly assigned. A mismatch is a 404 (hide cross-tenant existence) or 400 for cross-branch, never a silent write.
- **Three distinct states** (menu `stationState`): **Assigned** (explicit row, station active), **AssignedDisabled** (explicit row, station disabled — *not* the same as unassigned; shown "Assigned to Kitchen (disabled) — reassign", not orderable), **Unassigned** (no row).
- **Single-station fallback is dynamic, never persisted:** with **no** row and **exactly one active station** at the branch, the menu resolves `stationSource: "SingleStationDefault"` (orderable). Adding a second active station silently turns those products Unassigned, so **creating a station when products rely on the default shows a blocking-style warning with a one-click "assign all unassigned products to <station>" action** (which persists explicit rows). Explicit rows always win over the fallback.
- **Ordering must agree with the mapping:** `AddRestoItemRequest.StationId` stays, but the UI only sends the menu's resolved station; whether the server also *enforces* it at add time is **decision D-19** (it changes M2 behaviour; recommended yes to prevent mis-routed tickets).
- Deactivating a station never deletes mappings; reactivating restores them.
- Tests: tenant/branch relationship rejections, uniqueness, Manager-own-branch only, the three states, dynamic fallback appears/disappears, bulk-assign action, menu reflects each state.

Optional guard (decision D-2): a disable-impact read (`open orders / live tickets / draft items referencing it`) so the UI can warn; no new rule is enforced by default.

---

## 5. Routes and role visibility

| Route | Purpose | Capability (mirrors backend) | Roles |
|---|---|---|---|
| `/restaurant` | Home: table board + counter orders + open-order list + alert badge | `resto:operate` (= `PosOperate`) | Owner, Admin, Manager, Cashier |
| `/restaurant/counter` | New Pay-as-you-order order | `resto:operate` | same |
| `/restaurant/orders/:id` | Order workspace (menu, rounds, bill) | `resto:operate` | same |
| `/restaurant/orders/:id/pay` | Settlement (modal route or panel) | `resto:operate` | same |
| `/restaurant/recovery` | Pending releases + unacknowledged tickets | `resto:operate` | same |
| `/restaurant/setup` + `/service-types`, `/tables`, `/stations`, `/modifiers`, `/menu` | Setup | `resto:setup` | Owner, Admin, Manager (service-type PUT: Manager own branch only) |
| `/kds` | Kitchen display (no register session) | `resto:kds` (= `KdsOperate`) | Owner, Admin, Manager, Cashier, **KitchenStaff** |
| `/reports/restaurant` | Sales / Unpaid closures / Waste tabs | `reports:view` | Owner, Admin, Manager |
| `/sales/:id`, `/sales/:id/receipt` (existing, shared, stay blue) | + origin, modifiers, Return hidden for Resto | existing | existing |
| `/staff` (existing) | + 3 Resto permission toggles (Cashiers only) | existing | Owner, Admin, Manager |

Visibility rules (navigation only — **routes are never blocked by business type**, only by capability):
- `restoNavVisible = hasCapability AND (businessType === 'FoodAndBeverage' OR any branch has a Resto service type on OR the open-order list (B8, `limit=1`) is non-empty)`. So existing orders, existing setup, or enabled branches always keep the entry; a Retail tenant with none of these sees no Restaurant group.
- **Setup is never stranded:** Owner/Admin always get a "Restaurant setup" entry under Settings regardless of business type (that is how a tenant turns Resto on); direct URLs work for authorized roles.
- Business type cannot change today (set at registration). If a flow is ever added, the rules above mean open orders, KDS tickets and setup stay reachable; nothing is deleted or disabled by the type change itself.
- `/kds` and the KitchenStaff landing are **not** gated by business type (a kitchen account only exists in a restaurant setup).
- The order start offers only service types enabled on the branch (disabled → shown as "Disabled for this branch", existing orders unaffected). InventoryStaff and Viewer see no Resto screens. **KitchenStaff's navigation is KDS only and their login lands on `/kds`**; their capability is purely role-based (no Cashier permission grant is invented). Capability keys: `resto:operate`, `resto:kds`, `resto:setup`.

## 6. Client architecture

### 6.1 Modules
`api/restoTypes.ts` (types; separate file so `types.ts` does not grow by ~400 lines — a deliberate, small deviation, D-16), `api/resto.ts` (orders, kds, release lists, menu, board), `api/restoSetup.ts` (tables, stations, modifiers, assignments), `api/restoReports.ts`. `lib/restoRoles.ts` (capabilities), `lib/restoQueryKeys.ts`, `lib/restoStorage.ts` (opaque settlement/closure ids, KDS station preference), `hooks/useRestoOrder.ts`, `hooks/useRestoPolling.ts`, `hooks/useRestoApproval.ts`, `components/resto/*` (board, menu grid, modifier picker, order panel, round card, payment, approval, KDS ticket, alert panel), `pages/resto/*`, `components/ui/RestoThemeScope`.

### 6.2 Query keys and cache
- Keys: `['resto', tenantId, branchId, 'orders'|'order'|'board'|'menu'|'kds'|'alerts'|'setup', …params]` via one factory; reports: `['resto-reports', tenantId, branchId, tab, period, from, to, page]`.
- Existing global `queryClient.clear()` on logout stays. On branch switch (Owner/Admin picker) the previous branch's `['resto', tenantId, oldBranch]` queries are removed. On register-session close the order lists are invalidated.
- Mutations replace the cached order with the **returned `RestoOrderDto`** (`setQueryData`) and invalidate board + open-order list + (on settle) `['sales']`, `['dashboard']`, `['inventory']`, `['pos-catalog']`, matching `PosTerminal`.

### 6.3 Order state and `RowVersion`
- The server is authoritative: totals, `summary`, statuses and `rowVersion` come from the latest `RestoOrderDto`; the UI never recomputes prices/discount/tax and keeps no parallel cart for a persisted order.
- One write in flight per order (a small per-order queue); the next write reads the **latest** `rowVersion` at send time. Buttons are disabled while pending; modals cannot be closed mid-submit; a ref guard stops double-submit before React re-renders.
- On `RESTO_ORDER_CONCURRENCY_CONFLICT` (409): refetch, show "This order changed on another device — we refreshed it", keep the user's unsubmitted input (picker selections, note, reason), and let the user re-submit deliberately. **Never auto-retry.** Other 4xx `RESTO_*` codes map to specific messages (table occupied, round not draft, station inactive, modifier required, …) via one `restoErrors.ts`.
- Local interaction state (modifier picker, qty, note, reason, approver fields) lives in component state, independent of background refetch, so a refetch never discards it.

### 6.4 Idempotency and unresolved settlement attempts
- **Settlement key:** a UUID generated when the Pay dialog is first opened for an order and persisted as an opaque id under `negosio.resto.settle.v1.<tenant>/<branch>/<orderId>` (same pattern as `posStorage`; never any payment detail). **One key per order, reused for every retry**, including after a refresh. `ClosureRequestId` follows the same rules.
- **Attempt states:** `idle → submitting → (settled | rejected | unresolved)`. A response with a business error that the server returns *before* any write (e.g. `PAYMENT_INSUFFICIENT`, `INVALID_PAYMENT`, `RESTO_DRAFT_ROUNDS_PENDING`, `INSUFFICIENT_INVENTORY` — the transaction rolled back) is `rejected`: the order is still Open and the dialog is editable. A timeout, network error, 5xx, **or a 409/`RESTO_ORDER_NOT_OPEN`/`RESTO_ORDER_ALREADY_SETTLED` received after an earlier attempt** is **`unresolved`**.
- **An immediate read that shows `Open` does not prove the first request failed** (it may still be running or about to commit). While `unresolved`: the payment inputs are **frozen** (read-only summary of exactly what was sent), the same key and the **identical payload** are the only thing that can be re-sent, the UI shows "Checking whether the payment went through…", and it re-reads the order on a short back-off. It resolves only when the read shows `Settled` with a `saleId` (→ success, show receipt) or when a retry with the same key/payload returns a definitive result. Changing payments requires first resolving the attempt (never a new key on an unresolved attempt). A user can leave and come back: the persisted unresolved marker restores this screen.
- **Server behaviour this relies on (verified + B9):** replay after commit returns the original Sale (exists); a different key on a settled order → `RESTO_ORDER_ALREADY_SETTLED`; **B9** makes an in-flight duplicate replay cleanly and rejects a same-key retry with changed payments (`RESTO_SETTLEMENT_PAYLOAD_MISMATCH`). Until B9 ships, the UI must treat 409/`NOT_OPEN`/`ALREADY_SETTLED` after an attempt as `unresolved`, never as "payment failed".
- The key is cleared only after a confirmed `Settled` result (or the order is cancelled/closed). Payment-failure copy is always distinct from "Paid — kitchen release pending" (§7.2).

### 6.5 Approvals
Attempt the action directly; if the server answers `DISCOUNT_APPROVAL_REQUIRED` (a Cashier without a discount grant; other non-management roles get a plain 403 and no modal)/`RESTO_ITEM_VOID_APPROVAL_REQUIRED`/`RESTO_ORDER_CANCEL_APPROVAL_REQUIRED`/`RESTO_UNPAID_CLOSE_APPROVAL_REQUIRED`, open the approver modal (email + password), retry the same call with `approval`. Credentials exist only in component state: never in storage, URL, query cache keys, toasts or logs; fields cleared on close/submit; the mutation is `reset()` afterwards. Wrong credentials surface the server message without echoing input. Roles with direct authority never see the modal.

### 6.6 Polling (KDS, alerts, board)
`useRestoPolling` wraps TanStack `refetchInterval`: 5 s (KDS/board), 15 s (alerts); paused while the tab is hidden; exponential backoff to 30 s after failures; always shows "Updated Ns ago".
- **KDS paging and atomic snapshots:** one query function follows `nextAfterId` until null, building the new queue in a **temporary buffer**; the visible queue is replaced **only when every page succeeded**. If a later page fails, the previous *complete* snapshot stays on screen and is marked stale ("Refresh incomplete — showing the last complete list from 12 s ago"); a partial result **never** replaces a complete one. If there is no earlier complete snapshot (first load) the pages that did load are shown under an explicit **"Incomplete — N tickets may be missing"** banner with Retry.
- **Beyond the cap:** the per-refresh page budget is 8 × 200 = 1,600 tickets (bounds poll cost). When more exist, the board shows "1,600 tickets shown — more available", a **Load more** control continues from the saved cursor (appending, never discarding), and the station tabs narrow the set. Because the feed is oldest-first, the newest tickets are the ones past the cap, so this state is also flagged in the top bar and counted on the alert badge; it is expected to be pathological (> 1,600 live tickets) but is never silent.
- **Failure ≠ empty:** `isError && !data` ⇒ error state with retry; `isError && data` or >15 s without success ⇒ persistent stale banner ("Connection lost — showing data from 42 s ago", see wireframe), actions stay enabled but each re-reads state; an empty list is shown as "No active tickets" **only** after a successful fetch.
- **Stable under interaction:** cards sort by `(releasedAtUtc, itemId)`; an in-flight card keeps a pending overlay; a refetch never reorders under a touch or clears a pending action.
- **409 / voided:** a transition 409 (`RESTO_KDS_TRANSITION_CONFLICT`) triggers an immediate refetch and a card notice ("changed or voided — refreshed"); the card disappears when the server drops it. Wording for alerts mirrors the backend: tickets are "available to the kitchen but unacknowledged", never "not received".

### 6.7 States
Every screen defines: loading skeleton, empty (with next-step CTA), error (retry), forbidden (existing `RequireCapability` view), stale (polling), and "setup incomplete" (no tables/stations/menu assignments) with a link to setup.

---

## 7. Journeys (behaviour)

### 7.1 Setup (`/restaurant/setup`)
Service-type switches per branch (existing API; Manager only own branch); tables and stations (create/rename/disable-enable) with copy that reflects the real rules: *disabling a table stops new visits only; disabling a station stops new items to it, tickets already sent stay on the KDS*; modifier groups/options (single/multiple, price delta ≥ 0, disable) and per-product attachments (required toggle, order) and station assignment (B5). A "finish setup" checklist shows what blocks ordering (no active table, no station, unassigned products). Disabled service types prevent *starting* orders; existing orders remain operable.

### 7.2 Pay as You Order (`counter-ordering` wireframe)
Open counter order (needs the caller's open register session — existing `PosSessionGate`) → menu grid (search/category, stock chips, ⚙ Options) → modifier picker (required/single/multiple, qty, kitchen note, optional line discount with approver modal) → cart showing server totals → **Pay**. Settlement via `RestoPaymentModal` (cash/card/etc., one or more payments — D-4). Outcomes, visibly different:
1. **Payment failed** (4xx/definitive): red callout, order stays Open and editable, nothing paid.
2. **Paid, kitchen release succeeded:** success screen + receipt link.
3. **Paid, release pending/failed:** amber "Paid ✓ — not yet sent to the kitchen", **Send to kitchen now** button (`rounds/{id}/release`), and text that automatic recovery also runs on the server; the screen polls the order until the round is Released; also surfaced in Recovery alerts.
4. **Unresolved:** §6.4 — frozen payload, same key, "checking" state; no new attempt.
5. **Insufficient stock at settle** (`INSUFFICIENT_INVENTORY`): nothing was paid or deducted; the order stays Open. The menu already shows stock chips and blocks out-of-stock tracked items for new selections, but **those are hints, not guarantees**. On failure the dialog lists the short items from B10 with an **Adjust stock** shortcut (users with inventory permission) and **Retry payment** (same key; the failure was definitive).
After settle the client calls release once automatically; the worker is the backstop.

### 7.3 Bill Out (`table-service` wireframe)
Table board (Available / Open / Unsent items / Disabled — text + icon), tap Available → open visit (`TableId`), tap Open → reopen from server state. Order workspace separates **Draft (unsent)** rounds from **Sent** rounds; per-item kitchen status chips (Pending / Acknowledged / Ready / Served). **Stock honesty for Bill-Out:** food is sent and may be prepared before payment, so a shortage can only be discovered at settlement. The workspace therefore (a) shows stock chips and blocks selecting tracked items already out of stock, (b) runs the B10 stock check on **Preview bill** and shows a shortage warning *before* the guest pays, and (c) offers the operational recovery path when settlement still fails: the order stays Open and intact → short items listed (B10) → a user with inventory permission **adjusts stock to match reality** (existing inventory adjustment) → **Retry settlement**. **Unpaid closure can hit the same guard** (waste is blocked when stock is short, spec D1) and uses the same recovery. The workflow is not complete without this path; it is an acceptance criterion of Stages 5 and 6.
Actions: Add items, **Send round N**, Remove (draft only), Preview bill (server summary of sent items + stock check), **Settle** (disabled with reason while a draft round holds items), Close unpaid…, Cancel (offered only before any release; otherwise explained). New rounds can be started after sending.

### 7.4 Voids and approvals
No Return anywhere for Resto (`origin === 'Resto'` hides it in Sale detail and POS lookup; a short note explains void-only; server rejection is mapped to a friendly message). Unsent items: whole-line remove, no approval. Released unpaid items: whole-line void with reason + grant/approval. Paid: full-sale void via the existing flow (link from the receipt/sale detail), which warns that kitchen tickets for that sale will disappear. Unpaid closure: reason + approval, shows consumed items count (waste) before confirming.

### 7.5 Kitchen display (`kds` wireframe)
`/kds`, no register session; branch (picker for Owner/Admin, forced otherwise), station tabs (persisted per device), cards with table/counter label, round, qty, modifiers, note, age (colour **plus** text), status, and only the legal next action (Acknowledge → Mark ready → Mark served). Polling and failure behaviour per §6.6.

### 7.6 Reports, sale detail, staff
`/reports/restaurant`: tabs *Sales* (service-type table incl. **Unattributed** row and an integrity callout when counts > 0, voids, payment methods; totals shown as returned — never excluding Unattributed), *Unpaid closures* (paged, "Unpaid bill value" labelled separately from revenue), *Waste* (paged per branch + variant; banner "inventory-tracked products only"; no cross-product total, no cost). Branch + period only; ranges resolved server-side (UI shows the returned `fromUtc/toUtc` in local business terms). Sale detail renders `modifiers` under lines; receipts unchanged. Staff modal gains **Resto: void released item / cancel order / close unpaid** toggles for Cashiers only, sending all nine flags; KitchenStaff is selected as a **role**, with no grant.

---

## 8. Staged plan

Mapping to your suggested sequence: 1 = Stages 1–3, 2 = Stage 4, 3 = Stage 5, 4 = Stage 6, 5 = Stage 7, 6 = Stage 8, 7 = Stage 9. Dependencies changed it: the permissions hazard and Return hiding move to the front, and setup needs backend first. **Stage 7 (KDS) depends only on Stage 1 + B2, so it can run in parallel after Stage 2.**

| Stage | Delivers (usable journey) | Backend | Frontend (files) | Depends | Acceptance |
|---|---|---|---|---|---|
| **1 Foundations** | Theme, nav/role gating, types, API clients; hazard + Return fixes | — | `index.css` (scoped tokens), `components/ui/RestoThemeScope.tsx`, `Modal.tsx` (portal container), `Badge.tsx` (`brand`), `lib/useCan.ts` (`resto:*` keys), `App.tsx` (`/restaurant` placeholder, no nav entry), `api/types.ts` (`BranchDto`, permissions), `StaffPermissionsModal.tsx` (+3 toggles, all 9 sent), `SaleDetailPage.tsx` + `PosTerminal.tsx` (hide Return), Vitest, visual tooling (`tools/visual`). **Detailed in `docs/superpowers/plans/2026-10-17-restopos-m7-stage1-foundations.md`.** Deferred to the first consumer: `api/restoTypes.ts` + clients (Stage 4), nav entries and the nav-visibility rule (Stage 3), KitchenStaff landing redirect + KDS-only nav (Stage 7) | none | Retail screens pixel-identical (before/after screenshots: POS, Sales, Sale detail, Products, Reports); a Resto test page shows teal buttons **and** teal modal; saving permissions preserves Resto grants (API round-trip check); Return hidden for a Resto sale, shown for Retail; `tsc`/build/lint clean |
| **2 Setup APIs** | Tables, stations, modifiers, attachments, station assignment, menu, board, order list, stock check, settlement hardening | B1–B10 (14 plan tasks incl. schema, plumbing, D-19 and checkpoint); **the one migration is written and exercised on disposable test databases only; it is NOT applied to any persistent database until you instruct** | — | D-1, D-2, D-19, D-21 | Integration tests per §4 incl. role/tenant/branch matrix (Owner/Admin-only shared definitions proven: Manager gets 403); B9 behaviour tests (replay, mismatch, concurrent duplicate); full backend suite at the stage-end checkpoint; existing endpoints unchanged except B9 |
| **3 Setup UI** | Owner/Admin configure a restaurant end-to-end; Managers handle their branch | — | `pages/resto/Setup*.tsx`, `components/resto/setup/*`, `api/restoSetup.ts` | 1, 2 | Owner/Admin: modifier groups/options + product attachments; Owner/Admin/Manager(own branch): tables, stations, station assignment, service types; a Manager sees shared definitions **read-only** with an explanation; the three station states and the single-station warning/bulk-assign work; disable copy matches real rules; keyboard + 1024×768 pass |
| **4 Counter ordering + settlement** | Pay-as-you-order end to end | — | `pages/resto/Counter*.tsx`, menu grid, modifier picker, `RestoPaymentModal`, `useRestoOrder`, approvals (discount), `restoStorage` | 1, 2 (B6, B8, B9, B10) | Walkthrough: order with required+multiple modifiers, note, approved discount → pay (single and split tender) → kitchen ticket appears; payment-failure vs paid-release-pending vs unresolved states distinct; unresolved attempt freezes payload and reuses the key; in-flight duplicate and changed-payload retry behave per B9; insufficient-stock recovery path works; refresh resumes the order; receipt shows modifiers |
| **5 Table service** | Bill-Out end to end | — | table board, order workspace, rounds UI, bill preview, settle | 4 (B7) | Open table, 2+ rounds, draft vs sent distinct, settle blocked with reason while draft exists, bill preview shows B10 shortage warning, one Sale created, table freed; **stock shortage after food was sent is recoverable** (adjust → retry settle); two-device conflict recovers without data loss |
| **6 Approvals, closure, recovery** | Voids, cancel, unpaid close, alerts | — | `useRestoApproval`, void/cancel/close modals, `pages/resto/Recovery*`, alert badge, sale-void link | 4, 5 | Released-item void/cancel/close need grant or approval; passwords never stored/logged (inspected); unpaid close creates no sale and shows waste count, and recovers from a stock-blocked waste the same way as settlement; paid-sale void removes its KDS tickets; alerts match backend wording and counts |
| **7 KDS** | Kitchen screen | — | `pages/resto/KdsPage.tsx`, `components/resto/kds/*`, `useRestoPolling`, KitchenStaff landing redirect (`/kds`) and KDS-only navigation | 1, B2 | KitchenStaff logs in → `/kds`; station filter; >200 tickets and the beyond-cap **Load more** path reachable; a failing later page keeps the last complete queue (stale/incomplete banner); 409 refreshes; killing the API shows stale banner (never "empty"); concurrent-void race handled |
| **8 Reports, sale detail, staff** | Management visibility | — | `pages/resto/RestoReportsPage.tsx`, `api/restoReports.ts`, `SaleItemsTable.tsx` (modifiers) | 1 (data from M6; best with 4–6) | Report totals reconcile to the Sales list/Overview for a controlled fixture; Unattributed + integrity shown; waste/unpaid labels; modifiers on Sale detail |
| **9 Verification & polish** | Whole system | fixes only | polish, a11y fixes | all | §9 complete, defects fixed, docs updated |

Each stage gets its own `writing-plans` task plan (files, steps, code) and a review gate; handover/status docs update at the end of each stage.

## 9. Verification plan

**Tools that exist:** `dotnet test` (unit + integration on `RestoTestBase`), `tsc -b`, `vite build`, oxlint, headless Chrome + CDP (stub API and full-stack, per the recipe in project memory). **Proposed addition (D-11):** Vitest for pure logic only (modifier-selection rules, RowVersion/queue, idempotency-key rules, polling stale-state reducer) — no component-test suite.

**Test scope per stage (relevance first, full regression at checkpoints):**
- *While building:* the focused tests for the code being changed.
- *Frontend-only stages (1, 3, 4, 5, 6, 7, 8):* `tsc -b`, `vite build`, oxlint, Vitest (if approved), screenshots/CDP walkthrough; **the backend suite is not re-run after purely visual or client-only edits** — only the integration tests covering any endpoint contract the stage consumes.
- *Backend stage (2):* new tests + the Resto, Reports, Sales and Staff integration test folders while building.
- *Full regression checkpoints* (unit + full integration + `tsc` + build + Retail screenshot set): **end of Stage 2**, **end of Stage 6** (all ordering/approval behaviour in), and **Stage 9**.
- Screenshots at 1280×800, 1024×768, 1440×900; keyboard-only pass; contrast spot-check of any new colour pair. Any failure is investigated and reported verbatim; the known `DeliveryReceiptConcurrencyTests` flake (`docs/known-issues/…`) is reported as such, never used to excuse an unexplained failure.

**End-to-end live walkthroughs (Stage 9; earlier stages run their own subset),** real API + dev server, two browser contexts where noted:
1. Both service types, multiple rounds, modifiers, notes.
2. Discount: Cashier without grant → approver modal → success; with grant → direct; wrong credentials rejected.
3. Unpaid closure after served/unserved mix; no sale/payment created; waste count correct.
4. **Paid-sale void and KDS effect:** settle → ticket on KDS → void the sale → ticket vanishes on next poll; a tap on it before refresh shows the 409 notice.
5. **Release recovery:** pause the worker/force release failure → "Paid, not sent" state → manual release works → automatic recovery path observed → alert clears.
6. **Two-device conflicts:** device A adds an item while device B sends the round → B recovers via refetch without losing its picker input; two devices settling the same order → one Sale (idempotent), the other re-reads and shows Settled.
7. **Branch isolation:** Cashier/KitchenStaff of branch A never see branch B tables/orders/tickets; Manager forced to own branch in reports/setup; cross-tenant empty.
8. Receipts: modifier snapshots (rename/disable after sale unchanged), 58 mm and 80 mm.
9. Report reconciliation: Resto report totals = Σ sales shown in Sales list; Overview = Resto + Retail; Unattributed visible.
10. Retail regression: POS checkout, Sales, Products, Reports remain blue and functional; a Retail modal opened from a Retail screen is blue.
11. **Unresolved settlement:** drop the response after commit → "Checking…" with frozen payload → resolves to Settled with one Sale; an immediate read that still shows Open does **not** release the dialog for edits; a retry with changed payments is rejected (`RESTO_SETTLEMENT_PAYLOAD_MISMATCH`, B9); an in-flight duplicate yields one Sale.
11b. **Insufficient stock:** Bill-Out food sent, stock then reduced → Preview bill warns; Settle fails with nothing paid → short items listed → stock adjusted by an authorized user → retry succeeds with the same key; unpaid-close follows the same recovery.
12. Stale KDS: stop API 20 s → banner, no "empty kitchen"; restore → recovers.

## 10. Remaining product decisions (recommendation first)

| # | Decision | Recommendation |
|---|---|---|
| D-1 | Product → station mapping (blocks ordering) | **Approved as designed in §4.1** (per-branch mapping, tenant/branch validation, three states, dynamic single-station fallback with a bulk-assign safety net). Migration **written but not applied until you explicitly instruct** |
| D-2 | Disabling a table/station with live use — **DECIDED: (a) allow with an impact warning; existing work continues** | Options considered: **(a) allow, with an impact warning** (recommended): matches today's backend, lets in-flight tickets finish, never strands a table or kitchen; requires a small impact read. **(b) hard block while live use exists** (open orders on the table; draft items or live tickets on the station): safer against surprises but can block a manager from disabling a broken station mid-service and needs new backend rules + tests. Either way existing orders/tickets are never deleted. This differs from the stricter block considered earlier; your call |
| D-3 | Stock behaviour | Menu blocks selecting tracked items that are out of stock and warns on low stock, **but it is a hint, not a guarantee**: Bill-Out food can be prepared before settlement fails. Required: B10 stock check on Preview bill, and the documented recovery path (adjust stock → retry; unpaid-close uses the same). Acceptance criterion of Stages 5/6 |
| D-4 | Tender at settlement | `RestoPaymentModal` supports one or several payments (backend already does); Retail `PaymentModal` untouched |
| D-5 | PAYO release | Client auto-calls release right after settle; server worker is the backstop; manual button always available |
| D-6 | KDS refresh | 5 s poll, paused when hidden, stale banner after 2 failures or 15 s, sound **off** |
| D-7 | KDS branch/station defaults | Owner/Admin pick a branch; scoped roles forced; station choice remembered per device (non-sensitive localStorage) |
| D-8 | Order list default | Cashier: "mine"; Manager+: all branch orders; filterable |
| D-9 | Draft edits | Remove + re-add (no in-place qty/note edit — none exists server-side) |
| D-10 | Table layout | Sortable card grid, no floor plan |
| D-11 | Frontend tests | Add Vitest for pure logic only |
| D-12 | Resto navigation | Per §5: visible with capability **and** (F&B, or any branch flag on, or open Resto orders exist); Owner/Admin always have a setup entry; routes never gated by business type; KitchenStaff nav = KDS only, lands on `/kds`, ungated |
| D-13 | Theme scoping | Theme class from context; **Modal wraps its own body-level portal** in it (no container element, so no overflow/stacking clipping); Retail unchanged; Stage 1 verifies focus trap, Escape, scroll lock, focus restore on both |
| D-14 | Cancel vs unpaid close wording | "Cancel order" (nothing sent) / "Close unpaid" (sent, guest left), each with reason + approval |
| D-15 | Alerts audience | Roles with `PosOperate`; badge in the Resto shell; no sound/push |
| D-16 | Types file | New `api/restoTypes.ts` instead of growing `types.ts` |
| D-17 | Stage order | As §8; KDS may run in parallel after Stage 2 |
| D-18 | Migrations in M7 | Exactly one, `AddRestoProductStationsAndNameUniqueness` (the B5 `RestoProductStations` table **plus** the four name-uniqueness indexes of D-23 and their in-migration duplicate guards), authored in Stage 2 and applied only to disposable test databases (the throw-away `Negosio_Test_*` databases of the integration tests); **not applied to any persistent database** (development, staging, production) until you instruct; a read-only preflight script ships with it. Automatic migrations (`Database:MigrateOnStartup`) stay disabled for any API execution |
| D-19 | Enforce the product→station mapping when an item is added — **DECIDED: yes, server-side** | Yes — `AddItem` rejects a station that differs from the resolved one (prevents mis-routed tickets); small M2 behaviour change with tests. Alternative: UI-only |
| D-20 | Operational policy when stock is short at settlement — **DECIDED** | Keep the domain rule (no negative stock). A correction is not a bypass: it goes through the existing inventory adjustment, which is role-gated (Owner/Admin/Manager/InventoryStaff), **requires a reason**, and writes an audit `StockMovement` with user and before/after quantities (verified in `InventoryService`). The UI must require a stock-count style reason and link to the movement history; it never offers an "override". Then retry. A "settle anyway/negative stock" override is **not recommended** (breaks the non-negative invariant and report assumptions) |
| D-21 | B9 settlement hardening — **DECIDED: proceed in Stage 2 with the exact comparison rule below** | Yes: replay in-flight duplicates, reject same-key/changed-payload retries; no schema change |
| D-22 | Who edits menu definitions — **DECIDED** | Owner/Admin only for modifier groups/options and product attachments (tenant-wide); Managers read-only there, full control of their branch's tables, stations and assignments |
| D-23 | Duplicate names (tables/stations per branch, modifier groups per tenant, options per group) — **DECIDED (review)** | Enforced **in the database** (four unique indexes in the D-18 migration) in addition to the service pre-check (friendly 409) and unique-violation→409 mapping for races. Existing duplicates are caught by a guard inside the migration (clean failure, nothing applied) and a read-only preflight script run before applying |

## 11. Risks
- **B5/D-1** blocks ordering until decided.
- Stage 4–6 concurrency/approval logic is the riskiest; Stage 4 may split counter vs settlement if review shows it.
- Touching shared `Modal`, `Badge`, `SaleDetailPage`, `PosTerminal`, `StaffPermissionsModal` can regress Retail — mitigated by before/after screenshots and the no-leak acceptance in Stage 1.
- No frontend test runner: unless D-11 is approved, regressions rely on build/lint/visual/CDP checks.
- Known unrelated flake may add noise to full backend runs.
- **B9 changes M2 settlement behaviour** (small, tested); until it ships the client must treat 409/`NOT_OPEN`/`ALREADY_SETTLED` after an attempt as unresolved.
- Stock shortage after Bill-Out food is prepared is an operational reality the software can only make visible and recoverable, not prevent.
- The dynamic single-station fallback can surprise when a second station is added; mitigated by the warning + bulk-assign action.
