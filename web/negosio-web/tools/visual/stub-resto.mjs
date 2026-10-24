// Stateful stub of the Stage 2 RestoPOS setup endpoints, encoding the contract the backend integration tests prove
// (name uniqueness, atomic bulk assignment, resolver states, role rules). It exists so the Stage 3 UI can be driven in a
// real browser WITHOUT any real API or database. It is a stand-in, not evidence that the real API behaves this way.

import { handleOrders, ordersSeed } from './stub-orders.mjs'

const clone = (x) => JSON.parse(JSON.stringify(x))
const now = '2026-10-18T00:00:00Z'

function seed() {
  return {
    role: 'Owner',
    log: [],
    fail: {}, // key -> 'conflict' | 'network' | 'server' | 'late-network' (late: applied, then the response is dropped)
    branches: [
      { id: 'b1', name: 'Main Branch', code: 'MAIN', addressLine1: '1 Rizal St', addressLine2: null, city: 'Odiongan', province: 'Romblon',
        postalCode: null, contactNumber: null, isActive: true, createdAtUtc: now, assignedStaffCount: 2, supportsPayAsYouOrder: true, supportsBillOut: true },
    ],
    tables: [
      { id: 't1', branchId: 'b1', name: 'Table 1', isActive: true },
      { id: 't2', branchId: 'b1', name: 'Table 2', isActive: true },
    ],
    stations: [{ id: 's1', branchId: 'b1', name: 'Kitchen', isActive: true }],
    products: [
      { id: 'p1', name: 'Chicken Inasal', category: 'Mains' },
      { id: 'p2', name: 'Pork Sisig', category: 'Mains' },
      { id: 'p3', name: 'Halo-halo', category: 'Desserts' },
    ],
    assignments: [], // { branchId, productId, stationId }
    groups: [
      { id: 'g1', name: 'Size', selectionType: 'Single', isActive: true, options: [
        { id: 'o1', name: 'Regular', priceDelta: 0, isActive: true }, { id: 'o2', name: 'Large', priceDelta: 20, isActive: true }] },
      { id: 'g2', name: 'Extras', selectionType: 'Multiple', isActive: true, options: [{ id: 'o3', name: 'Cheese', priceDelta: 15, isActive: true }] },
      { id: 'g3', name: 'Sauces', selectionType: 'Multiple', isActive: false, options: [{ id: 'o4', name: 'Garlic', priceDelta: 5, isActive: true }] },
    ],
    attachments: { p1: [{ modifierGroupId: 'g1', isRequired: true, displayOrder: 1 }, { modifierGroupId: 'g2', isRequired: false, displayOrder: 2 }] },
    seq: 100,
    ...ordersSeed(),
  }
}

export const state = seed()
/** Adds the second branch (kept out of the default fixtures so the Retail scenes stay single-branch). */
export const addSecondBranch = () => {
  if (state.branches.some((b) => b.id === 'b2')) return
  state.branches.push(
      { id: 'b2', name: 'BGC Branch', code: 'BGC', addressLine1: '5th Ave', addressLine2: null, city: 'Taguig', province: 'Metro Manila',
        postalCode: null, contactNumber: null, isActive: true, createdAtUtc: now, assignedStaffCount: 1, supportsPayAsYouOrder: true, supportsBillOut: false }
  )
}
export const resetState = () => Object.assign(state, seed())
/** Adds `n` extra active products (named "Item 001"...), used for the pagination checks. */
export const addProducts = (n) => {
  for (let i = 1; i <= n; i++) {
    state.products.push({ id: `px${String(i).padStart(3, '0')}`, name: `Item ${String(i).padStart(3, '0')}`, category: i % 2 ? 'Mains' : 'Drinks' })
  }
}

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()

const tableDto = (t) => ({ ...t, branchName: state.branches.find((b) => b.id === t.branchId)?.name ?? '', createdAtUtc: now, updatedAtUtc: now })
const groupDto = (g) => ({ ...clone(g), attachedProductCount: Object.values(state.attachments).filter((l) => l.some((a) => a.modifierGroupId === g.id)).length })

function resolve(branchId, productId) {
  const stations = state.stations.filter((s) => s.branchId === branchId)
  const active = stations.filter((s) => s.isActive)
  const row = state.assignments.find((a) => a.branchId === branchId && a.productId === productId)
  const st = row && stations.find((s) => s.id === row.stationId)
  if (st) return { stationId: st.id, stationName: st.name, state: st.isActive ? 'Assigned' : 'AssignedDisabled', source: 'Explicit' }
  if (active.length === 1) return { stationId: active[0].id, stationName: active[0].name, state: 'Assigned', source: 'SingleStationDefault' }
  return { stationId: null, stationName: null, state: 'Unassigned', source: 'None' }
}

const summary = (branchId) => {
  const active = state.stations.filter((s) => s.branchId === branchId && s.isActive)
  const rows = state.products.map((p) => ({ p, r: resolve(branchId, p.id) }))
  const explicit = state.assignments.filter((a) => a.branchId === branchId)
  return {
    activeStationCount: active.length, activeProductCount: state.products.length, explicitCount: explicit.length,
    assignedDisabledCount: rows.filter((x) => x.r.state === 'AssignedDisabled').length,
    unassignedCount: rows.filter((x) => x.r.state === 'Unassigned').length,
    relyingOnSingleStationDefaultCount: rows.filter((x) => x.r.source === 'SingleStationDefault').length,
  }
}

const readBody = (req) => new Promise((resolveBody) => {
  let data = ''
  req.on('data', (c) => (data += c))
  req.on('end', () => resolveBody(data ? JSON.parse(data) : {}))
})

const err = (code, message, status) => ({ status, body: { code, message, traceId: 'stub' } })
const ok = (body, status = 200) => ({ status, body })

/** Handles /api/resto/* and /api/branches/*; returns true when it answered. */
export async function handleResto(req, res, url, query) {
  const method = req.method
  if (!(url === '/api/branches' || url.startsWith('/api/resto/') || /^\/api\/branches\/[^/]+\/resto-service-types$/.test(url))) return false
  const isOwnerAdmin = state.role === 'Owner' || state.role === 'Admin'
  const isManagement = isOwnerAdmin || state.role === 'Manager'
  const send = (r) => { res.writeHead(r.status); res.end(JSON.stringify(r.body)) }
  // A response-less failure is simulated with a gateway timeout: destroying the socket would let Chrome silently retry the POST.
  const drop = () => send(err('GATEWAY_TIMEOUT', 'The server did not answer in time.', 504))

  const visibleBranches = () => (isOwnerAdmin ? state.branches : state.branches.filter((b) => b.id === 'b1'))
  const inScope = (branchId) => isOwnerAdmin || branchId === 'b1' // a Manager belongs to b1

  if (url === '/api/branches' && method === 'GET') { send(ok(clone(visibleBranches()))); return true }

  let m
  const body = method === 'GET' ? {} : await readBody(req)
  if (url.startsWith('/api/resto/') || /^\/api\/branches\/[^/]+\/resto-service-types$/.test(url)) {
    state.log.push(`${method} ${url}${query ? '?' + query : ''} ${Object.keys(body).length ? JSON.stringify(body) : ''}`.trim())
  }

  if (url.startsWith('/api/resto/') && (await handleOrders({ state, method, url, query, body, send, ok, err, resolve }))) return true

  const failure = (key) => {
    const mode = state.fail[key]
    if (!mode) return null
    if (mode !== 'late-network') delete state.fail[key]
    return mode
  }
  const applyFailure = (key) => {
    const mode = failure(key)
    if (mode === 'conflict') { send(err('RESTO_STATION_ASSIGNMENT_CONFLICT', 'Another assignment was saved at the same time, so nothing was changed. Try again.', 409)); return true }
    if (mode === 'network') { drop(); return true }
    if (mode === 'server') { send(err('INTERNAL_ERROR', 'An unexpected error occurred.', 500)); return true }
    return false
  }

  if ((m = url.match(/^\/api\/branches\/([^/]+)\/resto-service-types$/)) && method === 'PUT') {
    const b = state.branches.find((x) => x.id === m[1])
    if (!b || !inScope(b.id)) { send(err('BRANCH_FORBIDDEN', 'You can only work in your assigned branch.', 403)); return true }
    b.supportsPayAsYouOrder = !!body.supportsPayAsYouOrder
    b.supportsBillOut = !!body.supportsBillOut
    send(ok(clone(b))); return true
  }
  if (!url.startsWith('/api/resto/')) return false

  // ---- tables & stations ----
  for (const kind of ['tables', 'stations']) {
    const list = state[kind]
    const code = kind === 'tables' ? 'TABLE' : 'STATION'
    if (url === `/api/resto/${kind}` && method === 'GET') {
      if (kind === 'stations' && applyFailure('listStations')) return true
      const branchId = query.get('branchId')
      send(ok(list.filter((x) => !branchId || x.branchId === branchId).filter((x) => inScope(x.branchId)).map(tableDto))); return true
    }
    if (url === `/api/resto/${kind}` && method === 'POST') {
      if (!isManagement) { send(err('FORBIDDEN', 'forbidden', 403)); return true }
      if (!inScope(body.branchId)) { send(err('BRANCH_FORBIDDEN', 'You can only work in your assigned branch.', 403)); return true }
      if (kind === 'stations' && applyFailure('createStation')) return true
      if (list.some((x) => x.branchId === body.branchId && same(x.name, body.name))) {
        send(err(`RESTO_${code}_NAME_TAKEN`, 'A name conflict.', 409)); return true
      }
      const created = { id: `${kind[0]}${++state.seq}`, branchId: body.branchId, name: body.name.trim(), isActive: true }
      list.push(created)
      if (kind === 'stations' && state.fail.lateCreate) { delete state.fail.lateCreate; drop(); return true }
      send(ok(tableDto(created), 201)); return true
    }
    if ((m = url.match(new RegExp(`^/api/resto/${kind}/([^/]+)(?:/(deactivate|reactivate|impact))?$`)))) {
      const item = list.find((x) => x.id === m[1])
      if (!item || !inScope(item.branchId)) { send(err(`RESTO_${code}_NOT_FOUND`, 'not found', 404)); return true }
      if (!isManagement) { send(err('FORBIDDEN', 'forbidden', 403)); return true }
      if (m[2] === 'impact' && method === 'GET') {
        if (kind === 'tables') send(ok({ tableId: item.id, hasOpenOrder: item.id === 't1', openOrderId: item.id === 't1' ? 'o-1' : null }))
        else send(ok({ stationId: item.id, draftItemCount: 2, liveTicketCount: 3, assignedProductCount: state.assignments.filter((a) => a.stationId === item.id).length }))
        return true
      }
      if (m[2] && method === 'POST') { item.isActive = m[2] === 'reactivate'; send(ok(tableDto(item))); return true }
      if (!m[2] && method === 'PUT') {
        if (list.some((x) => x.id !== item.id && x.branchId === item.branchId && same(x.name, body.name))) {
          send(err(`RESTO_${code}_NAME_TAKEN`, 'A name conflict.', 409)); return true
        }
        item.name = body.name.trim(); send(ok(tableDto(item))); return true
      }
    }
  }

  // ---- modifier groups ----
  if (url === '/api/resto/modifier-groups' && method === 'GET') { send(ok(state.groups.map(groupDto))); return true }
  if (url === '/api/resto/modifier-groups' && method === 'POST') {
    if (!isOwnerAdmin) { send(err('FORBIDDEN', 'forbidden', 403)); return true }
    if (state.groups.some((g) => same(g.name, body.name))) { send(err('RESTO_MODIFIER_GROUP_NAME_TAKEN', 'dup', 409)); return true }
    const g = { id: `g${++state.seq}`, name: body.name.trim(), selectionType: body.selectionType, isActive: true,
      options: (body.options ?? []).map((o) => ({ id: `o${++state.seq}`, name: o.name, priceDelta: o.priceDelta, isActive: true })) }
    state.groups.push(g); send(ok(groupDto(g), 201)); return true
  }
  if ((m = url.match(/^\/api\/resto\/modifier-groups\/([^/]+)(?:\/(deactivate|reactivate|options)(?:\/([^/]+)(?:\/(deactivate|reactivate))?)?)?$/))) {
    const g = state.groups.find((x) => x.id === m[1])
    if (!g) { send(err('RESTO_MODIFIER_GROUP_NOT_FOUND', 'not found', 404)); return true }
    if (!isOwnerAdmin) { send(err('FORBIDDEN', 'forbidden', 403)); return true }
    if (!m[2] && method === 'PUT') {
      if (state.groups.some((x) => x.id !== g.id && same(x.name, body.name))) { send(err('RESTO_MODIFIER_GROUP_NAME_TAKEN', 'dup', 409)); return true }
      g.name = body.name.trim(); send(ok(groupDto(g))); return true
    }
    if ((m[2] === 'deactivate' || m[2] === 'reactivate') && method === 'POST') { g.isActive = m[2] === 'reactivate'; send(ok(groupDto(g))); return true }
    if (m[2] === 'options' && !m[3] && method === 'POST') {
      if (g.options.some((o) => same(o.name, body.name))) { send(err('RESTO_MODIFIER_OPTION_NAME_TAKEN', 'dup', 409)); return true }
      g.options.push({ id: `o${++state.seq}`, name: body.name.trim(), priceDelta: body.priceDelta, isActive: true }); send(ok(groupDto(g), 201)); return true
    }
    if (m[2] === 'options' && m[3]) {
      const o = g.options.find((x) => x.id === m[3])
      if (!o) { send(err('RESTO_MODIFIER_OPTION_NOT_FOUND', 'not found', 404)); return true }
      if (!m[4] && method === 'PUT') {
        if (g.options.some((x) => x.id !== o.id && same(x.name, body.name))) { send(err('RESTO_MODIFIER_OPTION_NAME_TAKEN', 'dup', 409)); return true }
        o.name = body.name.trim(); o.priceDelta = body.priceDelta; send(ok(groupDto(g))); return true
      }
      if (m[4] && method === 'POST') { o.isActive = m[4] === 'reactivate'; send(ok(groupDto(g))); return true }
    }
  }

  // ---- product attachments ----
  if ((m = url.match(/^\/api\/resto\/products\/([^/]+)\/modifier-groups$/))) {
    const product = state.products.find((p) => p.id === m[1])
    if (!product) { send(err('PRODUCT_NOT_FOUND', 'not found', 404)); return true }
    if (!isManagement) { send(err('FORBIDDEN', 'forbidden', 403)); return true }
    const dto = (a) => { const g = state.groups.find((x) => x.id === a.modifierGroupId); return { modifierGroupId: g.id, groupName: g.name, selectionType: g.selectionType, groupIsActive: g.isActive, isRequired: a.isRequired, displayOrder: a.displayOrder } }
    if (method === 'GET') { send(ok((state.attachments[product.id] ?? []).map(dto))); return true }
    if (method === 'PUT') {
      if (!isOwnerAdmin) { send(err('FORBIDDEN', 'forbidden', 403)); return true }
      const existing = state.attachments[product.id] ?? []
      for (const input of body.groups) {
        const g = state.groups.find((x) => x.id === input.modifierGroupId)
        if (!g || (!g.isActive && !existing.some((e) => e.modifierGroupId === g.id))) { send(err('RESTO_MODIFIER_GROUP_NOT_FOUND', 'inactive or unknown', 404)); return true }
      }
      state.attachments[product.id] = body.groups.map((x) => ({ ...x }))
      send(ok(state.attachments[product.id].map(dto))); return true
    }
  }

  // ---- station assignment ----
  if ((m = url.match(/^\/api\/resto\/branches\/([^/]+)\/(station-assignments(?:\/summary|\/bulk)?|products\/([^/]+)\/station)$/))) {
    const branchId = m[1]
    if (!isManagement) { send(err('FORBIDDEN', 'forbidden', 403)); return true }
    if (!inScope(branchId)) { send(err('BRANCH_FORBIDDEN', 'You can only work in your assigned branch.', 403)); return true }
    if (m[2] === 'station-assignments/summary') { send(ok(summary(branchId))); return true }
    if (m[2] === 'station-assignments' && method === 'GET') {
      const search = (query.get('search') ?? '').toLowerCase()
      const wanted = query.get('state')
      const page = Number(query.get('page') ?? 1)
      const size = Number(query.get('pageSize') ?? 20)
      const all = state.products
        .filter((p) => !search || p.name.toLowerCase().includes(search))
        .map((p) => ({ productId: p.id, productName: p.name, categoryName: p.category, ...resolve(branchId, p.id) }))
        .filter((r) => !wanted || r.state === wanted)
        .sort((a, b) => a.productName.localeCompare(b.productName))
      const items = all.slice((page - 1) * size, page * size)
      send(ok({ items, page, pageSize: size, totalCount: all.length, totalPages: all.length ? Math.ceil(all.length / size) : 0 })); return true
    }
    if (m[2] === 'station-assignments/bulk' && method === 'POST') {
      if (applyFailure('bulk')) return true
      const st = state.stations.find((s) => s.id === body.stationId)
      if (!st) { send(err('RESTO_STATION_NOT_FOUND', 'not found', 404)); return true }
      if (st.branchId !== branchId) { send(err('RESTO_STATION_BRANCH_MISMATCH', 'mismatch', 400)); return true }
      if (!st.isActive) { send(err('RESTO_STATION_INACTIVE', 'inactive', 400)); return true }
      let n = 0
      for (const p of state.products) {
        if (!state.assignments.some((a) => a.branchId === branchId && a.productId === p.id)) { state.assignments.push({ branchId, productId: p.id, stationId: st.id }); n++ }
      }
      send(ok({ assignedCount: n })); return true
    }
    if (m[3] && method === 'PUT') {
      if (applyFailure('setStation')) return true
      const product = state.products.find((p) => p.id === m[3])
      if (!product) { send(err('PRODUCT_NOT_FOUND', 'not found', 404)); return true }
      const existing = state.assignments.findIndex((a) => a.branchId === branchId && a.productId === product.id)
      if (body.stationId === null) { if (existing >= 0) state.assignments.splice(existing, 1) }
      else {
        const st = state.stations.find((s) => s.id === body.stationId)
        if (!st) { send(err('RESTO_STATION_NOT_FOUND', 'not found', 404)); return true }
        if (st.branchId !== branchId) { send(err('RESTO_STATION_BRANCH_MISMATCH', 'mismatch', 400)); return true }
        if (!st.isActive) { send(err('RESTO_STATION_INACTIVE', 'inactive', 400)); return true }
        if (existing >= 0) state.assignments[existing].stationId = st.id
        else state.assignments.push({ branchId, productId: product.id, stationId: st.id })
      }
      send(ok({ productId: product.id, productName: product.name, categoryName: product.category, ...resolve(branchId, product.id) })); return true
    }
  }

  return false
}
