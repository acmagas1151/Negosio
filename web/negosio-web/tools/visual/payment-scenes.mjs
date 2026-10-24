import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Stage 4b (settlement, payment-attempt persistence, kitchen-release recovery) browser checks against the STUB API only.
// They prove the UI keeps the original settlement key and frozen request while an attempt is unresolved, and that wording
// states only what is known. They are NOT real-API acceptance. Every check is strict.
// Usage: node tools/visual/serve.mjs tools/visual/payment-scenes.mjs <outDir>
const outDir = process.argv[2]
const results = []
const expect = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}
const TEAL = '#0f766e'
const BLUE = '#2563eb'
const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'

const control = async (path) => (await fetch(`${API}${path}`)).json()
const reset = async (role = 'Owner') => {
  await control('/__reset')
  await control(`/__role/${role}`)
}
const log = () => control('/__log')
const orders = () => control('/__orders')
const salesCount = async () => (await control('/__sales')).length
const bodyText = (entry) => entry.slice(entry.indexOf(' {') + 1)
const bodyOf = (entry) => JSON.parse(bodyText(entry))
const pathOf = (e) => e.split(' ')[1].split('?')[0]
const only = (entries, method, re) => entries.filter((e) => e.startsWith(method + ' ') && re.test(pathOf(e)))
const SETTLE = /^\/api\/resto\/orders\/[^/]+\/settle$/
const RELEASE = /^\/api\/resto\/orders\/[^/]+\/rounds\/[^/]+\/release$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PENDING_COPY = 'Kitchen release is pending. Automatic release will retry; you can also release it now.'

const api = async (path, method = 'GET', body) => {
  const res = await fetch(`${API}${path}`, { method, body: body ? JSON.stringify(body) : undefined })
  return res.json()
}
async function paidOrderViaApi(productId = 'p2') {
  const o = await api('/api/resto/orders', 'POST', { serviceType: 'PayAsYouOrder', registerSessionId: 's1', branchId: 'b1', tableId: null, displayLabel: null })
  let r = await api(`/api/resto/orders/${o.id}/rounds`, 'POST', { expectedRowVersion: o.rowVersion })
  r = await api(`/api/resto/orders/${o.id}/items`, 'POST', { expectedRowVersion: r.rowVersion, roundId: r.rounds[0].id, productVariantId: `v-${productId}`, quantity: 1, stationId: 's1', modifierOptionIds: [], discount: null, approval: null, kitchenNote: null })
  await api(`/api/resto/orders/${o.id}/settle`, 'POST', { expectedRowVersion: r.rowVersion, settlementRequestId: crypto.randomUUID(), registerSessionId: 's1', payments: [{ method: 'Cash', receivedAmount: 1000 }] })
  return o.id
}

let page
try {
  page = await launch(outDir)
  await page.seedToken()

  const body = () => page.ev('document.body.innerText')
  const dialogText = () => page.ev(`document.querySelector('[role=dialog]')?.innerText ?? ''`)
  const dialogOpen = () => page.ev(`!!document.querySelector('[role=dialog]')`)
  const cartText = () => page.ev(`document.querySelector('[data-testid=cart]')?.innerText ?? ''`)
  const paidText = () => page.ev(`document.querySelector('[data-testid=paid-panel]')?.innerText ?? ''`)
  const menuButton = (name) => `[...document.querySelectorAll('[data-testid=menu-grid] button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(name)})`
  const setDialogField = (selector, value) => page.ev(`(() => { const el = document.querySelector('[role=dialog] ${selector}'); if (!el) return false; const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  const setDialogSelect = (selector, value) => page.ev(`(() => { const el = document.querySelector('[role=dialog] ${selector}'); if (!el) return false; const set = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  const clickDialog = (text) => page.clickWithin('[role=dialog]', text)
  const dialogButtons = () => page.ev(`[...document.querySelectorAll('[role=dialog] button')].filter((b) => !b.disabled).map((b) => b.textContent.trim()).filter(Boolean)`)
  const waitCartLines = (n) => page.waitFor(`document.querySelectorAll('[data-testid=cart-line]').length === ${n}`, 6000)
  const waitPaid = () => page.waitFor(`document.querySelector('[data-testid=paid-panel]')`, 9000)
  const settleRecord = () => page.ev(`(() => { const e = Object.entries(localStorage).find(([k]) => k.startsWith('negosio.resto.settle.v1')); return e ? JSON.parse(e[1]) : null })()`)

  async function pickAndAdd(name) {
    const ok = await page.ev(`(() => { const b = ${menuButton(name)}; if (!b || b.disabled) return false; b.click(); return true })()`)
    if (!ok) return false
    await page.waitFor(`document.querySelector('[role=dialog]')`)
    await page.clickWithin('[role=dialog]', 'Add to order')
    return true
  }
  async function fresh(role = 'Owner', items = ['Pork Sisig']) {
    await reset(role)
    await page.ev(`Object.keys(localStorage).filter((k) => k.startsWith('negosio.resto.')).forEach((k) => localStorage.removeItem(k)); sessionStorage.clear()`)
    await page.goto('/restaurant/counter')
    await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
    let n = 0
    for (const name of items) {
      await pickAndAdd(name)
      n++
      await waitCartLines(n)
    }
  }
  const openPay = async () => {
    await page.clickWithin('[data-testid=cart]', 'Pay')
    await page.waitFor(`document.querySelector('[role=dialog]')`, 6000)
  }
  const openUnknown = async () => {
    await page.clickText('Open payment')
    await page.waitFor(`document.querySelector('[role=dialog]')`, 6000)
  }
  const payCash = async (amount) => {
    await setDialogField('input[name=amount-0]', amount)
    await clickDialog('Take payment')
  }
  const dialogState = () => page.ev(`(() => {
    const d = document.querySelector('[role=dialog]'); if (!d) return { open: false }
    const all = [...d.querySelectorAll(${JSON.stringify(FOCUSABLE)})]
    const items = all.filter((el) => el.type !== 'radio')
    return { open: true, n: items.length, i: items.indexOf(document.activeElement), inside: d.contains(document.activeElement) }
  })()`)

  // ================= A. Cash, change, and the paid / kitchen rows =================
  await fresh('Owner', ['Pork Sisig'])
  await openPay()
  expect('A: the dialog shows the SERVER total as the amount due (₱180.00)', (await page.ev(`document.querySelector('[data-testid=amount-due]')?.innerText ?? ''`)).includes('₱180.00'))
  expect('A: Take payment is disabled until the tender covers the total', (await page.ev(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Take payment')?.disabled`)) === true)
  await setDialogField('input[name=amount-0]', '100')
  expect('A: a short tender shows what is still to pay', (await page.ev(`document.querySelector('[data-testid=tender-summary]')?.innerText ?? ''`)).includes('₱80.00'))
  await setDialogField('input[name=amount-0]', '200')
  expect('A: change is previewed (₱20.00)', (await page.ev(`document.querySelector('[data-testid=change-due]')?.innerText`)) === '₱20.00')
  await page.shot('payment-dialog-1280x800')
  await clickDialog('Take payment')
  await waitPaid()
  const settles = only(await log(), 'POST', SETTLE)
  expect('A: exactly one settle request', settles.length === 1)
  const sb = bodyOf(settles[0])
  expect('A: it carries a fresh UUID key, the caller session, the order version and cash received - and no totals', UUID.test(sb.settlementRequestId) && sb.registerSessionId === 's1' && typeof sb.expectedRowVersion === 'string' && JSON.stringify(sb.payments) === JSON.stringify([{ method: 'Cash', receivedAmount: 200 }]) && !('grandTotal' in sb) && !('total' in sb), JSON.stringify(sb))
  const paid = await paidText()
  expect('A: Paid shows the sale number and the change due', paid.includes('Paid — Sale MAIN-000101') && (await page.ev(`document.querySelector('[data-testid=paid-change]')?.innerText`)) === '₱20.00')
  expect('A: the kitchen row is separate and uses the agreed wording', (await page.ev(`document.querySelector('[data-testid=release-pending-copy]')?.innerText`)) === PENDING_COPY)
  expect('A: the saved attempt is gone once the payment is confirmed', (await settleRecord()) === null)
  expect('A: the cart and menu are no longer editable', await page.ev(`!document.querySelector('[data-testid=cart]') && [...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled)`))
  await page.shot('paid-1280x800')
  // release
  const beforeRelease = (await log()).length
  await page.clickText('Release now')
  await page.waitFor(`document.querySelector('[data-testid=release-done-copy]')`, 6000)
  const afterLog = (await log()).slice(beforeRelease)
  const relIdx = afterLog.findIndex((e) => e.startsWith('POST') && RELEASE.test(pathOf(e)))
  expect('A: releasing reads the settled order first and then releases with that fresh version', relIdx > 0 && afterLog[relIdx - 1].startsWith('GET /api/resto/orders/ord-1') && typeof bodyOf(afterLog[relIdx]).expectedRowVersion === 'string')
  const doneCopy = await page.ev(`document.querySelector('[data-testid=release-done-copy]')?.innerText`)
  expect('A: released wording does not claim the kitchen has seen it', doneCopy.includes('does not confirm the kitchen has seen it') && !/acknowledged by|received by/i.test(doneCopy))
  expect('A: the Paid heading is unchanged by the release', (await paidText()).includes('Paid — Sale MAIN-000101'))
  await page.clickText('New order')
  await page.waitFor(`document.querySelector('[data-testid=cart]')`, 4000)
  expect('A: New order returns to an empty cart', (await cartText()).includes('Tap a menu item'))

  // ================= B. Split tender =================
  await fresh('Owner', ['Pork Sisig'])
  await openPay()
  await setDialogSelect('select[name=method-0]', 'Card')
  await setDialogField('input[name=amount-0]', '100')
  await setDialogField('input[name=reference-0]', 'A1B2')
  await page.clickWithin('[role=dialog]', 'Add another payment')
  await setDialogField('input[name=amount-1]', '100')
  expect('B: card 100 + cash 100 on 180 gives ₱20.00 change', (await page.ev(`document.querySelector('[data-testid=change-due]')?.innerText`)) === '₱20.00')
  await clickDialog('Take payment')
  await waitPaid()
  const b = bodyOf(only(await log(), 'POST', SETTLE)[0])
  expect('B: both payments are sent, card with its reference, cash as received', JSON.stringify(b.payments) === JSON.stringify([{ method: 'Card', amount: 100, referenceNumber: 'A1B2' }, { method: 'Cash', receivedAmount: 100 }]), JSON.stringify(b.payments))

  // ================= C. Stock: not provable, so the SAME key and payload are kept =================
  await fresh('Cashier', ['Pork Sisig'])
  await control('/__stock/p2/0')
  await openPay()
  await page.waitFor(`document.querySelector('[data-testid=stock-warning]')`, 6000)
  const sw = await page.ev(`document.querySelector('[data-testid=stock-warning]')?.innerText`)
  expect('C: the pre-pay check warns about the shortage, naming the item', sw.includes('Pork Sisig') && sw.includes('short by 1'))
  expect('C: a Cashier is told to ask a manager, with no stock link', sw.includes('Ask a manager to adjust stock') && !(await page.ev(`!!document.querySelector('[role=dialog] a[href="/inventory"]')`)))
  await setDialogField('input[name=amount-0]', '200')
  expect('C: the warning does not block - Take payment is enabled once the tender covers the total', (await page.ev(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Take payment')?.disabled`)) === false)
  await clickDialog('Take payment')
  await page.waitFor(`document.querySelector('[data-testid=held-help]')`, 6000)
  const c1 = await dialogText()
  expect('C: the refusal says "not taken YET", why, and that the same request could still be processed', c1.includes('Payment not taken yet') && c1.includes('not enough stock') && c1.includes('could still be processed') && c1.includes('do not take payment again'), JSON.stringify(c1))
  expect('C: a Cashier is told to ask a manager or remove the item', c1.includes('Ask a manager to adjust stock, or remove the item.'))
  expect('C: nothing was recorded server-side', (await orders())[0].status === 'Open' && (await salesCount()) === 0)
  const heldRec = await settleRecord()
  expect('C: the key and the frozen payload are KEPT, marked on hold', heldRec && heldRec.state === 'held' && UUID.test(heldRec.request.settlementRequestId))
  expect('C: the tender is NOT editable and no new payment can be built while the request is on hold', (await page.ev(`!document.querySelector('[role=dialog] [data-testid=tender]')`)) && JSON.stringify(await dialogButtons()) === JSON.stringify(['Close', 'Check status', 'Retry the same payment']))
  await control('/__stock/p2/5')
  await clickDialog('Retry the same payment')
  await waitPaid()
  const cs = only(await log(), 'POST', SETTLE)
  expect('C: after stock is restored the IDENTICAL request (same key, same payload) is what succeeds', cs.length === 2 && bodyText(cs[0]) === bodyText(cs[1]) && (await salesCount()) === 1)

  // C2: changing the order is what ends a held request (the version moves past it)
  await fresh('Cashier', ['Pork Sisig', 'Halo-halo'])
  await control('/__stock/p2/0')
  await openPay()
  await payCash('500')
  await page.waitFor(`document.querySelector('[data-testid=held-help]')`, 6000)
  const keyHeld = (await settleRecord()).request.settlementRequestId
  await page.key('Escape')
  expect('C2: the cart stays editable while a payment request is on hold, and the banner says so', (await page.ev(`!!document.querySelector('[data-testid=payment-unknown-banner]')`)) && (await cartText()).includes('Payment on hold — open'))
  await page.clickWithin('[data-testid=cart]', 'Remove Pork Sisig')
  await page.waitFor(`document.querySelectorAll('[data-testid=cart-line]').length === 1`, 6000)
  await page.waitFor(`!document.querySelector('[data-testid=payment-unknown-banner]')`, 6000)
  expect('C2: the first edit ends the held request, and the cashier is told it can no longer be processed', (await settleRecord()) === null && (await body()).includes('can no longer be processed'))
  await openPay()
  expect('C2: the tender is editable again', await page.ev(`!!document.querySelector('[role=dialog] [data-testid=tender]')`))
  await payCash('500')
  await waitPaid()
  const c2 = only(await log(), 'POST', SETTLE)
  expect('C2: the next payment uses a NEW key', c2.length === 2 && bodyOf(c2[1]).settlementRequestId !== keyHeld)

  // an Owner gets the link
  await fresh('Owner', ['Pork Sisig'])
  await control('/__stock/p2/0')
  await openPay()
  await page.waitFor(`document.querySelector('[data-testid=stock-warning]')`, 6000)
  expect('C: an Owner gets a link to adjust stock', await page.ev(`!!document.querySelector('[role=dialog] a[href="/inventory"]')`))
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=held-help]')`, 6000)
  expect('C: an Owner is pointed to Inventory', (await dialogText()).includes('Adjust stock in Inventory.'))

  // C4: ONLY a confirmed server edit ends a held request
  await fresh('Owner', ['Pork Sisig'])
  await control('/__stock/p2/0')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=held-help]')`, 6000)
  const c4Key = (await settleRecord()).request.settlementRequestId
  expect('C4: the held help says the request ends only when the server confirms a change', (await dialogText()).includes('ends only when the server confirms a change'))
  await page.key('Escape')
  // (a) opening and closing dialogs, reloading, and looking the order up change nothing
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=payment-unknown-banner]')`, 8000)
  expect('C4a: a reload keeps the held request (same key)', (await settleRecord())?.request.settlementRequestId === c4Key && (await settleRecord())?.state === 'held')
  // (b) an edit the server REFUSES does not end it
  await page.ev(`(() => { const b = ${menuButton('Halo-halo')}; if (b && !b.disabled) b.click() })()`)
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  await control('/__station/s1/off')
  await page.clickWithin('[role=dialog]', 'Add to order')
  await page.waitFor(`document.querySelector('[data-testid=counter-notices]')?.innerText.includes('Kitchen stations changed')`, 6000)
  const afterRefused = await settleRecord()
  expect('C4b: an edit the server refuses (changed kitchen stations) leaves the held request untouched', afterRefused?.state === 'held' && afterRefused.request.settlementRequestId === c4Key && (await orders())[0].items.length === 1)
  await control('/__station/s1/on')
  const before = afterRefused.request.expectedRowVersion
  // (c) an edit with NO ANSWER does not end it - nothing is confirmed yet
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=payment-unknown-banner]')`, 8000)
  await control('/__fail/addItem/down')
  await page.ev(`(() => { const b = ${menuButton('Halo-halo')}; b.click() })()`)
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  await page.clickWithin('[role=dialog]', 'Add to order')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  const midRec = await settleRecord()
  expect('C4c: an edit that got no answer leaves the held request untouched (nothing is confirmed)', midRec?.state === 'held' && midRec.request.settlementRequestId === c4Key && midRec.request.expectedRowVersion === before)
  expect('C4c: and the cashier is not told the payment request is dead', !(await body()).includes('The server confirmed a change to the order'))
  // (d) once the server confirms the edit, the request is dead
  await control('/__fail/addItem/clear')
  await page.clickText('Check again')
  await page.waitFor(`!document.querySelector('[data-testid=uncertain-write]')`, 8000)
  await page.waitFor(`!document.querySelector('[data-testid=payment-unknown-banner]')`, 8000)
  expect('C4d: when the server confirms the edit the held request is cleared and the cashier is told why', (await settleRecord()) === null && (await body()).includes('The server confirmed a change to the order'))
  expect('C4d: no settle request was ever sent for it again, and no sale exists', only(await log(), 'POST', SETTLE).length === 1 && (await salesCount()) === 0)

  // C4e: an edit whose ANSWER was lost but that DID apply: only the server-read newer version ends the request
  await fresh('Owner', ['Pork Sisig'])
  await control('/__stock/p2/0')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=held-help]')`, 6000)
  await page.key('Escape')
  await control('/__fail/addItem/late')
  await page.ev(`(() => { const b = ${menuButton('Halo-halo')}; b.click() })()`)
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  await page.clickWithin('[role=dialog]', 'Add to order')
  await page.waitFor(`!document.querySelector('[data-testid=payment-unknown-banner]')`, 10000)
  expect('C4e: after the server read shows the newer version the held request is cleared (confirmed by the server, not assumed)', (await settleRecord()) === null && (await orders())[0].items.length === 2)

  // C3: a refusal this client does not know is also held, never discarded
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/forbidden')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=held-help]')`, 6000)
  expect('C3: an unfamiliar refusal keeps the key and payload on hold', (await settleRecord())?.state === 'held' && (await dialogText()).includes('could still be processed'))
  await clickDialog('Retry the same payment')
  await waitPaid()
  const c3 = only(await log(), 'POST', SETTLE)
  expect('C3: once the cause is gone the identical request succeeds', c3.length === 2 && bodyText(c3[0]) === bodyText(c3[1]))

  // ================= D. Lost answer: the same key and request, resent identically =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/late')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]') && document.querySelector('[role=dialog]')?.innerText.includes('Payment status unknown')`, 8000)
  const dState = await dialogText()
  expect('D: says the status is unknown and not to pay again - and nothing about success', dState.includes('Payment status unknown') && dState.includes('Do not take payment again') && !/\bPaid\b — Sale/.test(await body()))
  expect('D: wording does not claim the payment failed', !/\bfailed\b/i.test(dState))
  expect('D: the tender inputs are gone; the sent payment is shown read-only', (await page.ev(`!document.querySelector('[role=dialog] [data-testid=tender]')`)) && dState.includes('Payment sent') && dState.includes('₱200.00'))
  expect('D: only Close, Check status and Retry the same payment are offered', JSON.stringify(await dialogButtons()) === JSON.stringify(['Close', 'Check status', 'Retry the same payment']), JSON.stringify(await dialogButtons()))
  const rec1 = await settleRecord()
  expect('D: the attempt was saved with its key before the answer was lost', rec1 && rec1.state === 'unresolved' && UUID.test(rec1.request.settlementRequestId))
  await clickDialog('Retry the same payment')
  await waitPaid()
  const ds = only(await log(), 'POST', SETTLE)
  expect('D: the retry is byte-identical to the first request (same key, payments, version, session)', ds.length === 2 && bodyText(ds[0]) === bodyText(ds[1]))
  expect('D: the server replayed it - exactly one sale exists, and the screen says nothing was charged twice', (await salesCount()) === 1 && (await paidText()).includes('Nothing was charged twice.'))
  expect('D: the saved attempt is removed after a definitive answer', (await settleRecord()) === null)

  // ================= E. Refresh while unresolved: nothing unlocks, same key =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/down')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]') && document.querySelector('[role=dialog]')?.innerText.includes('Payment status unknown')`, 8000)
  const e1 = only(await log(), 'POST', SETTLE)
  await page.key('Escape')
  const eEsc = { open: await dialogOpen(), rec: (await settleRecord())?.state }
  expect('E: Escape on an unresolved payment closes the dialog but keeps the saved attempt', !eEsc.open && eEsc.rec === 'unresolved', JSON.stringify(eEsc))
  expect('E: a banner keeps the doubt in view and the menu is locked', (await page.ev(`!!document.querySelector('[data-testid=payment-unknown-banner]')`)) && (await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled)`)))
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=payment-unknown-banner]')`, 8000)
  expect('E: after a refresh the banner is back and the Pay button says the status is unknown', (await cartText()).includes('Payment status unknown — open'))
  expect('E: the order was read as Open again, and that did NOT unlock a new payment', (await orders())[0].status === 'Open' && (await page.ev(`!!document.querySelector('[data-testid=payment-unknown-banner]')`)))
  await openUnknown()
  expect('E: the dialog still shows the frozen payment, with no editable tender', (await page.ev(`!document.querySelector('[role=dialog] [data-testid=tender]') && !!document.querySelector('[role=dialog] [data-testid=frozen-payment]')`)))
  const keyBefore = (await settleRecord()).request.settlementRequestId
  await clickDialog('Retry the same payment')
  await page.waitFor(`document.querySelectorAll('[role=dialog]').length === 1`, 3000)
  await page.sleep(600)
  const e2 = only(await log(), 'POST', SETTLE)
  expect('E: retrying while the server is still down re-sends the identical request again, key unchanged', e2.length === e1.length + 1 && bodyText(e2[e2.length - 1]) === bodyText(e1[0]) && (await settleRecord()).request.settlementRequestId === keyBefore)
  await control('/__fail/settle/clear')
  await clickDialog('Retry the same payment')
  await waitPaid()
  const e3 = only(await log(), 'POST', SETTLE)
  expect('E: every request across the refresh used ONE key and ONE payload', new Set(e3.map(bodyText)).size === 1)
  expect('E: and exactly one sale resulted', (await salesCount()) === 1)

  // ================= F. Check status =================
  // F1: nothing landed
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/down')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  const f1Before = only(await log(), 'POST', SETTLE).length
  await clickDialog('Check status')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('still open')`, 6000)
  const f1 = await dialogText()
  expect('F1: an Open order after a lookup keeps the attempt unresolved - it says it may not have been recorded or may still be processing', f1.includes('The order is still open') && f1.includes('may not have been recorded') && f1.includes('may still be processing'))
  expect('F1: Check status sent no payment', only(await log(), 'POST', SETTLE).length === f1Before)
  expect('F1: the attempt is still saved and still frozen', (await settleRecord())?.state === 'unresolved' && (await page.ev(`!document.querySelector('[role=dialog] [data-testid=tender]')`)))
  // F2: it did land
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/late')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  const f2Before = only(await log(), 'POST', SETTLE).length
  await clickDialog('Check status')
  await waitPaid()
  expect('F2: a lookup that finds the order paid resolves it without sending another payment', only(await log(), 'POST', SETTLE).length === f2Before && (await paidText()).includes('Paid — Sale MAIN-'))
  expect('F2: it says the order was found by looking it up, and not to pay again', (await paidText()).includes('found by looking the order up') && (await paidText()).includes('Do not take payment again'))
  expect('F2: the attempt is cleared and one sale exists', (await settleRecord()) === null && (await salesCount()) === 1)

  // ================= G. The first request is still running on the server =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/slow')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]') && document.querySelector('[role=dialog]')?.innerText.includes('Payment status unknown')`, 8000)
  await clickDialog('Retry the same payment')
  await waitPaid()
  const gs = only(await log(), 'POST', SETTLE)
  expect('G: the retry waited for the running request, was answered as a replay, and the bodies match', gs.length === 2 && bodyText(gs[0]) === bodyText(gs[1]) && (await salesCount()) === 1 && (await paidText()).includes('Nothing was charged twice.'))

  // ================= H. Same key, different payload (tampered record) =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/late')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  await page.key('Escape')
  await page.ev(`(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('negosio.resto.settle.v1')); const r = JSON.parse(localStorage.getItem(k)); r.request.payments = [{ method: 'Cash', receivedAmount: 500 }]; localStorage.setItem(k, JSON.stringify(r)) })()`)
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=payment-unknown-banner]')`, 8000)
  await openUnknown()
  await clickDialog('Retry the same payment')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('different payments')`, 6000)
  expect('H: a different payload under the same key is refused by the server and the UI stops', (await dialogText()).includes('already recorded with different payments') && (await salesCount()) === 1)
  expect('H: only Close and Check status are offered - no way to resend', JSON.stringify(await dialogButtons()) === JSON.stringify(['Close', 'Check status']), JSON.stringify(await dialogButtons()))
  await clickDialog('Check status')
  await waitPaid()
  expect('H: Check status resolves it to the payment that is actually recorded, with no new request', only(await log(), 'POST', SETTLE).length === 2 && (await paidText()).includes('Paid — Sale'))

  // ================= I. The order changed after the attempt began =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/down')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  const i0 = (await orders())[0]
  const live = await api(`/api/resto/orders/${i0.id}`)
  await api(`/api/resto/orders/${i0.id}/items`, 'POST', { expectedRowVersion: live.rowVersion, roundId: live.rounds[0].id, productVariantId: 'v-p3', quantity: 1, stationId: 's1', modifierOptionIds: [], discount: null, approval: null, kitchenNote: null })
  await control('/__fail/settle/clear')
  await clickDialog('Retry the same payment')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('Payment not taken')`, 6000)
  const i1 = await dialogText()
  expect('I: a stale version is a definitive refusal - "Payment not taken", review the new total, pay again', i1.includes('changed on another screen') && i1.includes('Payment not taken') && (await salesCount()) === 0)
  expect('I: the attempt is discarded, the dialog shows the NEW total and an editable tender', (await settleRecord()) === null && (await page.ev(`document.querySelector('[data-testid=amount-due]')?.innerText.includes('₱270.00')`)) && (await page.ev(`!!document.querySelector('[role=dialog] [data-testid=tender]')`)))
  await payCash('300')
  await waitPaid()
  const is = only(await log(), 'POST', SETTLE)
  expect('I: the refused attempt was an identical resend; the next attempt has a new key and the new version', is.length === 3 && bodyText(is[0]) === bodyText(is[1]) && bodyOf(is[2]).settlementRequestId !== bodyOf(is[0]).settlementRequestId && bodyOf(is[2]).expectedRowVersion !== bodyOf(is[0]).expectedRowVersion)

  // ================= J. Paid under a different key elsewhere =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/down')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  const j0 = (await orders())[0]
  const jl = await api(`/api/resto/orders/${j0.id}`)
  await control('/__fail/settle/clear')
  await api(`/api/resto/orders/${j0.id}/settle`, 'POST', { expectedRowVersion: jl.rowVersion, settlementRequestId: crypto.randomUUID(), registerSessionId: 's1', payments: [{ method: 'Cash', receivedAmount: 1000 }] })
  await clickDialog('Retry the same payment')
  await waitPaid()
  const jt = await paidText()
  expect('J: an order already paid under another key shows the sale and the "do not collect again / reconcile" warning', jt.includes('already paid (Sale MAIN-') && jt.includes('Do not collect payment again') && jt.includes('reconcile'), JSON.stringify(jt.slice(0, 400)))
  expect('J: only one sale exists', (await salesCount()) === 1)

  // ================= K. Payment needs storage that works =================
  await fresh('Owner', ['Pork Sisig'])
  await page.ev(`(() => { const orig = Storage.prototype.setItem; window.__origSet = orig; Storage.prototype.setItem = function (k, v) { if (String(k).includes('negosio.resto.settle')) throw new Error('blocked'); return orig.call(this, k, v) } })()`)
  await openPay()
  const k0 = only(await log(), 'POST', SETTLE).length
  await payCash('200')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('Payments need browser storage')`, 6000)
  expect('K: when the attempt cannot be saved, payment does not start', (await dialogText()).includes('Payments need browser storage') && only(await log(), 'POST', SETTLE).length === k0)
  expect('K: the tender stays editable so nothing is lost', await page.ev(`!!document.querySelector('[role=dialog] [data-testid=tender]')`))
  await page.ev(`Storage.prototype.setItem = window.__origSet`)
  await clickDialog('Take payment')
  await waitPaid()
  expect('K: once storage works the payment goes through normally', (await salesCount()) === 1)

  // ================= L. An unreadable saved attempt =================
  await fresh('Owner', ['Pork Sisig'])
  const l0 = (await orders())[0]
  await page.ev(`localStorage.setItem('negosio.resto.settle.v1.t1/b1/${l0.id}', '{broken')`)
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=payment-unknown-banner]')`, 8000)
  await openUnknown()
  expect('L: an unreadable record is treated as a doubt, not as "no attempt"', (await dialogText()).includes('could not be read') && (await page.ev(`!document.querySelector('[role=dialog] [data-testid=tender]')`)))
  await clickDialog('Check status')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('still open')`, 6000)
  expect('L: looking the order up does not clear the doubt by itself', await page.ev(`!document.querySelector('[role=dialog] [data-testid=tender]')`))
  await clickDialog('I have confirmed no payment was taken…')
  await page.clickWithin('[role=dialog]', 'Clear the unreadable record')
  expect('L: only a deliberate, explained clear makes the tender editable again', await page.waitFor(`document.querySelector('[role=dialog] [data-testid=tender]')`, 4000))

  // ================= Q. Cancelled elsewhere: provably dead =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/down')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  const q0 = (await orders())[0]
  const ql = await api(`/api/resto/orders/${q0.id}`)
  await api(`/api/resto/orders/${q0.id}/cancel`, 'POST', { expectedRowVersion: ql.rowVersion, reason: 'other device', approval: null })
  await control('/__fail/settle/clear')
  await clickDialog('Retry the same payment')
  await page.waitFor(`!document.querySelector('[data-testid=payment-unknown-banner]') && !document.querySelector('[role=dialog]')`, 8000)
  expect('Q: an order cancelled elsewhere proves the request dead: saved attempt cleared, order left, cashier told', (await settleRecord()) === null && (await body()).includes('no longer open, so no payment was taken') && (await salesCount()) === 0)

  // ================= R. Closed register session: provably dead =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/down')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  await control('/__no-session')
  await control('/__fail/settle/clear')
  await clickDialog('Retry the same payment')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('register session is not open')`, 6000)
  expect('R: a closed session proves the request dead; the attempt is cleared and the cashier told to open a session', (await settleRecord()) === null && (await dialogText()).includes('Open a register session before taking payment.'))

  // ================= S. The order moved on while the page was closed =================
  await fresh('Owner', ['Pork Sisig'])
  await control('/__fail/settle/down')
  await openPay()
  await payCash('200')
  await page.waitFor(`document.querySelector('[data-testid=frozen-payment]')`, 8000)
  await page.key('Escape')
  const s0 = (await orders())[0]
  const sl = await api(`/api/resto/orders/${s0.id}`)
  await api(`/api/resto/orders/${s0.id}/items`, 'POST', { expectedRowVersion: sl.rowVersion, roundId: sl.rounds[0].id, productVariantId: 'v-p3', quantity: 1, stationId: 's1', modifierOptionIds: [], discount: null, approval: null, kitchenNote: null })
  await control('/__fail/settle/clear')
  const sBefore = only(await log(), 'POST', SETTLE).length
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelectorAll('[data-testid=cart-line]').length === 2`, 8000)
  await page.sleep(400)
  expect('S: on load an Open order at a newer version supersedes the saved request - cleared without sending anything', (await settleRecord()) === null && only(await log(), 'POST', SETTLE).length === sBefore && !(await page.ev(`!!document.querySelector('[data-testid=payment-unknown-banner]')`)))
  expect('S: and the cashier is told why', (await body()).includes('can no longer be processed'))

  // ================= M. Kitchen release recovery =================
  await fresh('Owner', ['Pork Sisig'])
  await openPay()
  await payCash('200')
  await waitPaid()
  await control('/__fail/release/network')
  await page.clickText('Release now')
  await page.waitFor(`document.querySelector('[data-testid=paid-panel]')?.innerText.includes('No response was received for the release')`, 6000)
  const m1 = await paidText()
  expect('M: a release with no answer says so, and the order was looked up again', m1.includes('No response was received for the release. The order was looked up again and is still waiting for release.'))
  expect('M: it never disturbs the Paid status or claims a result', m1.includes('Paid — Sale') && /release pending/i.test(m1) && !/was released|failed/i.test(m1.replace(PENDING_COPY, '')), JSON.stringify(m1.slice(0, 500)))
  await control('/__release-all')
  const mBefore = only(await log(), 'POST', RELEASE).length
  await page.clickText('Release now')
  await page.waitFor(`document.querySelector('[data-testid=release-done-copy]')`, 6000)
  expect('M: when the automatic release already happened, the screen shows Released and sends no second release', only(await log(), 'POST', RELEASE).length === mBefore && (await paidText()).includes('Released'))
  // the automatic release is noticed by polling
  await fresh('Owner', ['Pork Sisig'])
  await openPay()
  await payCash('200')
  await waitPaid()
  await control('/__release-all')
  const polled = await page.waitFor(`document.querySelector('[data-testid=release-done-copy]')`, 9000)
  expect('M: a release done by the worker appears on its own while the panel is open', polled)

  // ================= N. Recovery page =================
  await reset('Owner')
  await paidOrderViaApi('p2')
  await paidOrderViaApi('p2')
  await paidOrderViaApi('p3')
  await page.goto('/restaurant/recovery')
  await page.waitFor(`document.querySelectorAll('[data-testid=pending-row]').length > 0`, 8000)
  expect('N: the first page lists two paid orders waiting for release', (await page.ev(`document.querySelectorAll('[data-testid=pending-row]').length`)) === 2)
  expect('N: the page uses the same pending wording', (await page.ev(`document.querySelector('[data-testid=pending-releases]')?.innerText ?? ''`)).includes(PENDING_COPY))
  await control('/__fail/pendingList/network')
  await page.clickText('Load more')
  await page.waitFor(`document.querySelector('[data-testid=pending-incomplete]')`, 6000)
  expect('N: a failing later page keeps the rows already shown and says the list is incomplete', (await page.ev(`document.querySelectorAll('[data-testid=pending-row]').length`)) === 2 && (await body()).includes('so this list is incomplete'))
  await control('/__fail/pendingList/clear')
  await page.clickText('Load more')
  await page.waitFor(`document.querySelectorAll('[data-testid=pending-row]').length === 3`, 6000)
  expect('N: Load more completes the list', (await page.ev(`document.querySelectorAll('[data-testid=pending-row]').length`)) === 3)
  await page.ev(`document.querySelector('[data-testid=pending-row] button').click()`)
  await page.waitFor(`document.querySelectorAll('[data-testid=pending-row]').length === 2 || document.querySelectorAll('[data-testid=pending-row]').length === 1`, 6000)
  expect('N: releasing one removes it from the list after the list is re-read', (await orders()).filter((o) => o.roundStatus === 'Released').length === 1)
  expect('N: released tickets nobody acknowledged are listed with factual wording', (await (async () => { await page.goto('/restaurant/recovery'); await page.waitFor(`document.querySelector('[data-testid=ticket-row]')`, 8000); return page.ev(`document.querySelector('[data-testid=unacknowledged]')?.innerText ?? ''`) })()).includes('available to the kitchen but unacknowledged'))
  expect('N: ...and it says this does not show whether the kitchen received them', (await page.ev(`document.querySelector('[data-testid=unacknowledged]')?.innerText ?? ''`)).includes('does not show whether the kitchen has received them'))
  await reset('KitchenStaff')
  await page.goto('/restaurant/recovery')
  expect('N: KitchenStaff cannot open the recovery page', !(await page.ev(`!!document.querySelector('[data-testid=pending-releases]')`)))

  // ================= O. One click, one request; modal contract; small screens =================
  await fresh('Owner', ['Pork Sisig'])
  await openPay()
  await setDialogField('input[name=amount-0]', '200')
  const o0 = only(await log(), 'POST', SETTLE).length
  await page.ev(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === 'Take payment'); b.click(); b.click(); b.click() })()`)
  await waitPaid()
  await page.sleep(400)
  expect('O: triple-clicking Take payment sends a single settle request', only(await log(), 'POST', SETTLE).length === o0 + 1 && (await salesCount()) === 1)

  await fresh('Owner', ['Pork Sisig'])
  await page.ev(`(() => { const t = [...document.querySelectorAll('[data-testid=cart] button')].find((b) => b.textContent.trim() === 'Pay'); t.setAttribute('data-trigger', '1'); t.focus() })()`)
  await page.clickWithin('[data-testid=cart]', 'Pay')
  await page.waitFor(`document.querySelector('[role=dialog]')`)
  const op = await dialogState()
  expect('O: focus moves inside the payment dialog', op.open && op.inside)
  expect('O: body scroll locked', (await page.ev('document.body.style.overflow')) === 'hidden')
  const theme = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); return { primary: getComputedStyle(d).getPropertyValue('--color-primary-600').trim().toLowerCase(), inResto: !!d.closest('.theme-resto') } })()`)
  expect('O: the dialog is teal and inside the Resto theme', theme.primary === TEAL && theme.inResto, JSON.stringify(theme))
  let prev = op.i
  const fails = []
  for (let k = 1; k <= op.n + 2; k++) {
    await page.key('Tab')
    const st = await dialogState()
    const want = (prev + 1) % op.n
    if (!st.open || !st.inside || st.i !== want) fails.push(`fwd ${k}: got ${st.i} want ${want}`)
    prev = st.i
  }
  expect('O: Tab never leaves the dialog and wraps', fails.length === 0, fails.join('; '))
  await page.key('Escape')
  expect('O: Escape closes an idle payment dialog and returns focus to Pay', !(await dialogOpen()) && (await page.ev(`document.activeElement?.hasAttribute('data-trigger') ?? false`)))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=cart-line]')`, 8000)
  await page.clickWithin('[data-testid=cart]', 'Pay')
  await page.waitFor(`document.querySelector('[role=dialog]')`)
  const fit = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); const b = d.getBoundingClientRect(); const last = [...d.querySelectorAll('button')].pop().getBoundingClientRect(); return { top: b.top, bottom: b.bottom, vh: innerHeight, ok: last.bottom <= innerHeight && last.top >= 0, hs: document.documentElement.scrollWidth <= innerWidth } })()`)
  expect('O: payment dialog inside the viewport, footer reachable, no horizontal scroll @1024x768', fit.top >= 0 && fit.bottom <= fit.vh && fit.ok && fit.hs, JSON.stringify(fit))
  await page.key('Escape')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

  // ================= P. Roles and leaving Resto =================
  await fresh('Cashier', ['Pork Sisig'])
  await openPay()
  await payCash('200')
  await waitPaid()
  expect('P: a Cashier can take payment', (await paidText()).includes('Paid — Sale'))
  await reset('Owner')
  await page.goto('/restaurant/counter')
  await page.ev(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('data-module-option') === 'retail')?.click()`)
  await page.sleep(800)
  expect('P: in-app navigation to Sales works', await page.spaNavigate('Sales'))
  await page.ev(`[...document.querySelectorAll('a')].find((n) => n.textContent.trim() === '#MAIN-000042')?.click()`)
  await page.sleep(1500)
  await page.clickText('Void sale')
  await page.waitFor(`document.querySelector('[role=dialog]')`)
  const retail = await page.ev(`getComputedStyle(document.querySelector('[role=dialog]')).getPropertyValue('--color-primary-600').trim().toLowerCase()`)
  expect('P: a Retail modal after the payment screens is still blue', retail === BLUE && (await page.ev(`!document.querySelector('.theme-resto')`)), retail)

  const unknown = await control('/__unknown')
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err?.stack ?? err))
} finally {
  fs.writeFileSync(`${outDir}/payment-results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
