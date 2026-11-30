# Report exports (Excel + PDF) — implementation plan

_Status: APPROVED (2026-11-30, all recommendations accepted) and IMPLEMENTED on `feature/report-exports` (from `master` @ `c026052`), uncommitted. See section 9 for the execution record._

Scope: an **Export** action on (1) the Retail sales report (`/reports`, "Reports" overview) and (2) the Delivery and Pickup schedule reports (`/reports/fulfillment`), producing a genuine `.xlsx` or `.pdf` for a chosen date range. Generation is server-side, reusing the report service's own filtering and calculations.

No schema migration is needed. No persistent database is written by this feature (exports are reads).

---

## 1. Verified current reporting architecture

All facts below were read from the code on `c026052`, not from older docs.

**Backend**
- One controller, `src/Negosio.Api/Controllers/ReportsController.cs`, route `api/reports`, class-level policy `ReportsView` = Owner / Admin / Manager (`AuthorizationPolicies.ManagementRoles`). Cashier and other roles never reach it.
- One service, `src/Negosio.Application/Reports/ReportsService.cs` (+ `ReportsService.Resto.cs`), interface `IReportsService` in `ReportsContracts.cs`. All aggregation is SQL (EF LINQ) over `Sales`, `SaleItems`, `Payments`, `SaleReturns`, `DeliveryReceipts`.
- **Scoping** is in the service, not the controller: every query filters `TenantId == ICurrentUser.TenantId`; branch goes through `IBranchAccessResolver.ResolveListFilterAsync(requestedBranchId)` (Manager forced to own branch, Owner/Admin may pick one or all). Sales-side filters are built once in `BaseSalesAsync` / `BaseReturnsAsync` (branch, register, cashier).
- **Dates (sales):** `ReportPeriodResolver` turns `Period` (+ `FromDate`/`ToDate` for `Custom`) into a half-open UTC range `[fromUtc, toUtc)` from **inclusive Asia/Manila calendar dates** (fixed UTC+8). Sales are dated by `Sale.CreatedAtUtc`, voids by `VoidedAtUtc`, returns by `SaleReturn.CreatedAtUtc`.
- **Sales formulas** (`ComputeKpisAsync`, private): Gross = Σ `Subtotal`; Discounts = Σ `DiscountTotal`; Tax = Σ `TaxTotal`; Net = Σ `GrandTotal` (includes `DeliveryCharge`, documented as not a deliberate revenue decision); Transactions = count of qualifying sales; Average = Net / Transactions (`Money.Round`); Items sold = Σ `SaleItem.Quantity`; Returns = Σ `SaleReturn.TotalRefund` by return date; Net collected = Net − Returns; Voided count/value = Σ `GrandTotal` of voided sales by `VoidedAtUtc`. "Qualifying" = created in range and `Status != Voided` (Completed, PartiallyRefunded, Refunded all stay in, offset by returns).
- **Payment breakdown** (`ComputePaymentMethodsAsync`) groups `Payment` **records** by method over qualifying sales — a split-tender sale contributes to several methods, never twice to the transaction count. `Payment.Amount` is the applied amount (change excluded).
- **Origin:** `Sale.Origin` (Retail / Resto). The overview and every other sales report **include Resto-origin sales** (contracts comment: "Resto sales are ordinary Sale rows, so every report above already includes them"). The on-screen "Reports" page is therefore an all-origin sales report today.
- **Delivery report** (`GetDeliveriesAsync`): one row per `DeliveryReceipt` with `Method = Delivery`, linked sale **not voided**; filters branch, `Preset` (Today / Upcoming / Overdue / Delivered / Cancelled) **or** explicit `FromDate`/`ToDate` on `ScheduledDate` (a `DateOnly` business date, inclusive) + `Status`, plus free-text `Search`. Totals are computed over the full filtered set: `TotalSchedules` (rows) and, over **distinct sales**, `DistinctSalesCount`, free/charged counts, `TotalDeliveryCharges`, average charge per sale — so a sale with replacement schedules is counted once. `SaleGrandTotal` and `DeliveryCharge` on each row are live reads of the sale and repeat on every schedule of that sale.
- **Pickup report** (`GetPickupsAsync`): same shape for `Method = Pickup`; no address; `DeliveryCharge` forced to 0; totals `TotalSchedules`, `DistinctSalesCount`.
- **Sale fulfillment view** (`GetDeliveryFulfillmentAsync`): one row per delivery-bearing sale, **no date filter**, status derived in memory.
- **Paging cap:** `PagedResult.MaxPageSize = 100`. The existing endpoints cannot return a full dataset — an export needs the same filtered query without paging.
- **Isolation:** tenant DBs have `READ_COMMITTED_SNAPSHOT` **off** and `ALLOW_SNAPSHOT_ISOLATION` **off** (checked on the dev tenant). The several report queries are not one consistent snapshot today.
- **Errors:** `ExceptionHandlingMiddleware` maps `BusinessRuleException` / `ConflictException` / `UnauthorizedAppException` etc. to JSON errors with a code.
- **Libraries:** no spreadsheet or PDF package anywhere (backend: EF Core, FluentValidation, Serilog, Swashbuckle, JWT; frontend: React, TanStack Query, Recharts, lucide). The only "print" pattern is browser `window.print()` for receipts.
- **Architecture guards** (Resto extraction): `HostCompositionTests` pins every route against `Architecture/Baselines/api-routes.txt` — new export routes will change it (a deliberate, reviewed baseline update). `ProjectDependencyTests` pins the project graph (unchanged by this plan).

**Frontend** (`web/negosio-web/src`)
- `pages/ReportsPage.tsx` — overview KPIs, trend, payment methods, top products, categories. Filters via `hooks/useReportFilters.ts` (URL-synced `period`, `fromDate`, `toDate`, `branchId`, `registerId`, `cashierId`) and `components/reports/ReportFilterBar.tsx`. Branch picker shown only to Owner/Admin.
- `pages/FulfillmentReportsPage.tsx` — tabs Deliveries (sub-views "Delivery schedule" / "Sale fulfillment") and Pickups; filters search + branch (shown when the tenant has >1 branch) + preset. **No date-range control in the UI**, although the API accepts one.
- `api/client.ts` `apiRequest` adds the bearer token and parses JSON; there is no blob/download helper.
- Shared `components/ui/Modal.tsx` already handles portal, focus trap, focus restoration (fixed in M7 Stage 1) and viewport clamping.

## 2. Report pages and endpoints in scope

| UI entry point | Export of | Existing data source reused |
|---|---|---|
| `/reports` (Reports page header) | **Sales report** | `BaseSalesAsync`, `BaseReturnsAsync`, `Qualifying`, `ComputeKpisAsync`, `ComputePaymentMethodsAsync`, `GetCategoryPerformanceAsync` |
| `/reports/fulfillment` → Deliveries → Delivery schedule | **Deliveries report** | the filtered query inside `GetDeliveriesAsync` (extracted, see Task B2) and its totals |
| `/reports/fulfillment` → Pickups | **Pickups report** | the filtered query inside `GetPickupsAsync` and its totals |

Out of scope (unchanged): Performance reports (branch / register / cashier / sessions), Resto reports, the Deliveries "Sale fulfillment" sub-view (no date basis — see decision Q4), and any combined fulfillment report (it was removed deliberately and stays removed).

New endpoints (same controller, same `ReportsView` policy, same service-level scoping):

```
GET api/reports/exports/sales?format=xlsx|pdf&period=…&fromDate=…&toDate=…&branchId=…&registerId=…&cashierId=…
GET api/reports/exports/deliveries?format=xlsx|pdf&fromDate=…&toDate=…&status=…&branchId=…&search=…
GET api/reports/exports/pickups?format=xlsx|pdf&fromDate=…&toDate=…&status=…&branchId=…&search=…
```

- Fulfillment exports always use explicit filters (the existing `Preset = All` path); a preset on screen is translated into explicit dates/status by the dialog (section 3.2).
- Responses: `200` with `Content-Type` `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` or `application/pdf`, `Content-Disposition: attachment; filename="…"; filename*=UTF-8''…`, `Cache-Control: no-store`. Errors are the normal JSON error body.

## 3. Columns, summaries and date semantics

### 3.1 Sales report

**Date basis:** "Sale date — when the sale was completed at the till (Asia/Manila)". Voids are listed by void date and returns by return date, exactly as the on-screen KPIs attribute them; the summary says so in words.

**Scope:** identical to the on-screen report — same tenant, branch rule, register and cashier filters, all sale origins (Retail and Resto; an `Origin` column makes Resto rows visible). See decision Q1 if Retail-only is wanted instead.

**Summary** (figures from the authoritative `ComputeKpisAsync` result, not re-added in the renderer): Gross sales, Discounts, Tax, Net sales (with the note "includes delivery charges"), Transactions, Average sale, Items sold, Returns (count, value), Net collected, Voided sales (count, value, "excluded from the figures above").

**Sales detail** — one row per qualifying sale (created in range, not voided), ordered by sale date:

| Column | Source | Type |
|---|---|---|
| Sale # | `SaleNumber` | text |
| Date & time | `CreatedAtUtc` → Manila | date-time |
| Branch | branch name | text |
| Register | register name (via session) | text |
| Cashier | `CreatedByUserId` → name | text |
| Origin | `Retail` / `Restaurant` | text |
| Status | Completed / Partially refunded / Refunded | text |
| Items | Σ `SaleItem.Quantity` | number |
| Gross | `Subtotal` | PHP |
| Discount | `DiscountTotal` | PHP |
| Tax | `TaxTotal` | PHP |
| Delivery charge | `DeliveryCharge` | PHP |
| Net (sale total) | `GrandTotal` | PHP |
| Cash, Card, GCash, Maya, Bank transfer, Other | Σ `Payment.Amount` per method for this sale | PHP |
| Payment methods | distinct methods joined with " + " | text |

Reconciliation rules (asserted in code before the file is returned, see 3.4): row count = Transactions; Σ Gross / Discount / Tax / Net = the summary figures; each payment column total = the Payment Breakdown amount for that method. Split tender therefore appears as one sale row with several method amounts, never as extra rows.

**Payment breakdown** — exactly `ComputePaymentMethodsAsync`: method, amount, number of payment records, share %. Footnote: "Counts payment records; a split-tender sale counts once per method."

**Voided sales** (voided in range, by `VoidedAtUtc`): Sale #, sale date, voided at, voided by, approved by, reason, branch, value (`GrandTotal`). Σ value = summary voided value.

**Returns** (processed in range, by `SaleReturn.CreatedAtUtc`): Return #, original Sale #, return date, branch, processed by, approved by, reason, refund (`TotalRefund`). Σ refund = summary Returns.

**Categories** — `GetCategoryPerformanceAsync` unchanged (it is already unbounded). Top products is capped at 50 by design and is **not** exported as "all products" unless decision Q6 says otherwise.

No inventory cost, no customer data (sales have no customer), no IDs or tokens.

### 3.2 Deliveries report

**Row = one delivery schedule** (a `DeliveryReceipt`), not a sale. Replacement schedules are separate rows; sales-level money is never summed from rows.

**Date basis:** "Scheduled delivery date (business date, inclusive)" — the existing `ScheduledDate` filter. Not the sale date.

**Dialog defaults from the on-screen preset** (the export always sends explicit filters):

| On-screen preset | Export From / To | Status |
|---|---|---|
| All | first day of this month → today | All |
| Today | today → today | Pending |
| Upcoming | tomorrow → today + 30 days (editable) | Pending |
| Overdue | first day of this month → yesterday (editable) | Pending — identical to the server's overdue rule (`Pending` and `ScheduledDate < today`) |
| Delivered | this month | Completed |
| Cancelled | this month | Cancelled |

Branch and search text carry over from the page and are printed in the summary. Voided sales' schedules are excluded, as on screen.

**Summary** (existing `DeliveryReportTotalsDto`, computed by the same query): Schedules, Distinct sales, Free-delivery sales, Charged-delivery sales, Total delivery charges (per distinct sale), Average charge per sale; plus schedules by status (Pending / Delivered / Cancelled / of which overdue) — a server-side count over the same filtered set (count only, no money).

**Detail**: Delivery (sequence "Delivery 2"), Sale #, Scheduled date (date), Status, Overdue (Yes/No, as of generation time), Recipient, Address, Contact number, Notes, Delivery charge (reference), Sale total (reference), Payment methods, Prepared by, Delivered at, Cancelled at, Cancellation reason, Cancellation disposition, Created at.

The two money columns are labelled **"(per sale, repeats on each schedule — not a total)"** in the header note, and the sheet/PDF has **no column total** for them; the only charge total is the distinct-sale one in the summary. Address and contact number: decision Q5.

### 3.3 Pickups report

Same as deliveries with Method = Pickup: no address, no delivery charge; summary = Schedules, Distinct sales, schedules by status. Date basis "Scheduled pickup date". Preset mapping as above, with Claimed → Completed and Pending → Pending/this month. "Sale total (reference)" column with the same non-additive label.

### 3.4 Consistency while data changes

Snapshot isolation is off, and running the export inside a SERIALIZABLE/REPEATABLE READ transaction would block tills on the `Sales` table, so:

1. Run the authoritative summary query (unchanged code), then the detail queries, then the summary again.
2. Verify server-side: detail-derived counts and sums equal the summary (sales: count, Gross, Discount, Tax, Net, each payment method, voided, returns; fulfillment: row count = `TotalSchedules`, distinct sale count), and the two summary runs are identical.
3. On mismatch, retry the whole read (max 3 attempts); if it still differs, return `409 EXPORT_DATA_CHANGED` — "Sales changed while the export was being prepared. Please try again." Never ship a file whose detail and summary disagree.
4. The file states "Data as of <generation time, Asia/Manila>".

These checks compare against the existing calculations; they add no new financial formula.

## 4. Export dialog wireframe

```
┌───────────────────────────────────────────────────────────┐
│ Export report                                         [×] │
├───────────────────────────────────────────────────────────┤
│ Report        Sales report                                │
│                                                           │
│ Date range  ⓘ Based on the sale date (Asia/Manila).       │
│ From [2026-11-01]        To [2026-11-30]                  │
│                                                           │
│ Branch       [ Main                        ▾ ]  (Owner/Admin only;
│ Register     [ All registers               ▾ ]   Manager sees "Your branch: Main")
│ Cashier      [ All cashiers                ▾ ]            │
│                                                           │
│ Format       (•) Excel (.xlsx)   ( ) PDF (.pdf)           │
│                                                           │
│ ⚠ error / limit message area (role="alert")               │
├───────────────────────────────────────────────────────────┤
│                              [ Cancel ]  [ ⟳ Exporting… ] │
└───────────────────────────────────────────────────────────┘
```

Fulfillment variant: Report = "Deliveries" / "Pickups"; date help text "Based on the scheduled delivery date (pickup date)"; fields Branch, Status (All / Pending / Delivered|Claimed / Cancelled), Search (pre-filled, editable); same Format and actions.

Behaviour: built on the shared `Modal` (focus trap, Escape, focus returns to the Export button); labelled inputs (`<label for>`), radio group with `fieldset/legend`; date inputs validated (both required, From ≤ To, range ≤ limit) before sending; while generating the Export button shows a spinner and "Exporting…", is `disabled` + `aria-busy`, and a second click is ignored; Cancel aborts the request (`AbortController`); success triggers the download and closes the dialog with a toast "Sales report downloaded"; errors stay in the dialog. Retail blue theme (no module theme override on these pages). Export button: secondary button with a download icon in the page header.

## 5. File layouts

### 5.1 Excel (.xlsx)

Common: workbook title/author properties = business name; every sheet has a bold header row, frozen panes below the header (and first column on wide sheets), AutoFilter on the table range, column widths sized to content with caps (long text wrapped, e.g. address/notes ≤ 50 chars wide), money cells numeric with format `"₱"#,##0.00;-"₱"#,##0.00`, quantities `#,##0.###`, dates `yyyy-mm-dd`, date-times `yyyy-mm-dd hh:mm` (already converted to Manila; no time-zone serial tricks), percentages `0.0%`.

- **Summary**: rows of label → value: Business, Report, Branch scope, Register, Cashier, Status/Search (fulfillment), Period (`2026-11-01 to 2026-11-30`, inclusive), Date basis (sentence), Time zone (`Asia/Manila (UTC+8)`), Generated at, Generated by (user's name), Row count; then the totals block (3.1 / 3.2 / 3.3).
- Sales: **Sales**, **Payment Breakdown**, **Voided Sales**, **Returns**, **Categories**.
- Deliveries / Pickups: **Schedules** (+ status counts in Summary).
- Empty result: sheets still present with headers and a single "No records for the selected filters." row on the Summary.

**Formula safety:** every user-entered or name field (sale #, names, recipient, address, notes, reasons, search text, branch/register names) is written as an explicit string cell; values starting with `=`, `+`, `-`, `@`, tab or CR additionally get the cell `QuotePrefix` style so Excel never re-interprets them on edit. No `<f>` formula element is ever written for data cells (verified by test by opening the package XML).

### 5.2 PDF

A4 landscape, margins 12 mm, base font 9 pt (table 8.5 pt, never below 8), embedded TrueType font that contains `₱` (U+20B1) — candidate: Noto Sans or Inter TTF (SIL OFL), committed under `src/Negosio.Infrastructure/Reports/Fonts` with its licence file.

```
┌────────────────────────────────────────────────────────────────────────────┐
│ KATE'S HARDWARE                                   Sales report             │
│ Branch: Main · Register: All · Cashier: All       1 Nov 2026 – 30 Nov 2026 │
│ Date basis: sale date · Asia/Manila (UTC+8) · Generated 30 Nov 2026 14:05  │
├────────────────────────────────────────────────────────────────────────────┤
│ [Net sales ₱…] [Transactions …] [Average ₱…] [Discounts ₱…] [Returns ₱…]   │
│ Gross ₱… · Tax ₱… · Net collected ₱… · Voided 2 (₱…, excluded)             │
├────────────────────────────────────────────────────────────────────────────┤
│ Sale # │ Date & time │ Branch │ Cashier │ Origin │ Items │ Gross │ Disc │… │  ← repeats on every page
│ …                                                                          │
├────────────────────────────────────────────────────────────────────────────┤
│ Payment breakdown table · Voided sales table · Returns table               │
│ Negosio · Sales report · 1 Nov–30 Nov 2026            Page 3 of 7          │
└────────────────────────────────────────────────────────────────────────────┘
```

- Sales PDF detail uses a narrower column set than Excel (Sale #, Date & time, Branch, Cashier, Origin, Items, Gross, Discount, Tax, Net, Payment methods); the per-method amounts stay in the Payment breakdown table. Totals row under the detail table comes from the summary, not from the renderer.
- Fulfillment PDF: Delivery/Pickup #, Sale #, Scheduled, Status, Recipient, Contact, Address (wrapped), Notes (wrapped), Prepared by, Sale total (reference), Delivery charge (reference) — no column totals.
- Long text wraps inside its cell (fixed relative widths, no clipping); table header row marked as heading so it repeats; rows don't split mid-row where possible; footer "Page X of Y". Empty result prints the header/summary and "No records for the selected filters."
- Text-based PDF (vector text, selectable), never a screenshot.
- The mockup mentioned in the brief **was not attached**; the layout above is my proposal until I see it (decision Q8).

## 6. Dependencies and licensing

| Need | Recommendation | Licence | Why |
|---|---|---|---|
| Excel | **ClosedXML 0.105.x** (built on Open XML SDK) | MIT | Real .xlsx, styles, freeze panes, AutoFilter, quote-prefix; widely used; no runtime/OS dependency |
| PDF | **PDFsharp-MigraDoc 6.2.x** (cross-platform "Core" build) | MIT | Document model with tables, repeating heading rows, page fields, landscape; no revenue condition. Needs a font resolver → we embed our own TTF anyway |
| PDF (alternative) | QuestPDF 2026.x | QuestPDF Community licence: free only for organisations under USD 1M annual gross revenue (public companies and public bodies excluded); otherwise paid | Nicer fluent layout API, but the commercial condition applies to whoever runs Negosio — your call (Q2) |
| Tests | PdfPig (Apache-2.0) as a **test-only** reference to extract PDF text/page count; ClosedXML to read workbooks back | Apache-2.0 / MIT | Assertions on real file contents |
| Font | Noto Sans or Inter TTF | SIL OFL 1.1 | Peso glyph, embeddable |

Rejected: EPPlus (non-commercial licence since v5), iText (AGPL), browser-side generation (would need the full dataset and totals in the browser), headless Chrome HTML-to-PDF (heavy runtime dependency).

Placement: renderers live in `Negosio.Infrastructure/Reports/Export` behind `IReportExcelRenderer` / `IReportPdfRenderer` (interfaces in Application), so Application keeps no file-format dependency. The data side is a new `ReportsService.Export.cs` partial (same class, so it calls the private `BaseSalesAsync` / `Qualifying` / `ComputeKpisAsync` directly instead of duplicating them).

Resource limits:
- Maximum range **366 days**; maximum **20,000 detail rows for Excel, 3,000 for PDF** (≈ 75 pages). The row count is checked with a `COUNT` before anything is materialised; over the limit → `422 EXPORT_TOO_LARGE` with the actual count and the limit, shown in the dialog ("This export has 25,312 sales; the limit is 20,000. Choose a shorter date range."). Never truncated.
- At most 2 concurrent exports per API process (`SemaphoreSlim`; a third waits up to 10 s, then `503 EXPORT_BUSY`), request `CancellationToken` passed through every query, generation in memory (bounded by the row limits), response written as a byte array with `Content-Length`. No background job infrastructure — at these sizes synchronous generation is a few seconds.

## 7. Implementation tasks and acceptance tests

**B1 — Export contracts and limits (Application).** `ReportExportFormat`, `SalesExportRequest` (= `ReportFilter` + format), `FulfillmentExportRequest` (branch, from, to, status, search, format), the export data models (summary + row lists), `ReportExportLimits`, error codes `EXPORT_TOO_LARGE`, `EXPORT_DATA_CHANGED`, `EXPORT_BUSY`, `EXPORT_RANGE_INVALID`. Validators: dates required, From ≤ To, ≤ 366 days.

**B2 — Extract the fulfillment filtered queries.** Move the filter-building part of `GetDeliveriesAsync` / `GetPickupsAsync` into private `BuildDeliveryQueryAsync` / `BuildPickupQueryAsync` (branch scope, preset/explicit filters, search, not-voided join) used by both the paged endpoint and the export. Pure refactor: existing `RestoReportsTests`, delivery/pickup report tests must pass unchanged (behaviour gate before continuing).

**B3 — Sales export data (`ReportsService.Export.cs`).** Count → limit check; summary via `ComputeKpisAsync` + `ComputePaymentMethodsAsync` + `GetCategoryPerformanceAsync`; detail rows via `Qualifying(BaseSalesAsync(filter))` with per-sale payment sums (one grouped query over `Payments` joined to the qualifying set, pivoted in memory), voided rows, return rows, names joined; verification + retry (3.4).

**B4 — Fulfillment export data.** Same pattern over B2's queries; status counts; verification of row count and distinct-sales count against the totals.

**B5 — Excel renderer (Infrastructure, ClosedXML).** Shared sheet helpers (header, money/date formats, freeze, filter, widths, wrap, safe text writer).

**B6 — PDF renderer (Infrastructure, MigraDoc).** Font resolver with the embedded TTF, page setup, header block, summary cards, tables with heading rows, footer page numbers.

**B7 — Controller actions + DI.** Three `GET` actions on `ReportsController` (inherit `ReportsView`), concurrency gate, `File(...)` with content type and filename `Negosio_<Report>_<from>_to_<to>.<ext>` (`Sales`, `Deliveries`, `Pickups`); CORS `WithExposedHeaders("Content-Disposition")`. Update `api-routes.txt` baseline deliberately.

**F1 — Download helper.** `apiDownload(path, signal)` in `api/client.ts`: bearer header, blob on 200, JSON error parsing otherwise (same error type as `apiRequest`), 401 handler preserved; filename from `Content-Disposition` with a client-side fallback using the same naming rule; object-URL download + revoke.

**F2 — `ExportReportDialog` component** (section 4), driven by a per-report config (title, date help text, fields, default mapping from page state, endpoint).

**F3 — Wire into `ReportsPage` and `FulfillmentReportsPage`** (Delivery schedule and Pickups only; button hidden on the Sale fulfillment sub-view).

**V — Verification** (below). Then a written verification record in this file.

### Acceptance tests

Backend integration tests (throw-away `Negosio_Test_*` databases, real HTTP through the API, files parsed back with ClosedXML / PdfPig):

1. **Authorization:** Cashier / InventoryStaff / KitchenStaff / Viewer → 403 on all three; anonymous → 401; Manager requesting another branch's `branchId` gets only own-branch rows (same as the on-screen report); cross-tenant data never appears (two tenants seeded, ids of the other tenant's branch/register/cashier passed → no foreign rows).
2. **Reconciliation:** for identical filters, every summary figure in the workbook equals the on-screen endpoint's (`overview`, `deliveries`, `pickups`) response; Σ detail columns equal the summary; payment-method totals equal the overview breakdown.
3. **Split tender:** a sale paid Cash + GCash is one detail row with both amounts; transactions count 1; breakdown counts 2 payment records.
4. **Voids / returns / statuses:** sale created day 1 and voided day 2 — day-1 export excludes it from sales and voided sheet; day-2 export lists it under Voided only. Partial and full refunds stay in Sales at original value and appear in Returns on the return date.
5. **Origin:** a Resto-origin sale in range appears with Origin "Restaurant" and in the totals (matching the on-screen report).
6. **Midnight boundaries:** sales at 23:59:59 and 00:00:00 Manila on the boundary days land on the correct side; a custom single-day range works; fulfillment `ScheduledDate` From/To inclusive.
7. **All rows beyond paging:** 250 deliveries → export has 250 rows (endpoint page size 100).
8. **Replacement schedules:** a sale with a cancelled schedule and its replacement → 2 schedule rows, 1 distinct sale, delivery charge counted once in the summary; no money column total present.
9. **Empty result:** valid xlsx/pdf with headers and the "No records" note; PDF has 1 page.
10. **Multi-page PDF:** 3,000 rows → page count > 1, header text present on every page (PdfPig per-page text), "Page N of M" correct.
11. **Formula-like text:** recipient `=HYPERLINK("http://x","y")`, notes `+1`, `-2`, `@SUM(A1)` → cells are strings, no `<f>` elements in sheet XML, quote-prefix set; long (1,000-char) notes wrap; names with `&<>"'` and Filipino characters (ñ) round-trip; `₱` renders (PdfPig text contains U+20B1).
12. **Limits:** range > 366 days → 400 `EXPORT_RANGE_INVALID`; row count over the limit → 422 `EXPORT_TOO_LARGE` with counts (limit lowered via options in the test); third concurrent export → 503 after the wait (test-only short timeout).
13. **Data changing during generation:** a test hook inserts a sale between summary and detail reads → the export retries and the final file is consistent, or returns 409 after 3 attempts.
14. **Headers:** content type, `Content-Disposition` filename, `Cache-Control: no-store`.
15. **Regression:** full unit + integration suites, architecture guards (routes baseline updated in the same commit, nothing else changed).

Frontend:
- Vitest: filename builder, preset → explicit-filter mapping (all presets, incl. Overdue = Pending up to yesterday), dialog validation.
- **Stub-browser scenes** (labelled STUB, `tools/visual` harness): dialog opens with page filters as defaults, keyboard-only flow, Escape and focus return, Manager sees no branch picker, double click sends one request, loading state, error from a 422/409/503 stub shown in the dialog, download triggered with the right filename; Retail blue confirmed.
- **Real-API checks** (separate record): run the API locally with `Database__MigrateOnStartup=false` and `Resto__Reconciliation__Enabled=false`; export from the Kate's Hardware dev tenant (read-only — exports write nothing); open the workbook in Excel/LibreOffice and the PDF in a viewer; screenshot PDF pages for visual inspection. No test data is created in that tenant by me; if it has no sales yet, real-API checks wait for your walkthrough data or use a disposable tenant you approve.

## 8. Decisions needed from you

- **Q1 — Sale origin.** The on-screen Reports page includes Resto (restaurant) sales. Recommended: the export matches it (all origins, with an Origin column). Alternative: Retail-only export — then it would *not* reconcile with the screen unless the page also gets an origin filter.
- **Q2 — PDF library.** Recommended: PDFsharp-MigraDoc (MIT, no conditions). QuestPDF only if Negosio's operator qualifies for its Community licence (<USD 1M revenue, not public/government) or buys a licence.
- **Q3 — Fulfillment default ranges.** Approve the preset mapping in 3.2 (esp. "All" → this month, "Upcoming" → next 30 days).
- **Q4 — Sale fulfillment sub-view.** It has no date. Recommended: no export there in v1. Alternative: add a sale-date filter (new filter, small backend change).
- **Q5 — Recipient contact number and address** are returned by the existing endpoint to Owner/Admin/Manager but the table shows only the recipient name. Recommended: include them (a delivery run sheet needs them). Alternative: omit.
- **Q6 — Product detail.** Export the existing Categories table only (recommended), or also an all-products sales sheet (a new uncapped variant of the top-products query).
- **Q7 — Limits.** 366 days; 20,000 rows Excel; 3,000 rows PDF; 2 concurrent exports. Adjust if your expected volumes differ.
- **Q8 — Mockup.** The brief refers to an attached PDF mockup; none was attached. Share it if you want the PDF to follow it; otherwise the layout in 5.2 is used.
- **Q9 — Delivery charge in Net sales.** Existing behaviour (documented in the service) folds delivery charges into Net sales. The export keeps it and labels it; changing it is out of scope.

## Sources (licensing, checked 2026-11-30)
- ClosedXML on NuGet (0.105.1, MIT): https://www.nuget.org/packages/closedxml
- PDFsharp & MigraDoc licensing (MIT): https://pdfsharp.net/Licensing.ashx ; repository https://github.com/empira/PDFsharp
- QuestPDF Community licence and pricing: https://www.questpdf.com/license/community.html , https://questpdf.com/pricing.html

## 9. Execution record (2026-11-30)

Decisions: all recommendations in section 8 accepted (Q1 all origins + Origin column; Q2 PDFsharp-MigraDoc; Q3 preset mapping; Q4 no export on Sale fulfillment; Q5 address + contact included; Q6 Categories sheet only; Q7 limits as proposed; Q8 layout of 5.2, no mockup received; Q9 delivery charge stays in Net sales, labelled).

**Backend**
- `Application/Reports/Export/`: contracts + options (`Reports:Export`), `ReportExportService` (range check, size limits, process-wide `ReportExportGate`, file names), `ReportExportConsistency` (pure detail-vs-summary checks).
- `ReportsService.Export.cs` (partial of the existing service): reuses `BaseSalesAsync`, `Qualifying`, `ComputeKpisAsync`, `ComputePaymentMethodsAsync`, `GetCategoryPerformanceAsync`, and for fulfillment the reports' own totals (`GetDeliveriesAsync`/`GetPickupsAsync`, page size 1). Read summary → detail → summary, verify, retry ≤3, else 409.
- Refactor: the delivery/pickup schedule filter moved into `FilteredFulfillmentReceiptsAsync` (shared by report and export); behaviour unchanged (existing report tests green).
- `Infrastructure/Reports/Export/`: `ExcelReportRenderer` (ClosedXML 0.105.1), `PdfReportRenderer` (PDFsharp-MigraDoc 6.2.2) with embedded Noto Sans Regular/Bold (OFL, licence file alongside; ₱ and ñ glyphs verified in the cmap).
- API: `GET api/reports/exports/{sales|deliveries|pickups}` under `ReportsView`, `Cache-Control: no-store`, CORS exposes `Content-Disposition`. Routes baseline updated (+3 lines, reviewed); tenant schema baseline unchanged — **no migration**.

**Frontend**: `lib/reportExport.ts` (Manila dates, period/preset mapping, validation, file names), `apiDownload` in `api/client.ts`, `reportsApi.export*`, `components/reports/ExportReportDialog.tsx`, Export buttons on `ReportsPage` and `FulfillmentReportsPage` (Delivery schedule + Pickups only).

**Deviations / findings during implementation**
- Sale numbers come from per-branch counters, so distinct-sale checks use the sale id, never the number.
- MigraDoc's `Orientation.Landscape` produced a portrait page with a rotate flag; the page is now a real 297 × 210 mm page.
- `FulfillmentStatus.Unscheduled` exists and is now labelled.
- Visual inspection of rendered PDFs (PDFium raster, scratch only) found and fixed: status text overflowing its column, long unbroken text overflowing (soft-hyphen break points every 12 characters, never at a word end), tables/cards offset from the margin.
- **Bug found by the stub scenes and fixed:** the duplicate-click guard read `pending` state, which is stale for clicks before React re-renders; a second request went out and, after Cancel, the first one still downloaded. The guard now uses the in-flight ref. Mutation-tested (reverting it fails S5).

**Verification**
| Check | Result | Kind |
|---|---|---|
| Unit tests (incl. 9 new export tests) | 286 passed, 0 failed | unit |
| Full integration suite (incl. 14 new `ReportExportTests`) | 612 passed, 0 failed (42 m 8 s) | real API + throw-away SQL DBs |
| Export + fulfillment + architecture tests on the final build | 27 passed, 0 failed | real API + throw-away SQL DBs |
| Vitest (incl. 15 new) | 162 passed | unit |
| tsc / vite build / oxlint | clean / OK / only the pre-existing `PosTerminal.tsx` warning | static |
| `report-export-scenes.mjs` | 39/39 | **STUB** browser |
| Regression scenes: Retail+Stage 1 / design / module / Retail dialogs | 90/90, 36/36, 46/46, 34/34 | **STUB** browser |
| Sample PDFs (synthetic data: 120 sales, 90 deliveries incl. long text, empty pickups) rendered to PNG and inspected | layout, repeated headers, page X of Y, ₱, wrapping, empty state OK | visual |

The integration tests parse every file back: workbook sheets, numeric money cells with ₱ format, date cells, frozen header, AutoFilter, no `<f>` formula elements, quote prefix on `=`/`+`/`-`/`@` text, totals equal to the on-screen endpoints, split tender, void/return attribution, Manila midnight boundaries, Resto origin, 101 deliveries beyond the 100-row page, replacement schedules counted once, PDF landscape/page count/headers per page, role 403/anonymous 401, Manager branch forcing, cross-tenant branch id, range/size errors.

**Not done**
- Workbooks were inspected programmatically (ClosedXML read-back + XML), not opened in Excel/LibreOffice (neither is installed here).
- No manual real-API export from the Kate's Hardware dev tenant yet (needs a signed-in user; exports are read-only).
- The "data changed during generation" retry path is unit-tested at the comparison level (`ReportExportConsistency`), not forced end-to-end.
- Rendering is not cancellable once the data has been read (queries are).
