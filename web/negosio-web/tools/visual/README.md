# Visual / behaviour checks

Repeatable, dependency-free checks (Node 24 + Chrome via CDP) used by the RestoPOS M7 stages.

- **Isolated ports** (`config.mjs`): stub API `5571`, Vite `5573`, Chrome debugging `9335`. The runner refuses to start if a port is busy and only ever stops the processes it spawned — it can never collide with, or replace, a dev API (`5170`) or dev server (`5173`).
- **Stub API** (`stub-api.mjs`): fixtures for the Retail screens that shared code can affect (Sales list/detail, Staff, Products, Reports overview) plus the Stage 1 screens. Unknown `/api/*` requests are logged and answered 404, and the run fails if any occurred.
- **Strict assertions** (`scenes.mjs`): a missing dialog/button/fixture fails the run. The modal contract checks every Tab and Shift+Tab press (one step, wraps inside the dialog), Escape, body scroll lock/restore, focus restore to the trigger, and the theme token actually in effect. Modal *content* scrolling is not changed by M7 and is not asserted.
- **Stabilisation** (`cdp.mjs`): fixed viewport/scale, `Asia/Manila` timezone, `en-PH` locale, sRGB, no LCD text/hinting, animations and transitions disabled, fonts awaited, fixed fixture timestamps.
- **Screenshots are supporting evidence, not proof** (`diff.mjs`): pixel diff with bounding boxes; any difference is investigated by looking at both images.

```bash
# from web/negosio-web
node tools/visual/serve.mjs tools/visual/scenes.mjs <outDir> --baseline   # Retail set only
node tools/visual/serve.mjs tools/visual/scenes.mjs <outDir>              # Retail + Stage 1 scenes
node tools/visual/diff.mjs <beforeDir> <afterDir>                          # compare the retail-* images
```
Coverage is stated, not implied: Sale detail, a Retail modal, Staff + permissions modal, Products, Reports overview, Sales list (the Retail before/after set), plus the Stage 1 screens and the **POS Returns lookup** (`/pos` with stubbed context/register/session/catalog: a Retail sale can continue to a return and opens the return dialog; a Resto sale shows the void-only warning and no continue button). The rest of the POS terminal (cart, checkout, payment) is **not** covered by the visual run. The POS check was mutation-tested: removing the guard in `PosTerminal.returnEligibility` makes it fail.

## Stage 3 (Restaurant setup) checks
`node tools/visual/serve.mjs tools/visual/setup-scenes.mjs <outDir>` drives the setup screens against `stub-resto.mjs`, a **stateful stand-in** for the Stage 2 setup endpoints (name uniqueness, resolver states, atomic bulk, role rules). The stub exposes controls used by the scenes: `/__role/<Role>`, `/__reset`, `/__second-branch`, `/__products/<n>` (adds n active products for pagination checks), `/__fail/<key>/<mode>` (keys include `bulk`, `createStation`, `setStation`, `listStations`; one-off `conflict`/`network`/`server`; `lateCreate` applies the create but answers 504), `/__log` (request log, used to assert call order) and `/__state`. Simulated "no response" failures are 504s, not destroyed sockets, because Chrome transparently retries a reset POST. These checks prove UI behaviour against the stubbed contract; they are **not** real-API acceptance.

## Stage 4a (counter ordering) checks

`node tools/visual/serve.mjs tools/visual/counter-scenes.mjs <outDir>` drives `/restaurant/counter` against `stub-orders.mjs`, a stateful stand-in for the menu and order endpoints that models the traced contract: the order lock is taken before `expectedRowVersion` is compared, every mutation advances the version, item amounts are computed once on add, a Cashier's discount needs approval (`boss@x.com` / `ok-pass`). Extra controls: `/__fail/<key>/<mode>` with keys `createOrder`, `addRound`, `addItem`, `voidItem`, `cancelOrder` and modes `network` (no answer, not applied), `late` (applied, answer lost), `slow` (first request still running and holding the lock; `addItem` only), `down` (keeps timing out) and `clear`; `/__stock/<productId>/<qty>`, `/__station/<id>/on|off`, `/__no-session`, `/__orders` (server-side order state). Stub-only: not real-API acceptance.

## Stage 4b (payment, attempt persistence, kitchen-release recovery) checks

`node tools/visual/serve.mjs tools/visual/payment-scenes.mjs <outDir>` — same stub (`stub-orders.mjs`) extended with `stock-check`, `settle` (key replay with `wasExisting`, payload mismatch, stale version, stock rejection that rolls back, own-session check), `release` (needs the settled order's version), `pending-releases`, `unacknowledged-tickets` and `/api/sales/sale-N`. Extra controls: fault keys `settle` (`network` not applied, `late` applied but answer lost, `slow` first request still running, `down`, `clear`), `release`, `stockCheck`, `pendingList` (fails the second page); `/__release-all` (acts as the automatic worker), `/__sales`, `/__business/<type>`. Stub-only: not real-API acceptance.
Settle fault modes also include `forbidden` (HTTP 403, an unfamiliar refusal that must put the attempt on hold). The stub now returns the real HTTP statuses: NOT_OPEN / SESSION_REQUIRED are 400, conflicts 409.

## Controlled lost-response proxy (real-API acceptance)
`node tools/visual/fault-proxy.mjs --listen 5171 --target http://localhost:5170` sits between the web app (`VITE_API_BASE_URL=http://localhost:5171`) and the real API. Arm a fault with `/__proxy/arm?mode=lose-response|hang-response|drop-request&match=<path text>&method=POST&count=1`; read `/__proxy/log` for what the API really answered versus what the browser saw; `/__proxy/release` ends held responses. `node tools/visual/fault-proxy.selftest.mjs` checks the proxy itself against a fake API (no database). Not used by the stub scenes.

## Restaurant experience theme checks
`module-scenes.mjs` (strict, stub): explicit module selection, Restaurant default for a F&B first visit, Retail stays blue when selected, route-owned modules, permissions (Viewer/InventoryStaff/KitchenStaff get no Restaurant theme or switcher), landing data and failure states, user menu/dialog theming, unresolved-payment alert, 390px/1024px layouts, module axis independent of a colour mode. `theme-shots.mjs <outDir> <label>` captures + measures before/after screenshots; `compare-sheet.mjs <dir>` renders `compare.html` into one PNG. The harness writes a `.profile` folder next to screenshots - never commit it.

## Design-system checks
`design-scenes.mjs` measures REAL rendered combinations (computed styles): contrast of painted text/borders, 2px offset focus outline, 44/48px targets, persistent labels, status vocabulary (icon + specific label), neutral disabled state, Void separation, tabular numerals, 1024x768 fit, nothing dark-mode exposed. `src/lib/designTokens.test.ts` checks the token values in index.css (light, dark-prepared, Clinic-prepared) and guards against `bg-accent` + white text.

## Report export dialog checks
`node tools/visual/serve.mjs tools/visual/report-export-scenes.mjs <outDir>` drives the Export dialog on `/reports` (Sales) and `/reports/fulfillment` (Deliveries, Pickups) against `stub-api.mjs`. The stub answers `/api/reports/exports/*` with a placeholder body and the real headers (`Content-Disposition`, content type); `/__export/<mode>` switches `ok | slow | toolarge | changed | busy | network` and `/__export-log` lists the requests received. Covered: defaults taken from the page filters (period → explicit Manila dates; fulfillment preset → explicit scheduled dates + status, Overdue = Pending up to yesterday), date-basis wording, labels, focus trap, Escape and focus return, validation before sending, loading state, duplicate-click guard (mutation-tested: the old stale-state guard lets a cancelled export download), Cancel aborts, server/network errors shown in the dialog, Manager without branch picker, Retail blue, 390px fit, no export on the Sale fulfillment view. File **contents** are not checked here — the backend integration tests (`ReportExportTests`) parse the real workbooks and PDFs. Stub-only: not real-API acceptance.
