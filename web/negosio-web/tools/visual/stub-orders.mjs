// Stateful stub of the RestoPOS ordering endpoints used by the counter (menu, open/get/list order, rounds, items, void, cancel).
// It encodes the contract traced from the real backend: writes take the order "lock" first, THEN compare expectedRowVersion;
// every mutation advances the version; item amounts are computed once, on add; discount needs approval for a Cashier.
// It is a stand-in for UI tests, NOT evidence about the real API.

const clone = (x) => JSON.parse(JSON.stringify(x))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const TAX_PCT = 12 // prices include tax
const PRICES = { p1: 150, p2: 180, p3: 90 }
const BOSS = { approverEmail: 'boss@x.com', approverPassword: 'ok-pass' }

export const ordersSeed = () => ({
  orders: [],
  orderSeq: 0,
  itemSeq: 0,
  stock: {}, // productId -> on hand (tracked when present)
  noSession: false,
  sales: [],
  saleSeq: 0,
  businessType: 'FoodAndBeverage',
})

const versionOf = (o) => Buffer.from(`v${String(o.version).padStart(8, '0')}`).toString('base64')
const priceOf = (productId) => PRICES[productId] ?? 100
const round2 = (n) => Math.round(n * 100) / 100

function summaryOf(o) {
  const items = o.rounds.filter((r) => r.status !== 'Voided').flatMap((r) => r.items).filter((i) => !i.voidedAtUtc)
  const sum = (k) => round2(items.reduce((a, i) => a + i[k], 0))
  const net = sum('netAmount')
  return { subtotal: sum('grossAmount'), discountTotal: sum('discountAmount'), taxTotal: sum('taxAmount'), saleTotal: net, grandTotal: net }
}

const dto = (o) => ({
  id: o.id, branchId: o.branchId, serviceType: o.serviceType, status: o.status, tableId: null, displayLabel: o.displayLabel,
  registerSessionId: o.registerSessionId, pricesIncludeTax: true, rowVersion: versionOf(o),
  rounds: clone(o.rounds), summary: summaryOf(o), saleId: o.saleId ?? null,
})

export async function handleOrders(ctx) {
  const { state, method, url, query, body, send, ok, err, resolve } = ctx
  const isPos = ['Owner', 'Admin', 'Manager', 'Cashier'].includes(state.role)
  // One-off by default. 'down' keeps answering with a timeout until a 'clear' is set; 'clear' removes it.
  const failure = (key) => {
    const mode = state.fail[key]
    if (!mode) return null
    if (mode === 'clear') { delete state.fail[key]; return null }
    if (mode === 'down') return 'network'
    delete state.fail[key]
    return mode
  }
  let m

  // ---- menu (B6) ----
  if (url === '/api/resto/menu' && method === 'GET') {
    if (!isPos) { send(err('FORBIDDEN', 'no', 403)); return true }
    const branchId = query.get('branchId') ?? 'b1'
    const search = (query.get('search') ?? '').toLowerCase()
    const category = query.get('categoryId')
    const page = Number(query.get('page') ?? 1)
    const pageSize = Number(query.get('pageSize') ?? 24)
    const catId = (p) => (p.category === 'Mains' ? 'cat1' : 'cat2')
    const all = state.products
      .filter((p) => (search ? p.name.toLowerCase().includes(search) : true))
      .filter((p) => (category ? catId(p) === category : true))
    const rows = all.slice((page - 1) * pageSize, page * pageSize).map((p) => {
      const st = resolve(branchId, p.id)
      const attached = (state.attachments[p.id] ?? [])
        .map((a) => ({ a, g: state.groups.find((g) => g.id === a.modifierGroupId) }))
        .filter((x) => x.g && x.g.isActive)
      const groups = attached
        .sort((x, y) => x.a.displayOrder - y.a.displayOrder)
        .map(({ a, g }) => ({
          id: g.id, name: g.name, selectionType: g.selectionType, isRequired: a.isRequired, displayOrder: a.displayOrder,
          options: g.options.filter((o) => o.isActive).map((o) => ({ id: o.id, name: o.name, priceDelta: o.priceDelta })),
        }))
      const tracked = p.id in state.stock
      const onHand = tracked ? state.stock[p.id] : 0
      const stockState = !tracked ? 'Untracked' : onHand <= 0 ? 'Out' : onHand <= 3 ? 'Low' : 'InStock'
      const reason =
        st.state === 'Unassigned' ? 'StationUnassigned'
        : st.state === 'AssignedDisabled' ? 'StationDisabled'
        : stockState === 'Out' ? 'OutOfStock'
        : null
      return {
        productId: p.id, productVariantId: `v-${p.id}`, productName: p.name, variantName: null, sku: null, categoryId: catId(p),
        sellingPrice: priceOf(p.id), trackInventory: tracked, quantityAvailable: onHand, stockState,
        stationId: st.stationId, stationName: st.stationName, stationState: st.state, stationSource: st.source,
        isOrderable: reason === null, notOrderableReason: reason, modifierGroups: groups,
      }
    })
    send(ok({ items: rows, page, pageSize, totalCount: all.length, totalPages: all.length === 0 ? 0 : Math.ceil(all.length / pageSize) }))
    return true
  }

  if (!url.startsWith('/api/resto/orders')) return false
  if (!isPos) { send(err('FORBIDDEN', 'You do not have permission to do that.', 403)); return true }

  // ---- recovery lists (before the per-order routes, which would read "pending-releases" as an order id) ----
  if (url === '/api/resto/orders/pending-releases' && method === 'GET') {
    if (failure('pendingFirst')) { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    const mode = query.get('afterOrderId') ? failure('pendingList') : null
    if (mode) { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    const limit = Number(query.get('limit') ?? 50)
    const after = query.get('afterOrderId')
    const all = state.orders
      .filter((o) => o.status === 'Settled' && o.rounds.some((r) => r.status === 'Draft'))
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
      .filter((o) => (after ? o.id.localeCompare(after, undefined, { numeric: true }) > 0 : true))
    const page = all.slice(0, limit)
    const rows = page.map((o) => ({ orderId: o.id, roundId: o.rounds.find((r) => r.status === 'Draft').id, branchId: o.branchId, settledAtUtc: o.settledAtUtc, ageSeconds: 120 }))
    send(ok({ items: rows, nextAfterId: all.length > limit ? page[page.length - 1].id : null }))
    return true
  }
  if (url === '/api/resto/orders/unacknowledged-tickets' && method === 'GET') {
    const rows = state.orders.flatMap((o) => o.rounds.filter((r) => r.status === 'Released').flatMap((r) => r.items
      .filter((i) => !i.voidedAtUtc && i.kitchenStatus === 'Pending')
      .map((i) => ({ itemId: i.id, orderId: o.id, roundId: r.id, branchId: o.branchId, stationName: i.stationName, productName: i.productName,
        quantity: i.quantity, releasedAtUtc: r.releasedAtUtc, ageSeconds: 600 }))))
    send(ok({ items: rows, nextAfterId: null }))
    return true
  }


  // ---- open ----
  if (url === '/api/resto/orders' && method === 'POST') {
    const mode = failure('createOrder')
    if (mode === 'network') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    if (mode === 'server') { send(err('INTERNAL_ERROR', 'boom', 500)); return true }
    const branch = state.branches.find((b) => b.id === body.branchId)
    if (!branch || !branch.supportsPayAsYouOrder) { send(err('RESTO_SERVICE_TYPE_NOT_ENABLED', 'not enabled', 409)); return true }
    if (state.noSession || body.registerSessionId !== 's1') { send(err('RESTO_SESSION_REQUIRED', 'Open the order from your own open register session on this branch.', 409)); return true }
    state.orderSeq++
    const o = {
      id: `ord-${state.orderSeq}`, branchId: body.branchId, serviceType: body.serviceType, status: 'Open', displayLabel: body.displayLabel ?? null,
      registerSessionId: body.registerSessionId, version: 1, rounds: [], openedAtUtc: new Date().toISOString(), lock: Promise.resolve(),
    }
    state.orders.push(o)
    if (mode === 'late') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true } // applied, answer lost
    send(ok(dto(o)))
    return true
  }

  // ---- list ----
  if (url === '/api/resto/orders' && method === 'GET') {
    const status = query.get('status') ?? 'Open'
    const branchId = query.get('branchId')
    const rows = state.orders
      .filter((o) => o.status === status && (!branchId || o.branchId === branchId))
      .map((o) => {
        const items = o.rounds.flatMap((r) => r.items).filter((i) => !i.voidedAtUtc)
        return {
          orderId: o.id, branchId: o.branchId, serviceType: o.serviceType, status: o.status, tableId: null, tableName: null, displayLabel: o.displayLabel,
          openedAtUtc: o.openedAtUtc, openedByUserId: 'u1', openedByName: 'Ace Agas', sentItemCount: 0, draftItemCount: items.length,
          sentTotal: 0, saleId: null,
        }
      })
    send(ok({ items: rows, nextAfterId: null }))
    return true
  }

  m = url.match(/^\/api\/resto\/orders\/([^/]+)(?:\/(rounds|items|cancel|settle|stock-check)(?:\/([^/]+)(?:\/(void|release))?)?)?$/)
  if (!m) return false
  const order = state.orders.find((o) => o.id === m[1])
  if (!order) { send(err('RESTO_ORDER_NOT_FOUND', 'Order not found.', 404)); return true }

  if (!m[2] && method === 'GET') { await order.lock; send(ok(dto(order))); return true }

  // Every write: wait for the order lock, THEN compare the version (as RestoOrderLocking does).
  const conflict = () => { send(err('RESTO_ORDER_CONCURRENCY_CONFLICT', 'This order changed while you were working on it. Refresh and try again.', 409)); return true }
  const apply = (fn) => {
    const result = fn()
    order.version++
    return result
  }


  const billable = () => order.rounds.filter((r) => r.status !== 'Voided').flatMap((r) => r.items).filter((i) => !i.voidedAtUtc)
  const canon = (payments) => JSON.stringify((payments ?? []).map((p) => ({ m: p.method, a: p.method === 'Cash' ? p.receivedAmount : p.amount, r: p.referenceNumber ?? null })))

  if (m[2] === 'stock-check' && method === 'GET') {
    if (failure('stockCheck')) { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    if (order.status !== 'Open') { send(ok({ orderId: order.id, purpose: 'Settlement', applicable: false, notApplicableReason: 'OrderNotOpen', hasShortage: false, lines: [] })); return true }
    const need = {}
    for (const i of billable()) { const pid = String(i.productVariantId).replace(/^v-/, ''); need[pid] = (need[pid] ?? 0) + i.quantity }
    const lines = Object.entries(need).filter(([pid]) => pid in state.stock).map(([pid, required]) => ({
      productVariantId: `v-${pid}`, productName: state.products.find((p) => p.id === pid)?.name ?? pid, variantName: null,
      required, onHand: state.stock[pid], shortfall: Math.max(0, required - state.stock[pid]) }))
    send(ok({ orderId: order.id, purpose: 'Settlement', applicable: true, notApplicableReason: null, hasShortage: lines.some((l) => l.shortfall > 0), lines }))
    return true
  }

  if (method !== 'POST') return false

  if (m[2] === 'settle' && method === 'POST') {
    const mode = failure('settle')
    const replay = () => {
      if (order.settleKey !== body.settlementRequestId) { send(err('RESTO_ORDER_ALREADY_SETTLED', 'This order has already been settled.', 409)); return true }
      if (order.settlePayload !== canon(body.payments)) { send(err('RESTO_SETTLEMENT_PAYLOAD_MISMATCH', 'This order was already settled with different payments.', 409)); return true }
      send(ok({ ...order.settleResult, wasExisting: true }))
      return true
    }
    const run = () => {
      if (order.status === 'Settled') return { replay: true }
      if (body.expectedRowVersion !== versionOf(order)) return { conflict: true }
      const items = billable()
      if (items.length === 0) return { error: err('RESTO_NO_BILLABLE_ITEMS', 'There is nothing to bill on this order.', 400) }
      const total = summaryOf(order).grandTotal
      let outstanding = total
      let change = 0
      let paid = 0
      for (const p of body.payments ?? []) {
        const received = p.method === 'Cash' ? (p.receivedAmount ?? p.amount) : (p.amount ?? p.receivedAmount)
        if (!(received > 0)) return { error: err('INVALID_PAYMENT', 'A payment must be greater than zero.', 400) }
        const applied = round2(Math.min(received, Math.max(outstanding, 0)))
        outstanding = round2(outstanding - applied)
        paid = round2(paid + applied)
        if (p.method === 'Cash') change = round2(change + (received - applied))
      }
      if (outstanding > 0) return { error: err('PAYMENT_INSUFFICIENT', 'The payments do not cover the sale total.', 400) }
      const need = {}
      for (const i of items) { const pid = String(i.productVariantId).replace(/^v-/, ''); need[pid] = (need[pid] ?? 0) + i.quantity }
      for (const [pid, qty] of Object.entries(need)) if (pid in state.stock && state.stock[pid] < qty) return { error: err('INSUFFICIENT_INVENTORY', 'There is not enough stock to sell this order.', 409) }
      for (const [pid, qty] of Object.entries(need)) if (pid in state.stock) state.stock[pid] -= qty
      state.saleSeq = (state.saleSeq ?? 0) + 1
      const sale = { id: `sale-${state.saleSeq}`, saleNumber: `MAIN-${String(100 + state.saleSeq).padStart(6, '0')}`, orderId: order.id, grandTotal: total }
      state.sales.push(sale)
      order.settleKey = body.settlementRequestId
      order.settlePayload = canon(body.payments)
      order.settleResult = { saleId: sale.id, saleNumber: sale.saleNumber, subtotal: summaryOf(order).subtotal, discountTotal: summaryOf(order).discountTotal, taxTotal: summaryOf(order).taxTotal, grandTotal: total, amountPaid: paid, changeDue: change }
      order.status = 'Settled'
      order.saleId = sale.id
      order.settledAtUtc = new Date().toISOString()
      order.version++
      return { ok: true }
    }
    if (mode === 'slow') {
      // The first request holds the order/session lock and finishes later; the browser only sees a timeout.
      order.lock = (async () => { await order.lock; await sleep(700); run() })()
      send(err('GATEWAY_TIMEOUT', 'timeout', 504))
      return true
    }
    await order.lock
    if (order.status === 'Settled') return replay()
    if (order.status !== 'Open') { send(err('RESTO_ORDER_NOT_OPEN', 'This order is no longer open.', 400)); return true }
    if (state.noSession || body.registerSessionId !== 's1') { send(err('RESTO_SESSION_REQUIRED', 'Settle the order from your own open register session on this branch.', 400)); return true }
    if (mode === 'network') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    if (mode === 'server') { send(err('INTERNAL_ERROR', 'boom', 500)); return true }
    if (mode === 'forbidden') { send(err('FORBIDDEN', 'You do not have permission to do that.', 403)); return true }
    const r = run()
    if (r.conflict) return conflict()
    if (r.error) { send(r.error); return true }
    if (mode === 'late') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    send(ok({ ...order.settleResult, wasExisting: false }))
    return true
  }

  if (m[2] === 'rounds' && m[3] && m[4] === 'release' && method === 'POST') {
    const mode = failure('release')
    await order.lock
    if (order.status !== 'Settled') { send(err('RESTO_RELEASE_SALE_NOT_COMPLETED', 'Release this order after it has been paid.', 409)); return true }
    if (body.expectedRowVersion !== versionOf(order)) return conflict()
    const round = order.rounds.find((r) => r.id === m[3])
    if (!round) { send(err('RESTO_ROUND_NOT_FOUND', 'no round', 404)); return true }
    if (mode === 'network') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    if (round.status === 'Draft') {
      round.status = 'Released'
      round.releasedAtUtc = new Date().toISOString()
      round.items.forEach((i) => { if (!i.voidedAtUtc) i.kitchenStatus = 'Pending' })
      order.version++
    }
    if (mode === 'late') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    send(ok(dto(order)))
    return true
  }

  if (m[2] === 'rounds' && !m[3]) {
    const mode = failure('addRound')
    await order.lock
    if (body.expectedRowVersion !== versionOf(order)) return conflict()
    if (order.status !== 'Open') { send(err('RESTO_ORDER_NOT_OPEN', 'closed', 409)); return true }
    if (order.rounds.length > 0) { send(err('RESTO_PAYO_SINGLE_ROUND', 'A Pay-as-you-order sale has exactly one round.', 409)); return true }
    if (mode === 'network') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    apply(() => order.rounds.push({ id: `${order.id}-r1`, roundNumber: 1, status: 'Draft', releasedAtUtc: null, items: [] }))
    if (mode === 'late') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    send(ok(dto(order)))
    return true
  }

  if (m[2] === 'items' && !m[3]) {
    const mode = failure('addItem')
    const run = () => {
      if (body.expectedRowVersion !== versionOf(order)) return { conflict: true }
      if (order.status !== 'Open') return { error: err('RESTO_ORDER_NOT_OPEN', 'closed', 409) }
      const round = order.rounds.find((r) => r.id === body.roundId)
      if (!round) return { error: err('RESTO_ROUND_NOT_FOUND', 'no round', 404) }
      const productId = String(body.productVariantId).replace(/^v-/, '')
      const product = state.products.find((p) => p.id === productId)
      if (!product) return { error: err('RESTO_PRODUCT_NOT_ORDERABLE', 'That item is not available to order.', 409) }
      const station = state.stations.find((s) => s.id === body.stationId)
      if (!station) return { error: err('RESTO_STATION_NOT_FOUND', 'no station', 404) }
      if (!station.isActive) return { error: err('RESTO_STATION_INACTIVE', 'That station is not active.', 409) }
      const res = resolve(order.branchId, productId)
      if (res.state === 'Unassigned') return { error: err('RESTO_STATION_NOT_ASSIGNED', 'This item has no kitchen station assigned.', 409) }
      if (res.stationId !== station.id) return { error: err('RESTO_STATION_MISMATCH', 'That item is prepared at a different station.', 409) }
      const groups = (state.attachments[productId] ?? []).map((a) => ({ a, g: state.groups.find((g) => g.id === a.modifierGroupId) })).filter((x) => x.g?.isActive)
      const chosen = body.modifierOptionIds ?? []
      for (const { a, g } of groups) {
        const n = g.options.filter((o) => chosen.includes(o.id)).length
        if (a.isRequired && n === 0) return { error: err('RESTO_REQUIRED_MODIFIER_MISSING', 'A required option is missing.', 400) }
        if (g.selectionType === 'Single' && n > 1) return { error: err('RESTO_MODIFIER_SELECTION_INVALID', 'Only one option.', 400) }
      }
      const options = chosen.map((id) => groups.flatMap(({ g }) => g.options.map((o) => ({ g, o }))).find((x) => x.o.id === id))
      if (options.some((x) => !x)) return { error: err('RESTO_MODIFIER_OPTION_NOT_FOUND', 'unknown option', 400) }
      const d = body.discount
      const hasDiscount = d && d.type !== 'None' && d.value > 0
      if (hasDiscount && state.role === 'Cashier') {
        if (!body.approval) return { error: err('DISCOUNT_APPROVAL_REQUIRED', 'This discount needs a manager’s approval.', 403) }
        if (body.approval.approverEmail !== BOSS.approverEmail || body.approval.approverPassword !== BOSS.approverPassword) {
          return { error: err('INVALID_APPROVER_CREDENTIALS', 'Invalid approver credentials.', 403) }
        }
      }
      const unit = priceOf(productId) + options.reduce((a, x) => a + x.o.priceDelta, 0)
      const gross = round2(unit * body.quantity)
      const disc = !hasDiscount ? 0 : d.type === 'Percentage' ? round2((gross * d.value) / 100) : Math.min(gross, d.value)
      const net = round2(gross - disc)
      const tax = round2((net * TAX_PCT) / (100 + TAX_PCT))
      state.itemSeq++
      apply(() => round.items.push({
        id: `it-${state.itemSeq}`, productVariantId: body.productVariantId, productName: product.name, variantName: null, stationName: station.name,
        quantity: body.quantity, unitPrice: unit, grossAmount: gross, discountAmount: disc, taxAmount: tax, netAmount: net,
        kitchenStatus: null, voidedAtUtc: null, kitchenNote: body.kitchenNote ? String(body.kitchenNote).trim() : null,
        modifiers: options.map((x) => ({ groupName: x.g.name, optionName: x.o.name, priceDelta: x.o.priceDelta })),
      }))
      return { ok: true }
    }
    if (mode === 'slow') {
      // The first request is still running: it holds the order lock and applies later; the answer the browser sees is a timeout.
      order.lock = (async () => { await order.lock; await sleep(700); run() })()
      send(err('GATEWAY_TIMEOUT', 'timeout', 504))
      return true
    }
    await order.lock
    if (mode === 'network') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    if (mode === 'server') { send(err('INTERNAL_ERROR', 'boom', 500)); return true }
    const r = run()
    if (r.conflict) return conflict()
    if (r.error) { send(r.error); return true }
    if (mode === 'late') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true } // applied, answer lost
    send(ok(dto(order)))
    return true
  }

  if (m[2] === 'items' && m[3] && m[4] === 'void') {
    const mode = failure('voidItem')
    await order.lock
    if (body.expectedRowVersion !== versionOf(order)) return conflict()
    const item = order.rounds.flatMap((r) => r.items).find((i) => i.id === m[3])
    if (!item) { send(err('RESTO_ITEM_NOT_FOUND', 'Item not found.', 404)); return true }
    if (item.voidedAtUtc) { send(err('RESTO_ITEM_ALREADY_VOIDED', 'This item has already been voided.', 409)); return true }
    if (!body.reason || !String(body.reason).trim()) { send(err('VALIDATION_ERROR', 'A reason is required.', 400)); return true }
    if (mode === 'network') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    apply(() => { item.voidedAtUtc = new Date().toISOString(); item.voidReason = body.reason; item.voidApproval = body.approval ?? null })
    if (mode === 'late') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    send(ok(dto(order)))
    return true
  }

  if (m[2] === 'cancel' && !m[3]) {
    const mode = failure('cancelOrder')
    await order.lock
    if (body.expectedRowVersion !== versionOf(order)) return conflict()
    if (order.status !== 'Open') { send(err('RESTO_ORDER_NOT_OPEN', 'closed', 409)); return true }
    if (mode === 'network') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    apply(() => { order.status = 'Cancelled' })
    if (mode === 'late') { send(err('GATEWAY_TIMEOUT', 'timeout', 504)); return true }
    send(ok(dto(order)))
    return true
  }

  return false
}
