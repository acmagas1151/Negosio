import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import type {
  AddRestoItemRequest,
  RestoItemDto,
  RestoMenuItemDto,
  RestoMenuModifierGroupDto,
  RestoOrderDto,
  RestoOrderListRowDto,
} from '../api/restoTypes'
import { orderErrorMessage } from './restoOrderCopy'
import { needsOpenOrderLookup, restoNavVisible } from './restoNav'
import {
  type PendingWrite,
  buildAddItemRequest,
  classifyWriteError,
  createCandidates,
  draftRound,
  isEditable,
  liveItems,
  notOrderableCopy,
  toggleOption,
  uncertainCopy,
  validateSelection,
  versionConflictCopy,
  withoutCredentials,
} from './restoOrderFlow'
import {
  clearCurrentOrderId,
  clearPendingWrite,
  loadCurrentOrderId,
  loadPendingWrite,
  saveCurrentOrderId,
  savePendingWrite,
} from './restoOrderStorage'

const err = (status: number, code: string) => new ApiError(status, { code, message: 'server said so' })

const size: RestoMenuModifierGroupDto = {
  id: 'g1', name: 'Size', selectionType: 'Single', isRequired: true, displayOrder: 1,
  options: [{ id: 'o1', name: 'Regular', priceDelta: 0 }, { id: 'o2', name: 'Large', priceDelta: 20 }],
}
const extras: RestoMenuModifierGroupDto = {
  id: 'g2', name: 'Extras', selectionType: 'Multiple', isRequired: false, displayOrder: 2,
  options: [{ id: 'o3', name: 'Cheese', priceDelta: 15 }, { id: 'o4', name: 'Egg', priceDelta: 10 }],
}

const menuItem = (over: Partial<RestoMenuItemDto> = {}): RestoMenuItemDto => ({
  productId: 'p1', productVariantId: 'v1', productName: 'Chicken Inasal', variantName: null, sku: null, categoryId: 'c1',
  sellingPrice: 150, trackInventory: false, quantityAvailable: 0, stockState: 'Untracked',
  stationId: 's1', stationName: 'Kitchen', stationState: 'Assigned', stationSource: 'SingleStationDefault',
  isOrderable: true, notOrderableReason: null, modifierGroups: [size, extras], ...over,
})

const item = (over: Partial<RestoItemDto> = {}): RestoItemDto => ({
  id: 'i1', productVariantId: 'v1', productName: 'Chicken Inasal', variantName: null, stationName: 'Kitchen', quantity: 1,
  unitPrice: 150, grossAmount: 150, discountAmount: 0, taxAmount: 16, netAmount: 150, kitchenStatus: null, voidedAtUtc: null,
  modifiers: [], kitchenNote: null, ...over,
})

const order = (over: Partial<RestoOrderDto> = {}): RestoOrderDto => ({
  id: 'o-1', branchId: 'b1', serviceType: 'PayAsYouOrder', status: 'Open', tableId: null, displayLabel: null,
  registerSessionId: 's', pricesIncludeTax: true, rowVersion: 'AAAA', rounds: [], saleId: null,
  summary: { subtotal: 0, discountTotal: 0, taxTotal: 0, saleTotal: 0, grandTotal: 0 }, ...over,
})

describe('classifyWriteError', () => {
  it('treats no answer, timeouts and server faults as unknown', () => {
    expect(classifyWriteError(err(0, 'NETWORK_ERROR'))).toBe('unknown')
    expect(classifyWriteError(err(504, 'GATEWAY_TIMEOUT'))).toBe('unknown')
    expect(classifyWriteError(err(500, 'INTERNAL_ERROR'))).toBe('unknown')
  })

  it('separates a version conflict, approval, and setup changes from ordinary rejections', () => {
    expect(classifyWriteError(err(409, 'RESTO_ORDER_CONCURRENCY_CONFLICT'))).toBe('version-conflict')
    expect(classifyWriteError(err(403, 'DISCOUNT_APPROVAL_REQUIRED'))).toBe('approval-required')
    expect(classifyWriteError(err(401, 'INVALID_APPROVER_CREDENTIALS'))).toBe('invalid-approver')
    for (const code of ['RESTO_STATION_MISMATCH', 'RESTO_STATION_NOT_ASSIGNED', 'RESTO_STATION_INACTIVE', 'RESTO_PRODUCT_NOT_ORDERABLE']) {
      expect(classifyWriteError(err(409, code))).toBe('station-changed')
    }
    expect(classifyWriteError(err(409, 'RESTO_ORDER_NOT_OPEN'))).toBe('rejected')
    expect(classifyWriteError(new Error('boom'))).toBe('rejected')
  })
})

describe('building the add-item request', () => {
  const base = { rowVersion: 'V1', roundId: 'r1', selectedOptionIds: ['o2'], quantity: 2, note: '  no onions ', discount: { type: 'None' as const, value: 0 } }

  it('takes the station from the menu row and echoes the last-seen rowVersion', () => {
    const r = buildAddItemRequest({ ...base, item: menuItem() })
    expect(r.stationId).toBe('s1')
    expect(r.expectedRowVersion).toBe('V1')
    expect(r.roundId).toBe('r1')
    expect(r.modifierOptionIds).toEqual(['o2'])
    expect(r.kitchenNote).toBe('no onions')
    expect(r.discount).toBeNull()
    expect(r.approval).toBeNull()
  })

  it('sends a discount only when one is really set, and never invents money fields', () => {
    const r = buildAddItemRequest({ ...base, item: menuItem(), discount: { type: 'Percentage', value: 10 } })
    expect(r.discount).toEqual({ type: 'Percentage', value: 10 })
    expect(Object.keys(r).sort()).toEqual(
      ['approval', 'discount', 'expectedRowVersion', 'kitchenNote', 'modifierOptionIds', 'productVariantId', 'quantity', 'roundId', 'stationId'].sort(),
    )
    expect(buildAddItemRequest({ ...base, item: menuItem(), discount: { type: 'FixedAmount', value: 0 } }).discount).toBeNull()
  })

  it('refuses an item the menu says cannot be ordered, or one with no resolved station', () => {
    expect(() => buildAddItemRequest({ ...base, item: menuItem({ isOrderable: false, notOrderableReason: 'StationUnassigned', stationId: null }) })).toThrow()
    expect(() => buildAddItemRequest({ ...base, item: menuItem({ stationId: null }) })).toThrow()
    expect(() => buildAddItemRequest({ ...base, item: menuItem(), quantity: 0 })).toThrow()
  })
})

describe('modifier selection', () => {
  it('a required single group needs a choice, and replaces rather than stacks', () => {
    expect(validateSelection([size, extras], [])).toEqual({ g1: 'Choose an option for Size.' })
    expect(validateSelection([size, extras], ['o1'])).toEqual({})
    expect(toggleOption(size, ['o1'], 'o2')).toEqual(['o2'])
    // a required single group cannot be un-chosen by tapping the same option
    expect(toggleOption(size, ['o2'], 'o2')).toEqual(['o2'])
  })

  it('a multiple group toggles each option independently and leaves other groups alone', () => {
    expect(toggleOption(extras, ['o1'], 'o3')).toEqual(['o1', 'o3'])
    expect(toggleOption(extras, ['o1', 'o3', 'o4'], 'o3')).toEqual(['o1', 'o4'])
  })
})

describe('reading the order', () => {
  const draft = { id: 'r1', roundNumber: 1, status: 'Draft' as const, releasedAtUtc: null, items: [item(), item({ id: 'i2', voidedAtUtc: '2026-10-18T00:00:00Z' })] }

  it('lists only items that have not been voided', () => {
    expect(liveItems(order({ rounds: [draft] })).map((i) => i.id)).toEqual(['i1'])
    expect(draftRound(order({ rounds: [draft] }))?.id).toBe('r1')
    expect(draftRound(order())).toBeUndefined()
  })

  it('is editable only while an Open counter order has nothing released', () => {
    expect(isEditable(order())).toBe(true)
    expect(isEditable(order({ status: 'Settled' }))).toBe(false)
    expect(isEditable(order({ serviceType: 'BillOut' }))).toBe(false)
    expect(isEditable(order({ rounds: [{ ...draft, status: 'Released' }] }))).toBe(false)
  })
})

describe('uncertain order creation', () => {
  const row = (over: Partial<RestoOrderListRowDto>): RestoOrderListRowDto => ({
    orderId: 'x', branchId: 'b1', serviceType: 'PayAsYouOrder', status: 'Open', tableId: null, tableName: null, displayLabel: null,
    openedAtUtc: '2026-10-18T10:00:30Z', openedByUserId: 'u', openedByName: 'A', sentItemCount: 0, draftItemCount: 0, sentTotal: 0, saleId: null, ...over,
  })
  const started = Date.parse('2026-10-18T10:00:00Z')

  it('offers only empty counter orders opened after the attempt began, and never picks one itself', () => {
    const rows = [
      row({ orderId: 'fresh' }),
      row({ orderId: 'old', openedAtUtc: '2026-10-18T09:00:00Z' }),
      row({ orderId: 'has-items', draftItemCount: 1 }),
      row({ orderId: 'table', serviceType: 'BillOut' }),
    ]
    expect(createCandidates(rows, started).map((r) => r.orderId)).toEqual(['fresh'])
    expect(createCandidates([], started)).toEqual([])
  })

  it('tolerates a small clock difference between the device and the server', () => {
    expect(createCandidates([row({ orderId: 'a', openedAtUtc: '2026-10-18T09:59:00Z' })], started)).toHaveLength(1)
  })
})

describe('wording', () => {
  const add: PendingWrite = { kind: 'add', orderId: 'o', label: 'Chicken Inasal', request: {} as AddRestoItemRequest }

  it('states only that no response was received, never that the write failed or succeeded', () => {
    const text = uncertainCopy(add)
    expect(text).toContain('No response was received for adding Chicken Inasal')
    expect(text).toContain('not known whether it was applied')
    expect(text).not.toMatch(/failed|was added|has been added|not added/i)
  })

  it('a version conflict says to inspect the order, not that the earlier request worked', () => {
    const text = versionConflictCopy(add)
    expect(text).toContain('Check whether Chicken Inasal is on it before adding it again')
    expect(text).not.toMatch(/was added|succeeded|already added/i)
  })

  it('explains why an item cannot be ordered, with a setup link only for those who can use it', () => {
    expect(notOrderableCopy('StationUnassigned', true)).toContain('Restaurant setup')
    expect(notOrderableCopy('StationUnassigned', false)).toContain('Ask a manager')
    expect(notOrderableCopy('OutOfStock', false)).toBe('Out of stock')
  })

  it('maps order codes and falls back to the server message', () => {
    expect(orderErrorMessage(err(409, 'RESTO_SESSION_REQUIRED'))).toContain('own open register session')
    expect(orderErrorMessage(err(400, 'SOMETHING_NEW'))).toBe('server said so')
  })
})

describe('Restaurant navigation rule', () => {
  const off = { supportsPayAsYouOrder: false, supportsBillOut: false }
  const on = { supportsPayAsYouOrder: true, supportsBillOut: false }

  it('never shows without the capability, whatever else is true', () => {
    expect(restoNavVisible({ hasCapability: false, businessType: 'FoodAndBeverage', branches: [on], hasOpenOrders: true })).toBe(false)
  })

  it('shows for a restaurant tenant, for any branch with a service type on, or when open orders exist', () => {
    expect(restoNavVisible({ hasCapability: true, businessType: 'FoodAndBeverage', branches: [off], hasOpenOrders: false })).toBe(true)
    expect(restoNavVisible({ hasCapability: true, businessType: 'Retail', branches: [off, on], hasOpenOrders: false })).toBe(true)
    expect(restoNavVisible({ hasCapability: true, businessType: 'Retail', branches: [off], hasOpenOrders: true })).toBe(true)
  })

  it('stays hidden for a Retail tenant with nothing Restaurant-related', () => {
    expect(restoNavVisible({ hasCapability: true, businessType: 'Retail', branches: [off], hasOpenOrders: false })).toBe(false)
    expect(restoNavVisible({ hasCapability: true, businessType: undefined, branches: [], hasOpenOrders: false })).toBe(false)
  })

  it('only looks up open orders when the cheaper facts have not decided it', () => {
    const base = { hasCapability: true, businessType: 'Retail' as const, branches: [off], branchesLoaded: true }
    expect(needsOpenOrderLookup(base)).toBe(true)
    expect(needsOpenOrderLookup({ ...base, branches: [on] })).toBe(false)
    expect(needsOpenOrderLookup({ ...base, businessType: 'FoodAndBeverage' })).toBe(false)
    expect(needsOpenOrderLookup({ ...base, hasCapability: false })).toBe(false)
    expect(needsOpenOrderLookup({ ...base, branchesLoaded: false })).toBe(false)
  })
})

describe('local storage', () => {
  const scope = { tenantId: 't1', branchId: 'b1', userId: 'u1' }
  const store = new Map<string, string>()

  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('remembers the order id per tenant, branch and user', () => {
    saveCurrentOrderId(scope, 'order-1')
    expect(loadCurrentOrderId(scope)).toBe('order-1')
    expect(loadCurrentOrderId({ ...scope, branchId: 'b2' })).toBeNull()
    expect(loadCurrentOrderId({ ...scope, userId: 'u2' })).toBeNull()
    clearCurrentOrderId(scope)
    expect(loadCurrentOrderId(scope)).toBeNull()
  })

  it('keeps an unanswered write for a refresh but never the approver credentials', () => {
    const write: PendingWrite = {
      kind: 'add', orderId: 'order-1', label: 'Chicken Inasal',
      request: {
        expectedRowVersion: 'V1', roundId: 'r1', productVariantId: 'v1', quantity: 1, stationId: 's1', modifierOptionIds: [],
        discount: { type: 'Percentage', value: 10 }, kitchenNote: null,
        approval: { approverEmail: 'boss@x.com', approverPassword: 'hunter2' },
      },
    }
    savePendingWrite(scope, write)
    const raw = [...store.values()].join('\n')
    expect(raw).not.toContain('hunter2')
    expect(raw).not.toContain('boss@x.com')
    const back = loadPendingWrite(scope)
    expect(back).toMatchObject({ kind: 'add', orderId: 'order-1' })
    expect((back as Extract<PendingWrite, { kind: 'add' }>).request.expectedRowVersion).toBe('V1')
    expect((back as Extract<PendingWrite, { kind: 'add' }>).request.approval).toBeNull()
    expect(withoutCredentials(write)).not.toBe(write)
    clearPendingWrite(scope)
    expect(loadPendingWrite(scope)).toBeNull()
  })

  it('ignores corrupt or tampered values instead of trusting them', () => {
    store.set('negosio.resto.pending.v1.t1/b1/u1', '{not json')
    expect(loadPendingWrite(scope)).toBeNull()
    store.set('negosio.resto.pending.v1.t1/b1/u1', JSON.stringify({ kind: 'add', orderId: 5 }))
    expect(loadPendingWrite(scope)).toBeNull()
    store.set('negosio.resto.order.v1.t1/b1/u1', '<script>')
    expect(loadCurrentOrderId(scope)).toBeNull()
  })

  it('works without storage at all', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') } })
    expect(() => saveCurrentOrderId(scope, 'x')).not.toThrow()
    expect(loadCurrentOrderId(scope)).toBeNull()
    expect(loadPendingWrite(scope)).toBeNull()
  })
})
