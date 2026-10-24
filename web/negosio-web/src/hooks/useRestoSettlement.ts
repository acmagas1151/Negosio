import { useCallback, useEffect, useRef, useState } from 'react'
import { restoOrdersApi } from '../api/restoOrders'
import { salesApi } from '../api/pos'
import type { RestoOrderDto, RestoSettlementResultDto, RestoStockCheckDto } from '../api/restoTypes'
import { newKey } from '../lib/restoKey'
import { orderErrorMessage } from '../lib/restoOrderCopy'
import {
  type AttemptRecord,
  COPY,
  type TenderRow,
  buildPayments,
  classifySettleError,
  newAttempt,
  onLoad,
  previewTender,
  proofHolds,
  provesRequestDead,
  requestIsSuperseded,
} from '../lib/restoSettlement'
import {
  type AttemptScope,
  clearAttempt,
  loadAttempt,
  saveAttemptVerified,
  updateAttemptState,
} from '../lib/restoSettlementStorage'

export type SettlePhase = 'idle' | 'submitting' | 'unresolved' | 'held' | 'mismatch' | 'corrupt' | 'settled'

export interface SettleMessage {
  tone: 'error' | 'info' | 'success'
  text: string
}

export interface SettlementContext {
  scope: AttemptScope
  order: RestoOrderDto | null
  registerSessionId: string | null
  /** Put a fresher server copy of the order on screen / re-read it. */
  adoptOrder: (order: RestoOrderDto) => void
  fetchOrder: (id: string) => Promise<RestoOrderDto | null>
  /** The cashier cannot adjust stock (no inventory:write): only changes the hint, never behaviour. */
  canFixStock: boolean
  onSettled: () => void
  /** Tell the cashier something outside the payment dialog (e.g. a saved request became impossible). */
  notify: (text: string) => void
  /** The order is gone for good (cancelled / closed): leave it. */
  leaveOrder: () => void
}

/**
 * One payment attempt at a time per order. The request is frozen (key, payments, order version, session) and saved - and
 * read back - BEFORE it is sent. While it is unresolved the only way forward is sending that identical request again, or
 * looking the order up. A new key exists only after a definitive answer.
 */
export function useRestoSettlement(ctx: SettlementContext) {
  const { scope, order, registerSessionId, adoptOrder, fetchOrder, canFixStock, onSettled, notify, leaveOrder } = ctx
  const orderId = order?.id ?? null
  const [phase, setPhase] = useState<SettlePhase>('idle')
  const [record, setRecord] = useState<AttemptRecord | null>(null)
  const [result, setResult] = useState<RestoSettlementResultDto | null>(null)
  const [paidSale, setPaidSale] = useState<{ number: string | null } | null>(null)
  const [message, setMessage] = useState<SettleMessage | null>(null)
  const [busy, setBusy] = useState(false)
  const [stock, setStock] = useState<RestoStockCheckDto | 'failed' | null>(null)
  const busyRef = useRef(false)
  const recordRef = useRef<AttemptRecord | null>(null)
  const scopeRef = useRef(scope)
  useEffect(() => {
    scopeRef.current = scope
  }, [scope])

  const setRec = useCallback((next: AttemptRecord | null) => {
    recordRef.current = next
    setRecord(next)
  }, [])

  // Pick up a saved attempt for whichever order is on screen (also after a refresh).
  const loadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!orderId || loadedFor.current === orderId) return
    loadedFor.current = orderId
    const loaded = loadAttempt(scopeRef.current, orderId)
    if (loaded.kind === 'none') {
      setPhase('idle')
      setRec(null)
    } else if (loaded.kind === 'corrupt') {
      setRec(null)
      setPhase('corrupt')
      setMessage({ tone: 'error', text: COPY.corrupt })
    } else {
      const restored = onLoad(loaded.record)
      if (restored !== loaded.record) updateAttemptState(scopeRef.current, restored)
      setRec(restored)
      setPhase(restored.state === 'mismatch' ? 'mismatch' : restored.state === 'held' ? 'held' : 'unresolved')
      setMessage({
        tone: 'error',
        text: restored.state === 'mismatch' ? COPY.mismatch : restored.state === 'held' ? `A payment request for this order is on hold. ${COPY.heldTail}` : COPY.unresolved,
      })
    }
  }, [orderId, setRec])

  // PROOF BY VERSION: an order that is Open at a newer version than the saved request carries can never accept that request
  // (versions only increase, and a request that commits makes the order Settled). So the saved key and payload can go.
  const orderStatus = order?.status
  const orderVersion = order?.rowVersion
  useEffect(() => {
    const rec = recordRef.current
    if (!rec || !orderId || !orderStatus || !orderVersion || rec.orderId !== orderId || phase === 'submitting') return
    if (!requestIsSuperseded(rec.request.expectedRowVersion, { status: orderStatus, rowVersion: orderVersion })) return
    clearAttempt(scopeRef.current, orderId)
    setRec(null)
    setPhase('idle')
    setMessage(null)
    notify(COPY.superseded)
  }, [orderId, orderStatus, orderVersion, phase, notify, setRec])

  const exclusive = useCallback(async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    if (busyRef.current) return fallback
    busyRef.current = true
    setBusy(true)
    try {
      return await fn()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])

  const finishSettled = useCallback(
    async (id: string, res: RestoSettlementResultDto | null, text: SettleMessage | null) => {
      clearAttempt(scopeRef.current, id)
      setRec(null)
      setResult(res)
      setPhase('settled')
      setMessage(text)
      const fresh = await fetchOrder(id)
      if (fresh) adoptOrder(fresh)
      if (res) setPaidSale({ number: res.saleNumber })
      else if (fresh?.saleId) {
        try {
          setPaidSale({ number: (await salesApi.get(fresh.saleId)).sale.saleNumber })
        } catch {
          setPaidSale({ number: null })
        }
      }
      onSettled()
    },
    [adoptOrder, fetchOrder, onSettled, setRec],
  )

  /** Looks the order up. Never sends a payment. */
  const checkStatus = useCallback(
    () =>
      exclusive(async () => {
        const id = orderId
        if (!id) return
        const fresh = await fetchOrder(id)
        if (!fresh) {
          setMessage({ tone: 'error', text: 'The order could not be looked up right now. Try again.' })
          return
        }
        adoptOrder(fresh)
        if (fresh.status === 'Settled' && fresh.saleId) {
          let number: string | null = null
          try {
            number = (await salesApi.get(fresh.saleId)).sale.saleNumber
          } catch {
            /* the number is a convenience */
          }
          clearAttempt(scopeRef.current, id)
          setRec(null)
          setPhase('settled')
          setPaidSale({ number })
          setMessage({ tone: 'info', text: `The order is paid${number ? ` (Sale ${number})` : ''}. It was found by looking the order up. Do not take payment again.` })
          onSettled()
        } else if (fresh.status === 'Cancelled' || fresh.status === 'UnpaidClosed') {
          // Terminal: this request can never commit.
          clearAttempt(scopeRef.current, id)
          setRec(null)
          setPhase('idle')
          setMessage(null)
          notify(COPY.notOpen)
          leaveOrder()
        } else if (recordRef.current && requestIsSuperseded(recordRef.current.request.expectedRowVersion, fresh)) {
          // The version effect clears the saved request now that the fresh order is on screen.
        } else {
          setMessage({ tone: 'info', text: recordRef.current?.state === 'held' ? `The order is still open and the payment request is still on hold. ${COPY.heldTail}` : COPY.stillOpen })
        }
      }, undefined),
    [adoptOrder, exclusive, fetchOrder, leaveOrder, notify, onSettled, orderId, setRec],
  )

  /** Sends the (frozen) request and files the answer. */
  const send = useCallback(
    async (rec: AttemptRecord) => {
      setPhase('submitting')
      setMessage(null)
      try {
        const res = await restoOrdersApi.settle(rec.orderId, rec.request)
        await finishSettled(rec.orderId, res, res.wasExisting ? { tone: 'info', text: COPY.replay } : null)
        return
      } catch (error) {
        const outcome = classifySettleError(error)
        if (outcome === 'unknown') {
          const next: AttemptRecord = { ...rec, state: 'unresolved' }
          updateAttemptState(scopeRef.current, next)
          setRec(next)
          setPhase('unresolved')
          setMessage({ tone: 'error', text: COPY.unresolved })
          return
        }
        if (outcome === 'mismatch') {
          const next: AttemptRecord = { ...rec, state: 'mismatch' }
          updateAttemptState(scopeRef.current, next)
          setRec(next)
          setPhase('mismatch')
          setMessage({ tone: 'error', text: COPY.mismatch })
          return
        }
        // Not "no answer": look at the order, then decide what the answer proves.
        const fresh = await fetchOrder(rec.orderId)
        if (fresh) adoptOrder(fresh)
        if (fresh?.status === 'Settled' && fresh.saleId) {
          let number: string | null = null
          try {
            number = (await salesApi.get(fresh.saleId)).sale.saleNumber
          } catch {
            /* optional */
          }
          clearAttempt(scopeRef.current, rec.orderId)
          setRec(null)
          setPhase('settled')
          setPaidSale({ number })
          setMessage({ tone: 'info', text: number ? COPY.alreadyPaid(number) : COPY.alreadyPaidNoNumber })
          onSettled()
          return
        }
        if (provesRequestDead(outcome) && proofHolds(outcome, rec.request.expectedRowVersion, fresh)) {
          // The answer PROVES an earlier identical request can never commit: the key and payload can go.
          clearAttempt(scopeRef.current, rec.orderId)
          setRec(null)
          setPhase('idle')
          if (outcome === 'version-conflict') setMessage({ tone: 'error', text: COPY.versionConflict })
          else if (outcome === 'not-open') {
            setMessage(null)
            notify(COPY.notOpen)
            leaveOrder()
          } else if (outcome === 'session-closed') setMessage({ tone: 'error', text: COPY.sessionClosed })
          else setMessage({ tone: 'error', text: `${COPY.notTaken} ${orderErrorMessage(error)}` })
          return
        }
        // Not provable (stock can come back, an unfamiliar refusal, or the order could not be re-read): keep the SAME key and
        // payload and reconcile - a delayed copy of this request could still commit.
        const held: AttemptRecord = { ...rec, state: 'held' }
        updateAttemptState(scopeRef.current, held)
        setRec(held)
        setPhase('held')
        const reason =
          outcome === 'insufficient-stock'
            ? `${COPY.stockShort} ${canFixStock ? 'Adjust stock in Inventory.' : COPY.stockCashier}`
            : provesRequestDead(outcome)
              ? 'The order could not be looked up to confirm what happened.'
              : orderErrorMessage(error)
        setMessage({ tone: 'error', text: `${reason} ${COPY.heldTail}` })
      }
    },
    [adoptOrder, canFixStock, fetchOrder, finishSettled, leaveOrder, notify, onSettled, setRec],
  )

  /** The cashier confirmed the tender. Freezes, saves (verified), then sends. */
  const pay = useCallback(
    (rows: readonly TenderRow[]) =>
      exclusive(async () => {
        const current = order
        if (!current || phase !== 'idle') return
        if (!registerSessionId) {
          setMessage({ tone: 'error', text: 'Open a register session before taking payment.' })
          return
        }
        const preview = previewTender(rows, current.summary.grandTotal)
        if (!preview.canPay) return
        const rec = newAttempt(
          current.id,
          { expectedRowVersion: current.rowVersion, settlementRequestId: newKey(), registerSessionId, payments: buildPayments(rows) },
          current.summary.grandTotal,
          Date.now(),
        )
        if (!saveAttemptVerified(scopeRef.current, rec)) {
          setMessage({ tone: 'error', text: COPY.noStorage })
          return
        }
        setRec(rec)
        await send(rec)
      }, undefined),
    [exclusive, order, phase, registerSessionId, send, setRec],
  )

  /** Re-sends the saved request exactly as it was. */
  const retrySame = useCallback(
    () =>
      exclusive(async () => {
        const rec = recordRef.current
        if (!rec || (rec.state !== 'unresolved' && rec.state !== 'held')) return
        await send(rec)
      }, undefined),
    [exclusive, send],
  )

  const clearCorrupt = useCallback(() => {
    if (orderId) clearAttempt(scopeRef.current, orderId)
    setPhase('idle')
    setMessage(null)
  }, [orderId])

  const checkStock = useCallback(async () => {
    if (!orderId) return null
    try {
      const res = await restoOrdersApi.stockCheck(orderId)
      setStock(res)
      return res
    } catch {
      setStock('failed')
      return 'failed' as const
    }
  }, [orderId])

  const reset = useCallback(() => {
    if (phase === 'idle' || phase === 'settled') {
      setMessage(null)
      setStock(null)
    }
  }, [phase])

  const startNewOrder = useCallback(() => {
    setPhase('idle')
    setResult(null)
    setPaidSale(null)
    setMessage(null)
    setStock(null)
    loadedFor.current = null
  }, [])

  return {
    phase,
    record,
    result,
    paidSale,
    message,
    busy,
    stock,
    /** True whenever the order and the counter must not be changed. */
    blocking: phase === 'submitting' || phase === 'unresolved' || phase === 'mismatch' || phase === 'corrupt',
    /** A refusal that does not prove the request is dead: the saved request stays, but the order may be edited (which ends it). */
    holding: phase === 'held',
    pay,
    retrySame,
    checkStatus,
    clearCorrupt,
    checkStock,
    reset,
    startNewOrder,
    dismissMessage: () => setMessage(null),
  }
}
