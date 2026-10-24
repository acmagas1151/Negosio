import type { PendingWrite } from './restoOrderFlow'
import { withoutCredentials } from './restoOrderFlow'

// The counter's local memory: which order the cashier is working on, and a structural write whose outcome is not known
// yet (so a refresh cannot lose the unchanged request needed to settle the doubt). Both are per tenant/branch/user.
// Approver credentials are never stored. Storage can be blocked or cleared; everything here degrades to "nothing saved".

const ORDER_PREFIX = 'negosio.resto.order.v1.'
const PENDING_PREFIX = 'negosio.resto.pending.v1.'

export interface CounterScope {
  tenantId: string
  branchId: string
  userId: string
}

const scope = (s: CounterScope) => `${s.tenantId}/${s.branchId}/${s.userId}`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64 && (UUID.test(v) || /^[\w-]+$/.test(v))

function get(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function set(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage unavailable: the page still works, it just cannot resume */
  }
}
function remove(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

export function loadCurrentOrderId(s: CounterScope): string | null {
  const raw = get(ORDER_PREFIX + scope(s))
  return raw && isId(raw) ? raw : null
}
export function saveCurrentOrderId(s: CounterScope, orderId: string) {
  set(ORDER_PREFIX + scope(s), orderId)
}
export function clearCurrentOrderId(s: CounterScope) {
  remove(ORDER_PREFIX + scope(s))
}

function validWrite(v: unknown): v is PendingWrite {
  if (typeof v !== 'object' || v === null) return false
  const w = v as Record<string, unknown>
  const req = w.request as Record<string, unknown> | undefined
  if (!req || typeof req !== 'object') return false
  switch (w.kind) {
    case 'create':
      return typeof w.startedAtMs === 'number' && isId(req.registerSessionId) && isId(req.branchId)
    case 'round':
      return isId(w.orderId) && typeof req.expectedRowVersion === 'string'
    case 'add':
      return isId(w.orderId) && typeof w.label === 'string' && typeof req.expectedRowVersion === 'string' && isId(req.roundId) && isId(req.productVariantId)
    case 'void':
      return isId(w.orderId) && isId(w.itemId) && typeof w.label === 'string' && typeof req.expectedRowVersion === 'string'
    default:
      return false
  }
}

export function loadPendingWrite(s: CounterScope): PendingWrite | null {
  const raw = get(PENDING_PREFIX + scope(s))
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return validWrite(parsed) ? parsed : null
  } catch {
    return null
  }
}
export function savePendingWrite(s: CounterScope, write: PendingWrite) {
  set(PENDING_PREFIX + scope(s), JSON.stringify(withoutCredentials(write)))
}
export function clearPendingWrite(s: CounterScope) {
  remove(PENDING_PREFIX + scope(s))
}
