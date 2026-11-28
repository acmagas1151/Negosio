# RestoPOS M7 — real-API acceptance results (live record)

Companion to `2026-10-18-resto-m7-dev-preflight-and-real-api-acceptance.md`. Updated as each check is run. **PASS only when the proxy log, the UI and the read-only SQL evidence agree.** Nothing in this record is a claim about checks that have not been run.

## Run configuration
| Item | Value |
|---|---|
| Approval | You approved creating `M7 Acceptance Cafe` (Platform DB registration rows + the new tenant database only), 2026-10-18 |
| Tenant | `M7 Acceptance Cafe`, `FoodAndBeverage`, branch `Main Branch` / `MAIN`, owner `m7.acceptance@negosio.test` (you type the password) |
| API | http://localhost:5170 — `Database__MigrateOnStartup=false`, `Resto__Reconciliation__Enabled=false` (worker disabled) |
| Fault proxy | http://localhost:5171 (self-test 19/19; no headers/tokens/passwords logged) |
| Web | **http://localhost:5173** → register `/register`, login `/login` (built against the proxy) |
| Existing tenants | 40, all at `20261006045817_AddRestoM2Lifecycle`, none with Resto orders — baseline in `/tmp/acc/tenants-before.txt` (copied to the session scratchpad) |
| Platform counts before | Tenants 40, Logins 63, TenantDatabases 40; `sys.databases` 78 |
| Expected after registration | Tenants 41, Logins 64, TenantDatabases 41; `sys.databases` 79; nothing else |

## Startup verification (done)
| Check | Result |
|---|---|
| API log shows no migration activity | PASS — 0 lines mentioning migrate/migration |
| API log shows the release worker disabled | PASS — "PAYO release worker disabled by configuration" |
| Platform counts unchanged before registration | PASS — 40 / 63 / 40 / 78 |
| Web → proxy → API chain | PASS — `/api/auth/me` 401 through the proxy; CORS preflight 204 for origin 5173; served client module has `VITE_API_BASE_URL = http://localhost:5171` |
| Proxy log hygiene | PASS — non-Restaurant bodies/queries not logged; secrets masked (self-test) |

## Registration (done 2026-10-18, by the assistant at the user's request, using the documented throw-away dev password)
| Check | Result |
|---|---|
| `POST /api/auth/register` | PASS - HTTP 201, tenant `8bcf96c0-f891-4cc8-85ce-882709598c9d`, branch `d6a705ad-4ee6-469c-8463-e0d0a02fbf20` |
| Platform counts | PASS - 41 / 64 / 41; `sys.databases` 79 (exactly +1 each) |
| New tenant database | `Negosio.M7AcceptanceCafe_MAIN_8BCF96C0`; latest migration `20261018041255_AddRestoProductStationsAndNameUniqueness`; `RestoProductStations` exists; 4 `UX_*` indexes |
| Existing 40 tenants | PASS - snapshot diff vs baseline shows only the platform-count line and the one NEW tenant line; schema + row-count fingerprint of all 40 identical |
| API log | PASS - 0 lines mentioning migrate/migration; worker still disabled |
| Login through the proxy | PASS - HTTP 200 |

## Cashier account (created 2026-10-18 at the user's request, acceptance tenant only)
Via the normal staff-invitation flow as the Owner: `m7.cashier@negosio.test`, role Cashier, branch MAIN (invite 201, accept 200, login 200, `/api/auth/me` role = Cashier, tenant = M7 Acceptance Cafe). Platform DB effect: +1 `PlatformUserLogins` (now 65) and +1 `StaffInvitations` row; `Tenants`/`TenantDatabases` unchanged (41/41). No existing tenant touched.

## Stack restart (2026-10-19, after the Claude session ended and stopped the background processes)
Re-verified read-only: platform counts still 41 tenants / 65 logins / 41 mappings; tenant `M7 Acceptance Cafe` registered with database `Negosio.M7AcceptanceCafe_MAIN_8BCF96C0` (status 2 = Active) and both accounts present. Restarted with `Database__MigrateOnStartup=false` and `Resto__Reconciliation__Enabled=false`: API log shows the worker disabled and 0 migration lines; owner and cashier logins return 200 through the proxy; web serves a build pointed at the proxy. **No hands-on checklist item has been run yet** (all rows below remain pending).

## Walkthrough start (2026-10-20): what already existed before any setup data was created (read-only, tenant DB `Negosio.M7AcceptanceCafe_MAIN_8BCF96C0`)
| Item | Found |
|---|---|
| Branch `MAIN` service types | Pay-as-you-order **off**, Bill-Out off (flags 0/0) |
| Registers | 1: `POS 1` (`REG01`), active |
| Register sessions | 1 **open**, opened by the Cashier (`m7.cashier@negosio.test`), opening cash 10,000.00, 2026-10-18 14:34 UTC (done earlier by the user in the Retail POS) |
| Categories / products / variants / inventory | 0 / 0 / 0 / 0 |
| Resto tables / stations / modifier groups / orders | 0 / 0 / 0 / 0 |
| Sales | 0 |
| Users | 2 (Owner, Cashier) |
Consequences: A.6 step 3 (register + session) already exists and is NOT recreated; the Cashier owns the only open session, so ordering and payment are run **as the Cashier** (a session is personal). Setup and catalog are created by the Owner. Fault proxy: no fault armed, log cleared.

## User report 2026-10-21: "done testing, all good" - what the evidence supports
The statement is recorded as the user's report. It is **not** acceptance evidence for any checklist row, because the read-only evidence does not show any of the setup or ordering work:
* Tenant DB `Negosio.M7AcceptanceCafe_MAIN_8BCF96C0` is unchanged from the 2026-10-20 baseline: branch Pay-as-you-order flag still 0/0; categories 0, products 0, variants 0, inventory 0; Resto tables 0, stations 0, modifier groups 0, station assignments 0; Resto orders/rounds/items 0; sales 0; stock movements 0; 1 register, 1 open session (the Cashier's).
* Proxy log since the 21:37 restart (61 requests): both accounts logged in (200); the app read dashboard, branches, POS context/registers/current session, POS catalog, sales list, categories, Resto order list and pending-releases (all 200); the only non-login write was one `POST /api/pos/transactions/cancel/authorize` (204). No create/update of catalog, branch settings, stations, tables, modifiers, orders or payments went through this stack.
* So what was exercised is browsing/visual behaviour (login, landing, POS screens), not Batch 1 (setup), Batch 2 (ordering/payment), the lost-response recovery or the role checks. Requests made before the restart are not in the proxy log, but they could not have changed the database, which shows no change.
All checklist rows below therefore stay **pending**.

## Batch 1 start (2026-10-21 10:30): stack restarted, pre-setup state re-checked (read-only)
Stack restarted after the session ended (API 5170 with `Database__MigrateOnStartup=false` and `Resto__Reconciliation__Enabled=false`; proxy 5171; web 5173). Checks: proxy -> API 401 on `/api/auth/me`; web 200; API log has 0 migration lines and "PAYO release worker disabled by configuration". `acceptance-evidence.ps1` on the tenant DB: latest migration `20261018041255_AddRestoProductStationsAndNameUniqueness`, `RestoProductStations` present with 4 unique indexes; tables 0, stations 0, assignments 0, modifier groups 0; orders/rounds/items/sales/stock movements all empty. Setup is done by the user in the UI (no automatic seeding); each step below is recorded only after the evidence agrees.

## Batch 1 progress (2026-10-21, after the user reported the setup done) - read-only evidence
Evidence script on the tenant DB: Resto tables 3 (Table 1-3), stations 1 (Kitchen), explicit station assignments 0 (products use the only-station default, as the UI states), modifier groups 1 (Add ons; options Nata +50, Cheese +30 seen in the UI), orders/sales 0. Screens seen by the user: Tables, Stations, Product stations (2 products "using the default"), Menu options. Not yet evidenced: Pay-as-you-order flag, product stock levels (checklist asks for 20 / 1 / 0 plus an untracked product), a second station (Bar) and its warning flow, a required Size group, duplicate-name rejection, Manager read-only view. Result rows below stay **pending** until those are shown; partial: 3.2 step 5 (tables, first station) looks done, step 7 partly.
UI defects found and fixed during this session (frontend only, stub scenes re-run 231/231 and 125/125): counter Category select misaligned; toolbar selects misaligned by the reserved error line; "Add modifier group" button and badges wrapping; selection-type badge removed from the product modifier-groups dialog at the user's request.

## PAUSED by the owner (2026-10-24)
Resto acceptance testing is set aside at the owner's request. State at the pause: the Cashier session (`56DE9026...`, POS 1, MAIN, Open) was verified as usable; the Step 1 products (stock 1 / 0 / untracked) were skipped; the Cashier walkthrough (note + quantity 2 + modifier, split payment) was not started; no Manager account was created; L1-L9, role checks and the recovery page were not run. Existing acceptance data was left untouched. Everything marked pending below stays pending. Extraction work remains blocked behind acceptance (decision D1) until it resumes.

## Resumed 2026-10-24: evidence found for the 2026-10-21 hands-on session (read-only) - and a correction

**Correction.** On 2026-10-24 I told the owner the tenant had "no orders or sales" and asked for more products. That was wrong: the same query showed stock 46 and 19, which only makes sense after sales. The database holds real ordering, payment and release activity from 2026-10-21 (about 11:10-11:12 local), done by the owner in the UI. The earlier "no checklist item passed" entry (2026-10-21 10:30 check) was correct *at that time* and is superseded for the rows below.

Evidence sources: tenant DB via `acceptance-evidence.ps1` (read-only), the API request log of that run (`Serilog` "HTTP POST ... responded N"). **The fault-proxy log of that run no longer exists** (the proxy keeps it in memory and the stack was restarted), so the proxy-log leg of the usual three-way agreement is replaced by the API log and is stated as such.

| Fact | Evidence |
|---|---|
| Stock set up by the owner: Test Product opening stock 50; Test Product 2 opening stock 1, sold down to 0 by the first order, then a +20 adjustment at 11:11:48 | `StockMovements` types 1 (opening) and 2 (adjustment); API log `POST /api/inventory/adjustments` 200 |
| 3 Pay-as-you-order orders, 6 items, all by the owner in the owner's own session `B43FE528...` (not the Cashier's) | `RestoOrders` (ServiceType 1), `RestoOrderItems` |
| 2 modifier selections (Cheese +30 -> item 530, Nata +50 -> item 550), persisted on the order items and copied to 2 `SaleItemModifiers` snapshots | `RestoOrderItemModifiers` 2, `SaleItemModifiers` 2; item gross amounts |
| Each order settled once: 3 sales (0000001 630.00, 0000002 1150.00, 0000003 500.00), cash, amount paid 630/1150/500, change 370/850/0; no duplicate settlement keys | `Sales`, `Payments`, duplicate-key query empty; API log `/settle` 200 x3 |
| Stock deducted once per sold line (movement type 4 per sale, references the Sale) | `StockMovements` |
| Manual kitchen release for all 3 rounds (worker disabled, so manual): rounds Released 11:11:14, 11:12:48, 11:12:51; items `KitchenStatus` 1 (Pending) | `RestoOrderRounds`; API log `/rounds/{id}/release` 200 x3 |
| Every API call in that window answered 200/201 | API log |
| Registers/sessions now: 2 open sessions (the Cashier's from 2026-10-18 and the owner's from 2026-10-21 02:35 UTC) | `RegisterSessions` |

Not exercised in that session (no data): kitchen notes (all NULL), quantity 2, line discounts and approval, split tender, the 0-stock "Out of stock" product, stock shortage at settlement, the Cashier role, the lost-response checks L1-L9, role checks, the recovery page, closed session, reload-resume of an open order, Bill-Out (flag still off).

## Worker isolation (before any automatic release)
Verified by code reading: the worker visits every Active tenant in the platform database; no allow-list exists. **Automatic release is NOT enabled.** See §C of the instructions for the options (small allow-list change recommended; needs your go).

## Checklist
| # | Check | Result | Evidence |
|---|---|---|---|
| A.6 | First login, Restaurant navigation, branch, order types, register + session, catalog | pending (needs the registered tenant) | |
| 3.2 (4–9) | Setup | PARTIAL | Pay-as-you-order on; tables 3, station Kitchen, modifier group Add ons (Nata, Cheese) attached and used in orders; stock set up via an adjustment. Not shown: duplicate-name rejection, second station + bulk assign, required Size group, Manager read-only view (SQL + API log; UI by the owner's report) |
| 3.3 (10–13) | Ordering | PARTIAL | Item 10 with options: orders created with modifier selections (SQL + API log). Not shown: kitchen note, quantity 2, reload-resume, remove line/start over, discount approval, Not-orderable/Out-of-stock states |
| L1/L2 | Add-item lost answer / dropped request | pending | |
| 3.4 (15–17) | Cash, split tender, stock shortage and hold | PARTIAL | 15 cash payment: PASS on SQL + API log (3 sales, change correct, one stock movement per line, no duplicate keys; proxy log unavailable). 16 split tender and 17 stock shortage/hold: NOT RUN |
| L3–L6 | Payment lost answer variants | pending | |
| L7/L8 | Order changed elsewhere / held request vs unconfirmed edit | pending | |
| 22 (manual) | Manual kitchen release (worker disabled) | PASS (3/3 rounds) | SQL (rounds Released) + API log (`/release` 200 x3); proxy log unavailable; Release-answer-lost (L9) still pending |
| L9 | Release answer lost | pending | |
| 23 | Recovery page | pending | |
| 24 | Closed session | pending | |
| 25–27 | Cross-cutting | pending | |

## Defects found
None recorded yet.
