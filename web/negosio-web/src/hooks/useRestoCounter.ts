import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/client'
import { restoOrdersApi } from '../api/restoOrders'
import type { RestoApprovalInput, RestoItemDto, RestoOrderDto, RestoOrderListRowDto } from '../api/restoTypes'
import { orderErrorMessage } from '../lib/restoOrderCopy'
import {
  type AddItemInput,
  type PendingWrite,
  buildAddItemRequest,
  classifyWriteError,
  createCandidates,
  draftRound,
  isEditable,
  itemLabel,
  uncertainCopy,
  versionConflictCopy,
} from '../lib/restoOrderFlow'
import {
  type CounterScope,
  clearCurrentOrderId,
  clearPendingWrite,
  loadCurrentOrderId,
  loadPendingWrite,
  saveCurrentOrderId,
  savePendingWrite,
} from '../lib/restoOrderStorage'

export interface Notice {
  tone: 'error' | 'info' | 'success'
  text: string
}

export type CreateCheck =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'none' }
  | { status: 'found'; candidates: RestoOrderListRowDto[] }
  | { status: 'failed' }

export interface CounterContext {
  scope: CounterScope
  /** True when a saved payment attempt exists for this order: such an order must stay on screen even if the server shows it Settled. */
  hasPaymentAttempt: (orderId: string) => boolean
  registerSessionId: string | null
  /** Called when the server said the menu no longer matches setup (stations changed). */
  onMenuStale: () => void
  /** Called after anything that changes which orders are open. */
  onOrdersChanged: () => void
}

const NO_CHECK: CreateCheck = { status: 'idle' }

/**
 * Drives one cashier's counter order. The rules that matter:
 *  - one structural write in flight at a time (a ref, not just state, so a double click cannot slip through);
 *  - every write carries the rowVersion of the LAST order the server returned;
 *  - when a write gets no usable answer the cart locks and the unchanged request is kept, in memory and in storage
 *    without credentials. For add/round/void the only way forward is to re-send that request unchanged: the server's
 *    post-lock version check makes that duplicate-proof. A create has no version to check, so it is never re-sent
 *    automatically: the open-order list is read and the cashier decides.
 */
export function useRestoCounter(ctx: CounterContext) {
  const { scope, registerSessionId, onMenuStale, onOrdersChanged, hasPaymentAttempt } = ctx
  const hasAttemptRef = useRef(hasPaymentAttempt)
  useEffect(() => {
    hasAttemptRef.current = hasPaymentAttempt
  })
  const [order, setOrderState] = useState<RestoOrderDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [pending, setPendingState] = useState<PendingWrite | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [approval, setApproval] = useState<{ write: PendingWrite; error: string | null } | null>(null)
  const [createCheck, setCreateCheck] = useState<CreateCheck>(NO_CHECK)

  const orderRef = useRef<RestoOrderDto | null>(null)
  const pendingRef = useRef<PendingWrite | null>(null)
  const busyRef = useRef(false)
  const scopeRef = useRef(scope)
  useEffect(() => {
    scopeRef.current = scope
  }, [scope])

  const setOrder = useCallback((next: RestoOrderDto | null) => {
    orderRef.current = next
    setOrderState(next)
    if (next && next.status === 'Open') saveCurrentOrderId(scopeRef.current, next.id)
    else clearCurrentOrderId(scopeRef.current)
  }, [])

  const setPending = useCallback((write: PendingWrite | null) => {
    pendingRef.current = write
    setPendingState(write)
    if (write) savePendingWrite(scopeRef.current, write)
    else clearPendingWrite(scopeRef.current)
  }, [])

  const fetchOrder = useCallback(async (id: string): Promise<RestoOrderDto | null> => {
    try {
      const next = await restoOrdersApi.get(id)
      setOrder(next)
      return next
    } catch {
      return null
    }
  }, [setOrder])

  // ---- one write against the server ----
  const execute = useCallback((write: PendingWrite, approvalInput?: RestoApprovalInput): Promise<RestoOrderDto> => {
    switch (write.kind) {
      case 'create':
        return restoOrdersApi.open(write.request)
      case 'round':
        return restoOrdersApi.addRound(write.orderId, write.request)
      case 'add':
        return restoOrdersApi.addItem(write.orderId, approvalInput ? { ...write.request, approval: approvalInput } : write.request)
      case 'void':
        return restoOrdersApi.voidItem(write.orderId, write.itemId, write.request)
    }
  }, [])

  type Result = 'ok' | 'unknown' | 'stopped'

  /** Runs one write and files the outcome. Returns 'ok' only when the server confirmed it. */
  const attempt = useCallback(async (write: PendingWrite, approvalInput?: RestoApprovalInput): Promise<Result> => {
    try {
      const next = await execute(write, approvalInput)
      setOrder(next)
      setApproval(null)
      if (pendingRef.current) setPending(null)
      onOrdersChanged()
      return 'ok'
    } catch (error) {
      const outcome = classifyWriteError(error)
      if (outcome === 'unknown') {
        setPending(write)
        return 'unknown'
      }
      if (pendingRef.current) setPending(null)
      if (outcome === 'version-conflict') {
        if (write.kind !== 'create') await fetchOrder(write.orderId)
        setNotice({ tone: 'info', text: versionConflictCopy(write) })
        setApproval(null)
        return 'stopped'
      }
      if (outcome === 'approval-required' && write.kind === 'add') {
        setApproval({ write, error: null })
        return 'stopped'
      }
      if (outcome === 'invalid-approver' && write.kind === 'add') {
        setApproval({ write, error: 'That approver email or password was not accepted.' })
        return 'stopped'
      }
      setApproval(null)
      if (outcome === 'station-changed') {
        onMenuStale()
        setNotice({ tone: 'error', text: 'Kitchen stations changed. The menu was refreshed — add the item again.' })
        return 'stopped'
      }
      if (write.kind === 'void' && error instanceof ApiError && error.code === 'RESTO_ITEM_ALREADY_VOIDED') {
        // Success only for the very item that was asked to be removed.
        await fetchOrder(write.orderId)
        setNotice({ tone: 'info', text: `${write.label} was already removed.` })
        return 'ok'
      }
      setNotice({ tone: 'error', text: orderErrorMessage(error) })
      return 'stopped'
    }
  }, [execute, fetchOrder, onMenuStale, onOrdersChanged, setOrder, setPending])

  /** Serialises writes: a second call while one is running is ignored. */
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

  // ---- uncertain-write recovery ----

  /** Re-sends the stored request unchanged (add/round/void). Never builds a new request from current input. */
  const resendPending = useCallback(
    () =>
      exclusive(async () => {
        const write = pendingRef.current
        if (!write || write.kind === 'create') return false
        setNotice(null)
        const result = await attempt(write)
        if (result === 'unknown') setNotice({ tone: 'error', text: `${uncertainCopy(write)} It is still not known; check again.` })
        else if (result === 'ok' && write.kind === 'round') setNotice({ tone: 'info', text: 'The order is ready. Tap the item again to add it.' })
        return result === 'ok'
      }, false),
    [attempt, exclusive],
  )

  const checkCreated = useCallback(
    () =>
      exclusive(async () => {
        const write = pendingRef.current
        if (!write || write.kind !== 'create') return
        setCreateCheck({ status: 'checking' })
        try {
          const page = await restoOrdersApi.list({ branchId: write.request.branchId, status: 'Open', mine: true, limit: 50 })
          const candidates = createCandidates(page.items, write.startedAtMs)
          setCreateCheck(candidates.length > 0 ? { status: 'found', candidates } : { status: 'none' })
        } catch {
          setCreateCheck({ status: 'failed' })
        }
      }, undefined),
    [exclusive],
  )

  const adoptOrder = useCallback(
    (orderId: string) =>
      exclusive(async () => {
        const next = await fetchOrder(orderId)
        if (!next) {
          setNotice({ tone: 'error', text: 'That order could not be loaded. Try again.' })
          return
        }
        setPending(null)
        setCreateCheck(NO_CHECK)
        setNotice(null)
      }, undefined),
    [exclusive, fetchOrder, setPending],
  )

  /** The cashier decided to start a new order after an unanswered create. */
  const abandonCreate = useCallback(() => {
    setPending(null)
    setCreateCheck(NO_CHECK)
    setNotice({
      tone: 'info',
      text: 'You can start the order again. If the earlier attempt did create an empty order, it will appear under open orders and can be cancelled there.',
    })
  }, [setPending])

  // ---- cashier actions ----

  /** Adds an item, opening the order and its round first when the cart is empty. Resolves true once the item is on the order. */
  const addItem = useCallback(
    (input: Omit<AddItemInput, 'rowVersion' | 'roundId'>, approvalInput?: RestoApprovalInput) =>
      exclusive(async () => {
        if (pendingRef.current) return false
        setNotice(null)
        let current = orderRef.current
        if (!current) {
          if (!registerSessionId) {
            setNotice({ tone: 'error', text: 'Open a register session before taking orders.' })
            return false
          }
          const create: PendingWrite = {
            kind: 'create',
            startedAtMs: Date.now(),
            request: {
              serviceType: 'PayAsYouOrder',
              registerSessionId,
              branchId: scopeRef.current.branchId,
              tableId: null,
              displayLabel: null,
            },
          }
          const made = await attempt(create)
          if (made !== 'ok') {
            if (made === 'unknown') {
              setCreateCheck(NO_CHECK)
              setNotice({ tone: 'error', text: uncertainCopy(create) })
            }
            return false
          }
          current = orderRef.current
        }
        if (!current) return false
        if (!draftRound(current)) {
          const round: PendingWrite = { kind: 'round', orderId: current.id, request: { expectedRowVersion: current.rowVersion } }
          let made = await attempt(round)
          // One immediate re-send of the identical request; it cannot duplicate (PAYO allows one round and the version moves).
          if (made === 'unknown') made = await attempt(round)
          if (made === 'unknown') {
            setNotice({ tone: 'error', text: uncertainCopy(round) })
            return false
          }
          current = orderRef.current
          // A version conflict here usually means the first request did land: carry on if the round now exists.
          if (made !== 'ok') {
            if (!current || !draftRound(current)) return false
            setNotice(null)
          }
        }
        const round = current && draftRound(current)
        if (!current || !round) return false
        const request = buildAddItemRequest({ ...input, rowVersion: current.rowVersion, roundId: round.id })
        const write: PendingWrite = { kind: 'add', orderId: current.id, label: itemLabel(input.item), request }
        let result = await attempt(write, approvalInput)
        if (result === 'unknown') {
          result = await attempt(write, approvalInput)
          if (result === 'unknown') setNotice({ tone: 'error', text: uncertainCopy(write) })
        }
        return result === 'ok'
      }, false),
    [attempt, exclusive, registerSessionId],
  )

  /** Retries the add that was waiting for an approver, with credentials held only in this call. */
  const submitApproval = useCallback(
    (credentials: RestoApprovalInput) =>
      exclusive(async () => {
        const waiting = approval
        if (!waiting || waiting.write.kind !== 'add') return false
        const result = await attempt(waiting.write, credentials)
        if (result === 'unknown') setNotice({ tone: 'error', text: uncertainCopy(waiting.write) })
        return result === 'ok'
      }, false),
    [approval, attempt, exclusive],
  )

  const cancelApproval = useCallback(() => {
    setApproval(null)
    setNotice({ tone: 'info', text: 'Nothing was added.' })
  }, [])

  const removeItem = useCallback(
    (item: RestoItemDto) =>
      exclusive(async () => {
        const current = orderRef.current
        if (!current || pendingRef.current) return false
        setNotice(null)
        const write: PendingWrite = {
          kind: 'void',
          orderId: current.id,
          itemId: item.id,
          label: itemLabel(item),
          request: { expectedRowVersion: current.rowVersion, reason: 'Removed before payment', approval: null },
        }
        let result = await attempt(write)
        if (result === 'unknown') {
          result = await attempt(write)
          if (result === 'unknown') setNotice({ tone: 'error', text: uncertainCopy(write) })
        }
        return result === 'ok'
      }, false),
    [attempt, exclusive],
  )

  /** Cancels the unsent order (all items are still drafts). */
  const startOver = useCallback(
    () =>
      exclusive(async () => {
        const current = orderRef.current
        if (!current || pendingRef.current) return false
        setNotice(null)
        try {
          await restoOrdersApi.cancel(current.id, { expectedRowVersion: current.rowVersion, reason: 'Started over at the counter', approval: null })
          setOrder(null)
          onOrdersChanged()
          return true
        } catch (error) {
          const outcome = classifyWriteError(error)
          const fresh = await fetchOrder(current.id)
          if (fresh && fresh.status !== 'Open') {
            setOrder(null)
            onOrdersChanged()
            return true
          }
          setNotice({
            tone: outcome === 'unknown' ? 'error' : 'info',
            text:
              outcome === 'unknown'
                ? 'No response was received for cancelling the order. It was re-read and is still open.'
                : outcome === 'version-conflict'
                  ? 'The order changed, so it was refreshed. Check it and try again.'
                  : orderErrorMessage(error),
          })
          return false
        }
      }, false),
    [exclusive, fetchOrder, onOrdersChanged, setOrder],
  )

  const resume = useCallback(
    (orderId: string) =>
      exclusive(async () => {
        if (pendingRef.current) return
        setNotice(null)
        const next = await fetchOrder(orderId)
        if (!next) setNotice({ tone: 'error', text: 'That order could not be loaded. Try again.' })
        else if ((next.status !== 'Open' || next.serviceType !== 'PayAsYouOrder') && !hasAttemptRef.current(next.id)) {
          setOrder(null)
          setNotice({ tone: 'info', text: 'That order is no longer open.' })
        }
      }, undefined),
    [exclusive, fetchOrder, setOrder],
  )

  const refresh = useCallback(async () => {
    const current = orderRef.current
    if (current) await fetchOrder(current.id)
  }, [fetchOrder])

  // ---- first load: resume what this cashier had, and settle any doubt left by a refresh ----
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      const storedId = loadCurrentOrderId(scope)
      const storedWrite = loadPendingWrite(scope)
      if (storedWrite) {
        pendingRef.current = storedWrite
        setPendingState(storedWrite)
      }
      const orderId = storedId ?? (storedWrite && storedWrite.kind !== 'create' ? storedWrite.orderId : null)
      if (orderId) {
        const next = await fetchOrder(orderId)
        if (next && (next.status !== 'Open' || next.serviceType !== 'PayAsYouOrder') && !hasAttemptRef.current(next.id)) {
          setOrder(null)
          if (storedWrite) setPending(null)
        }
      }
      setLoading(false)
    })()
  }, [scope, fetchOrder, setOrder, setPending])

  // A stored add/round/void is re-sent once, unchanged, as soon as the order is loaded (after a refresh), or as soon as an
  // approved retry gets no answer. The re-send never carries credentials; if the first request landed, the stale version
  // turns it into a harmless conflict.
  const autoResent = useRef(false)
  useEffect(() => {
    if (loading || autoResent.current || !pending || pending.kind === 'create') return
    autoResent.current = true
    void resendPending()
  }, [loading, pending, resendPending])

  // After an unanswered create, look for the order it may have made as soon as nothing else is in flight.
  useEffect(() => {
    if (loading || busy || pending?.kind !== 'create' || createCheck.status !== 'idle') return
    void checkCreated()
  }, [loading, busy, pending, createCheck.status, checkCreated])

  return {
    order,
    loading,
    busy,
    pending,
    notice,
    approval,
    createCheck,
    editable: order ? isEditable(order) : true,
    /** For the settlement hook: put a fresher server copy of the order on screen, re-read one, or leave a finished order. */
    adoptServerOrder: setOrder,
    fetchOrder,
    clearOrder: () => setOrder(null),
    setNotice,
    dismissNotice: () => setNotice(null),
    addItem,
    removeItem,
    startOver,
    resume,
    refresh,
    resendPending,
    checkCreated,
    adoptOrder,
    abandonCreate,
    submitApproval,
    cancelApproval,
  }
}
