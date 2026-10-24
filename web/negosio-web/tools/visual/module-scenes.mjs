import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Active-module theming (Restaurant teal / Retail blue) against the STUB API only. Proves the shell, navigation, landing page,
// dropdown and dialogs follow an EXPLICIT module choice, that Retail stays blue when selected, that permissions and payment
// recovery are preserved. Not real-API acceptance.
// Usage: node tools/visual/serve.mjs tools/visual/module-scenes.mjs <outDir>
const outDir = process.argv[2]
const results = []
const expect = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}
const TEAL = 'rgb(15, 118, 110)'
const MINT = 'rgb(230, 247, 245)'
const ACCENT = 'rgb(37, 181, 172)'
const BLUE = 'rgb(37, 99, 235)'
const BLUE_SEL = 'rgb(239, 246, 255)'

const control = async (path) => (await fetch(`${API}${path}`)).json()
const api = async (path, method = 'GET', body) => (await fetch(`${API}${path}`, { method, body: body ? JSON.stringify(body) : undefined })).json()
const reset = async (role = 'Owner', business = 'FoodAndBeverage') => {
  await control('/__reset')
  await control(`/__role/${role}`)
  await control(`/__business/${business}`)
}

let page
try {
  page = await launch(outDir)
  await page.seedToken()

  const clearModule = () => page.ev(`Object.keys(localStorage).filter((k) => k.startsWith('negosio.module.')).forEach((k) => localStorage.removeItem(k))`)
  const bg = (sel) => page.ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? getComputedStyle(el).backgroundColor : null })()`)
  const brandBg = () => bg('aside span[aria-hidden="true"]')
  const activeNavBg = () => bg('aside a[aria-current="page"]')
  const avatarBg = () => bg('header summary span')
  const shellModule = () => page.ev(`document.querySelector('[data-module]')?.getAttribute('data-module') ?? null`)
  const inResto = () => page.ev(`!!document.querySelector('.theme-resto')`)
  const asideInResto = () => page.ev(`(() => { const a = document.querySelector('aside'); return !!a && !!a.closest('.theme-resto') })()`)
  const badgeText = () => page.ev(`document.querySelector('[data-testid=module-badge]')?.innerText.trim() ?? ''`)
  const body = () => page.ev('document.body.innerText')
  const selectModule = async (m) => { await page.ev(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('data-module-option') === ${JSON.stringify(m)})?.click()`); await page.sleep(900) }
  const go = async (path) => { await page.goto(path); await page.sleep(500) }
  const actions = () => page.ev(`[...document.querySelectorAll('[aria-label="Quick actions"] a')].map((a) => a.querySelector('span span')?.textContent.trim())`)

  // ================= A. Food & Beverage login: Restaurant by default, whole experience teal =================
  await reset('Owner')
  await clearModule()
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=resto-welcome]')`, 8000)
  await page.shot('module-landing-1280x800')
  expect('A: a Food & Beverage first visit lands on the Restaurant landing page', await page.ev(`!!document.querySelector('[data-testid=open-counter]')`) && (await shellModule()) === 'restaurant')
  expect('A: a clear Restaurant badge in the header', (await badgeText()).toLowerCase().includes('restaurant'))
  expect('A: the whole shell is inside the Restaurant theme (sidebar, header, page)', (await asideInResto()) && (await page.ev(`!!document.querySelector('header')?.closest('.theme-resto')`)))
  expect('A: logo badge, avatar and primary action are #0F766E', (await brandBg()) === TEAL && (await avatarBg()) === TEAL && (await bg('[data-testid=open-counter]')) === TEAL, `${await brandBg()} / ${await avatarBg()}`)
  expect('A: the selected navigation item is mint #E6F7F5', (await activeNavBg()) === MINT, await activeNavBg())
  expect('A: the decorative accent is #25B5AC', (await bg('[data-testid=resto-welcome] > span')) === ACCENT, await bg('[data-testid=resto-welcome] > span'))
  expect('A: no Retail "Open POS" action on the Restaurant landing page', !(await body()).includes('Open POS'))
  expect('A: the Restaurant navigation group leads the sidebar', (await page.ev(`document.querySelector('aside nav p')?.textContent.trim().toLowerCase()`)) === 'restaurant')
  expect('A: the module switcher shows Restaurant as pressed', await page.ev(`document.querySelector('[data-module-option=restaurant]')?.getAttribute('aria-pressed') === 'true'`))

  // ================= B. Landing data comes from existing APIs; a failure never looks like zero =================
  await api('/api/resto/orders', 'POST', { serviceType: 'PayAsYouOrder', registerSessionId: 's1', branchId: 'b1', tableId: null, displayLabel: null })
  const o = await api('/api/resto/orders', 'POST', { serviceType: 'PayAsYouOrder', registerSessionId: 's1', branchId: 'b1', tableId: null, displayLabel: null })
  let r = await api(`/api/resto/orders/${o.id}/rounds`, 'POST', { expectedRowVersion: o.rowVersion })
  r = await api(`/api/resto/orders/${o.id}/items`, 'POST', { expectedRowVersion: r.rowVersion, roundId: r.rounds[0].id, productVariantId: 'v-p2', quantity: 1, stationId: 's1', modifierOptionIds: [], discount: null, approval: null, kitchenNote: null })
  await api(`/api/resto/orders/${o.id}/settle`, 'POST', { expectedRowVersion: r.rowVersion, settlementRequestId: crypto.randomUUID(), registerSessionId: 's1', payments: [{ method: 'Cash', receivedAmount: 1000 }] })
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=stat-open]')?.innerText.match(/\\d/)`, 6000)
  const stat = (id) => page.ev(`document.querySelector('[data-testid=${id}] p')?.innerText.trim()`)
  expect('B: open orders and paid-waiting-for-release come from the server (1 and 1)', (await stat('stat-open')) === '1' && (await stat('stat-release')) === '1', `${await stat('stat-open')} / ${await stat('stat-release')}`)
  await control('/__release-all')
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=stat-tickets]')?.innerText.match(/\\d/)`, 6000)
  expect('B: after release the waiting count drops and the unacknowledged ticket count rises', (await stat('stat-release')) === '0' && (await stat('stat-tickets')) === '1')
  expect('B: the unacknowledged wording does not claim anything about the kitchen having seen it', (await body()).includes('does not show whether the kitchen has seen the ticket'))
  await control('/__fail/pendingFirst/down') // persistent: the page retries a failed read, so a one-off fault would be absorbed
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=stat-release]')?.innerText.includes('Could not load')`, 6000)
  expect('B: a failed read says so and does not show a reassuring zero', (await page.ev(`document.querySelector('[data-testid=stat-release]')?.innerText ?? ''`)).includes('Could not load this') && !(await page.ev(`document.querySelector('[data-testid=stat-release] p')?.innerText ?? ''`)).match(/^0$/))

  await control('/__fail/pendingFirst/clear')
  // ================= C. Quick actions follow capabilities =================
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[aria-label="Quick actions"]')`, 6000)
  const owner = await actions()
  expect('C: an Owner sees Counter, Kitchen release, Restaurant setup and Sales', ['Open Counter', 'Kitchen release', 'Restaurant setup', 'Sales'].every((t) => owner.includes(t)), JSON.stringify(owner))
  await reset('Cashier')
  await clearModule()
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[aria-label="Quick actions"]')`, 6000)
  const cashier = await actions()
  expect('C: a Cashier keeps Counter and Kitchen release but gets no Restaurant setup', cashier.includes('Open Counter') && cashier.includes('Kitchen release') && !cashier.includes('Restaurant setup'), JSON.stringify(cashier))
  await reset('Manager')
  await clearModule()
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[aria-label="Quick actions"]')`, 6000)
  expect('C: a Manager gets Restaurant setup', (await actions()).includes('Restaurant setup'))
  for (const role of ['Viewer', 'InventoryStaff', 'KitchenStaff']) {
    await reset(role)
    await clearModule()
    await go('/dashboard')
    await page.sleep(600)
    expect(`C: ${role} has no Restaurant theme, no Restaurant landing and no module switcher`, !(await inResto()) && (await shellModule()) === 'retail' && !(await page.ev(`!!document.querySelector('[data-testid=module-switcher]')`)) && !(await page.ev(`!!document.querySelector('[data-testid=open-counter]')`)))
    await go('/restaurant/counter')
    expect(`C: ${role} opening a Restaurant route stays on a module they can use (blue) and is refused by the route`, !(await inResto()) && !(await page.ev(`!!document.querySelector('[data-testid=menu-grid]')`)))
  }

  // ================= D. Explicit selection: Retail stays blue =================
  await reset('Owner')
  await clearModule()
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=resto-welcome]')`, 8000)
  await selectModule('retail')
  await page.shot('module-retail-1280x800')
  expect('D: choosing Retail gives the Retail dashboard in blue (no Restaurant theme anywhere)', !(await inResto()) && (await shellModule()) === 'retail' && (await brandBg()) === BLUE && (await activeNavBg()) === BLUE_SEL && (await avatarBg()) === BLUE && (await body()).includes('Open POS'))
  expect('D: the badge says Retail and the Restaurant landing is gone', (await badgeText()).toLowerCase().includes('retail') && !(await page.ev(`!!document.querySelector('[data-testid=resto-welcome]')`)))
  await go('/dashboard')
  expect('D: the choice survives a reload (stored per tenant and user)', (await shellModule()) === 'retail' && (await page.ev(`localStorage.getItem('negosio.module.v1.t1/u1')`)) === 'retail')
  await go('/sales')
  expect('D: shared screens follow the selection - Sales is blue under Retail', !(await inResto()) && (await brandBg()) === BLUE)
  await selectModule('restaurant')
  expect('D: choosing Restaurant again turns the same shared screen teal', (await inResto()) && (await brandBg()) === TEAL && (await page.ev('location.pathname')) === '/sales')

  // ================= E. A single-module route wins over the selection =================
  await selectModule('retail')
  await go('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  expect('E: with Retail selected, a Restaurant screen still wears the Restaurant theme and badge', (await inResto()) && (await brandBg()) === TEAL && (await badgeText()).toLowerCase().includes('restaurant'))
  await page.shot('module-counter-1280x800')
  await selectModule('retail')
  expect('E: picking Retail on a Restaurant screen returns to the shared dashboard, in blue', (await page.ev('location.pathname')) === '/dashboard' && !(await inResto()) && (await brandBg()) === BLUE)
  await selectModule('restaurant')
  await go('/pos')
  await page.sleep(1000)
  const posPrimary = () => page.ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^(Continue|Open register)$/.test(x.textContent.trim())); return b ? getComputedStyle(b).backgroundColor : null })()`)
  expect('E: the POS terminal (where a restaurant opens its register) wears the Restaurant theme when Restaurant is selected, with the module name visible', (await posPrimary()) === TEAL && (await badgeText()).toLowerCase().includes('restaurant') && (await inResto()))
  await page.shot('module-pos-restaurant-1280x800')
  await page.ev(`localStorage.setItem('negosio.module.v1.t1/u1', 'retail')`)
  await go('/pos')
  await page.sleep(1000)
  expect('E: with Retail selected the same POS terminal is blue, labelled Retail, and has no Restaurant theme', !(await inResto()) && (await posPrimary()) === BLUE && (await badgeText()).toLowerCase().includes('retail'))

  // ================= F. Not decided by business type alone =================
  await reset('Owner', 'Retail')
  await clearModule()
  await go('/dashboard')
  await page.sleep(800)
  expect('F: a Retail business whose branch has Pay-as-you-order on defaults to Retail (blue) but is offered the switcher', (await shellModule()) === 'retail' && !(await inResto()) && (await page.ev(`!!document.querySelector('[data-testid=module-switcher]')`)))
  await selectModule('restaurant')
  expect('F: it can explicitly choose Restaurant and then wears teal', (await inResto()) && (await brandBg()) === TEAL)
  await reset('Owner', 'FoodAndBeverage')
  await page.ev(`localStorage.setItem('negosio.module.v1.t1/u1', 'retail')`)
  await go('/dashboard')
  expect('F: a Food & Beverage business that chose Retail stays blue', (await shellModule()) === 'retail' && !(await inResto()))
  await page.ev(`localStorage.setItem('negosio.module.v1.t1/u1', 'neon')`)
  await go('/dashboard')
  expect('F: a corrupt stored value is ignored in favour of the default', (await shellModule()) === 'restaurant')

  // ================= G. Dropdown and dialogs =================
  await clearModule()
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=resto-welcome]')`, 8000)
  await page.ev(`document.querySelector('header details summary').click()`)
  await page.sleep(300)
  expect('G: the user menu opens inside the Restaurant theme', await page.ev(`!!document.querySelector('header details[open]')?.closest('.theme-resto')`))
  await page.ev(`document.querySelector('header details summary').click()`)
  await go('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].find((b) => b.getAttribute('aria-label') === 'Pork Sisig')?.click()`)
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  expect('G: a Restaurant dialog is teal and carries the theme at the body level', await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); const top = d.closest('body > *'); const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Add to order'); return getComputedStyle(b).backgroundColor === ${JSON.stringify(TEAL)} && top.classList.contains('theme-resto') })()`))
  await page.shot('module-dialog-1280x800')
  await page.key('Escape')
  await selectModule('retail')
  await go('/sales')
  await page.ev(`[...document.querySelectorAll('a')].find((n) => n.textContent.trim() === '#MAIN-000042')?.click()`)
  await page.sleep(1500)
  await page.clickText('Void sale')
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  expect('G: a Retail dialog (Retail selected) is blue and outside the Restaurant theme', await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); return getComputedStyle(d).getPropertyValue('--color-primary-600').trim() === '#2563eb' && !d.closest('.theme-resto') && !document.querySelector('.theme-resto') })()`))
  await page.key('Escape')

  // ================= H. Payment recovery is preserved and visible =================
  await selectModule('restaurant')
  await page.ev(`localStorage.setItem('negosio.resto.settle.v1.t1/b1/ord-unresolved', JSON.stringify({ v: 1, orderId: 'ord-unresolved', state: 'unresolved', confirmedTotal: 180, createdAtMs: 1, request: { expectedRowVersion: 'V', settlementRequestId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', registerSessionId: 's1', payments: [{ method: 'Cash', receivedAmount: 200 }] } }))`)
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=unresolved-payment-alert]')`, 6000)
  const alertText = await page.ev(`document.querySelector('[data-testid=unresolved-payment-alert]')?.innerText ?? ''`)
  expect('H: a saved unresolved payment is shown on the landing page with the do-not-take-payment-again warning', alertText.includes('has not been resolved') && alertText.includes('Do not take payment again'))
  await selectModule('retail')
  await selectModule('restaurant')
  expect('H: switching modules never touches the saved attempt', (await page.ev(`JSON.parse(localStorage.getItem('negosio.resto.settle.v1.t1/b1/ord-unresolved')).request.settlementRequestId`)) === '3f2504e0-4f89-41d3-9a0c-0305e82c3301')
  await page.ev(`localStorage.removeItem('negosio.resto.settle.v1.t1/b1/ord-unresolved')`)

  // ================= I. Small screens =================
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=resto-welcome]')`, 8000)
  expect('I: 390px: no horizontal scroll on the landing page', await page.ev('document.documentElement.scrollWidth <= window.innerWidth'))
  await page.clickText('Open navigation')
  await page.waitFor(`document.querySelector('[role=dialog][aria-label=Navigation] [data-testid=module-switcher]')`, 4000)
  expect('I: 390px: the navigation drawer carries the module switcher', true)
  await page.shot('module-landing-390')
  await page.key('Escape')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  await go('/dashboard')
  await page.waitFor(`document.querySelector('[data-testid=resto-welcome]')`, 8000)
  expect('I: 1024x768: no horizontal scroll', await page.ev('document.documentElement.scrollWidth <= window.innerWidth'))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

  // ================= J. The module is its own axis (ready for a future light/dark mode) =================
  expect('J: the module is carried by data-module and no other attribute on the shell; nothing reads a colour mode', await page.ev(`(() => { const el = document.querySelector('[data-module]'); return !!el && !el.hasAttribute('data-mode') && !document.documentElement.hasAttribute('data-mode') })()`))
  await page.ev(`document.documentElement.setAttribute('data-mode', 'dark')`)
  expect('J: a colour-mode attribute does not change the module', (await shellModule()) === 'restaurant')
  await page.ev(`document.documentElement.removeAttribute('data-mode')`)

  const unknown = await control('/__unknown')
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err?.stack ?? err))
} finally {
  fs.writeFileSync(`${outDir}/module-results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
