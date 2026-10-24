import type { AttemptRecord } from './restoSettlement'

// The settlement attempt record, per tenant / branch / ORDER (not per user: any cashier on this device continues the same
// unresolved attempt). Written ahead of the request and read back; if that is not possible, payment must not start.
// Approver credentials and card data never appear here: only the payment method, amounts and an optional reference.

const PREFIX = 'negosio.resto.settle.v1.'

export interface AttemptScope {
  tenantId: string
  branchId: string
}

const keyFor = (s: AttemptScope, orderId: string) => `${PREFIX}${s.tenantId}/${s.branchId}/${orderId}`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ID = /^[\w-]{1,64}$/

export type LoadedAttempt = { kind: 'none' } | { kind: 'record'; record: AttemptRecord } | { kind: 'corrupt' }

function validRecord(v: unknown, orderId: string): v is AttemptRecord {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  const req = r.request as Record<string, unknown> | undefined
  if (r.v !== 1 || r.orderId !== orderId) return false
  if (r.state !== 'submitting' && r.state !== 'unresolved' && r.state !== 'mismatch' && r.state !== 'held') return false
  if (typeof r.confirmedTotal !== 'number' || typeof r.createdAtMs !== 'number') return false
  if (!req || typeof req.expectedRowVersion !== 'string' || typeof req.settlementRequestId !== 'string' || !UUID.test(req.settlementRequestId)) return false
  if (typeof req.registerSessionId !== 'string' || !ID.test(req.registerSessionId)) return false
  if (!Array.isArray(req.payments) || req.payments.length === 0) return false
  return req.payments.every((p) => typeof p === 'object' && p !== null && typeof (p as Record<string, unknown>).method === 'string')
}

export function loadAttempt(s: AttemptScope, orderId: string): LoadedAttempt {
  let raw: string | null
  try {
    raw = localStorage.getItem(keyFor(s, orderId))
  } catch {
    return { kind: 'none' }
  }
  if (raw === null) return { kind: 'none' }
  try {
    const parsed: unknown = JSON.parse(raw)
    return validRecord(parsed, orderId) ? { kind: 'record', record: parsed } : { kind: 'corrupt' }
  } catch {
    return { kind: 'corrupt' }
  }
}

/** Writes the record and reads it back. Returns false when storage cannot be trusted, in which case no payment may start. */
export function saveAttemptVerified(s: AttemptScope, record: AttemptRecord): boolean {
  try {
    const text = JSON.stringify(record)
    localStorage.setItem(keyFor(s, record.orderId), text)
    return localStorage.getItem(keyFor(s, record.orderId)) === text
  } catch {
    return false
  }
}

/** A state change for a record that is already saved. Failure here is tolerated: the earlier verified write still stands. */
export function updateAttemptState(s: AttemptScope, record: AttemptRecord): void {
  try {
    localStorage.setItem(keyFor(s, record.orderId), JSON.stringify(record))
  } catch {
    /* the verified record written before the request remains */
  }
}

export function clearAttempt(s: AttemptScope, orderId: string): void {
  try {
    localStorage.removeItem(keyFor(s, orderId))
  } catch {
    /* ignore */
  }
}

/** Orders in this tenant/branch that have a saved attempt, readable or not. */
export function ordersWithAttempts(s: AttemptScope): string[] {
  const prefix = `${PREFIX}${s.tenantId}/${s.branchId}/`
  const ids: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(prefix)) ids.push(k.slice(prefix.length))
    }
  } catch {
    /* none */
  }
  return ids
}

/** Every saved payment attempt for a tenant, across its branches (the landing page warns about unresolved ones). */
export function attemptsForTenant(tenantId: string): { branchId: string; orderId: string }[] {
  const prefix = `${PREFIX}${tenantId}/`
  const out: { branchId: string; orderId: string }[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith(prefix)) continue
      const [branchId, orderId] = k.slice(prefix.length).split('/')
      if (branchId && orderId) out.push({ branchId, orderId })
    }
  } catch {
    /* none */
  }
  return out
}
