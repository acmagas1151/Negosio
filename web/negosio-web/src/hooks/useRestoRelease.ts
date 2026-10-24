import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/client'
import { restoOrdersApi } from '../api/restoOrders'
import type { RestoOrderDto } from '../api/restoTypes'
import { classifyWriteError } from '../lib/restoOrderFlow'
import { releaseState } from '../lib/restoRelease'

const POLL_MS = 5000
const POLL_LIMIT = 24 // two minutes

/**
 * Kitchen release after a counter order is paid. The paid state is never touched by anything here: a release problem is a
 * separate row. State is always derived from a fresh read of the order, never assumed from what we sent.
 */
export function useRestoRelease(
  order: RestoOrderDto | null,
  fetchOrder: (id: string) => Promise<RestoOrderDto | null>,
  adoptOrder: (order: RestoOrderDto) => void,
  pollMs: number = POLL_MS,
) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [expiredFor, setExpiredFor] = useState<string | null>(null)
  const busyRef = useRef(false)
  const polls = useRef(0)
  const state = order ? releaseState(order) : 'none'
  const orderId = order?.id ?? null

  // Watch for the automatic release while it is pending (bounded; the recovery list covers anything later).
  useEffect(() => {
    if (!orderId || state !== 'pending') return
    polls.current = 0
    const timer = setInterval(() => {
      if (busyRef.current) return
      polls.current += 1
      if (polls.current > POLL_LIMIT) {
        clearInterval(timer)
        setExpiredFor(orderId)
        return
      }
      void fetchOrder(orderId).then((fresh) => {
        if (fresh) adoptOrder(fresh)
      })
    }, pollMs)
    return () => clearInterval(timer)
  }, [orderId, state, fetchOrder, adoptOrder, pollMs])

  /** Releases with the SETTLED order's current version (read just now), then trusts only what the server says afterwards. */
  const release = useCallback(async () => {
    if (!orderId || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setNote(null)
    try {
      const fresh = await fetchOrder(orderId)
      if (!fresh) {
        setNote('The order could not be looked up, so nothing was sent. Try again.')
        return
      }
      adoptOrder(fresh)
      const round = fresh.rounds.find((r) => r.status === 'Draft')
      if (!round) {
        setNote('This order has already been released to the kitchen.')
        return
      }
      try {
        const next = await restoOrdersApi.releaseRound(fresh.id, round.id, { expectedRowVersion: fresh.rowVersion })
        adoptOrder(next)
      } catch (error) {
        const outcome = classifyWriteError(error)
        const after = await fetchOrder(orderId)
        if (after) adoptOrder(after)
        const nowState = after ? releaseState(after) : 'unknown'
        if (nowState === 'released') setNote('The order is released to the kitchen. It was released by someone else or by the automatic release.')
        else if (outcome === 'unknown') setNote('No response was received for the release. The order was looked up again and is still waiting for release.')
        else if (error instanceof ApiError) setNote(`The release was not accepted: ${error.message}`)
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [adoptOrder, fetchOrder, orderId])

  const pollExpired = expiredFor !== null && expiredFor === orderId
  return { state, busy, note, pollExpired, release, dismissNote: () => setNote(null) }
}
