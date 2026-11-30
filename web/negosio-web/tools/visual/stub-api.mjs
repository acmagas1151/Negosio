import http from 'node:http'
import { API_PORT } from './config.mjs'
import { addProducts, addSecondBranch, handleResto, resetState, state as restoState } from './stub-resto.mjs'

// Fixtures for the Retail screens Stage 1 could affect (shared Modal/Badge/index.css) plus the Stage 1 screens.
// Everything is static and uses fixed timestamps so screenshots are deterministic.

const summary = (origin) => ({
  id: origin === 'Resto' ? 'resto-1' : 'retail-1',
  saleNumber: origin === 'Resto' ? 'MAIN-000043' : 'MAIN-000042',
  branchId: 'b1', branchName: 'Main Branch', cashierUserId: 'u1', cashierName: 'Ace Agas', itemCount: 1, grandTotal: 220,
  status: 'Completed', paymentSummary: 'Cash', createdAtUtc: '2026-10-17T05:30:00Z',
})

const sale = (origin) => ({
  sale: summary(origin),
  registerSessionId: 's1', subtotal: 220, discountTotal: 0, taxTotal: 0, deliveryCharge: 0, amountPaid: 220, changeDue: 0,
  completedAtUtc: '2026-10-17T05:30:00Z',
  items: [{ id: 'i1', productVariantId: 'v1', productName: 'Chicken Inasal', variantName: null, sku: 'SKU-1', barcode: null,
    unitPrice: 220, quantity: 1, grossAmount: 220, discountAmount: 0, taxAmount: 0, netAmount: 220, costPriceSnapshot: null,
    returnedQuantity: 0, deliveryRequiredQuantity: 0, pickupRequiredQuantity: 0, modifiers: [] }],
  payments: [{ id: 'p1', method: 'Cash', amount: 220, referenceNumber: null, receivedAmount: 220, changeAmount: 0 }],
  returns: [], voidedByUserId: null, voidedByName: null, approvedByUserId: null, approvedByName: null, voidReason: null,
  voidedAtUtc: null, canVoid: true, voidIneligibilityCode: null, origin,
})

const paged = (items) => ({ items, page: 1, pageSize: items.length || 20, totalCount: items.length, totalPages: items.length ? 1 : 0 })

const cashier = {
  id: 'c1', kind: 'Member', firstName: 'Cara', lastName: 'Cashier', email: 'cara@example.com', role: 'Cashier', status: 'Active',
  joinedAtUtc: '2026-10-01T00:00:00Z', invitedAtUtc: null, expiresAtUtc: null, invitedByName: null, branchId: 'b1',
  branchName: 'Main Branch', salesVoid: false, salesReturn: false, discountApply: true, cashDrawerOpen: false,
  fulfillmentCancel: false, cashMovement: false,
  // Resto grants that the pre-fix modal would silently revoke on any save.
  restoItemVoid: true, restoOrderCancel: false, restoUnpaidClose: true,
}

const product = (n, name, cat, price) => ({
  id: `p${n}`, categoryId: 'cat1', categoryName: cat, name, description: null, trackInventory: true, isActive: true,
  hasVariants: false, variantCount: 1, sku: `SKU-${n}`, barcode: null, minCostPrice: 100, maxCostPrice: 100,
  minSellingPrice: price, maxSellingPrice: price, createdAtUtc: '2026-10-01T00:00:00Z', updatedAtUtc: '2026-10-01T00:00:00Z',
})

const overview = {
  fromUtc: '2026-10-16T16:00:00Z', toUtc: '2026-10-17T16:00:00Z',
  kpis: { grossSales: 1200, discounts: 60, tax: 0, netSales: 1140, returns: 0, netCollected: 1140, completedTransactions: 6,
    averageTransactionValue: 190, totalItemsSold: 14, voidedSalesCount: 1, voidedSalesValue: 220, returnsCount: 0 },
  comparison: { grossSalesChangePercent: 12.5, netSalesChangePercent: 10, transactionsChangePercent: 0, averageTransactionChangePercent: 5, returnsChangePercent: null },
  trendIsHourly: true,
  trend: Array.from({ length: 24 }, (_, h) => ({ bucketLabel: `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`,
    bucketStartUtc: '2026-10-17T00:00:00Z', netSales: h >= 8 && h <= 20 ? 100 + h * 5 : 0, transactions: h >= 8 && h <= 20 ? 1 : 0 })),
  paymentMethods: [{ method: 'Cash', amount: 900, paymentCount: 5, percentage: 78.9 }, { method: 'Card', amount: 240, paymentCount: 2, percentage: 21.1 }],
}

let lastPermissionsBody = null
const unknown = []
const exportState = { mode: 'ok', log: [] }

http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS')
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
  res.setHeader('Content-Type', 'application/json')
  const send = (body, code = 200) => { res.writeHead(code); res.end(JSON.stringify(body)) }
  const url = req.url.split('?')[0]

  if (await handleResto(req, res, url, new URL(req.url, 'http://stub').searchParams)) return
  if (url === '/__ready') return send({ ok: true })
  // Stage 3 controls: switch the signed-in role, reset the setup fixtures, inject a one-off failure, read the request log.
  let ctl
  if ((ctl = url.match(/^\/__role\/(\w+)$/))) { restoState.role = ctl[1]; return send({ role: restoState.role }) }
  if ((ctl = url.match(/^\/__products\/(\d+)$/))) { addProducts(Number(ctl[1])); return send({ ok: true }) }
  if ((ctl = url.match(/^\/__business\/(\w+)$/))) { restoState.businessType = ctl[1]; return send({ ok: true }) }
  if (url === '/__no-session') { restoState.noSession = true; return send({ ok: true }) }
  if ((ctl = url.match(/^\/__stock\/(\w+)\/(-?\d+)$/))) { restoState.stock[ctl[1]] = Number(ctl[2]); return send({ ok: true }) }
  if ((ctl = url.match(/^\/__station\/(\w+)\/(on|off)$/))) { const st = restoState.stations.find((x) => x.id === ctl[1]); if (st) st.isActive = ctl[2] === 'on'; return send({ ok: true }) }
  if ((ctl = url.match(/^\/api\/sales\/(sale-\d+)$/))) { const sl = restoState.sales.find((x) => x.id === ctl[1]); if (!sl) return send({ code: 'SALE_NOT_FOUND', message: 'no', traceId: 'stub' }, 404); return send({ ...sale('Resto'), sale: { ...summary('Resto'), id: sl.id, saleNumber: sl.saleNumber, grandTotal: sl.grandTotal } }) }
  if (url === '/__release-all') { for (const o of restoState.orders) if (o.status === 'Settled') for (const r of o.rounds) if (r.status === 'Draft') { r.status = 'Released'; r.releasedAtUtc = new Date().toISOString(); r.items.forEach((i) => { i.kitchenStatus = 'Pending' }); o.version++ } return send({ ok: true }) }
  if (url === '/__sales') return send(restoState.sales)
  if (url === '/__orders') return send(restoState.orders.map((o) => ({ id: o.id, status: o.status, version: o.version, rounds: o.rounds.length, saleId: o.saleId ?? null, roundStatus: o.rounds[0]?.status ?? null, items: o.rounds.flatMap((r) => r.items).map((i) => ({ id: i.id, name: i.productName, qty: i.quantity, voided: !!i.voidedAtUtc, gross: i.grossAmount })) })))
  if (url === '/__second-branch') { addSecondBranch(); return send({ ok: true }) }
  if (url === '/__reset') { resetState(); return send({ ok: true }) }
  if ((ctl = url.match(/^\/__fail\/(\w+)\/([\w-]+)$/))) { restoState.fail[ctl[1]] = ctl[2]; return send({ ok: true }) }
  if (url === '/__log') return send(restoState.log)
  if (url === '/__state') return send({ stations: restoState.stations, assignments: restoState.assignments, branches: restoState.branches })
  if (url === '/__last-permissions') return send(lastPermissionsBody)
  if (url === '/__unknown') return send(unknown)
  if (url === '/api/auth/me') {
    return send({ id: 'u1', tenantId: 't1', tenantName: "Bruno's Cafe", businessType: restoState.businessType, firstName: 'Ace', lastName: 'Agas', email: 'o@x.com', role: restoState.role })
  }
  if (url === '/api/sales' && req.method === 'GET') {
    const search = new URL(req.url, 'http://stub').searchParams.get('search')
    const all = [summary('Retail'), summary('Resto')]
    return send(paged(search ? all.filter((s) => s.saleNumber.includes(search)) : all))
  }
  if (/^\/api\/sales\/[^/]+\/returns$/.test(url) && req.method === 'GET') return send([])
  if (url === '/api/pos/context') {
    return send({ branchId: 'b1', branchName: 'Main Branch', canPickBranch: false, branches: [{ id: 'b1', name: 'Main Branch', code: 'MAIN' }] })
  }
  if (url === '/api/pos/registers') {
    return send([{ id: 'r1', name: 'Main Counter', code: 'R1', isActive: true,
      openSession: { sessionId: 's1', openedByUserId: 'u1', openedByName: 'Ace Agas', mine: true } }])
  }
  if (url === '/api/register-sessions/current') {
    if (restoState.noSession) return send({ code: 'REGISTER_SESSION_NOT_FOUND', message: 'No open register session.', traceId: 'stub' }, 404)
    return send({ id: 's1', branchId: 'b1', registerId: 'r1', registerName: 'Main Counter', status: 'Open', openedByUserId: 'u1',
      openedByName: 'Ace Agas', openedAtUtc: '2026-10-17T00:00:00Z', closedAtUtc: null, openingCash: 1000, closingCash: null,
      expectedCash: null, cashDifference: null, grossCashSales: null, voidedCashSales: null, refundCashOut: null, cashIn: null, cashOut: null })
  }
  if (url === '/api/pos/catalog') {
    return send(paged([{ productId: 'p1', productVariantId: 'v1', productName: 'Chicken Inasal', variantName: null, sku: 'SKU-1',
      barcode: null, sellingPrice: 220, quantityAvailable: 20, trackInventory: true, isAvailable: true }]))
  }
  if (url === '/api/sales/retail-1') return send(sale('Retail'))
  if (url === '/api/sales/resto-1') return send(sale('Resto'))
  if (/^\/api\/sales\/[^/]+\/fulfillment$/.test(url)) {
    return send({ saleId: 'x', fulfillmentStatus: 'TakeNow', deliveryCharge: 0, activeSchedule: null, deliveries: [], pickups: [], conversions: [] })
  }
  if (url === '/api/staff' && req.method === 'GET') return send([cashier])
  if (url === '/api/staff/c1/permissions' && req.method === 'PUT') {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => { lastPermissionsBody = JSON.parse(data); send({ ...cashier, ...lastPermissionsBody }) })
    return
  }
  if (url === '/api/settings/tax') return send({ taxRatePercent: 0, pricesIncludeTax: false })
  if (url === '/api/dashboard') {
    return send({ tenant: { id: 't1', name: "Bruno's Cafe", businessType: 'FoodAndBeverage' }, branchCount: 1, userCount: 3, totalProducts: 3,
      activeCategories: 1, lowStockItems: 0, todaysSales: 1140, todaysTransactions: 6, averageTransactionValue: 190 })
  }
  if (url === '/api/categories') {
    return send(paged([{ id: 'cat1', name: 'Mains', description: null, isActive: true, productCount: 3, createdAtUtc: '2026-10-01T00:00:00Z', updatedAtUtc: '2026-10-01T00:00:00Z' }]))
  }
  if (url === '/api/products') return send(paged([product(1, 'Chicken Inasal', 'Mains', 220), product(2, 'Pork Sisig', 'Mains', 180), product(3, 'Halo-halo', 'Desserts', 120)]))
  if (url === '/api/registers') return send(paged([]))
  if (url === '/api/reports/overview') return send(overview)
  if (url === '/api/reports/top-products') {
    return send([{ productVariantId: 'v1', productName: 'Chicken Inasal', variantName: null, sku: 'SKU-1', categoryName: 'Mains', quantitySold: 6, salesAmount: 1320 }])
  }
  if (url === '/api/reports/categories') return send([{ categoryId: 'cat1', categoryName: 'Mains', quantitySold: 14, salesAmount: 1140, percentageOfSales: 100 }])

  // ---- Report exports (STUB): returns a tiny placeholder body with the real headers; /__export/<mode> switches
  // between ok | slow | toolarge | changed | busy | network, /__export-log lists the export requests received. ----
  if ((ctl = url.match(/^\/__export\/(\w+)$/))) { exportState.mode = ctl[1]; return send({ ok: true }) }
  if (url === '/__export-log') return send(exportState.log)
  if (url.startsWith('/api/reports/exports/')) {
    exportState.log.push(req.url)
    const q = new URL(req.url, 'http://stub').searchParams
    const respond = () => {
      if (exportState.mode === 'toolarge') return send({ code: 'EXPORT_TOO_LARGE', message: 'This export has 25,312 rows; the Excel limit is 20,000. Choose a shorter date range or narrower filters.', traceId: 'stub' }, 422)
      if (exportState.mode === 'changed') return send({ code: 'EXPORT_DATA_CHANGED', message: 'The report data changed while the export was being prepared. Please try again.', traceId: 'stub' }, 409)
      if (exportState.mode === 'busy') return send({ code: 'EXPORT_BUSY', message: 'Other exports are being prepared right now. Please try again in a moment.', traceId: 'stub' }, 503)
      if (exportState.mode === 'network') { req.socket.destroy(); return }
      const kind = url.split('/').pop()
      const format = q.get('format')
      const name = `Negosio_${kind[0].toUpperCase()}${kind.slice(1)}_${q.get('fromDate')}_to_${q.get('toDate')}.${format}`
      res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      res.setHeader('Content-Disposition', `attachment; filename=${name}; filename*=UTF-8''${name}`)
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition')
      res.writeHead(200)
      res.end('stub-file')
    }
    if (exportState.mode === 'slow') { setTimeout(respond, 2500); return }
    return respond()
  }
  if (url === '/api/reports/deliveries') {
    return send({ page: paged([]), totals: { totalSchedules: 0, distinctSalesCount: 0, freeDeliverySalesCount: 0, chargedDeliverySalesCount: 0, totalDeliveryCharges: 0, averageDeliveryChargePerSale: 0 } })
  }
  if (url === '/api/reports/pickup') return send({ page: paged([]), totals: { totalSchedules: 0, distinctSalesCount: 0 } })
  if (url === '/api/reports/delivery-fulfillment') return send({ page: paged([]), totals: { totalSales: 0, totalDeliveryCharges: 0 } })

  unknown.push(`${req.method} ${req.url}`)
  console.log('UNSTUBBED', req.method, req.url)
  send({ code: 'NOT_FOUND', message: 'not stubbed', traceId: 'stub' }, 404)
}).listen(API_PORT, () => console.log(`visual stub api on ${API_PORT}`))
