import { ApiError } from '../api/client'
import type { SettleRestoOrderRequest } from '../api/restoTypes'
import type { CheckoutPaymentInput, PaymentMethod } from '../api/types'
import { isOutcomeUnknown } from './restoErrors'

// Pure logic for taking payment on a counter order and for keeping a payment attempt safe.
//
// THE RULE: while an attempt is unresolved, the original settlement key AND the exact request that was sent (payments,
// order version, register session) are preserved, and the only permitted action is re-sending that identical request.
// A new key (or a changed payment) is allowed only after the attempt is resolved by a definitive answer.

export interface TenderRow {
  id: string
  method: PaymentMethod
  /** Cash: the amount handed over. Other methods: the amount charged. Kept as text until validated. */
  amount: string
  reference: string
}

export const TENDER_METHODS: PaymentMethod[] = ['Cash', 'Card', 'GCash', 'Maya', 'BankTransfer']

const cents = (n: number) => Math.round(n * 100)
const money = (n: number) => cents(n) / 100

export function parseAmount(raw: string): number | null {
  const t = raw.trim()
  if (t === '' || !/^\d+(\.\d{1,2})?$/.test(t)) return null
  const n = Number(t)
  return n > 0 ? n : null
}

/** The payments exactly as the API takes them. Cash sends what was received; the server works out the change. */
export function buildPayments(rows: readonly TenderRow[]): CheckoutPaymentInput[] {
  return rows.map((r) => {
    const amount = parseAmount(r.amount) ?? 0
    const reference = r.reference.trim()
    return r.method === 'Cash'
      ? { method: 'Cash', receivedAmount: amount }
      : { method: r.method, amount, ...(reference ? { referenceNumber: reference } : {}) }
  })
}

export interface TenderPreview {
  /** True when every row is valid and together they cover the total. */
  canPay: boolean
  outstanding: number
  change: number
  problem: string | null
}

/**
 * Mirrors how the server allocates payments, only to enable the Pay button and show the change. It is a preview: the server
 * decides. `total` is the server's grand total; this function does no pricing.
 */
export function previewTender(rows: readonly TenderRow[], total: number): TenderPreview {
  if (rows.length === 0) return { canPay: false, outstanding: total, change: 0, problem: 'Add a payment.' }
  let outstanding = money(total)
  let change = 0
  for (const r of rows) {
    const amount = parseAmount(r.amount)
    if (amount === null) return { canPay: false, outstanding, change: 0, problem: 'Enter an amount above 0 for every payment.' }
    const applied = Math.min(amount, Math.max(outstanding, 0))
    outstanding = money(outstanding - applied)
    if (r.method === 'Cash') change = money(change + (amount - applied))
  }
  if (outstanding > 0) return { canPay: false, outstanding, change: 0, problem: null }
  return { canPay: true, outstanding: 0, change, problem: null }
}

// ---- The attempt record ----

export type AttemptState = 'submitting' | 'unresolved' | 'mismatch' | 'held'

/** Everything needed to repeat the request byte-for-byte. Persisted before the first send. */
export interface AttemptRecord {
  v: 1
  orderId: string
  state: AttemptState
  /** The exact request body, frozen when the cashier confirmed. */
  request: SettleRestoOrderRequest
  /** The server total the cashier confirmed against (display and sanity only). */
  confirmedTotal: number
  createdAtMs: number
}

export function newAttempt(orderId: string, request: SettleRestoOrderRequest, confirmedTotal: number, nowMs: number): AttemptRecord {
  return { v: 1, orderId, state: 'submitting', request: freeze(request), confirmedTotal, createdAtMs: nowMs }
}

/** A deep copy that cannot be changed by later edits to the tender form. */
export function freeze<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Byte-for-byte equality of what would be sent. */
export function sameRequest(a: SettleRestoOrderRequest, b: SettleRestoOrderRequest): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

// ---- Outcomes ----
//
// Not every refusal proves that an EARLIER identical request (same key, payments and expectedRowVersion) can never commit.
// Traced against the server (see RestoSettlementConflictPathTests):
//   provable - the version only ever increases, so an old-version request conflicts forever; Cancelled/UnpaidClosed and a
//   closed register session are terminal; an order Settled under another key never records this key; and a payment that is
//   invalid for a given set of frozen items is invalid for every identical request at that version (a changed order changes
//   the version first).
//   NOT provable - INSUFFICIENT_INVENTORY (stock can be restored, and the identical request then commits) and any refusal
//   this client does not know: the saved attempt is KEPT ('held') and reconciled, never discarded.
// The HTTP status does not separate these (NOT_OPEN and PAYMENT_INSUFFICIENT are 400; the version conflict, ALREADY_SETTLED
// and INSUFFICIENT_INVENTORY are all 409), so classification is by error code only.

export type SettleOutcome =
  | 'unknown' // no usable answer
  | 'version-conflict' // PROVABLE: the order moved past the version we froze
  | 'already-settled' // PROVABLE: settled under a DIFFERENT key; this key was never recorded
  | 'not-open' // PROVABLE: cancelled / closed unpaid (terminal)
  | 'session-closed' // PROVABLE: the register session we named is not open (closing is terminal)
  | 'payment-invalid' // PROVABLE: a function of the frozen items + payments (insufficient, invalid, nothing to bill)
  | 'mismatch' // this key was recorded with different payments (or belongs to another transaction): stop, never resend
  | 'insufficient-stock' // NOT provable: stock can be restored
  | 'held' // NOT provable: any refusal we cannot reason about

const PAYMENT_CODES = new Set(['PAYMENT_INSUFFICIENT', 'INVALID_PAYMENT', 'RESTO_NO_BILLABLE_ITEMS', 'RESTO_DRAFT_ROUNDS_PENDING'])
const SESSION_CODES = new Set(['RESTO_SESSION_REQUIRED', 'REGISTER_SESSION_NOT_OPEN', 'REGISTER_SESSION_NOT_FOUND'])

export function classifySettleError(error: unknown): SettleOutcome {
  if (isOutcomeUnknown(error)) return 'unknown'
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'RESTO_ORDER_CONCURRENCY_CONFLICT':
        return 'version-conflict'
      case 'RESTO_ORDER_ALREADY_SETTLED':
        return 'already-settled'
      case 'RESTO_SETTLEMENT_PAYLOAD_MISMATCH':
        return 'mismatch'
      case 'RESTO_ORDER_NOT_OPEN':
        return 'not-open'
      case 'INSUFFICIENT_INVENTORY':
        return 'insufficient-stock'
    }
    if (PAYMENT_CODES.has(error.code) || error.isValidation) return 'payment-invalid'
    if (SESSION_CODES.has(error.code)) return 'session-closed'
  }
  return 'held'
}

/** True only for answers that prove an earlier identical request can never commit. */
export function provesRequestDead(outcome: SettleOutcome): boolean {
  return (
    outcome === 'version-conflict' ||
    outcome === 'already-settled' ||
    outcome === 'not-open' ||
    outcome === 'session-closed' ||
    outcome === 'payment-invalid'
  )
}

/**
 * The server's answer is the proof; this checks it against a fresh read of the order so an inconsistent picture can never
 * clear a saved attempt. `fresh` is null when the order could not be re-read: then nothing is cleared.
 */
export function proofHolds(
  outcome: SettleOutcome,
  frozenVersion: string,
  fresh: { status: string; rowVersion: string } | null,
): boolean {
  if (!provesRequestDead(outcome)) return false
  if (fresh === null) return false
  switch (outcome) {
    case 'version-conflict':
      return fresh.status === 'Settled' || fresh.rowVersion !== frozenVersion
    case 'not-open':
      return fresh.status === 'Cancelled' || fresh.status === 'UnpaidClosed' || fresh.status === 'Settled'
    case 'already-settled':
      return fresh.status === 'Settled'
    default:
      // payment-invalid and session-closed are decided by the answer itself; the re-read only has to have worked.
      return true
  }
}

/** An order that is Open at a newer version than the one a saved request carries can never accept that request. */
export function requestIsSuperseded(frozenVersion: string, order: { status: string; rowVersion: string }): boolean {
  return order.status === 'Open' && order.rowVersion !== frozenVersion
}

/** What happens to the saved record for each answer. */
export function recordAfter(outcome: SettleOutcome): 'keep-unresolved' | 'keep-mismatch' | 'keep-held' | 'discard-if-proven' {
  switch (outcome) {
    case 'unknown':
      return 'keep-unresolved'
    case 'mismatch':
      return 'keep-mismatch'
    case 'insufficient-stock':
    case 'held':
      return 'keep-held'
    default:
      return 'discard-if-proven'
  }
}

/** A saved attempt found at page load: a request that was mid-flight is, by definition, no longer known. */
export function onLoad(record: AttemptRecord): AttemptRecord {
  return record.state === 'submitting' ? { ...record, state: 'unresolved' } : record
}

// ---- Copy (states only what is known) ----

export const COPY = {
  unresolved:
    'Payment status unknown. No response was received, so it is not known whether this payment was recorded. Do not take payment again.',
  unresolvedHelp:
    'Check status looks the order up. Retry the same payment sends the identical request again; it cannot charge twice.',
  mismatch:
    'This order was already recorded with different payments than the ones on this screen. Nothing was changed. Check status to see what is recorded.',
  stillOpen: 'The order is still open. The payment may not have been recorded, or it may still be processing. Retry the same payment, or check again shortly.',
  replay: 'This payment had already been recorded. Nothing was charged twice.',
  alreadyPaid: (sale: string) => `This order is already paid (Sale ${sale}). Do not collect payment again. If money was taken twice, reconcile it with your manager.`,
  alreadyPaidNoNumber: 'This order is already paid. Do not collect payment again. If money was taken twice, reconcile it with your manager.',
  notTaken: 'Payment not taken.',
  versionConflict: 'The order changed on another screen after this payment was started, so that payment request can no longer be processed. Payment not taken. Review the order and its new total, then pay again.',
  superseded: 'The server confirmed a change to the order after this payment was started, so that payment request can no longer be processed. Payment not taken. Review the order and its total, then pay again.',
  notOpen: 'This order is no longer open, so no payment was taken.',
  sessionClosed: 'Your register session is not open, so no payment was taken. Open a register session before taking payment.',
  stockShort: 'Payment not taken yet — there is not enough stock to sell this order.',
  stockCashier: 'Ask a manager to adjust stock, or remove the item.',
  heldTail: 'This payment request is kept and could still be processed once the problem is fixed, so do not take payment again. Retry the same payment after it is fixed. If you change the order and the server confirms the change, this payment request can no longer be processed.',
  heldHelp: 'Retry the same payment sends the identical request again. This request ends only when the server confirms a change to the order (or the payment is recorded); until then it can still be processed.',
  noStorage: 'Payments need browser storage on this device so a lost connection can be recovered safely. Allow site storage for this page and try again.',
  corrupt: 'A saved payment attempt for this order could not be read, so it is not known whether a payment was taken. Check status before doing anything else.',
} as const
