import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type { RestoOrderDto, SettleRestoOrderRequest } from '../api/restoTypes'
import { releaseState } from './restoRelease'
import {
  COPY,
  type TenderRow,
  buildPayments,
  classifySettleError,
  freeze,
  newAttempt,
  onLoad,
  parseAmount,
  previewTender,
  proofHolds,
  provesRequestDead,
  recordAfter,
  requestIsSuperseded,
  sameRequest,
} from './restoSettlement'
import { clearAttempt, loadAttempt, ordersWithAttempts, saveAttemptVerified, updateAttemptState } from './restoSettlementStorage'

const err = (status: number, code: string) => new ApiError(status, { code, message: 'server said so' })
const row = (over: Partial<TenderRow> = {}): TenderRow => ({ id: 'r', method: 'Cash', amount: '', reference: '', ...over })

const KEY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const request = (over: Partial<SettleRestoOrderRequest> = {}): SettleRestoOrderRequest => ({
  expectedRowVersion: 'V1', settlementRequestId: KEY, registerSessionId: 's1',
  payments: [{ method: 'Cash', receivedAmount: 500 }], ...over,
})

describe('tender', () => {
  it('parses only positive amounts with up to two decimals', () => {
    expect(parseAmount('370')).toBe(370)
    expect(parseAmount(' 12.5 ')).toBe(12.5)
    for (const bad of ['', '0', '-5', '1.234', 'abc', '1e3']) expect(parseAmount(bad)).toBeNull()
  })

  it('builds the payments the API takes: cash sends what was received, others send an amount and an optional reference', () => {
    expect(buildPayments([row({ amount: '500' })])).toEqual([{ method: 'Cash', receivedAmount: 500 }])
    expect(buildPayments([row({ method: 'Card', amount: '100', reference: ' A1 ' }), row({ method: 'GCash', amount: '70' })])).toEqual([
      { method: 'Card', amount: 100, referenceNumber: 'A1' },
      { method: 'GCash', amount: 70 },
    ])
  })

  it('previews like the server: cash over the total gives change, a short tender is not payable', () => {
    expect(previewTender([row({ amount: '500' })], 370)).toEqual({ canPay: true, outstanding: 0, change: 130, problem: null })
    expect(previewTender([row({ amount: '300' })], 370)).toMatchObject({ canPay: false, outstanding: 70 })
    expect(previewTender([], 370).canPay).toBe(false)
    expect(previewTender([row({ amount: 'x' })], 370).canPay).toBe(false)
  })

  it('split tender: non-cash is clamped to what is outstanding and only cash makes change', () => {
    const split = previewTender([row({ method: 'Card', amount: '200' }), row({ amount: '200' })], 370)
    expect(split).toMatchObject({ canPay: true, outstanding: 0, change: 30 })
    const overCard = previewTender([row({ method: 'Card', amount: '500' })], 370)
    expect(overCard).toMatchObject({ canPay: true, change: 0 })
  })
})

describe('the frozen request', () => {
  it('cannot be changed by later edits to the tender form', () => {
    const rows = [row({ amount: '500' })]
    const rec = newAttempt('o-1', request({ payments: buildPayments(rows) }), 370, 1)
    rows[0].amount = '999'
    rows.push(row({ amount: '1' }))
    expect(rec.request.payments).toEqual([{ method: 'Cash', receivedAmount: 500 }])
  })

  it('freeze() copies deeply and sameRequest() is byte equality', () => {
    const a = request()
    const b = freeze(a)
    expect(b).not.toBe(a)
    expect(sameRequest(a, b)).toBe(true)
    expect(sameRequest(a, { ...b, settlementRequestId: '0f2504e0-4f89-41d3-9a0c-0305e82c3301' })).toBe(false)
    expect(sameRequest(a, { ...b, payments: [{ method: 'Cash', receivedAmount: 501 }] })).toBe(false)
    expect(sameRequest(a, { ...b, expectedRowVersion: 'V2' })).toBe(false)
  })

  it('a record found "submitting" at page load becomes unresolved; other states are kept', () => {
    const rec = newAttempt('o-1', request(), 370, 1)
    expect(rec.state).toBe('submitting')
    expect(onLoad(rec).state).toBe('unresolved')
    expect(onLoad({ ...rec, state: 'mismatch' }).state).toBe('mismatch')
    expect(onLoad({ ...rec, state: 'unresolved' }).request).toEqual(rec.request)
  })
})

describe('answers', () => {
  it('no usable answer is unknown', () => {
    expect(classifySettleError(err(0, 'NETWORK_ERROR'))).toBe('unknown')
    expect(classifySettleError(err(504, 'GATEWAY_TIMEOUT'))).toBe('unknown')
    expect(classifySettleError(err(500, 'INTERNAL_ERROR'))).toBe('unknown')
  })

  it('classifies by error code, because the HTTP status does not separate the cases', () => {
    // 409s that differ completely in meaning
    expect(classifySettleError(err(409, 'RESTO_ORDER_CONCURRENCY_CONFLICT'))).toBe('version-conflict')
    expect(classifySettleError(err(409, 'RESTO_ORDER_ALREADY_SETTLED'))).toBe('already-settled')
    expect(classifySettleError(err(409, 'RESTO_SETTLEMENT_PAYLOAD_MISMATCH'))).toBe('mismatch')
    expect(classifySettleError(err(409, 'INSUFFICIENT_INVENTORY'))).toBe('insufficient-stock')
    // 400s that differ completely in meaning
    expect(classifySettleError(err(400, 'RESTO_ORDER_NOT_OPEN'))).toBe('not-open')
    expect(classifySettleError(err(400, 'PAYMENT_INSUFFICIENT'))).toBe('payment-invalid')
    expect(classifySettleError(err(400, 'INVALID_PAYMENT'))).toBe('payment-invalid')
    expect(classifySettleError(err(400, 'RESTO_NO_BILLABLE_ITEMS'))).toBe('payment-invalid')
    expect(classifySettleError(err(400, 'RESTO_SESSION_REQUIRED'))).toBe('session-closed')
    expect(classifySettleError(err(400, 'REGISTER_SESSION_NOT_OPEN'))).toBe('session-closed')
  })

  it('anything the client cannot reason about is held, never treated as dead', () => {
    expect(classifySettleError(err(403, 'FORBIDDEN'))).toBe('held')
    expect(classifySettleError(err(404, 'SOMETHING_NEW'))).toBe('held')
    expect(classifySettleError(err(409, 'A_FUTURE_CONFLICT'))).toBe('held')
    expect(classifySettleError(new Error('boom'))).toBe('held')
  })

  it('only the provable group can ever clear a saved attempt; stock and the unfamiliar cannot', () => {
    for (const o of ['version-conflict', 'already-settled', 'not-open', 'session-closed', 'payment-invalid'] as const) {
      expect(provesRequestDead(o)).toBe(true)
      expect(recordAfter(o)).toBe('discard-if-proven')
    }
    for (const o of ['unknown', 'mismatch', 'insufficient-stock', 'held'] as const) expect(provesRequestDead(o)).toBe(false)
    expect(recordAfter('unknown')).toBe('keep-unresolved')
    expect(recordAfter('mismatch')).toBe('keep-mismatch')
    expect(recordAfter('insufficient-stock')).toBe('keep-held')
    expect(recordAfter('held')).toBe('keep-held')
  })

  it('a proof is cross-checked against a fresh read of the order; no read, no clearing', () => {
    const open = (rowVersion: string) => ({ status: 'Open', rowVersion })
    expect(proofHolds('version-conflict', 'V1', open('V2'))).toBe(true)
    expect(proofHolds('version-conflict', 'V1', open('V1'))).toBe(false) // inconsistent picture: keep it
    expect(proofHolds('version-conflict', 'V1', { status: 'Settled', rowVersion: 'V9' })).toBe(true)
    expect(proofHolds('version-conflict', 'V1', null)).toBe(false)
    expect(proofHolds('not-open', 'V1', { status: 'Cancelled', rowVersion: 'V2' })).toBe(true)
    expect(proofHolds('not-open', 'V1', { status: 'UnpaidClosed', rowVersion: 'V2' })).toBe(true)
    expect(proofHolds('not-open', 'V1', open('V1'))).toBe(false)
    expect(proofHolds('already-settled', 'V1', { status: 'Settled', rowVersion: 'V2' })).toBe(true)
    expect(proofHolds('already-settled', 'V1', open('V1'))).toBe(false)
    expect(proofHolds('payment-invalid', 'V1', open('V1'))).toBe(true)
    expect(proofHolds('payment-invalid', 'V1', null)).toBe(false)
    expect(proofHolds('insufficient-stock', 'V1', open('V2'))).toBe(false)
    expect(proofHolds('held', 'V1', open('V2'))).toBe(false)
  })

  it('an Open order at a newer version supersedes a saved request; the same version or any other status does not', () => {
    expect(requestIsSuperseded('V1', { status: 'Open', rowVersion: 'V2' })).toBe(true)
    expect(requestIsSuperseded('V1', { status: 'Open', rowVersion: 'V1' })).toBe(false)
    expect(requestIsSuperseded('V1', { status: 'Settled', rowVersion: 'V2' })).toBe(false)
  })

  it('wording for an unknown outcome never claims failure or success', () => {
    expect(COPY.unresolved).toContain('Do not take payment again')
    expect(COPY.unresolved).toContain('not known whether this payment was recorded')
    expect(COPY.unresolved).not.toMatch(/\bfailed\b|has been (taken|recorded)|was successful|not taken/i)
    expect(COPY.stillOpen).not.toMatch(/\bfailed\b/i)
    expect(COPY.alreadyPaid('MAIN-000101')).toContain('Do not collect payment again')
    expect(COPY.alreadyPaid('MAIN-000101')).toContain('reconcile')
  })

  it('a held request says it is not taken YET, that it could still be processed, and not to take payment again', () => {
    expect(COPY.stockShort).toContain('Payment not taken yet')
    expect(COPY.heldTail).toContain('could still be processed')
    expect(COPY.heldTail).toContain('do not take payment again')
    expect(COPY.heldTail).toContain('If you change the order and the server confirms the change')
    expect(COPY.heldTail).not.toMatch(/cancels? this payment request/i)
    expect(COPY.heldHelp).toContain('ends only when the server confirms a change')
    expect(COPY.superseded).toContain('The server confirmed a change')
    expect(COPY.superseded).toContain('can no longer be processed')
  })
})

describe('the saved attempt', () => {
  const scope = { tenantId: 't1', branchId: 'b1' }
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size },
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is written and read back before it counts, and round-trips exactly', () => {
    const rec = newAttempt('o-1', request(), 370, 5)
    expect(saveAttemptVerified(scope, rec)).toBe(true)
    const loaded = loadAttempt(scope, 'o-1')
    expect(loaded.kind).toBe('record')
    if (loaded.kind === 'record') expect(sameRequest(loaded.record.request, rec.request)).toBe(true)
  })

  it('refuses to count a write that did not stick, or storage that throws (so payment cannot start)', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
    expect(saveAttemptVerified(scope, newAttempt('o-1', request(), 370, 5))).toBe(false)
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => undefined })
    expect(saveAttemptVerified(scope, newAttempt('o-1', request(), 370, 5))).toBe(false)
  })

  it('is scoped by tenant, branch and order - not by user', () => {
    saveAttemptVerified(scope, newAttempt('o-1', request(), 370, 5))
    expect(loadAttempt({ tenantId: 't2', branchId: 'b1' }, 'o-1').kind).toBe('none')
    expect(loadAttempt({ tenantId: 't1', branchId: 'b2' }, 'o-1').kind).toBe('none')
    expect(loadAttempt(scope, 'o-2').kind).toBe('none')
    expect(ordersWithAttempts(scope)).toEqual(['o-1'])
    expect(ordersWithAttempts({ tenantId: 't1', branchId: 'b2' })).toEqual([])
  })

  it('an unreadable or tampered record is reported as corrupt, never as "no attempt"', () => {
    store.set('negosio.resto.settle.v1.t1/b1/o-1', '{broken')
    expect(loadAttempt(scope, 'o-1').kind).toBe('corrupt')
    store.set('negosio.resto.settle.v1.t1/b1/o-1', JSON.stringify({ v: 1, orderId: 'someone-else', state: 'unresolved' }))
    expect(loadAttempt(scope, 'o-1').kind).toBe('corrupt')
    const bad = newAttempt('o-1', request({ settlementRequestId: 'not-a-uuid' }), 370, 5)
    store.set('negosio.resto.settle.v1.t1/b1/o-1', JSON.stringify(bad))
    expect(loadAttempt(scope, 'o-1').kind).toBe('corrupt')
  })

  it('keeps the frozen request when the state changes, and holds only methods, amounts and references', () => {
    const rec = newAttempt('o-1', request({ payments: [{ method: 'Card', amount: 370, referenceNumber: 'A1' }] }), 370, 5)
    saveAttemptVerified(scope, rec)
    updateAttemptState(scope, { ...rec, state: 'unresolved' })
    const loaded = loadAttempt(scope, 'o-1')
    expect(loaded.kind === 'record' && loaded.record.state).toBe('unresolved')
    expect(loaded.kind === 'record' && sameRequest(loaded.record.request, rec.request)).toBe(true)
    const raw = store.get('negosio.resto.settle.v1.t1/b1/o-1') ?? ''
    expect(raw).not.toMatch(/password|cvv|cardNumber|approver/i)
    clearAttempt(scope, 'o-1')
    expect(loadAttempt(scope, 'o-1').kind).toBe('none')
  })
})

describe('kitchen release state', () => {
  const base = { id: 'o', status: 'Settled', rounds: [] } as unknown as RestoOrderDto
  const round = (status: string) => ({ id: 'r', roundNumber: 1, status, releasedAtUtc: null, items: [] })

  it('is derived from the order: Draft round = pending, Released = released, not paid = none', () => {
    expect(releaseState({ ...base, rounds: [round('Draft')] } as RestoOrderDto)).toBe('pending')
    expect(releaseState({ ...base, rounds: [round('Released')] } as RestoOrderDto)).toBe('released')
    expect(releaseState({ ...base, status: 'Open', rounds: [round('Draft')] } as RestoOrderDto)).toBe('none')
    expect(releaseState({ ...base, rounds: [] } as RestoOrderDto)).toBe('unknown')
  })
})
