# RestoPOS M7 — targeted dev-database preflight and real-API acceptance instructions

Status: **APPROVED and RUNNING (2026-10-18).** Approved by you: create `M7 Acceptance Cafe` — Platform DB registration records and the new tenant database only. The API, fault proxy and web app are up (see §A.8); the tenant is created when you register in the browser. Results are recorded in `2026-10-18-resto-m7-acceptance-results.md`. The migration `20261018041255_AddRestoProductStationsAndNameUniqueness` has only ever been applied to disposable `Negosio_Test_*` databases. Applying it, committing, merging and pushing each need your explicit instruction.

Everything marked **READ-ONLY** below is safe to run. Everything marked **NEEDS YOUR GO** changes a database or starts the API against real data.

---

## 0. Facts about this machine's dev setup (from the repo)

| Item | Value |
|---|---|
| SQL Server | LocalDB `(localdb)\MSSQLLocalDB`, Windows auth |
| Platform DB | `Negosio_Platform` (table `dbo.TenantDatabases`: `TenantId`, `DatabaseName`, `ServerKey`, `Status`) |
| Tenant DBs | one per tenant, names in `TenantDatabases.DatabaseName` (database-per-tenant) |
| API (dev) | `http://localhost:5170` (profile `http`); web dev server `http://localhost:5173` (default `VITE_API_BASE_URL` = `http://localhost:5170`) |
| **Danger 1** | `appsettings.Development.json` has `Database:MigrateOnStartup: true`. Starting the dev API on this branch with that setting **migrates the platform DB and EVERY existing tenant DB** (`Program.cs`, `ApplyMigrationsAsync`). Always start with `Database__MigrateOnStartup=false`. |
| **Danger 2** | `MigrateOnStartup=false` prevents migrations; it does **not** stop background processing. The PAYO release worker (`PayoReleaseWorker`) visits **every Active tenant in `Negosio_Platform.TenantDatabases`** each cycle, including the 40 existing ones, and RELEASES any due settled round it finds. There is no tenant allow-list. So BOTH settings are required: `Database__MigrateOnStartup=false` and `Resto__Reconciliation__Enabled=false`. Test manual release first; see §C before enabling the worker. |
| New tenants | `TenantProvisioningService` runs `MigrateAsync` on the NEW tenant DB at registration, independent of `MigrateOnStartup`. So a freshly registered tenant gets the new schema without migrating any existing tenant DB. (Registration DOES write to the shared Platform DB: 3 rows — intentional and approved.) |
| Platform schema | This branch adds **no** platform migration; only the tenant schema changes. |
| Release worker | `Resto:Reconciliation` — `Enabled` (default true), `PollIntervalSeconds` 15, `ReleaseGraceSeconds` 30 |

Two ways to get a real database to test against (pick one — **recommended: A**):

* **A. Fresh tenant (recommended; details and steps in §A, awaiting your approval).** Register a new Food & Beverage tenant while the API runs with `MigrateOnStartup=false`. Only that tenant's new database receives the migration. No existing data is touched, nothing to roll back except dropping that one test database.
* **B. One existing tenant database.** Preflight → back up → apply the migration to that ONE database → test. Needed only if you want to test against real existing data.

---

## A. Fresh dev tenant for first-login testing — PROPOSAL (nothing created yet)

### A.1 Why a fresh tenant
`POST /api/auth/register` provisions a brand-new tenant database and runs ALL tenant migrations (including the M7 one) on that new database only. No existing tenant database is touched.

### A.2 Tenant details I propose (please approve or change)
| Field | Value | Notes |
|---|---|---|
| `businessName` | `M7 Acceptance Cafe` | not used by any existing tenant (checked) |
| `businessType` | `FoodAndBeverage` | the Restaurant navigation shows from the start |
| `branch.name` / `branch.code` | `Main Branch` / `MAIN` | |
| `branch.addressLine1` / `city` / `province` | `1 Test Street` / `Odiongan` / `Romblon` | `addressLine2`, `postalCode` omitted |
| `owner.firstName` / `lastName` | `M7` / `Tester` | |
| `owner.email` | `m7.acceptance@negosio.test` | no login with an `m7.` prefix exists (checked); emails are unique across the platform |
| `owner.password` | **you choose** (min 8 chars, upper + lower + digit + special). A throw-away example that satisfies the rule: `M7-Accept!2026` | dev only; never reuse a real password |
| Tenant database name (derived) | `Negosio.M7AcceptanceCafe_MAIN_<8 hex of the tenant id>` | matches the provisioner's safe-name pattern |

Roles to create afterwards (through the app, as the Owner): a **Manager** and a **Cashier** (Staff → Invite; accept the invitation link) so the role-specific checks in §3 can be run; the Owner is enough for the first login and setup.

### A.3 What provisioning does (in order), and exactly what it writes
1. Validates the request (rules above). `DiagnosticCenter` is refused; `FoodAndBeverage` and `Retail` are accepted.
2. **Platform database `Negosio_Platform` (existing database, 3 new rows):** `Tenants` (new tenant), `PlatformUserLogins` (the owner login, password stored as a hash), `TenantDatabases` (tenant id → the new database name + server key `default`). These are the only changes to any existing database.
3. `CREATE DATABASE [Negosio.M7AcceptanceCafe_MAIN_xxxxxxxx]` on `(localdb)\MSSQLLocalDB`.
4. Runs every tenant migration on the NEW database (this is where `RestoProductStations` and the four `UX_*` unique indexes get created).
5. Seeds, in the new database, the tenant profile, the first branch and the owner user; marks the tenant Active.
6. Returns `{tenantId, branchId, ...}`; the web app then logs in.
If it fails midway the call is idempotent for the same email (it resumes); nothing in other tenants is involved.

### A.4 Safe start — three separate terminals (approved; this is what was started)
```powershell
# 0. baseline FIRST (read-only): schema + a coarse data fingerprint for each of the 40 existing tenants, and the platform counts
powershell -File docs\superpowers\plans\sql\tenant-schema-snapshot.ps1 > $env:TEMP\tenants-before.txt

# TERMINAL 1 - API (no startup migrations, no background release worker)
cd C:\Users\Ace\Documents\Negosio\src\Negosio.Api
$env:Database__MigrateOnStartup = "false"
$env:Resto__Reconciliation__Enabled = "false"
dotnet run --launch-profile http
#   the log must show "PAYO release worker disabled by configuration" and NO "Applying migration" lines

# TERMINAL 2 - fault proxy in front of the API
cd C:\Users\Ace\Documents\Negosio\web\negosio-web
node tools\visual\fault-proxy.mjs --listen 5171 --target http://localhost:5170

# TERMINAL 3 - web app pointed at the proxy (the API's CORS allows origin http://localhost:5173)
cd C:\Users\Ace\Documents\Negosio\web\negosio-web
$env:VITE_API_BASE_URL = "http://localhost:5171"
npm run dev
```
Then open **http://localhost:5173/register** and register with the details in §A.2 (you type the password). Login afterwards: **http://localhost:5173/login**.

After the session:
```powershell
powershell -File docs\superpowers\plans\sql\tenant-schema-snapshot.ps1 > $env:TEMP\tenants-after.txt
fc $env:TEMP\tenants-before.txt $env:TEMP\tenants-after.txt
```
What the diff proves: the **schemas and the coarse row-count fingerprint** of the 40 existing tenants are unchanged, and the platform counts rose by exactly one tenant / one login / one mapping. It does **not** prove that no value was edited in place; a row-count fingerprint cannot see that. (In this session nothing in the app is pointed at the existing tenants, which is the real protection.)

**Proxy hygiene:** the proxy never logs headers. It logs bodies and response previews only for `/api/resto/` routes, with passwords, tokens and Authorization-like values replaced by `***`; for every other route (login, invitations…) it logs method, path shape (query string removed, long token-like segments masked) and status only. Self-test 19/19.

### A.8 State of the running stack (started 2026-10-18 20:17 local)
| Process | Address | Notes |
|---|---|---|
| API | http://localhost:5170 | `Database__MigrateOnStartup=false`, `Resto__Reconciliation__Enabled=false`; log: worker disabled, no migrations |
| Fault proxy | http://localhost:5171 | passthrough verified (401 on `/api/auth/me`, CORS preflight 204 for origin 5173) |
| Web app | **http://localhost:5173** (register: `/register`, login: `/login`) | built with `VITE_API_BASE_URL=http://localhost:5171` (verified in the served module) |
| Logs | `%TEMP%`-independent copies in `/tmp/acc/` (api.log, proxy.log, web.log) | |

### A.5 Baseline already taken (read-only, 2026-10-18)
* `Negosio_Platform` is fully migrated (3 of 3 platform migrations applied; this branch adds none) — so starting the API with `MigrateOnStartup=false` is safe for the platform side.
* 40 tenant databases are registered; **all 40 are at `20261006045817_AddRestoM2Lifecycle`** and none has `RestoProductStations`. (56 databases named `Negosio.*` exist; 16 of them are not registered in the platform and were not examined. 15 more disposable `Negosio_Test*` databases exist from the test harness. The full per-database baseline is produced by `docs/superpowers/plans/sql/tenant-schema-snapshot.ps1`.)
* The data fingerprint (row counts of sales, stock movements, Resto orders/rounds/items) was also captured: **none of the 40 has any Resto order**, so even an enabled worker would currently find nothing to release in them — but that is luck, not isolation (§C).

### A.6 First-login checklist (after registering)
1. Log in as the Owner; `/api/auth/me` returns `businessType = FoodAndBeverage`; the sidebar shows **Restaurant → Counter / Kitchen release** and **Settings → Restaurant setup**.
2. Open the Branches page: the `MAIN` branch exists; Restaurant setup → Order types: turn on Pay-as-you-order.
3. Registers → create "Counter 1"; Point of sale → open it with opening cash 1000 (a session is required for ordering and payment).
4. Catalog: one category ("Mains"); three products with inventory tracking on (stock: 20, 1, 0) and one without; an optional modifier group.
5. Then continue with §3.2 onward.

### A.7 Clean-up (only on request)
Stop the API; `DROP DATABASE [Negosio.M7AcceptanceCafe_MAIN_xxxxxxxx]`; delete that tenant's rows from `Negosio_Platform` in this order: `TenantDatabases`, `PlatformUserLogins` (and `StaffInvitations` if any were created), `Tenants`. I will give the exact statements with the real tenant id when it exists; they run only if you ask.

---

## B. Controlled lost-response testing (replaces "Slow 3G + refresh")

**Slow 3G plus a refresh is not accepted as proof**: it cannot tell you whether the server received or committed the request, and a refresh can abort the request before it is sent. It may be used for exploration only.

Use `tools/visual/fault-proxy.mjs` (self-tested: 16/16 against a local fake API; `node tools/visual/fault-proxy.selftest.mjs`). The web app talks to the proxy; the proxy talks to the real API and **records what the API really answered**. Faults:

| Fault | The API | The browser sees | Use it to prove |
|---|---|---|---|
| `lose-response` | receives, commits, answers | a synthetic 504 | "the server committed but the client was told nothing" |
| `hang-response` | receives, commits, answers | nothing; the request stays pending until you `release` | the same, plus a reload while the answer is outstanding |
| `drop-request` | never sees it | a synthetic 504 | "nothing was applied" |

Arm one fault for the next matching request(s), do the action, then read the proxy log as the evidence:
```powershell
Invoke-RestMethod "http://localhost:5171/__proxy/arm?mode=lose-response&match=/settle&method=POST&count=1"
#   ... click Take payment in the browser ...
Invoke-RestMethod "http://localhost:5171/__proxy/log" | ConvertTo-Json -Depth 6      # apiAnswered.status/bodyPreview vs browserSaw
Invoke-RestMethod "http://localhost:5171/__proxy/release"                            # end any hang-response
```
Each lost-response check below passes only when **all three** agree: the proxy log (`apiAnswered` 200 for a lost response; never forwarded for a dropped request), the UI state, and a read-only SQL result.

#### Controlled test script (replaces items 14, 18, 19, 20)
* **L1 — add-item answer lost, request committed.** Arm `lose-response&match=/items`. Add an item. Expect: the UI locks and says "No response was received for adding …"; the re-send returns a version conflict and the cart refreshes with the item **once**. Evidence: log shows two `/items` entries, the first `apiAnswered.status = 200`, the second 409; SQL `RestoOrderItems` has one row for it.
* **L2 — add-item never reached the server.** Arm `drop-request&match=/items`. Expect the automatic identical re-send to apply it once; log: first entry `(never forwarded)`.
* **L3 — payment answer lost, request committed.** Arm `lose-response&match=/settle`. Take payment. Expect "Payment status unknown … Do not take payment again", the frozen payment shown read-only, no editable tender. Local Storage `negosio.resto.settle.v1.<tenant>/<branch>/<order>` holds the key. **Check status** → found paid (no new settle request in the log). Evidence: log `apiAnswered` 200 with the sale in `bodyPreview`; SQL `SELECT COUNT(*) FROM Sales WHERE ClientRequestId = '<key>'` = 1.
* **L4 — same, then retry instead of checking.** Repeat L3 on a new order, but click **Retry the same payment**: the log shows an identical request body (same key) and the API answered 200 with `wasExisting = true`; SQL: still exactly one Sale.
* **L5 — payment never reached the server.** Arm `drop-request&match=/settle`. Take payment → unresolved. **Check status** says the order is still open and sends nothing; **Retry the same payment** now commits once (log: first `(never forwarded)`, second 200). SQL: one Sale.
* **L6 — payment answer outstanding across a reload (`hang-response`).** Arm `hang-response&match=/settle`, take payment, reload the page while the request is held. After reload: unresolved banner, same key. Then `release`, **Retry the same payment** → replay. SQL: one Sale. This is the controlled version of the old "Slow 3G + F5" test, because the log proves the server committed.
* **L7 — order changed before the retry.** Arm `drop-request&match=/settle`, take payment (unresolved), edit the order from a second browser (server confirms), then **Retry**: the API answers 409 version conflict; the saved request is cleared with "can no longer be processed"; a new payment gets a NEW key; SQL: no Sale for the old key.
* **L8 — held request is not ended by an unconfirmed edit.** With stock at 0, pay → "Payment not taken yet …". Arm `lose-response&match=/items` and add an item: while the add's outcome is unknown the held request must remain (Local Storage still holds the key). Once the re-send / lookup shows the server's newer version, it is cleared.
* **L9 — release answer lost.** Worker disabled. Arm `lose-response&match=/release`, click Release now: "No response was received for the release. The order was looked up again …". The order shows Released if the API committed it (log `apiAnswered` 200), or still pending if not; the UI must match the SQL (`RestoOrderRounds.Status`).

## C. Release worker and tenant isolation (verified by reading the code, 2026-10-18)

* `PayoReleaseWorker.RunCycleAsync` reads **all** `TenantDatabases` rows with `Status = Active` from the platform database and runs `ReleaseDueRoundsAsync` for each tenant in turn. Configuration offers only `Enabled`, `PollIntervalSeconds`, `ReleaseGraceSeconds`, `BatchSize`, `UnacknowledgedAlertMinutes`, `FailureBackoffMaxMinutes`: **no tenant filter.** The process that runs the worker therefore touches whatever tenants are registered in the platform database it is pointed at.
* What it does to a tenant: queries settled Pay-as-you-order rounds still in `Draft` older than the grace period and **releases** them (a data change), and counts unacknowledged tickets. Today none of the 40 existing tenants has a Resto order (fingerprint above), so a run would be a no-op for them — but the worker opens a connection to each, and anything later added to those tenants would be released.
* Therefore: **keep the worker disabled for this session** (`Resto__Reconciliation__Enabled=false`) and test release manually first (checklist items 22–23, L9).
* To test the AUTOMATIC release without touching other tenants, one of these is needed (your choice — each needs your explicit go):
  1. **Small code change** (recommended): an optional `Resto:Reconciliation:TenantIds` allow-list; when set, the worker skips every other tenant. Covered by a test that two tenants are registered and only the listed one is released. Not implemented yet.
  2. Point the API at a **separate platform database** that contains only the acceptance tenant. Heavier; needs a copied or new platform DB.
  3. Temporarily set the other tenants' `TenantDatabases.Status` to non-Active. **Rejected:** it edits existing tenants' registration rows.
* Until one of these exists, automatic release is **not** enabled.

## 1. Preflight for option B (READ-ONLY until step 1.3)

Pick the target first. Nothing below needs the API to be running.

### 1.1 List the candidates (read-only)
```powershell
sqlcmd -S "(localdb)\MSSQLLocalDB" -d Negosio_Platform -E -W -Q "SELECT TenantId, DatabaseName, ServerKey, Status FROM dbo.TenantDatabases ORDER BY DatabaseName"
```
Choose ONE `DatabaseName` (call it `<TENANT_DB>`). Record it in the sign-off table (§6).

### 1.2 Inspect that database (read-only)
```powershell
$db = "<TENANT_DB>"
# schema state: the migration must NOT be present yet
sqlcmd -S "(localdb)\MSSQLLocalDB" -d $db -E -W -Q "SELECT TOP 5 MigrationId FROM __EFMigrationsHistory ORDER BY MigrationId DESC"
sqlcmd -S "(localdb)\MSSQLLocalDB" -d $db -E -W -Q "SELECT OBJECT_ID('dbo.RestoProductStations') AS RestoProductStations, (SELECT COUNT(*) FROM sys.indexes WHERE name LIKE 'UX[_]Resto%[_]Name' OR name LIKE 'UX[_]Modifier%[_]Name') AS UxIndexes"
# scale
sqlcmd -S "(localdb)\MSSQLLocalDB" -d $db -E -W -Q "SELECT 'RestoTables', COUNT(*) FROM RestoTables UNION ALL SELECT 'RestoStations', COUNT(*) FROM RestoStations UNION ALL SELECT 'ModifierGroups', COUNT(*) FROM ModifierGroups UNION ALL SELECT 'ModifierOptions', COUNT(*) FROM ModifierOptions UNION ALL SELECT 'RestoOrders(open)', COUNT(*) FROM RestoOrders WHERE Status = 1"
```
Expected: latest `MigrationId` is **not** `20261018041255_…`; `RestoProductStations` is `NULL`; `UxIndexes` is `0`.
If the migration is already listed, stop — someone applied it; tell me.

### 1.3 Duplicate-name preflight (read-only) — the migration refuses to run if any exist
```powershell
sqlcmd -S "(localdb)\MSSQLLocalDB" -d $db -E -W -i "docs\superpowers\plans\sql\2026-10-18-resto-uniqueness-preflight.sql"
```
Expected: **zero rows.** Any row is a duplicate name (table, tenant, scope, name, copies) that a person must rename (through the app, or an audited `UPDATE`); never delete. Re-run until empty.

### 1.4 Backup (writes a file, not the database) — NEEDS YOUR GO
```powershell
sqlcmd -S "(localdb)\MSSQLLocalDB" -E -Q "BACKUP DATABASE [<TENANT_DB>] TO DISK = N'C:\Users\Ace\Documents\Negosio-db-backups\<TENANT_DB>-pre-M7.bak' WITH INIT, CHECKSUM"
sqlcmd -S "(localdb)\MSSQLLocalDB" -E -Q "RESTORE VERIFYONLY FROM DISK = N'C:\Users\Ace\Documents\Negosio-db-backups\<TENANT_DB>-pre-M7.bak' WITH CHECKSUM"
```
(Create the folder first. LocalDB may refuse some paths; if so, use a folder the LocalDB service account can write, or `dotnet ef`-independent alternative: copy the .mdf/.ldf after `ALTER DATABASE … SET OFFLINE`, which I would not do without your say-so.)

### 1.5 Apply the migration to that ONE database — NEEDS YOUR GO (not part of this preparation)
Review first: `docs/superpowers/plans/sql/2026-10-18-resto-uniqueness-migration.sql` (generated, for review only — do **not** run it by hand; a `THROW` inside a hand-run transaction leaves the transaction open).
```powershell
$env:Database__MigrateOnStartup = "false"
dotnet ef database update 20261018041255_AddRestoProductStationsAndNameUniqueness `
  --context TenantDbContext --project src\Negosio.Infrastructure --startup-project src\Negosio.Api `
  --connection "Server=(localdb)\MSSQLLocalDB;Database=<TENANT_DB>;Trusted_Connection=True;TrustServerCertificate=true"
```
This exact `dotnet ef` invocation form has **not** been executed here against a tenant DB (only the migration's SQL was generated and the migration applied by the test harness to disposable databases). When you give the go I will run it and verify before you rely on it; if the CLI cannot take `--connection` for the tenant context I will use the harness' method instead.
Verify afterwards (read-only): the four `UX_*` indexes and `dbo.RestoProductStations` exist, and `__EFMigrationsHistory` lists `20261018041255_…`.

### 1.6 Rollback
* Preferred: restore the backup from 1.4 (`RESTORE DATABASE … FROM DISK … WITH REPLACE`) while the API is stopped.
* The migration has a `Down` (drops `RestoProductStations` and the four unique indexes): `dotnet ef database update <previous migration id> --context TenantDbContext …`. Any rows in `RestoProductStations` (station assignments) are lost by `Down`.
* For option A, drop the test tenant's database and remove its `TenantDatabases` row (or simply leave it; it is isolated).

---

## 2. Starting the real stack safely — NEEDS YOUR GO

```powershell
# terminal 1 - API on the dev port, WITHOUT startup migrations
cd C:\Users\Ace\Documents\Negosio\src\Negosio.Api
$env:Database__MigrateOnStartup = "false"
dotnet run --launch-profile http

# terminal 2 - web
cd C:\Users\Ace\Documents\Negosio\web\negosio-web
npm run dev
```
Check the API log: it must **not** print any `Applying migration` lines on startup. Optional, to see the release worker work quickly: `$env:Resto__Reconciliation__ReleaseGraceSeconds = "10"` before `dotnet run`; to test manual release alone: `$env:Resto__Reconciliation__Enabled = "false"`.

Option A: register the tenant exactly as approved in §A.2 at `http://localhost:5173/register`, log in. Option B: log in to the existing tenant whose database you migrated.

---

## 3. Acceptance checklist (real API). Record result + evidence for each.

Legend: **PASS / FAIL / N/A**, evidence = screenshot name or SQL output. Every item was already checked against the STUB; this is the first time against the real API.

### 3.1 Stage 1 — permissions round trip (pending since Stage 1)
1. Staff → a Cashier → Permissions: switch **Restaurant** toggles on, save, reopen: all 9 permission values persisted, nothing else changed.
2. Save the same Cashier again after toggling a Retail permission: the Restaurant grants are still present (the "partial save wipes grants" hazard).
3. A Resto sale's detail page shows no Return button; a Retail sale's still does.

### 3.2 Stages 2–3 — setup
4. Restaurant setup → Order types: turn on Pay-as-you-order for the branch.
5. Tables: add "Table 1"; add a duplicate → inline error. Stations: add "Kitchen" (first station: no warning). Add products to the catalog first if none.
6. Product stations: with ONE station, every product shows "uses the only station by default". Add a second station "Bar" → the warning appears, **Assign N products to Kitchen and add** → afterwards the products show Kitchen explicitly; open Bar and assign a drink to it.
7. Menu options (Owner/Admin): create group "Size" (Single) with Regular +0 / Large +20; group "Extras" (Multiple). Attach Size (required) and Extras to a product; reorder with Up/Down; reload — order persists.
8. Log in as a Manager: tenant-wide menu definitions are read-only with the explanation; the Manager's own branch tables/stations/assignments are editable.
9. SQL check (read-only): `SELECT * FROM RestoProductStations` shows the explicit assignments; duplicate-name attempts left no duplicates.

### 3.3 Stage 4a — ordering
10. Counter: open a register session in Retail POS first. Order an item with required Size + Extras + a note + quantity 2 → cart shows the server total, the options and "Note: …"; reload → same order resumes.
11. Remove the line; Start over; confirm the order is Cancelled in SQL.
12. A Cashier applies a line discount → manager approval prompt; wrong password rejected; right password applies; no credentials in `localStorage`.
13. A product with no station / a disabled station shows "Not orderable" with the right reason; a tracked product at 0 stock shows "Out of stock".
14. **Lost answer on an add:** run L1 and L2 (§B). Slow 3G + F5 is not proof.

### 3.4 Stage 4b — payment and kitchen release
15. Cash payment with change; Paid shows the real sale number (cross-check `Sales.SaleNumber`, `Origin = Resto`); stock decremented once (`StockMovements`).
16. Split tender (card + cash). Under-tender keeps Take payment disabled.
17. **Stock shortage:** set a tracked product to 1 on hand, order 2, pay → "Payment not taken yet … could still be processed". SQL: no Sale for the key. Then either (a) adjust stock (Owner) and **Retry the same payment** → success with the SAME `SettlementRequestId`, or (b) remove an item → the held request is cleared with the notice and the next attempt uses a NEW key.
18. **Lost answer on payment:** run L3, L4, L5 and L6 (§B). Each needs the proxy log, the UI state and the SQL count to agree.
19. **Check status never unlocks a payment:** in L5 (nothing committed) Check status reports the order still open and the tender stays read-only; in L3 it reports paid. It never sends a payment.
20. **Order changed elsewhere:** run L7 and L8 (§B).
21. Pay an order in one browser, then try to pay it in a second one (different key): "already paid … Do not collect payment again… reconcile with your manager". SQL: one Sale.
22. **Kitchen release (and L9 in §B):** with the worker enabled, Paid shows "Kitchen release is pending…" then flips to "Released to the kitchen…" within ~grace+poll seconds. With `Resto__Reconciliation__Enabled=false`, **Release now** releases (SQL: round `Status = 2`). Confirm the KDS ticket appears (Stage 7 not built — verify in SQL: `RestoOrderItems.KitchenStatus = 1` for the released items).
23. Kitchen release page (`/restaurant/recovery`): with the worker disabled, 2–3 paid orders are listed; **Release now** works; "unacknowledged tickets" lists released-but-unacknowledged items with the "available to the kitchen but unacknowledged" wording.
24. Session: close the register session in another tab, then pay → "register session is not open"; nothing recorded.

### 3.5 Cross-cutting
25. Retail POS still works (a normal sale) — the blue theme is unaffected after visiting Restaurant screens.
26. Navigation: a Retail-type tenant with no Resto service types sees no "Restaurant" group; turning a service type on shows it.
27. Browser console shows no errors/unhandled rejections during the above; the API log shows no unexpected 500s.

## 4. What this does NOT cover
Stages 5–9 (tables/Bill-Out UI, approvals/void/close UI, KDS, reports, polish) are not built. Performance/load, multi-tenant isolation under real traffic, and production deployment are out of scope.

## 5. If something fails
Do not retry payments to "see what happens". Record: the order id, the `SettlementRequestId` from Local Storage, the API log lines, and the SQL results above; then stop and send them to me. The saved attempt in Local Storage is evidence — do not clear it before it is recorded.

## 6. Sign-off sheet
| Item | Value |
|---|---|
| Target (A fresh tenant / B `<TENANT_DB>`) | |
| Preflight 1.2 result (latest migration, RestoProductStations, indexes) | |
| Preflight 1.3 duplicates (rows) | |
| Backup file + `VERIFYONLY` result | |
| Migration applied by / when | |
| Checklist 3.1–3.5 results | |
| Defects found | |
