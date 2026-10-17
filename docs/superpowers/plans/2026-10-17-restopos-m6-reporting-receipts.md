# RestoPOS Milestone 6 — Reporting and Receipt Modifiers: Implementation Plan

> **Status: IMPLEMENTED and verified on branch `resto_pos_m6` (uncommitted, unmerged) - Tasks 1-8 done 2026-10-17.** Deviations from the plan as written: voided figures are nested inside each `RestoSalesKpiDto` (`VoidedSalesCount/Value`) rather than a separate "Voided" list; `IX_RestoOrders_SaleId` (non-unique) already exists, so the link-count subquery is indexed; unique index (D-8) still deferred. Results: unit 257/257, integration 477/478 (the failure is the pre-existing `DeliveryReceiptConcurrencyTests` mark-delivered flake, which also fails about 1 in 12 class runs on clean `master`), tsc/build clean, receipt visuals verified at Mm58 and Mm80. *Rev-2 text below is historical:* decisions recorded, six review corrections applied. Rev 2 changes: explicit handling of missing/duplicate order↔sale links (§2.1), per-branch-and-variant waste reconciliation, fully deterministic paging, payment semantics verified from code (§2.2), `Origin` as its own task (Task 5), honest test-failure reporting (Task 8). For agentic workers: use superpowers:subagent-driven-development or superpowers:executing-plans once approved. Steps use `- [ ]` checkboxes.

**Goal:** Additive Resto report endpoints (sales by service type, unpaid closures, recorded waste) and receipt/sale-detail rendering of persisted `SaleItemModifiers` snapshots.

**Architecture:** New Resto report methods on the existing `ReportsService` / `ReportsController` (same `ReportsView` policy, tenant/branch scoping, `ReportPeriodResolver`, `Money.Round`). Receipt change is one additive DTO field plus a focused edit to the existing `ReceiptPage.tsx` and `receiptStyles.ts`. No new projects. No new migration.

**Tech Stack:** .NET 9 / EF Core 9 / SQL Server; React 19 / TS strict / Vite.

**Spec:** `docs/superpowers/specs/2026-09-28-restopos-design.md` (§2.5, §5, §10 D5, §11 M6).

## Global Constraints
- Resto sales are `Sale` rows with `Origin = Resto`; existing KPI code is **not edited**.
- Report roles = existing `ReportsView` (Owner/Admin/Manager; Manager forced to own branch via `IBranchAccessResolver.ResolveListFilterAsync`).
- Business time = Asia/Manila (UTC+8) via `IReportPeriodResolver`; ranges are `[FromUtc, ToUtc)`.
- Never recalculate historical prices/discounts/tax/totals; frozen `Sale*`/`SaleItem*` fields only.
- Resto stays Void-only; no Return UI/API added.
- Report screens are M7. Frontend scope here = receipt rendering only.
- No commit, merge, push, branch deletion, or migration apply without explicit instruction.

---

## 1. Verified findings and exact scope

### 1.1 Git state (differs from the brief)
The brief says M5 is uncommitted on `resto_pos_m5`. Live state:
- `master` = `origin/master` = `resto_pos_m5` = `6bb8baf` (M5 KDS **committed, merged, pushed**).
- Working tree: only `handover.md` modified (docs). No stray worktrees (`git worktree list` = main only).
- **No dependency on completing M5.** M6 branches from `master`.
- **Proposed arrangement:** `git switch -c resto_pos_m6` from `master` (the dirty `handover.md` carries over harmlessly; commit it separately or stash on request). No worktree needed. Existing branches stay untouched (standing preference). *Not created yet — awaiting approval.*

### 1.2 Spec scope (§11 M6, §2.5, D5)
**Required:** (a) additive Resto report methods; (b) test proving existing KPI reports include Resto sales unchanged; (c) receipt modifier rendering per D5 ("show modifier lines" — recommended default, "confirm before M6").
**Suggested additions (not in spec; flagged):** cost of waste (spec §10 explicitly defers it), `Origin` on `SaleDetailDto`, modifiers on the Sale detail screen, cancelled-order counts.

### 1.3 Code facts that shape the design
| Fact | Evidence | Consequence |
|---|---|---|
| Overview/branch/register/cashier KPIs sum `Sale` fields with no `Origin` branching | `ReportsService.cs` `Qualifying`/`ComputeKpisAsync` | Resto already included; M6 only proves it by test |
| Sales qualify on `CreatedAtUtc` in range and `Status != Voided`; voids on `VoidedAtUtc`; returns on return date | `ReportsService.cs:940,966` | Resto sales report reuses identical rules |
| Resto unit price **already includes modifier deltas**: `effectiveUnitPrice = SellingPrice + Σ PriceDelta` | `RestoOrderService.cs:278` | Receipt must show modifier deltas as explanatory, **never added again** |
| Settlement copies items + modifiers to `Sale`/`SaleItemModifier` (name snapshots, `PriceDeltaSnapshot` per unit, `SortOrder`) | `RestoSettlementService.cs:162-175`, `SaleItem.AddModifier` | Persisted data is sufficient; no migration |
| `ReceiptLineDto(Description, VariantName, Quantity, UnitPrice, NetAmount)` has no modifiers; `SaleItemDto` likewise | `SaleContracts.cs` | Additive DTO field needed |
| Only one receipt renderer: `ReceiptPage.tsx` (route `/sales/:id/receipt`), used by POS success modal, reprint modal; widths `Mm80`/`Mm58` in `receiptStyles.ts` (two duplicated CSS blocks) | `web/negosio-web/src/pages/ReceiptPage.tsx`, `components/receipt/receiptStyles.ts` | Edit these two files only |
| Waste = `StockMovement` `Type=Waste`, `ReferenceType` `RestoOrderItem` (item void, ref = item id) or `RestoOrder` (unpaid closure, ref = order id, one movement per consumed item); **only for `TrackInventory` products** | `RestoOrderService.cs:353`, `RestoSettlementService.cs:255-270`, `InventoryPosting.DeductForWasteAsync` | Waste report = tracked-inventory waste only; must be labelled so |
| `StockMovement` has no cost column; `RestoOrderItem.CostPriceSnapshot` is nullable | entities | Cost reliable only for item-void waste; ambiguous for closure waste (several items same variant, ref = order) |
| No unit-of-measure concept in Domain | grep | Quantities are only summable **per variant** |
| `RestoOrder.SaleId` is a plain FK with **no unique index** (only `TenantId+SettlementRequestId` and `Sale.TenantId+ClientRequestId` are unique). 1:1 is enforced by code only: `RestoOrder.Settle` requires `Open`; settlement creates the Sale and sets `SaleId` in one transaction; the order's unique `SettlementRequestId` doubles as the Sale's unique `ClientRequestId`, so two orders cannot produce/share one Sale | `RestoOrderConfiguration.cs:49-54,72-76`, `RestoOrder.cs:149-160`, `RestoSettlementService.cs:162,205`, `SaleConfiguration.cs:64` | Invariant holds in code, not in the schema → the report must handle missing/duplicate links explicitly (§2.1), never drop them |
| `Payment.Amount` = amount **applied** to the bill (cash clamped to outstanding, non-cash clamped); tendered/change live in `ReceivedAmount`/`ChangeAmount`; `PaymentResolver` throws if outstanding > 0 | `PaymentResolver.cs:22-48`, `Payment.cs:40-46` | For every completed sale `Σ Payment.Amount == GrandTotal` exactly (§2.2) |
| `SaleDetailDto`/`SaleSummaryDto` expose no `Origin`; `SaleDetailDto` is constructed in exactly one place (`SaleQueryService.cs:154`) | `SaleContracts.cs` | UI cannot hide Return for Resto sales (server already rejects: `ReturnService.cs:68`); appending a required `Origin` is a one-call-site change |
| `ReportsView` policy = ManagementRoles; reports controller class-level | `AuthorizationPolicies.cs:161` | Reuse as-is |

---

## 2. Metric definitions and data sources

### 2.1 Sale selection and service-type attribution (no revenue may be lost)

`salesBase` = tenant + branch-scoped `Sales` (reuse `BaseSalesAsync` with `RegisterId = null, CashierId = null`), then `Origin == Resto`. **Every Resto sale is counted in Totals regardless of its order link.** Totals are computed directly from `salesBase`, never as a sum of the service-type rows.

Attribution is a per-sale classification computed in SQL without joining orders to the totals query:
- `linkCount = RestoOrders.Count(o => o.TenantId == t && o.SaleId == s.Id)`
- `ServiceType = linkCount == 1 ? that order's ServiceType : Unattributed`

The result has **three** rows, always present: `PayAsYouOrder`, `BillOut`, `Unattributed`. `Unattributed` holds Resto sales with 0 links (missing) or >1 links (duplicate). It is zero in a healthy tenant. The DTO also carries `IntegrityIssues { MissingOrderLinkSales, DuplicateOrderLinkSales }` so the problem is visible, not hidden. Because `Totals` come from `salesBase`, a broken link can never reduce reported revenue; the reconciliation check `Σ rows == Totals` still holds because `Unattributed` is a row.
- No schema change is proposed to enforce the link (a filtered unique index on `RestoOrders(SaleId)` would be the hardening — listed as optional decision D-8, needs your approval because it is a migration).
- Tests create the broken states directly in the DB (null out an order's `SaleId`; point a second order at an existing sale) and assert: totals unchanged, sale lands in `Unattributed`, `IntegrityIssues` counts it, no exception.

| Metric | Definition | Source | Timestamp (Manila range) |
|---|---|---|---|
| Gross sales | Σ `Sale.Subtotal`, `Status != Voided` | Sales | `Sale.CreatedAtUtc` (= Overview) |
| Discounts | Σ `Sale.DiscountTotal` | Sales | same |
| Tax | Σ `Sale.TaxTotal` | Sales | same |
| Net sales | Σ `Sale.GrandTotal` (Overview's "NetSales"; Resto delivery charge is always 0) | Sales | same |
| Transactions | `COUNT(Sale)` — from Sales rows only, never from joins to payments/items | Sales | same |
| Average bill | `Money.Round(Net / Transactions)`, 0 when none | derived | same |
| Items sold | Σ `SaleItem.Quantity` via separate aggregate on qualifying sale ids | SaleItems | same |
| By service type | the above grouped by §2.1 attribution: PayAsYouOrder / BillOut / Unattributed; all three always present (zero rows when empty) | Sales + link-count subquery | same |
| Payment methods | per `Payment` record, same convention as Overview (split tender counts once per method; **not** used for transaction count) | Payments ⋈ qualifying sales | `Sale.CreatedAtUtc` |
| Full-sale voids | count + Σ `GrandTotal` of `Status == Voided` Resto sales, by service type | Sales | `VoidedAtUtc` (**differs by design**: a void is an event in its own period; same as Overview) |
| Unpaid closures | count of `RestoOrder.Status == UnpaidClosed`; **Unpaid bill value** = Σ frozen `NetAmount` of non-voided items in `Released` rounds — labelled "unpaid bill value", kept separate from consumed waste, **never counted as sales or payments** | RestoOrders/Rounds/Items | `UnpaidClosedAtUtc` |
| Recorded waste (quantity) | Σ `-StockMovement.Quantity` where `Type = Waste` and `ReferenceType ∈ {RestoOrderItem, RestoOrder}`, **grouped by (branch, product variant)**; split by source `ItemVoid` / `UnpaidClosure`. **No** grand quantity total across variants, and none across branches; labelled "inventory-tracked products only" | StockMovements | `StockMovement.CreatedAtUtc` |
| Waste cost | **Not included** (see D-1) | — | — |

**Why nothing double counts**
- Item-void waste and closure waste are mutually exclusive per item: closure waste only covers `VoidedAtUtc == null` items; an item-voided item is excluded. Source split uses `ReferenceType`, so one movement lands in exactly one bucket. Test proves a void-then-close order yields one movement per item.
- Open/cancelled orders have no Sale → absent from sales; `Cancel` produces no waste → absent from waste.
- Sale totals come only from `Sales` rows; payments/items/modifiers are aggregated in separate queries and never joined to the totals query.
- Settlement retry (`SettlementRequestId`) returns the existing Sale → still one Sale row.
- `Unpaid` and `Sales` are different tables; Overview sees no change.

**Reconciliation checks (also asserted in tests)**
1. `Overview.Kpis.NetSales == RestoNet + RetailNet` where Retail = same Overview math filtered `Origin != Resto` (computed in test from DB).
2. `Σ byServiceType.* == Totals.*` (including `Unattributed`) for every money field and count; `Totals` are asserted equal to a direct SQL aggregate over `Sales` with `Origin = Resto`, independent of order links.
3. **Payments (verified semantics):** `Payment.Amount` is the *applied* amount (excludes change; tendered is `ReceivedAmount`). Therefore for qualifying Resto sales `Σ PaymentMethods[].Amount == Totals.NetSales` exactly, and `Σ PaymentMethods[].PaymentCount >= Totals.Transactions` (split tender), with transaction count never derived from payments. The test uses a cash overpayment (tendered > total) to prove change is not counted as revenue, plus a split cash+card sale.
4. **Waste, per (branch, variant):** for each (BranchId, VariantId) in the range, `ItemVoidQuantity + ClosureQuantity == −Σ StockMovement.Quantity` computed directly from `StockMovements` (`Type = Waste`, Resto reference types) for that pair; the set of (branch, variant) pairs in the report equals the set in the raw movements (nothing dropped, nothing invented). Totals expose movement **counts** only.

---

## 3. API and receipt contracts

All under `ReportsController` (`[Authorize(Policy = ReportsView)]`). New filter record (deliberately no `RegisterId`/`CashierId`: unpaid closures and waste cannot honor them reliably, and silently ignoring a filter would mislead):

```csharp
public sealed record RestoReportFilter(ReportPeriod Period, DateOnly? FromDate, DateOnly? ToDate, Guid? BranchId);
```

| Endpoint | Returns | Notes |
|---|---|---|
| `GET api/reports/resto/sales` | `RestoSalesReportDto(FromUtc, ToUtc, Totals: RestoSalesKpiDto, ByServiceType: IReadOnlyList<RestoServiceTypeSalesDto>(3 rows: PayAsYouOrder, BillOut, Unattributed), Voided: by the same 3 rows, PaymentMethods, IntegrityIssues{MissingOrderLinkSales, DuplicateOrderLinkSales})` | Bounded (fixed small shape). Empty state: zeros, all three rows present, empty payment list, zero integrity counts |
| `GET api/reports/resto/unpaid-closures?page&pageSize` | `RestoUnpaidClosureReportDto(Totals{Count, UnpaidBillValue}, Page: PagedResult<RestoUnpaidClosureRowDto>)` | Row: order id, table/label, branch, closed-at, closed-by name, approver name, reason, released-item count, `UnpaidBillValue`, consumed-item count. **Order: `UnpaidClosedAtUtc desc, Id`** (Id is unique → total order) |
| `GET api/reports/resto/waste?page&pageSize` | `RestoWasteReportDto(Totals{MovementCount, ItemVoidMovements, ClosureMovements}, Page: PagedResult<RestoWasteRowDto>, Scope: "InventoryTrackedProductsOnly")` | Row per (BranchId, ProductVariantId): branch name, product/variant name (live join, "(deleted product)" fallback as Top Products), `ItemVoidQuantity`, `ClosureQuantity`, `TotalQuantity` (that variant only). **Order: `TotalQuantity desc, ProductVariantId, BranchId`** — the (BranchId, VariantId) pair is the group key, so the order is total and pages cannot shuffle or repeat rows. Test inserts equal-quantity rows across variants *and* across branches and walks every page, asserting no duplicate/missing rows |

Errors/authorization: Cashier/Inventory/Kitchen/Viewer → 403 via policy; Manager passing another `branchId` is forced to own branch (existing resolver); cross-tenant data unreachable (tenant filter on every query). Page size clamped via existing `PagedResult`.

**Receipt contract (additive, backward compatible)**
```csharp
public sealed record ReceiptModifierDto(string GroupName, string OptionName, decimal PriceDelta);
public sealed record ReceiptLineDto(..., IReadOnlyList<ReceiptModifierDto>? Modifiers = null);   // appended, default null → []
public sealed record SaleItemDto(..., IReadOnlyList<ReceiptModifierDto>? Modifiers = null);       // appended (sale detail)
public sealed record SaleDetailDto(..., bool CanVoid, string? VoidIneligibilityCode, SaleOrigin Origin);  // appended, REQUIRED (Task 5)
```
- Loaded with **one** extra query per sale: `SaleItemModifiers.Where(m => m.TenantId==t && itemIds.Contains(m.SaleItemId)).OrderBy(SortOrder)` — no `Include`, no cartesian blow-up.
- Frontend `ReceiptLineDto.modifiers: ReceiptModifierDto[]` (treated as optional/empty for old payloads).
- Rendering (per D5): beneath each line, one row per modifier: `+ {group}: {option}` left (wraps), and when delta > 0 a muted right-hand label **`incl. +{delta}/unit`** (decided label: "included, per unit", so it never reads as an extra charge). The row is `flex-wrap: wrap` so the label drops under the name at 58mm instead of overflowing. **No change** to `qty × unitPrice` / `netAmount` / totals; unit price already includes deltas, so the modifier rows are explanatory. Deltas are per unit; the line total already multiplies by quantity.
- Wrapping: add `.receipt .item { overflow-wrap:anywhere }` and `.receipt .mod { padding-left:2ch; min-width:0 }` in **both** width blocks of `receiptStyles.ts`.
- Safety: React text nodes only (no `dangerouslySetInnerHTML`); a `<script>`/`<b>` name must render literally.

---

## 4. Ordered tasks

Order: T1 → T2 → T3 → T4 → T5 (Origin) → T6 (modifier contract) → T7 (render) → T8 (docs + full verification). Tasks are sequential for review.

### Task 1: Branch + fixtures
- Create branch `resto_pos_m6` from `master` (after approval). Add `RestoReportTestBase`/helpers in `tests/Negosio.IntegrationTests/Resto/` building on `RestoTestBase` (settle PAYO + Bill-Out orders, void-item, unpaid-close, seed retail sale).
- **Accept:** fixture can produce: 1 PAYO sale, 1 Bill-Out sale (2 rounds, 2 modifiers, discount, split tender), 1 voided Resto sale, 1 unpaid closure, 1 item-void waste, 1 open order, 1 retail sale.

### Task 2: Overview regression test (no production change)
- Test (`tests/.../Reports/RestoReportsTests.cs`): Overview/branch/register/cashier totals equal expected values over the fixture, and `Overview.NetSales == RestoNet + RetailNet`; open order and unpaid closure contribute 0.
- **Accept:** green with zero edits to `ReportsService` existing methods.

### Task 3: Resto sales report
- Modify `ReportsContracts.cs` (+ `RestoReportFilter`, DTOs, `IReportsService.GetRestoSalesAsync`), `ReportsService.cs` (new method + private helpers; reuse `BaseSalesAsync`, `ResolvedReportRange`), `ReportsController.cs` (`resto/sales`).
- Tests (written first): both service types; multiple rounds/modifiers; discount; full void (appears in Voided by `VoidedAtUtc`, excluded from net); split tender (count=1, payments=2 rows, `Σ Payment.Amount == NetSales`); cash overpayment (change not counted as revenue); missing and duplicate order↔sale links (§2.1: totals unchanged, `Unattributed` + `IntegrityIssues`); settlement retry (one sale); open order excluded; Manila boundaries (sale at 15:59:59Z vs 16:00:00Z, i.e. 23:59:59 vs 00:00 Manila); void next-day moves to void bucket of the later day; tenant isolation; Manager branch forcing; Cashier 403; empty state; reconciliation checks 1–3.
- **Accept:** all above green; Overview tests unchanged and green.

### Task 4: Unpaid-closure and waste reports
- Same three files; no new tables. Tests: closure (mixed Pending/Ready items) → count/value correct, no Sale/Payment; item-void waste of Ready item → waste ItemVoid; void-then-close → no double count; Pending item → no waste; untracked product → not in waste (documented); two variants stay separate rows; same variant in two branches stays two rows (Owner view) and reconciles per (branch, variant); paging bounds (page size clamp) and deterministic order with ties across variants and branches (walk all pages, no dupes/gaps); Manila boundary on `UnpaidClosedAtUtc` and movement time; tenant/branch/role matrix; empty state; reconciliation check 4.
- **Accept:** green; all lists paged.

### Task 5: `Origin` on Sale detail (explicit task)
- Backend: append required `SaleOrigin Origin` to `SaleDetailDto` (`SaleContracts.cs`); project `sale.Origin` in the single constructor call (`SaleQueryService.GetAsync`, `SaleQueryService.cs:154`). `VoidSaleService.VoidAsync` returns `SaleDetailDto` — confirm it routes through `GetAsync` (otherwise update that call too); the compiler flags any missed call site because the parameter is required (no default, so a missing projection cannot silently read as Retail).
- Frontend: add `export type SaleOrigin = 'Retail' | 'Resto'` and `origin: SaleOrigin` to the sale-detail interface in `web/negosio-web/src/api/types.ts`. **No UI behavior change** (hiding Return stays M7). First confirm how enums serialize (string vs number) by checking an existing enum field such as `status` in a real response, and mirror it.
- Tests (written first): GET sale detail for a Retail sale → `Retail`; for a settled Resto sale → `Resto`; void response (`POST …/void`) carries the same origin; list endpoint and receipt endpoint payloads unchanged; existing Sale/Void/Return tests pass unmodified; Resto sale return attempt still `ReturnNotAllowedForResto`; `tsc` passes.
- **Accept:** green; no existing assertion edited.

### Task 6: Receipt/sale-detail modifier contract
- Modify `SaleContracts.cs` (+ `ReceiptModifierDto`, appended optional params), `ReceiptService.cs` (lines + one modifier query), `SaleQueryService.cs:GetAsync` (items + modifiers), `web/negosio-web/src/api/types.ts`.
- Tests (`tests/.../Sales` or Resto): Resto sale receipt returns modifiers in `SortOrder` beneath the right line; renaming/deleting the live `ModifierOption` leaves the receipt unchanged; quantity 3 with a delta shows per-unit delta and unchanged `netAmount`/totals; Retail sale and a pre-M2 sale → empty modifier list, unchanged output; receipt of voided Resto sale still renders; `ReturnNotAllowedForResto` still returned (Void-only).
- **Accept:** green; existing receipt/sale tests untouched.

### Task 7: Receipt rendering + visual verification
- Modify `ReceiptPage.tsx` (render `line.modifiers`), `receiptStyles.ts` (both width blocks).
- Verification: `npm run build` / `tsc` clean; headless-Chrome recipe from memory (`visual-verify-headless-chrome.md`, API stub) screenshots at **Mm58 and Mm80** for: Resto sale w/ 3 modifiers + long names (wrap, no overflow), `<b>x</b>` name literal, Retail receipt (pixel-identical rows to before), voided Resto receipt.
- **Accept:** screenshots reviewed; no horizontal overflow at 58mm; retail unchanged. (No frontend test runner exists in the repo; adding one is out of scope — verification is build + visual.)

### Task 8: Full verification + docs (distinguish done vs proposed)
- Run focused tests after every task; at the end run the full unit + integration suites and the web build (`tsc` + `vite build`).
- **Failure reporting:** no failure is pre-classified as acceptable. Any failing test is reported verbatim (name, assertion, output). If `DeliveryReceiptConcurrencyTests` (or any other test) fails, investigate it: run it in isolation and repeatedly, check whether M6 touched receipts/sales code it exercises (M6 *does* edit `ReceiptService`/`SaleQueryService`, so a receipt-test failure is a possible regression until shown otherwise), read the failure cause, and report the finding — "passes in isolation" is a diagnostic data point, not a verdict. Never claim "all green" with a failure outstanding.
- Update `handover.md`, `C:\Users\Ace\Desktop\negosio-status.md`, design spec §11 (mark M6 status), and this plan's status banner; completed work and proposed work are labelled separately.

**Files touched (summary):** `ReportsContracts.cs`, `ReportsService.cs`, `ReportsController.cs`, `SaleContracts.cs`, `ReceiptService.cs`, `SaleQueryService.cs`, `web/.../api/types.ts`, `ReceiptPage.tsx`, `receiptStyles.ts`, new/updated tests, docs. **Untouched:** `CheckoutService`, `VoidSaleService`, `ReturnService`, Resto order/settlement/KDS/worker code, existing KPI methods.

---

## 5. Migration impact
**None.** Every metric reads existing columns (`Sale.*`, `RestoOrder.ServiceType/SaleId/UnpaidClosed*`, `RestoOrderItem.*`, `StockMovements`, `SaleItemModifiers`). Index check during Task 4: existing `(TenantId, BranchId, CreatedAtUtc)` on `StockMovements` serves the waste range scan; `RestoOrders` has `(TenantId, BranchId, Status)`. If the unpaid-closure query proves slow at scale, an additive index on `(TenantId, BranchId, UnpaidClosedAtUtc)` would be the only candidate — **not proposed now**; would need your approval.

## 6. Unresolved product decisions (recommendations)
| # | Decision | Recommendation |
|---|---|---|
| # | Decision | Status |
|---|---|---|
| D5 | Modifier lines on receipts | **DECIDED:** show as explanatory lines, delta labelled "incl. +X/unit" |
| D-1 | Waste cost | **DECIDED:** excluded; quantity per (branch, variant) only |
| D-2 | Unpaid value | **DECIDED:** all non-voided released items' frozen net amounts, named "unpaid bill value", separate from consumed waste |
| D-3 | Waste scope | **DECIDED:** labelled "inventory-tracked products only" |
| D-4 | Resto report filters | **DECIDED:** branch + period only |
| D-5 | `Origin` on Sale detail | **DECIDED:** add now (Task 5); hiding Return = M7 |
| D-6 | Modifiers on Sale detail | **DECIDED:** data now (Task 6), UI in M7 |
| D-7 | Cancelled-order counts | **DECIDED:** deferred |
| D-8 | Filtered unique index on `RestoOrders(SaleId)` (schema hardening for the 1:1 link) | **OPEN, recommend defer.** M6 handles bad links explicitly instead; an index is a migration and needs your explicit approval; existing tenant DBs could already contain violations to clean first |

## Self-review
- Spec coverage: additive reports (T3, T4), Overview-unchanged test (T2), D5 receipts (T5, T6). ✔
- No placeholders; DTO/method names consistent (`RestoReportFilter`, `ReceiptModifierDto`, `Modifiers`).
- Open risk: the per-sale link-count subquery runs against `RestoOrders.SaleId`, which has only the FK's default non-unique index (verify one exists in the model snapshot) — inspect the generated SQL/plan in T3; if it scans, fall back to a single grouped `RestoOrders` aggregate (`GROUP BY SaleId`) joined once — still no multiplication, because the grouped side is unique per SaleId by construction.
- Rev 2 corrections each map to: link handling §2.1 + T3 tests; waste per (branch, variant) check 4 + T4; deterministic order §3 + T4; payment semantics §1.3/§2.2 check 3; `Origin` T5; failure reporting T8.
