# RestoPOS M7 — Stage 4: Counter ordering + settlement (Pay-as-you-order) — PLAN FOR REVIEW

Status: **plan only, nothing implemented. Revision 2 (2026-10-18) after review: stock-check, uncertain add-item, draft-line removal and payment persistence corrected — see §11.** Branch `resto_pos_m7_stage2` (Stages 2 and 3 are uncommitted; Stage 4 would build on them, see §10).
Parent spec: `docs/superpowers/specs/2026-10-17-restopos-m7-frontend-design.md` (Stage 4 row of §8). Real-API acceptance is **pending** for every stage; this plan says which checks are stub-only.

Goal: a cashier takes a counter (Pay-as-you-order, "PAYO") order end to end — choose items with modifiers, add a note, optionally apply an approved discount, pay (single or split tender), and see the kitchen ticket released — without ever double-charging, losing a paid order, or telling the cashier something the system does not know.

Table service (Bill-Out), rounds UI, voids, cancel, unpaid close and the KDS are later stages (5–7). Stage 4 builds the shared pieces they will reuse (order hook, payment modal, approval modal, release-recovery lists).

---

## 1. Backend contracts traced (as they exist in the working tree)

All under `api/resto/orders`, policy `PosOperate` (Owner/Admin/Manager/Cashier) unless noted. Source: `RestoOrdersController.cs`, `RestoOrderContracts.cs`, `RestoOrderService.cs`, `RestoSettlementService.cs`, `PayoRoundReleaseCore.cs`, `RestoReleaseContracts.cs`.

| Call | Purpose | Notes that drive the UI |
|---|---|---|
| `POST /` `OpenRestoOrderRequest{serviceType, registerSessionId, branchId?, tableId?, displayLabel?}` | open order | PAYO has **no** table; needs the caller's open register session (`RESTO_SESSION_REQUIRED`); service type must be enabled for the branch (`RESTO_SERVICE_TYPE_NOT_ENABLED`). Tax rate and prices-include-tax are **snapshotted on the order at open** (`TaxRatePercentSnapshot`, `PricesIncludeTaxSnapshot`). |
| `GET /{id}` | order | `RestoOrderDto` with `rowVersion`, rounds→items (with `modifiers`), `summary`, `saleId`, `status`. |
| `POST /{id}/rounds` | add a draft round | **An opened PAYO order has no round yet**, so the first item is `open → add round → add item` (three writes, each with its own uncertainty rule). PAYO allows exactly one round (`RESTO_PAYO_SINGLE_ROUND`). |
| `POST /{id}/items` `AddRestoItemRequest{expectedRowVersion, roundId, productVariantId, quantity, stationId, modifierOptionIds[], discount?, approval?, kitchenNote?}` | add item | Server checks orderable (`RESTO_PRODUCT_NOT_ORDERABLE`), station exists/active (`RESTO_STATION_NOT_FOUND`/`_INACTIVE`), **D-19**: item must go to its resolved station (`RESTO_STATION_NOT_ASSIGNED`, `RESTO_STATION_MISMATCH`), modifiers (`RESTO_REQUIRED_MODIFIER_MISSING`, `RESTO_MODIFIER_SELECTION_INVALID`, `RESTO_MODIFIER_OPTION_NOT_FOUND`), discount authorisation (`DISCOUNT_APPROVAL_REQUIRED`, `INVALID_APPROVER_CREDENTIALS`). **Item amounts (unit price + modifier deltas, discount, tax, net) are computed once, at add time, from the order's tax snapshot and frozen on the item.** |
| `POST /{id}/rounds/{roundId}/release` | release a round | PAYO: only after the order is **Settled** (`RESTO_RELEASE_SALE_NOT_COMPLETED` otherwise). Needs the *settled order's* fresh `rowVersion`. |
| `GET /{id}/stock-check?purpose=Settlement` | B10 | **Applies to PAYO.** For `purpose=Settlement` the guard only requires `status == Open` (`OrderNotOpen` otherwise) and computes exactly what settle bills and deducts: non-voided items in non-voided rounds, **drafts included**. `NotBillOut` / `NoReleasedRound` are returned only for `purpose=UnpaidClosure` (walkout waste), which is Bill-Out-only by design. The pre-check is advisory and racy; settlement still enforces. |
| `POST /{id}/settle` `SettleRestoOrderRequest{expectedRowVersion, settlementRequestId, registerSessionId, payments[]}` | settle | `registerSessionId` = the caller's **own** open session on the order's branch (may differ from the opening session). Returns `RestoSettlementResultDto{saleId, saleNumber, subtotal, discountTotal, taxTotal, grandTotal, amountPaid, changeDue, wasExisting}`. |
| `GET /pending-releases?branchId&afterOrderId&limit` | recovery list | Settled PAYO rounds not yet released, oldest first, keyset-paged. |
| `GET /unacknowledged-tickets?branchId&afterItemId&limit` | recovery list | Tickets "available to the kitchen but unacknowledged longer than the threshold" — explicitly **does not prove** the kitchen received them. |
| `GET /?…` (B8) and `GET /api/resto/menu` (B6) | order list / orderable menu | Menu rows carry `isOrderable`, `notOrderableReason`, resolved `stationId/stationName/stationState/stationSource`, `modifierGroups` (active only), advisory `stockState/quantityAvailable`. |

### 1.1 Frozen totals — what the UI may and may not compute
- Item amounts are frozen at add time (above). `RestoOrderDto.summary` is "computed with the same formula settlement will use" and settlement recomputes totals from the frozen item amounts, so **`summary.grandTotal` equals the settle `grandTotal`** (backend tests assert this).
- Therefore the client **never computes money**. Cart lines, subtotal, discount, tax and "Amount due" all come from the last `GET /{id}` response. The only client arithmetic allowed is *tender* arithmetic (sum of entered payments, change preview for cash) against `summary.grandTotal`.
- Because items can only be added to a PAYO order by the same client that then pays, the displayed total is read fresh from the server immediately before the Pay dialog opens (not from a cached query), and shown inside the dialog as the amount the payment is validated against. If the refetched total differs from what the cart showed, the cart is updated first and the cashier sees the new total before confirming.
- Display rounding is whatever the server returned (2 dp); no re-rounding.

### 1.2 Station eligibility (D-19)
- The order screen builds each add-item request from the **menu response**: `stationId` = the row's resolved `stationId`. It never lets the cashier pick a station.
- A row with `isOrderable=false` is shown disabled with the reason mapped from `notOrderableReason` (inactive product / no station assigned / station disabled — exact enum names to be confirmed from `RestoNotOrderableReason` in Task 1). `Unassigned` rows get "No kitchen station assigned. Ask a manager to assign one in Restaurant setup." (same wording as the server) with a link only for roles that have `resto:setup`.
- If the server still rejects (`RESTO_STATION_MISMATCH` / `_NOT_ASSIGNED` / `_INACTIVE`, i.e. setup changed since the menu was loaded): the add is **not retried**, the menu is refetched, and the message says "Kitchen stations changed. The menu was refreshed — add the item again."; the cart is unchanged.

### 1.3 Stock
- Menu `stockState/quantityAvailable` is **advisory**; the UI shows "Low"/"Out" hints but never blocks adding (D-3). Wording: "Stock is checked when the order is paid."
- **Pre-pay check (corrected):** before opening the Pay dialog the UI calls `stock-check?purpose=Settlement`. If `hasShortage`, it shows the shortage lines ("Not enough stock for: …") with **Review order** and, for `inventory:write` roles, an adjust-stock link, but still lets the cashier proceed to Pay (the check can be stale or wrong in either direction). A failed or timed-out check is non-blocking and says "Stock could not be checked. It will be checked when the order is paid."
- **Menu gate (traced):** `RestoMenuService` marks a *tracked* item with on-hand ≤ 0 as `isOrderable=false, notOrderableReason=OutOfStock`; `AddItemAsync` itself does **not** re-check stock. The counter follows the menu (an Out item is disabled with "Out of stock"; `Low` is only a badge), so "stock is advisory" means *the add-item endpoint does not enforce it and levels can change before payment*, not that Out items are orderable.
- The only **enforcement** point for PAYO is settlement. `INSUFFICIENT_INVENTORY` (409) is thrown inside the settlement transaction and rolled back, so the order stays **Open**, no Sale exists, no payment is recorded. Retrying with the **same key** is therefore legitimate once stock is fixed.
- Recovery UI: "Payment not taken — not enough stock for: <lines if the error details carry them>". Actions: **Retry payment** (same key, same payload), **Back to order** (edit cart — see §3.4, this *releases* the key only because the server confirmed a definitive rejection), and for roles with `inventory:write` a link to adjust stock. A Cashier **cannot** fix stock (needs `inventory:write`); they see "Ask a manager to adjust stock, then retry." The Cashier-allowed alternative is voiding the draft line (§3.6).

### 1.4 Settlement idempotency (B9) — the rule the UI must respect
Server behaviour (Stage 2 B9, with `RestoSettlementPayloadComparer`):
1. Same `settlementRequestId` + **identical** payload (payments compared canonically, allocation is the sequential `PaymentResolver`) → returns the original result with `wasExisting=true`; no second Sale, no second stock movement.
2. Same key + **different** payload → `RESTO_SETTLEMENT_PAYLOAD_MISMATCH` (409). The original sale stands.
3. Different key on an already-settled order → `RESTO_ORDER_ALREADY_SETTLED`; on a non-open order → `RESTO_ORDER_NOT_OPEN`.
4. Two concurrent requests with the same key: one wins, the other gets replay (via the unique-violation / 1205 handling in `RestoSqlConflicts`) — never two Sales.
5. A stale `expectedRowVersion` → `RESTO_ORDER_CONCURRENCY_CONFLICT`.

### 1.5 Kitchen release (PAYO)
- Order of events: **settle (payment) first, then release.** A settled order's round is `Draft` until released; release happens either by the background worker after a grace period (default 30 s, poll 15 s, may be disabled by config) or by the explicit `release` call.
- Therefore three distinct outcomes exist and must never be conflated:
  1. **Payment failed / not taken** (rejected settle) — nothing happened.
  2. **Paid — kitchen release pending** (order Settled, `saleId` present, round still Draft) — the customer **has paid**; the kitchen has not been sent the ticket.
  3. **Paid — sent to kitchen** (round Released).
- The explicit release call needs the settled order's current `rowVersion` (fetch it; do not reuse the pre-settle one). A `RESTO_ORDER_CONCURRENCY_CONFLICT` means "the worker or another device released it" → refetch and show the result; do not error.
- Recovery lists (`pending-releases`, `unacknowledged-tickets`) are read-only worklists for Owner/Admin/Manager/Cashier at the branch, with the server's own wording: "available to the kitchen but unacknowledged" — the UI never says "the kitchen has not received it" or "failed".

### 1.6 Other facts used
- Discount on a line may require approval: error `DISCOUNT_APPROVAL_REQUIRED` → modal collects approver email+password → resend the *same* add-item request with `approval`. `INVALID_APPROVER_CREDENTIALS` keeps the modal open. Credentials live only in component state, never in storage, logs or query cache (same pattern as the existing Retail discount-approval modal in `PosTerminal`/`api/pos.ts`).
- `ErrorCodes` for payments are the Retail ones: `PAYMENT_INSUFFICIENT`, `INVALID_PAYMENT` (definitive 400/422 rejections).
- Register/session gating reuses the Retail `PosSessionGate` + `posStorage` (own open session per branch); Resto gets its own storage namespace for order/settlement keys (§4).

---

## 2. Decisions needed from you (six: D-35 to D-40; D-41 is recorded as deferred)

| # | Decision | Recommendation |
|---|---|---|
| D-35 | Counter screen layout: single `/restaurant/counter` page (menu grid left, cart right) vs menu→cart wizard | Single page; cart collapses under the grid below 1024 px. |
| D-36 | When the server order is created, and what happens if the create gets no answer | Created on the first add (no empty orders from just looking). The page allows one create in flight. **Uncertain create:** never re-sent automatically (a create has no version to check). The cart locks and the open-order list (`mine`, `Open`) is read; empty counter orders opened since the attempt began are offered, and the cashier chooses *Use this order* or *Start a new order*. Wording stays factual: "No response was received for starting the order, so it is not known whether it was applied." An orphan empty order is harmless (no stock, no sale; settle is blocked with `RESTO_NO_BILLABLE_ITEMS`) and stays resumable/cancellable under *Your open counter orders*. Server-side deduplication of create would need a backend change and is not planned. |
| D-37 | Discount scope | **Per-line discounts are in scope** (`AddRestoItemRequest.discount` + approval). **Bill-level (whole-order) discount is deferred by design, not accidentally unavailable:** the RestoPOS design spec records it as R1 "Deferred. Line-level only" (a consumer trace of reports, receipts and tax export is a separate design pass), and the domain plan forbids adding a bill-level field. The current contract confirms it: `SettleRestoOrderRequest` is `{expectedRowVersion, settlementRequestId, registerSessionId, payments}` with no discount, and Resto settlement writes 0 for the sale-level discount. Retail's "whole-cart discount" tool just applies per-line discounts to every line (its own checkout contract). Adding a Resto bill-level discount needs a backend design pass and your instruction. |
| D-38 | Removing a line before payment | **Resolved by tracing (no new endpoint).** `POST /{id}/items/{itemId}/void` on a never-released (draft) item skips the approval resolver entirely, needs only a reason (required, ≤500 chars) and the current `expectedRowVersion`, and works for every POS role. Stage 4a ships "Remove" per line using it (reason pre-filled "Removed before payment", editable). Whole-order "Start over" uses `cancel` (draft-only, same roles). Released-item void/cancel approval flows stay Stage 6. |
| D-39 | Manual "Send to kitchen" after a paid order whose release is pending (Stage 4b) | Available immediately to any POS role once the order is Settled and the round is still Draft. Wording: **"Kitchen release is pending. Automatic release will retry; you can also release it now."** Release does not prove the kitchen display received or acknowledged the ticket, and the UI never says it did. |
| D-40 | Split Stage 4 into 4a (ordering, no payment) and 4b (payment + release recovery)? | Yes — 4a is independently reviewable and testable; 4b carries the riskiest logic. Gate between them is your review. |
| D-41 | Order-derived settlement key | **Deferred / rejected for Stage 4.** Every payment attempt keeps its own unique key. An order-derived key could collide with a legitimately revised payment after a definitive rejection. Cleared-storage risk is handled by the server guard plus staff reconciliation (§4).

---

## 3. Client design

### 3.1 Files (new unless noted)
- `api/restoOrders.ts` — typed client (menu, orders, rounds, items, settle, release, pending lists); extends `api/restoTypes.ts`.
- `lib/restoOrderState.ts` — pure: order-flow reducer, outcome classification, banner copy (Vitest).
- `lib/restoSettlement.ts` — pure: settlement attempt state machine, payload freeze/compare, key lifecycle (Vitest).
- `lib/restoOrderStorage.ts` — `localStorage` persistence of the in-progress order id and the **settlement attempt record** (§4), try/catch-wrapped, tenant+branch+user scoped.
- `lib/restoModifiers.ts` — pure: selection validation mirroring the menu `selectionType/isRequired` (UX only; server is the authority).
- `hooks/useRestoOrder.ts` — fetch/refresh + single-writer queue + RowVersion handling.
- `hooks/useRestoMenu.ts`, `hooks/useRestoSettlement.ts`.
- `components/resto/counter/*` — `MenuGrid`, `ModifierPicker`, `CartPanel`, `RestoPaymentModal`, `SettlementStatusBanner`, `ReleaseStatusPanel`, `ApprovalModal` (shared).
- `pages/resto/CounterPage.tsx`, `pages/resto/OrderPage.tsx` (resume/inspect a settled or open order), `pages/resto/RestoRecoveryPage.tsx` (pending releases / unacknowledged tickets).
- Modified: `App.tsx` (routes), `lib/nav.ts` (Counter entry gated by `resto:order`), `RestoHomePage.tsx`.
- Routes: `/restaurant/counter`, `/restaurant/orders/:id`, `/restaurant/recovery`. (`/restaurant/orders/:id/pay` is **not** a route: payment is a modal so an unresolved attempt cannot be navigated away from unnoticed.)

### 3.2 Per-order single write in flight; RowVersion
- Every structural write (add item, add round, release, settle) carries `expectedRowVersion` from the **latest fetched order**. The hook serialises writes per order: while one is in flight all write controls are disabled; the response order DTO replaces the cached one (so the next write has the new version).
- `409 RESTO_ORDER_CONCURRENCY_CONFLICT`: refetch the order, keep the user's input (selected modifiers/note/tender), show "This order changed on another screen. It was refreshed — check it and try again." **Never auto-retry** a write after a conflict. Exception: settlement retry follows §3.4 (it re-reads the version first, then re-sends the *same key and payload*).
- **Uncertain add-item (no idempotency key, and the first request may still be running).** Re-reading alone is not enough, so the protocol is to **re-send the identical request, unchanged, with the identical `expectedRowVersion`**. This is duplicate-proof with the backend as it is: add-item takes the order lock and compares `expectedRowVersion` *after* the lock (`RestoOrderLocking`), and a successful add bumps the version (`RecordStructuralChange`). So (a) if the first request is still running, the re-send waits for the lock and then fails the version check; (b) if the first landed, the re-send fails the version check; (c) if the first never landed, the re-send is applied once. No path adds the line twice. Rules:
  1. On timeout/network/5xx/unparseable, enter `addUncertain{request}`: the cart is **locked** (no further adds, removes, pay) and shows "No response was received for adding <item>. Checking…".
  2. The UI immediately re-sends the stored request once, then offers **Check again** (same stored request). It never builds a new request from current form state.
  3. `200` → applied once; use the returned order. `409 RESTO_ORDER_CONCURRENCY_CONFLICT` → the order moved on (our first request landed, or something else changed it): refetch, unlock, and say "The order was refreshed. Check whether <item> is on it before adding it again." The cashier decides; no automatic re-add. Other definitive 4xx → rejected, unlock, message.
  4. Unlocks only on one of those definitive outcomes, never on a plain re-read.
  - **Backend idempotency is not required** for correctness. A client-supplied `clientRequestId` on add-item would only improve the wording in case 3 ("it was added" vs "check the cart"). Proposed as an *optional* later backend change (nullable column + unique filtered index + replay in `AddItemAsync`); **not planned, not started**, your call.
  - The same rule applies to void-line, round creation and release: each stores its request while uncertain and only re-sends it unchanged (void is already idempotent via `RESTO_ITEM_ALREADY_VOIDED`).

### 3.3 Order lifecycle (client states)
`empty cart` → (first add) `open order, draft round` → `paying` (modal) → `settled, release pending` → `settled, sent` (or `settled, release state unknown`). The server order id is persisted (`restoOrderStorage`) so a refresh resumes the same order; on load the order is re-read and the state derived from `status`, `saleId`, round status — never from stored flags.

### 3.4 Settlement attempt state machine (the critical rule)

> **While a payment attempt is unresolved, the original `settlementRequestId` AND the frozen payload (the identical payments array) are preserved. The only permitted action is re-sending that identical request. Inputs are read-only. A new key or a changed payload is allowed only after the attempt is *resolved*.**

Attempt record (persisted, opaque, per tenant/branch/user/order):
`{ orderId, key: <uuid generated once>, payload: <frozen payments JSON>, frozenGrandTotal, createdAt, state, lastError? }`

States and transitions:

| State | Entered when | UI | Allowed actions |
|---|---|---|---|
| `idle` | Pay dialog not yet confirmed | tender inputs editable | edit tender, confirm |
| `submitting` | user confirms; **key generated and record persisted *before* the request is sent** | spinner, everything disabled | none (one request at a time) |
| `settled` | 200 (`wasExisting` either value), or a refetch shows `status=Settled` with `saleId` for this order | "Paid. Sale <number>" (if `wasExisting`: "This payment had already been recorded — nothing was charged twice.") then release panel | open receipt, send to kitchen |
| `rejected` | **definitive** failure: 400/422 validation (`INVALID_PAYMENT`, `PAYMENT_INSUFFICIENT`), `INSUFFICIENT_INVENTORY`, `RESTO_SESSION_REQUIRED`, `RESTO_DRAFT_ROUNDS_PENDING`/`RESTO_NO_BILLABLE_ITEMS`, 403 | factual message; "Payment not taken." | record is **discarded**; tender editable again; next confirm generates a **new key** |
| `unresolved` | no definitive answer: timeout, network error, 5xx, 504, unparseable body, tab closed/refreshed during `submitting`; **or** 409 `RESTO_ORDER_NOT_OPEN` / `RESTO_ORDER_ALREADY_SETTLED` after any earlier attempt on this order; **or** 409 `RESTO_ORDER_CONCURRENCY_CONFLICT` during an attempt | "Payment status unknown. Do not take payment again." Frozen payment lines shown read-only; no edit, no new key | **Check status** (re-read order), **Retry the same payment** (same key + same frozen payload, with the freshest `rowVersion`), close (record stays; the order page and the counter both show the unresolved banner and block "new order"/"pay") |
| `mismatch` | `RESTO_SETTLEMENT_PAYLOAD_MISMATCH` | "A different payment was already recorded for this order. Check status." (should be unreachable; indicates a bug or a tampered record) | **Check status** only; never auto-resend |

Resolution rules for `unresolved`:
1. *Check status* = `GET /{id}`. If `status=Settled` and `saleId` → state `settled` (fetch nothing else; receipt links by `saleId`). Wording: "The order is paid (Sale <number>)." It does **not** claim our request was the one that landed unless the replay response says `wasExisting`.
2. If still `Open` after a successful re-read → the attempt did not land *as far as the server shows*; still **unresolved** until a same-key re-send gives a definitive answer, because a request may be in flight. The UI offers only "Retry the same payment" (idempotent by B9). It is safe: a landed request returns `wasExisting=true`, a non-landed one executes once.
3. A definitive same-key response (200, or a definitive 4xx/`INSUFFICIENT_INVENTORY`) resolves it. A 200 → `settled`; a definitive rejection → `rejected` (record discarded, new key next time).
4. Lost record (storage cleared outside the app mid-attempt): if the re-read shows `Settled`, resolved. If it shows `Open` with no record, the UI cannot know an earlier attempt existed (the API exposes no "attempt in progress" marker); no in-app path reaches this state (§4 write-ahead rule), and an `Open` read alone never unlocks a fresh attempt for a record that exists. This residual risk (cleared storage + lost response + a new key) is bounded by the server: a second settle with a new key on an order the first already settled returns `RESTO_ORDER_ALREADY_SETTLED`, not a second Sale. Listed in §8.

What "frozen" means concretely: `payload` is serialised once at confirm time from the tender rows; after that the modal renders from `payload`, not from form state. Re-send uses `JSON.parse(record.payload)`. Tests assert that after an unresolved result, mutating the form state cannot change the next request body byte-for-byte, and that the key is identical.

Cart and tender are also locked while `unresolved`: the cart cannot be edited (the order must not change under an unresolved payment because `expectedRowVersion` and the frozen total are tied to it). The counter blocks "New order" with the reason.

### 3.5 Kitchen-release recovery (client)
After `settled`:
1. `ReleaseStatusPanel` polls the order (every 5 s for up to 2 minutes, then stops and says so) and derives: `Draft` → "Paid. The kitchen ticket is sent automatically shortly after payment." + button **Send to kitchen now**; `Released` → "Sent to kitchen at <time>".
2. **Send to kitchen now**: refetch order → `release` with the settled order's fresh `rowVersion`. Outcomes: 200 → released; `RESTO_ORDER_CONCURRENCY_CONFLICT` → refetch (probably released by the worker) and show whatever the order says; timeout/network → "No response was received. The order was re-read: the round is still unreleased / was released" (state from the re-read, never assumed). Release is idempotent enough that re-pressing after a re-read is safe; the button is disabled while a call is in flight.
3. Failure to release never alters the "Paid" status line; the two are separate rows.
4. `RestoRecoveryPage` lists `pending-releases` (Settled PAYO rounds awaiting release) with a per-row **Send to kitchen** (same flow) and `unacknowledged-tickets` with the server's wording. Both keyset-paged with "Load more"; a failing later page keeps the pages already shown and says the list is incomplete (never presents a partial list as complete).

---

### 3.6 Removing a draft line
`Remove` (4a): `POST …/items/{itemId}/void {expectedRowVersion, reason}`; no approval payload; an uncertain outcome follows the §3.2 rule (a re-send either voids it or returns `RESTO_ITEM_ALREADY_VOIDED`, which the UI treats as success only for that same item id, followed by a refetch of the order and its version). Unavailable while a settlement attempt is `submitting`/`unresolved`.

## 4. Persistence and privacy
- Keys: `negosio.resto.order.v1.<tenantId>/<branchId>/<userId>` → current order id (convenience only); **`negosio.resto.settle.v1.<tenantId>/<branchId>/<orderId>`** → the settlement attempt record (key + frozen payload + state). The settlement record is scoped by tenant, branch and **order** (not user), so any cashier on that device continues the same unresolved attempt. Values are validated on read (shape, uuid format, `orderId` matches the key); an invalid record is **treated as unresolved-unknown, not as absent**.
- **Write-ahead rule:** the record (state `submitting`, key, frozen payload) is written *and read back* before the settle request is sent. If it cannot be persisted (storage blocked/full/throws), **payment is not started** — "Payments need browser storage on this device so a lost connection can be recovered safely. Enable storage and try again." A private-window cashier therefore cannot begin an unprotected attempt.
- **An `Open` read never unlocks a fresh attempt.** A new key is generated only when there is no record, or the record's state is `rejected`/`settled` (definitive). A record found in `submitting` on page load is converted to `unresolved` (the tab died mid-request). An `unresolved`/`mismatch` record is cleared **only** by a re-read showing `Settled` or by a definitive same-key response — never because the order reads `Open`. Re-reading `Open` while `unresolved` keeps the record and offers only the identical re-send.
- **Residual case, stated:** if the record is lost outside the app (browser data cleared) there is nothing for the UI to find and the order reads `Open`; the UI cannot know an attempt existed. The server bounds it (a new key after a landed sale returns `RESTO_ORDER_ALREADY_SETTLED`; no second Sale), and staff must reconcile payment before collecting money again: the server guard prevents a second Sale but cannot tell whether an external payment (card terminal, cash) already happened. Dialog wording after `RESTO_ORDER_ALREADY_SETTLED`: "This order is already paid (Sale <number>). Do not collect payment again. If money was taken twice, reconcile it with your manager."
- Records are removed only on `settled` or a definitive `rejected`; a record older than 24 h is pruned only if the order re-read shows `Settled`.
- The attempt record contains payment *method and amount* only — no card data exists in this app; no approver credentials are ever stored. Records are removed on `settled`/`rejected` and pruned if older than 24 h **and** the order re-read shows `Settled`.
- Logout clears `negosio.resto.order.*` but **not** an unresolved settlement record (it must survive re-login); it is user/tenant scoped so it cannot leak to another account.

## 5. Approvals (discount)
`ApprovalModal` (shared, reused by Stage 6): opened by `DISCOUNT_APPROVAL_REQUIRED`; submits the original add-item request plus `approval{email,password}`; `INVALID_APPROVER_CREDENTIALS` → inline error, modal stays; Escape/cancel drops the discount line request entirely (the item is *not* added without the discount silently). Password input cleared on every close; never put into react-query cache keys, `console`, or storage (test: grep the built bundle sources and the stub request log for the password only in the request body).

## 6. Tasks (ordered; each ends with its checks)
1. **Contract pass** — add `RestoNotOrderableReason`/`RestoStationState` enum mirrors and Resto order types to `api/restoTypes.ts` from the backend DTOs; confirm D-38 (is there a draft-item remove / is `cancel` allowed on drafts?) and the `INSUFFICIENT_INVENTORY` error body shape (do details carry lines?). Output: short "contract notes" in the execution record. *No product code yet.*
2. **API client + pure logic** (`restoOrders.ts`, `restoOrderState.ts`, `restoSettlement.ts`, `restoModifiers.ts`, `restoOrderStorage.ts`) with Vitest: attempt state machine (every row of §3.4), payload freezing/byte-identity, key lifecycle, outcome classification (definitive vs unknown), storage validation, banner copy (no overclaiming wording tests like Stage 3's).
3. **`useRestoOrder` / `useRestoMenu`** with the single-writer queue and RowVersion handling.
4. **Stage 4a UI** — counter page, menu grid with disabled reasons, modifier picker (required/single/multiple), kitchen note, discount + `ApprovalModal`, cart from server summary, resume after refresh. *Checkpoint: review gate before 4b.*
5. **Stage 4b UI** — `RestoPaymentModal` (single and split tender, cash change), `SettlementStatusBanner`, attempt persistence, `ReleaseStatusPanel`, `RestoRecoveryPage`.
6. **Stub extension** — `stub-resto.mjs`/new `stub-orders.mjs`: stateful orders implementing the contract in §1 (frozen item amounts, summary == settle total, same-key replay `wasExisting`, mismatch 409, stock rejection that rolls back, release needing fresh rowVersion, lost-response injection `lateSettle` = applied but 504).
7. **Browser scenes** `counter-scenes.mjs` + mutation tests; regression of `setup-scenes.mjs` (231) and `scenes.mjs` (90).
8. **Docs** — execution record, handover, status, README controls.

## 7. Verification plan (all STUB-ONLY until real-API acceptance)
- **Vitest (pure):** every §3.4 transition; key never changes across `unresolved` retries; payload byte-identical; new key only after `rejected`; storage corrupt/blocked; copy never contains "failed" for unknown outcomes or "not received" for the kitchen lists.
- **Stub-browser scenes (strict, with request-log assertions):**
  1. happy path: required+optional modifiers, note, approved discount, single-tender cash with change → Paid → Sent to kitchen; request bodies assert `stationId` = menu-resolved station and no client-computed money fields.
  2. split tender; `PAYMENT_INSUFFICIENT` shows inline, key discarded.
  3. **lost response then retry**: `lateSettle` → "Payment status unknown"; assert inputs read-only; Retry sends the *same* `settlementRequestId` and byte-identical payments; stub returns `wasExisting=true`; exactly one Sale in stub state; no second charge message.
  4. **refresh during unresolved**: reload mid-attempt → banner restored from storage, same key reused; "New order" blocked.
  5. check-status with order already Settled → resolves without any settle POST.
  6. mismatch (stub forced) → only "Check status", no auto-resend.
  7. `INSUFFICIENT_INVENTORY` → order still Open, not-paid wording, retry after stub stock fixed uses the same key; Cashier sees "ask a manager" with no stock link; Manager sees the link.
  8. paid-release-pending distinct from payment failure (separate rows); manual release uses a *fresh* rowVersion; release conflict → shows re-read state; release timeout → re-read wording.
  9. RowVersion conflict on add item: input kept, no auto-retry, request log shows exactly one POST.
  10. station changed after menu load → mismatch message, cart unchanged, menu refetched.
  11. duplicate-click on Confirm/Pay: exactly one settle request.
  12. recovery page: pagination, partial-failure "list incomplete".
  14. **uncertain add-item** (`lateAdd`: applied but 504, and `slowAdd`: still running): cart locked; the re-send carries the *same* body and `expectedRowVersion`; stub state ends with exactly one line; 409 path shows "check whether it is on the order", no auto re-add.
  15. **stock**: pre-pay check shows shortage for a PAYO draft (Settlement purpose applies), non-blocking when the check itself fails; settle still rejected + rolled back.
  16. **remove draft line** via void (no approval fields in the body; Cashier allowed); re-send after lost response treated as success on `RESTO_ITEM_ALREADY_VOIDED`.
  17. **write-ahead**: with storage blocked the Pay confirm is refused and no settle request is sent; with a persisted `unresolved` record, an `Open` re-read keeps the record and the same key.
  13. roles: Cashier/Manager/Admin/Owner can operate; KitchenStaff blocked; Retail blue theme after leaving; 1024×768 layout; modal focus/Escape contract (Escape on an `unresolved` payment dialog does **not** discard the record).
- **Mutation tests:** (a) regenerate the key on retry → scene 3 fails; (b) let tender stay editable while unresolved → scene 3/4 fail; (c) compute total client-side → scene 1 fails.
- `tsc`, oxlint (no new warnings), build, Vitest, plus the two regression suites.
- **Not verifiable without the real API (stated, pending):** actual B9 replay under concurrency from a browser, worker-driven release timing, real stock rollback, real approval credentials, session gating. Acceptance checklist is written in Task 8.

## 8. Risks
- **Item add has no idempotency key** → a lost add response could duplicate a line on blind retry. Mitigation: re-read before any retry (§3.2); a backend idempotency key would be a Stage 2 follow-up (needs your instruction).
- **Cleared storage + lost settle response + operator pays again with a new key**: bounded by the server (`RESTO_ORDER_ALREADY_SETTLED`), so no double Sale, but the second attempt's *payment rows* could look like a second charge to staff. Mitigation: after any `RESTO_ORDER_ALREADY_SETTLED` the UI says the order was already paid and shows the sale; staff are told not to collect again.
- **Worker disabled by config** → paid orders sit with unreleased rounds; the recovery page and manual release are the safety net.
- Currency/rounding: display only; any mismatch between displayed and settled totals is treated as a defect and surfaced (the settle result's `grandTotal` is compared to the dialog's total and a difference is shown, not hidden).
- Large menus: B6 is paginated; the grid uses server search/category filtering (no client-side full-menu load).

## 9. Out of scope
Bill-Out/tables/rounds UI (5), void/cancel/unpaid-close UI (6), KDS (7), reports (8), whole-order discounts, tips/service charge, split-by-item bill, printing.

## 10. Relationship to Stage 2 and Stage 3
Stage 4 consumes Stage 2's B6/B8/B9/B10 and D-19 and Stage 3's `useRestoBranch`, `RestoSetupLayout`-free Resto components, stub harness and `restoErrors`. The Stage 2 and Stage 3 working trees must be committed (separately — see `docs/superpowers/plans/2026-10-18-stage2-stage3-review-split.md`) before Stage 4 implementation starts, so Stage 4 diffs stay reviewable on their own.

## 11. Revision 2 — review points resolved (2026-10-18)
1. **Stock check:** my earlier claim was wrong. `NotBillOut` belongs to `purpose=UnpaidClosure`; `purpose=Settlement` applies to any Open order including PAYO drafts (`RestoStockCheckService`; `order.Status != Open` is the only exclusion). PAYO is not excluded. §1 and §1.3 corrected; the pre-pay check is added; settlement still enforces and a rejection still rolls back.
2. **Uncertain add-item:** resolved without backend idempotency by re-sending the identical request with the identical `expectedRowVersion` (§3.2): the post-lock version check makes a duplicate impossible whether the first request is still running, landed, or never arrived. Optional `clientRequestId` backend change described but not planned.
3. **Draft-line removal:** the existing item-void endpoint already supports it (draft ⇒ no resolver, no approval, any POS role, reason + RowVersion). No new endpoint (D-38, §3.6).
4. **Payment persistence:** record scoped tenant/branch/**order**, write-ahead with read-back, payment blocked if it cannot be stored, an `Open` read never unlocks a new key (§3.4, §4).
5. Decisions are **six (D-35–D-40)**; D-41 is deferred (unique key per attempt). The table is in §2.
6. **Version-advance requirement (reviewer's condition):** the identical-retry guarantee holds only if every mutation advances the parent order's version. `RestoOrders.RowVersion` is a SQL `rowversion` (`IsRowVersion()`), so any UPDATE of the order row advances it. Traced: add round and add item (`RecordStructuralChange`), release (`PayoRoundReleaseCore`), item void (explicit `UPDATE RestoOrders SET UpdatedAtUtc`), cancel/settle/close (status changes via `Touch`). Task 2 adds an integration/stub assertion per mutation that the returned `rowVersion` differs from the one sent; any mutation found not to advance it is a blocker for that retry rule, to be raised before implementation. A `409` means only "inspect the current order", never "the original add succeeded".
7. **Void-line success rule:** `RESTO_ITEM_ALREADY_VOIDED` counts as success only for the *same item id* the user asked to remove; the UI then refetches the order and takes the new version.

## 12. Stage 4a execution record (2026-10-18) — implemented against the STUB API, uncommitted

**Scope delivered (ordering only; no payment, no release, no tables):** `/restaurant/counter` (behind `resto:operate`; sidebar "Counter" under a new "Restaurant" group, shown only to Food & Beverage tenants), menu grid (server search/category/paging, disabled reasons, Low/Out hints), item dialog (required/optional single/multiple modifier groups, quantity, kitchen note, per-line discount), cart rendered from the server order (no client money), draft-line **Remove** (existing item-void), **Start over** (existing cancel), resume after refresh, *Your open counter orders* with Resume, Manager approval dialog for discounts, and the uncertainty rules of §3.2 for create, round, add and void. Pay is present but disabled with "Payment arrives in the next stage".

**Files (all uncommitted):** `api/restoOrders.ts`, `api/restoTypes.ts` (extended), `lib/restoOrderFlow.ts`, `lib/restoOrderStorage.ts`, `lib/restoOrderCopy.ts`, `lib/restoOrder.test.ts`, `hooks/useRestoCounter.ts`, `components/resto/counter/{ItemModal,ApprovalModal,CartPanel,MenuGrid,CounterNotices,OpenOrdersPanel}.tsx`, `pages/resto/CounterPage.tsx`; modified `App.tsx`, `lib/nav.ts` (+`businessTypes` filter), `components/layout/Sidebar.tsx`, `pages/resto/RestoHomePage.tsx`; tools `stub-orders.mjs`, `counter-scenes.mjs` (+ `stub-resto.mjs`/`stub-api.mjs` wiring and controls); backend test `tests/Negosio.IntegrationTests/Resto/RestoOrderVersionTests.cs` (no production backend change).

**Prerequisite verified first (backend, real SQL Server, disposable `Negosio_Test_*` databases only):** `RestoOrderVersionTests` — every mutation returns a new `rowVersion` (add round, add item, draft-item void, release, settle; cancel and unpaid-close in a second test; `Touch()` writes the order row, and `rowversion` is a SQL type, so each is a real update); a re-sent identical add-item gets 409 `RESTO_ORDER_CONCURRENCY_CONFLICT` and the order holds one line; **two identical add-item requests issued concurrently produce exactly one 200 and one 409 and one line.** 4/4 passed. A 409 still only means "inspect the current order".

**Uncertain-write design as built:**
- add / round / void: the cart locks, the request is kept (memory + storage, credentials stripped), the identical request is re-sent once at once and again on "Check again" or after a refresh. 200 → applied once; 409 → refresh, "Check whether <item> is on it before adding it again"; the UI never claims the add succeeded.
- create: not re-sent. The open-order list is read; empty counter orders from after the attempt are offered; nothing is chosen for the cashier.
- Void of the same item that is already voided counts as success for that item only.
- Approval credentials are held only in the approval dialog / the one request; a re-send after a lost approved answer carries none (the stale version makes it a harmless conflict).

**Checks (STUB only):** `counter-scenes.mjs` **98/98** (A happy path incl. request order and bodies; B resume; C remove; D1–D4 uncertain add: landed-answer-lost, never-landed, still-down + refresh + recovery, first request still running; E1–E3 uncertain create; F approval incl. wrong password, cancel, Owner direct, and the lost-answer-after-approval case; G stock/station reasons by role and station change after load; H start over; I role/branch/session gates; J triple-click sends one request; K modal contract and 1024×768; L Retail stays blue); setup scenes still **231/231**; Retail + Stage 1 **90/90**; Vitest **73/73** (19 new); tsc, build clean; oxlint only the pre-existing `PosTerminal` warning.
**Mutation tests:** (1) retrying the create automatically → 8 browser checks fail; (2) not locking the cart while an outcome is unknown → 4 fail; (3) persisting approver credentials → caught by Vitest only (the browser path cannot reach it by construction, because credentials are passed per request and never placed on the kept write — F3 covers the behaviour). All restored.

**Not verified (pending):** everything against the real API; real session/branch/tenant scoping of the order list; real stock numbers behind `OutOfStock`; approver verification; payment and release (Stage 4b). Real-API acceptance remains pending.

**Known gaps (no backend change proposed):** `RestoItemDto` has no kitchen note field, so a note is sent but not shown back in the cart after a reload. The order list's per-row totals count only sent items (a draft order shows no total).

## 13. Stage 4a corrections and Stage 4b execution record (2026-10-18) — STUB-verified, uncommitted

### 4a corrections (requested after review)
- **Navigation rule** now matches D-12 exactly: the Restaurant group shows when the caller has `resto:operate` AND (the tenant is Food & Beverage OR any branch has a Resto service type on OR the caller has an open Resto order). It is a sidebar rule only; routes are never blocked by business type. `lib/restoNav.ts` + `hooks/useRestoNavVisible.ts` (the order lookup is made only when the cheaper facts have not decided it). Replaces the earlier business-type-only filter.
- **Kitchen note** is now in the read model: `RestoItemDto.KitchenNote` (backend, optional trailing record member, set from the item) and `kitchenNote` on the web type; the cart shows "Note: …" and it survives a refresh. Backend test `The_kitchen_note_is_returned_on_the_item_and_survives_a_fresh_read` (`RestoOrderVersionTests`, 5/5).
- **Possible matches:** after an unanswered create, candidate orders are labelled **"Possible match: empty counter order opened at …"** and the text says it cannot be confirmed that any came from the attempt.
- **Resume reuses the draft round** (verified in the browser: no second round request after a resume; mutation "always create a round" fails R3).
- **Uncertain round creation and item removal across a refresh** verified: the kept request (original body and `expectedRowVersion`) is re-sent byte-identical after a reload (R1, R2), a landed-but-unanswered round or removal reconciles through the version conflict (R4, R5), and a removal made stale by another device becomes a harmless conflict with the cart refreshed (R6). Mutation "ignore the kept request on load" fails 11 checks.

### 4b as built (settlement, attempt persistence, kitchen-release recovery)
- **Pay** opens `RestoPaymentModal` after a non-blocking Settlement stock pre-check (the check applies to counter orders; a shortage is a warning, never a block, and a failed check says so). Amount due is the server's `summary.grandTotal`; tender rows (cash received / card, GCash, Maya, InstaPay with optional reference), split tender, change preview. The preview only mirrors the server's allocation to enable the button; the server decides.
- **Attempt record** (`lib/restoSettlement*.ts`): the EXACT request `{expectedRowVersion, settlementRequestId (fresh UUID), registerSessionId, payments}` is frozen when the cashier confirms, saved per tenant/branch/**order** and **read back before sending**; if it cannot be saved, payment does not start. Only methods, amounts and references are stored.
- **While unresolved** (no usable answer, tab died mid-request): the dialog shows the frozen payments read-only; the only actions are *Close*, *Check status* (looks the order up, sends nothing) and *Retry the same payment* (re-sends the identical request). Escape closes the dialog but keeps the record; a banner and a locked menu/cart/Start over keep the doubt in view across refreshes. **An `Open` read never unlocks a new attempt.**
- **Resolution:** 200 (including a replay with `wasExisting`) → Paid; "Check status" finding `Settled` → Paid (found by looking the order up; "Do not take payment again"); `RESTO_SETTLEMENT_PAYLOAD_MISMATCH` → stop (only *Check status*); everything else is definitive for that request and discards the record, so the next attempt gets a NEW key: validation/insufficient payment, `INSUFFICIENT_INVENTORY` (rolled back; hint differs for a Cashier and for `inventory:write`), `RESTO_ORDER_NOT_OPEN`, `RESTO_ORDER_CONCURRENCY_CONFLICT`, `RESTO_ORDER_ALREADY_SETTLED` (order re-read; shows the sale with "Do not collect payment again… reconcile with your manager"; the server prevents a second Sale but cannot show whether money was taken outside the system).
- **Paid vs kitchen release are separate rows.** "Paid — Sale N" appears only when nothing about the payment is in doubt. The kitchen row is derived from a fresh read of the order: **"Kitchen release is pending. Automatic release will retry; you can also release it now."** with *Release now* (reads the settled order first, releases with that fresh version, then trusts only the re-read), polling for two minutes for the automatic release, and "Released to the kitchen. This makes the ticket available to the kitchen; it does not confirm the kitchen has seen it."
- **Recovery page** `/restaurant/recovery` ("Kitchen release" in the nav): paid orders waiting for release (keyset paging; a failing later page keeps the rows shown and says the list is incomplete) with *Release now*, and tickets "available to the kitchen but unacknowledged" with the server's caveat.
- **Defect found and fixed during verification:** if a payment landed but its answer was lost, a refresh found the order `Settled` and dropped it, orphaning the saved attempt. The counter now keeps an order on screen while it has a saved payment attempt, and shows "Paid" only after the doubt is resolved.
- **Accessibility fix:** the payment dialog's footer changes with the phase and could remove the focused button, so keyboard focus (and Escape) was lost; focus now moves to the status region on each phase change.

### Deviations from §3.4 (stated, with reasons)
**Superseded by §14:** item 1 below treated several refusals alike; §14 replaces it with a per-code proof. Kept for the record.
1. `RESTO_ORDER_CONCURRENCY_CONFLICT` and `RESTO_ORDER_NOT_OPEN` are treated as **definitive** for the request (record discarded, new key next time), not as "unresolved". Reason: the server takes the session and order locks and answers a replay of an already-settled order BEFORE comparing the version, so an earlier request of ours that is still running finishes first and this request would then see `Settled` and replay; a version conflict on an Open order therefore means nothing was applied. A request delayed in the network after we moved on remains theoretically possible; the server bounds it (a later settle with another key returns `RESTO_ORDER_ALREADY_SETTLED`, never a second Sale) and the UI then shows the do-not-collect-again warning.
2. The frozen request includes the original `expectedRowVersion` (not re-read). A replay ignores the version; an Open order that changed gets the definitive conflict above, so a frozen payment can never be charged against a changed total.
3. D-41 (order-derived key) stays deferred; every attempt has its own random key.
4. Release attempts are not persisted: state is always re-derived from the server, and a release with no answer is re-read, never re-assumed.

### Checks (STUB only; none is real-API acceptance)
`payment-scenes.mjs` **86/86** (cash/change/paid+release rows; split tender; stock warning, rejection, rollback and new key, Cashier vs Owner hints; lost answer → identical retry → replay; refresh while unresolved with one key/one payload across the refresh; Check status when nothing landed and when it did; first request still running; tampered record → mismatch → stop; changed order → definitive refusal and new key; paid elsewhere under another key; storage that cannot save blocks payment; unreadable record; release no-answer / worker-already-released / polling; recovery page paging and incomplete list; triple-click = one request; modal contract, teal theme, 1024×768; Retail stays blue). Also: counter scenes **125/125**, setup scenes **231/231**, Retail + Stage 1 **90/90**, Vitest **93/93**, tsc/build clean, oxlint only the old `PosTerminal` warning.
**Mutation tests (all caught, restored):** retry with a new key → 8 checks fail; an Open lookup unlocks a fresh attempt → 2 fail; no write-ahead check → 2 fail. (4a: always-create-round, nav ignoring branch flags/open orders, ignoring the kept request on load → caught as listed above.)
**Not verified (pending):** everything against the real API and a persistent database; real B9 replay/mismatch/concurrency from a browser; real stock rollback; real worker timing; real session scoping; payment-terminal reconciliation.

## 14. Settlement conflict paths: which refusals prove an earlier identical request can never commit (2026-10-18)

**Question:** after the server refuses a settle request B that is identical to an earlier request A (same key, payments, `expectedRowVersion`, session), can A still commit? The saved attempt (key + frozen payload) may be cleared only if the answer is NO.

**Server order of operations (`RestoSettlementService.SettleAsync`):** (1) validate; read the order without a lock — if already Settled go straight to replay/`ALREADY_SETTLED`/`MISMATCH`; if not Open → `RESTO_ORDER_NOT_OPEN`; (2) check the named register session is the caller's, open, same branch; (3) transaction: take the **session** lock, re-read — Settled → replay; session no longer open → `REGISTER_SESSION_NOT_OPEN`; (4) take the **order** lock (`UPDLOCK, HOLDLOCK`), reload — Settled → replay; not Open → `NOT_OPEN`; **then** the row-version comparison → `RESTO_ORDER_CONCURRENCY_CONFLICT`; (5) billable items, payments, stock, Sale, order Settled, commit.
Consequences: a request that already committed makes the order Settled, and Settled is answered by replay **before** the version check, so a version conflict is never produced by a copy of a request that committed. A concurrent identical request waits on the session lock and then replays.

| Answer (HTTP) | Proof an earlier identical request can never commit | Saved attempt |
|---|---|---|
| `RESTO_ORDER_CONCURRENCY_CONFLICT` (409) | **Yes.** `rowversion` only increases; the earlier request carries the same, now-old version and conflicts forever. Re-read must show Settled or a different version. | Cleared (new key next time) |
| `RESTO_ORDER_NOT_OPEN` (**400**) | **Yes.** Cancelled / UnpaidClosed are terminal. Re-read must show a terminal status. | Cleared, order left |
| `RESTO_ORDER_ALREADY_SETTLED` (409) | **Yes.** The order is Settled under a different key; this key was never recorded. Re-read must show Settled. | Cleared; shows the sale + "do not collect again / reconcile" |
| `RESTO_SESSION_REQUIRED` / `REGISTER_SESSION_NOT_OPEN` / `NOT_FOUND` | **Yes.** A closed session never reopens (`Close()` is one-way; new sessions are new rows). | Cleared |
| `PAYMENT_INSUFFICIENT`, `INVALID_PAYMENT`, `RESTO_NO_BILLABLE_ITEMS`, validation 400 | **Yes.** A pure function of (frozen items at that version, payments); a changed order changes the version first (→ conflict). | Cleared |
| **`INSUFFICIENT_INVENTORY` (409)** | **No.** Stock can be restored; the identical request then commits (demonstrated). | **Kept ("on hold")** |
| Any code the client does not know (403, 404, other 409…) | **Not provable.** | **Kept ("on hold")** |
| `RESTO_SETTLEMENT_PAYLOAD_MISMATCH` (409) | n/a — this key IS recorded (or belongs to another transaction). | Kept; only *Check status* |
| no answer / 5xx | unknown | Kept ("unresolved") |

The HTTP status does **not** separate these (NOT_OPEN and PAYMENT_INSUFFICIENT are 400; the conflict, ALREADY_SETTLED and the non-terminal INSUFFICIENT_INVENTORY are all 409), so the client classifies by error code only. A proof is accepted only after a fresh read of the order agrees with it; if the order cannot be re-read the attempt is kept.

**Backend race test:** `tests/Negosio.IntegrationTests/Resto/Setup/RestoSettlementConflictPathTests.cs` (7 tests, run 3× in a row, stable): (1) two identical requests racing at an old version both conflict, a third arriving later also conflicts, no Sale for the key ever exists, then a new key at the current version succeeds and the old key then gets `ALREADY_SETTLED`; (2) three identical requests racing at the current version all return 200, exactly one `WasExisting=false`, one Sale, **none ever reports a conflict**; (3) a settle racing an order edit has exactly one winner and a losing settle cannot commit later; (4) cancelled → `NOT_OPEN` (400) twice, no Sale; settled under key1 → key2 `ALREADY_SETTLED` twice, key1 still replays; (5) closed session refused twice; (6) payment-insufficient is repeatable and becomes a conflict once the order changes; (7) **insufficient stock is NOT terminal: after stock is restored the identical request commits.**

**Client behaviour now:**
- *Proven dead* → attempt cleared, a fresh key next time (conflict, not-open, already-settled, session closed, payment invalid).
- *On hold* (`INSUFFICIENT_INVENTORY`, unfamiliar refusal, or a proof that could not be confirmed by a re-read) → the SAME key and frozen payload are kept; the tender stays read-only; actions: *Retry the same payment* (identical request, succeeds once stock is restored) and *Check status*. Wording: "Payment not taken yet … could still be processed … do not take payment again." The cart stays editable: the first successful order edit advances the version, which is the proof that ends the held request (cashier is told "can no longer be processed"), and the next payment gets a new key.
- *Supersession by version*: on load, after *Check status*, or after any edit, an Open order at a newer version than the saved request clears it without sending anything. A Cancelled/closed order found by a lookup clears it and leaves the order.
- Mutation tests (all caught, restored): treating every 409 as a dead conflict; treating insufficient stock as proof; never accepting any proof.
- Checks (stub): payment scenes **97/97**; Vitest **98/98**. Backend: conflict-path tests 7/7; full Resto integration run 230/230.

**Pre-flight / real-API instructions:** `docs/superpowers/plans/2026-10-18-resto-m7-dev-preflight-and-real-api-acceptance.md` (prepared only; nothing run against a persistent database).

### 14.1 Wording correction and what ends a held attempt (2026-10-18)
- **Wording:** "change the order to cancel this payment request" was inaccurate (the cashier's action does not cancel anything; the server's confirmed state does). Now: "If you change the order and the server confirms the change, this payment request can no longer be processed." The held help says the request "ends only when the server confirms a change to the order (or the payment is recorded); until then it can still be processed." The supersession notice reads "The server confirmed a change to the order after this payment was started…".
- **Only a confirmed server edit ends a held attempt.** In code the order shown on screen is set only from server responses (`attempt` results and `fetchOrder` reads); the settlement hook clears a saved request only when that server-provided order is Open at a version different from the one the request carries (`requestIsSuperseded`). Browser scenes C4a–e: a reload, an edit the server refuses (changed kitchen station), and an edit that got no answer ALL leave the held request and its key untouched; it is cleared only once the server confirms the edit — including the case where the edit's answer was lost but it did apply (confirmed by the re-send conflict and the re-read). Payment scenes now **105/105**; Vitest **98/98**.
- **Controlled lost-response tooling:** `tools/visual/fault-proxy.mjs` (+ `fault-proxy.selftest.mjs`, 16/16) drops a request, loses a response after the API committed, or holds a response open, and logs what the API really answered. "Slow 3G + refresh" is no longer accepted as evidence. See the real-API document §B.
