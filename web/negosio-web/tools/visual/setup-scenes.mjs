import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Stage 3 (Restaurant setup UI) browser checks against the STUB API only. They prove the UI behaves as designed against
// the contract the backend tests establish; they are NOT real-API acceptance (that waits for the migration to be applied
// to a persistent dev database). Every check is strict: a missing selector, dialog or fixture FAILS the run.
// Usage: node tools/visual/setup-scenes.mjs <outDir>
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
const reset = async (role = 'Owner', { secondBranch = false } = {}) => {
  await control('/__reset')
  await control(`/__role/${role}`)
  if (secondBranch) await control('/__second-branch')
}
const log = () => control('/__log')
const serverState = () => control('/__state')
const posts = (entries, needle) => entries.filter((e) => e.startsWith('POST') && e.includes(needle))

let page
try {
  page = await launch(outDir)
  await page.seedToken()

  const body = () => page.ev('document.body.innerText')
  const dialogText = () => page.ev(`document.querySelector('[role=dialog]')?.innerText ?? ''`)
  const dialogOpen = () => page.ev(`!!document.querySelector('[role=dialog]')`)
  const waitDialog = (open = true) => page.waitFor(`${open ? '' : '!'}document.querySelector('[role=dialog]')`)
  const has = (text, scope = 'document') =>
    page.ev(`!![...${scope}.querySelectorAll('button,a,[role=switch]')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(text)})`)
  const hasInDialog = (text) => page.ev(`(() => { const d = document.querySelector('[role=dialog]'); return !!d && !![...d.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === ${JSON.stringify(text)}) })()`)
  const dialogState = () => page.ev(`(() => {
    const d = document.querySelector('[role=dialog]'); if (!d) return { open: false }
    const items = [...d.querySelectorAll(${JSON.stringify(FOCUSABLE)})]
    return { open: true, n: items.length, i: items.indexOf(document.activeElement), inside: d.contains(document.activeElement) }
  })()`)

  /** Full modal contract (trap, Escape, scroll lock, focus restore, theme token) for a trigger matched by aria-label or text. */
  async function modalContract(label, triggerLabel, expectedPrimary, expectResto = true) {
    const marked = await page.ev(`(() => { document.querySelectorAll('[data-trigger]').forEach((n) => n.removeAttribute('data-trigger')); const t = [...document.querySelectorAll('button')].find((n) => (n.getAttribute('aria-label') ?? n.textContent).trim() === ${JSON.stringify(triggerLabel)}); if (!t) return false; t.setAttribute('data-trigger', '1'); t.focus(); return true })()`)
    if (!expect(`${label}: trigger "${triggerLabel}" exists`, marked)) return
    await page.clickText(triggerLabel)
    await waitDialog()
    const opened = await dialogState()
    if (!expect(`${label}: dialog opened`, opened.open)) return
    expect(`${label}: focus inside on open`, opened.inside, `index ${opened.i} of ${opened.n}`)
    expect(`${label}: at least two focusable controls`, opened.n >= 2, `n=${opened.n}`)
    expect(`${label}: body scroll locked`, (await page.ev('document.body.style.overflow')) === 'hidden')
    const theme = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); return { primary: getComputedStyle(d).getPropertyValue('--color-primary-600').trim().toLowerCase(), inResto: !!d.closest('.theme-resto') } })()`)
    expect(`${label}: primary token is ${expectedPrimary}`, theme.primary === expectedPrimary, `got ${theme.primary}`)
    expect(`${label}: portal ${expectResto ? 'carries' : 'does not carry'} the Resto theme`, theme.inResto === expectResto)
    let prev = (await dialogState()).i
    const fails = []
    for (let k = 1; k <= opened.n + 2; k++) {
      await page.key('Tab')
      const st = await dialogState()
      const want = (prev + 1) % opened.n
      if (!st.open || !st.inside || st.i !== want) fails.push(`fwd ${k}: got ${st.i} want ${want}`)
      prev = st.i
    }
    for (let k = 1; k <= opened.n + 2; k++) {
      await page.key('Tab', { shift: true })
      const st = await dialogState()
      const want = (prev - 1 + opened.n) % opened.n
      if (!st.open || !st.inside || st.i !== want) fails.push(`back ${k}: got ${st.i} want ${want}`)
      prev = st.i
    }
    expect(`${label}: every Tab / Shift+Tab press moves one control and wraps inside`, fails.length === 0, fails.join('; '))
    await page.key('Escape')
    expect(`${label}: Escape closes`, !(await dialogOpen()))
    expect(`${label}: scroll restored`, (await page.ev('document.body.style.overflow')) === '')
    expect(`${label}: focus returned to the trigger`, await page.ev(`document.activeElement?.hasAttribute('data-trigger') ?? false`))
  }

  const fit = async (label) => {
    const r = await page.ev(`(() => {
      const d = document.querySelector('[role=dialog]'); if (!d) return null
      const b = d.getBoundingClientRect()
      const btns = [...d.querySelectorAll('button')].filter((x) => x.closest('[role=dialog]') === d && x.getBoundingClientRect().bottom > b.bottom - 90)
      const last = [...d.querySelectorAll('button')].pop().getBoundingClientRect()
      return { top: b.top, bottom: b.bottom, vh: innerHeight, footerVisible: last.bottom <= innerHeight && last.top >= 0, n: btns.length }
    })()`)
    if (!expect(`${label}: dialog present for the fit check`, r)) return
    expect(`${label}: dialog inside the viewport with its footer reachable`, r.top >= 0 && r.bottom <= r.vh && r.footerVisible, JSON.stringify(r))
  }

  const noHScroll = async (label) => expect(`${label}: no horizontal scroll`, await page.ev('document.documentElement.scrollWidth <= window.innerWidth'))

  // ================= A. Owner: hub, navigation, theme =================
  await reset('Owner')
  await page.goto('/restaurant/setup')
  await page.shot('setup-overview-1280x800')
  expect('overview renders inside .theme-resto', await page.ev(`!!document.querySelector('.theme-resto')`))
  expect('the sidebar chrome is inside the Resto theme', await page.ev(`(() => { const a = document.querySelector('aside'); return !!a && !!a.closest('.theme-resto') })()`))
  expect('sidebar offers "Restaurant setup" to an Owner', await page.ev(`!![...document.querySelectorAll('aside a')].find((a) => a.textContent.trim() === 'Restaurant setup')`))
  expect('six section tabs', (await page.ev(`document.querySelectorAll('nav[aria-label="Restaurant setup sections"] a').length`)) === 6)
  expect('checklist says the default branch is ready', (await page.ev(`document.querySelector('[data-testid=setup-readiness]')?.innerText ?? ''`)).includes('ready to take orders'))
  expect('"Product stations" is OK and mentions the single-station default', await page.ev(`document.querySelector('[data-key=assignments]')?.innerText.includes('only station by default') ?? false`))
  await noHScroll('overview @1280x800')

  // ================= B. Order types (full replace of both flags) =================
  await page.goto('/restaurant/setup/service-types')
  expect('Save is disabled until something changes', await page.ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save order types')?.disabled === true`))
  expect('turn Bill out off', await page.clickText('Bill out'))
  expect('Save order types', await page.clickText('Save order types'))
  await page.sleep(700)
  const stLog = await log()
  const put = stLog.find((e) => e.startsWith('PUT /api/branches/b1/resto-service-types'))
  expect('PUT sends BOTH flags (full replace)', !!put && put.includes('"supportsPayAsYouOrder":true') && put.includes('"supportsBillOut":false'), put)
  await page.goto('/restaurant/setup')
  expect('with Bill out off, tables are no longer required by the checklist', await page.ev(`!document.querySelector('[data-key=tables]')`))

  // ================= C. Tables =================
  await reset('Owner')
  await page.goto('/restaurant/setup/tables')
  expect('both fixture tables are listed', (await body()).includes('Table 1') && (await body()).includes('Table 2'))
  expect('"Add table" opens a dialog', (await page.clickText('Add table')) && (await waitDialog()))
  expect('type a duplicate name (different case)', await page.typeInto('[role=dialog] input[name="resto-name"]', 'table 1'))
  expect('submit', await page.clickWithin('[role=dialog]', 'Add table'))
  await page.sleep(600)
  expect('duplicate is shown on the name field and the dialog stays open', (await dialogOpen()) && (await dialogText()).includes('already exists'))
  expect('a different name is accepted', await page.typeInto('[role=dialog] input[name="resto-name"]', 'Patio 1'))
  expect('submit again', await page.clickWithin('[role=dialog]', 'Add table'))
  expect('dialog closes and the new table appears', (await waitDialog(false)) && (await page.waitFor(`document.body.innerText.includes('Patio 1')`)))

  expect('disable the OCCUPIED table', await page.clickText('Disable Table 1'))
  await waitDialog()
  await page.waitFor(`document.querySelector('[role=dialog]').innerText.includes('open order')`)
  const occupied = await dialogText()
  expect('occupied-table copy: the order stays open and can be completed, no new visit', occupied.includes('stays open') && occupied.includes('no new visit'), occupied.slice(0, 160))
  await page.shot('setup-tables-disable-occupied')
  expect('confirm disable', await page.clickWithin('[role=dialog]', 'Disable table'))
  await waitDialog(false)
  expect('table is now Disabled and can be enabled again', await page.waitFor(`document.body.innerText.includes('Disabled') && [...document.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'Enable Table 1')`))
  expect('disable a FREE table shows the plain copy', (await page.clickText('Disable Table 2')) && (await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('Nothing else changes')`)))
  await page.key('Escape')
  await modalContract('table disable dialog', 'Disable Table 2', TEAL)

  // ================= D. Stations and the D-30 flow =================
  const openAddStation = async (name) => {
    await page.goto('/restaurant/setup/stations')
    await page.clickText('Add station')
    await waitDialog()
    await page.typeInto('[role=dialog] input[name="resto-name"]', name)
    await page.clickWithin('[role=dialog]', 'Add station')
  }
  const step = (kind) => page.ev(`document.querySelector('[data-step=${kind}]')?.getAttribute('data-status') ?? null`)
  const summaryText = () => page.ev(`document.querySelector('[data-testid=flow-summary]')?.innerText ?? ''`)

  // D1. warning, then assign-then-add, in that order
  await reset('Owner')
  await openAddStation('Bar')
  expect('D-30: the warning appears (one active station, 3 products on the default)', await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`))
  const warn = await dialogText()
  expect('warning names the count and the existing station', warn.includes('3 products') && warn.includes('Kitchen'), warn.slice(0, 200))
  await page.shot('setup-stations-warning-1280x800')
  const before = await log()
  expect('NOTHING is sent before the user chooses (no bulk, no create)', posts(before, 'station-assignments/bulk').length === 0 && posts(before, '/api/resto/stations').length === 0)
  expect('the three choices are offered', (await hasInDialog('Cancel')) && (await hasInDialog('Add without assigning')) && (await page.ev(`!![...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.startsWith('Assign 3 products'))`)))
  expect('choose assign-then-add', await page.ev(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.startsWith('Assign 3 products')); if (!b) return false; b.click(); return true })()`))
  expect('both steps reach Done', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`))
  expect('assign step Done too', (await step('assign')) === 'done')
  expect('summary reports both results', (await summaryText()).includes('3 products assigned to “Kitchen”') && (await summaryText()).includes('“Bar” was added'))
  const order = await log()
  const iBulk = order.findIndex((e) => e.includes('station-assignments/bulk'))
  const iCreate = order.findIndex((e) => e.startsWith('POST /api/resto/stations'))
  expect('call order: bulk assign to the EXISTING station first, then create', iBulk >= 0 && iCreate > iBulk, `bulk@${iBulk} create@${iCreate}`)
  const st1 = await serverState()
  expect('server state: 3 explicit rows on the existing station, 2 stations', st1.assignments.length === 3 && st1.assignments.every((a) => a.stationId === 's1') && st1.stations.length === 2)
  await page.shot('setup-stations-flow-done')
  await page.clickWithin('[role=dialog]', 'Done')

  // D2. step A fails: nothing changes, create is never attempted, retry works
  await reset('Owner')
  await control('/__fail/bulk/conflict')
  await openAddStation('Bar')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  await page.ev(`[...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.startsWith('Assign 3 products')).click()`)
  expect('assign step Failed', await page.waitFor(`document.querySelector('[data-step=assign]')?.getAttribute('data-status') === 'failed'`))
  expect('create step still Waiting (never attempted)', (await step('create')) === 'waiting')
  expect('summary says nothing was changed and the station was not added', (await summaryText()).includes('Nothing was changed') && (await summaryText()).includes('has not been added'))
  const afterFail = await log()
  expect('no station was created', posts(afterFail, '/api/resto/stations').length === 0)
  expect('"Try again" and "Close" are offered', (await hasInDialog('Try again')) && (await hasInDialog('Close')))
  expect('retry succeeds', (await page.clickWithin('[role=dialog]', 'Try again')) && (await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`)))
  await page.clickWithin('[role=dialog]', 'Done')

  // D3. step A done, step B fails (name taken): the assignment stays, the summary says so, retry repeats ONLY create
  await reset('Owner')
  await openAddStation('kitchen')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  await page.ev(`[...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.startsWith('Assign 3 products')).click()`)
  expect('create step Failed after assign Done', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'failed'`))
  expect('assign step Done', (await step('assign')) === 'done')
  const partial = await summaryText()
  expect('NOT reported as full success: says the products stay assigned and the station was not added', partial.includes('stay assigned to “Kitchen”') && partial.includes('has not been added'), partial)
  expect('the name field is back with the server message', (await dialogText()).includes('already exists'))
  expect('server kept the assignment', (await serverState()).assignments.length === 3)
  await page.shot('setup-stations-partial-failure')
  expect('correct the name', await page.typeInto('[role=dialog] input[name="resto-name"]', 'Bar'))
  expect('retry', await page.clickWithin('[role=dialog]', 'Add station'))
  expect('create Done', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`))
  const log3 = await log()
  expect('the bulk assignment was NOT repeated by the retry', posts(log3, 'station-assignments/bulk').length === 1, `bulk calls: ${posts(log3, 'station-assignments/bulk').length}`)
  expect('server: 2 stations', (await serverState()).stations.length === 2)
  await page.clickWithin('[role=dialog]', 'Done')

  // D4. unknown create outcome: never claims success; re-reads the server; a dropped response after success is recognised
  await reset('Owner')
  await control('/__fail/createStation/network')
  await openAddStation('Bar')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  await page.ev(`[...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.startsWith('Assign 3 products')).click()`)
  expect('create step is "Not confirmed" (unknown), not Done', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'unknown'`))
  const uncertain = await summaryText()
  expect('uncertain create: states only that no response arrived and the list does not show it (no claim it failed or succeeded)',
    uncertain.includes('No response was received for adding “Bar”') && uncertain.includes('not in the station list right now') && uncertain.includes('may still be added')
      && !/was added|has been added|has not been added/.test(uncertain), uncertain)
  expect('server: no Bar was actually created', (await serverState()).stations.length === 1)
  await control('/__fail/lateCreate/x')
  expect('retry when the server applies it but the response is lost', await page.clickWithin('[role=dialog]', 'Add station'))
  expect('the UI re-reads the list, finds the station and reports Done (no duplicate)', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`))
  const reconciledText = await summaryText()
  expect('reconciled wording: it is in the list because the list was checked, not because the request was confirmed',
    reconciledText.includes('“Bar” is now in the station list') && reconciledText.includes('confirmation did not reach this screen') && reconciledText.includes('the list was checked') && !reconciledText.includes('“Bar” was added'), reconciledText)
  expect('server: exactly one Bar', (await serverState()).stations.filter((s) => s.name === 'Bar').length === 1)
  await page.clickWithin('[role=dialog]', 'Done')

  // D5. "Add without assigning" and the resulting checklist
  await reset('Owner')
  await openAddStation('Bar')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  expect('choose "Add without assigning"', await page.clickWithin('[role=dialog]', 'Add without assigning'))
  expect('create Done with the assign step skipped', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done' && !document.querySelector('[data-step=assign]')`))
  expect('summary says 3 products have no station', (await summaryText()).includes('3 products have no station'))
  expect('no bulk call was made', posts(await log(), 'station-assignments/bulk').length === 0)
  await page.clickWithin('[role=dialog]', 'Done')
  await page.goto('/restaurant/setup')
  expect('checklist now blocks on 3 unassigned products', await page.ev(`document.querySelector('[data-key=unassigned]')?.innerText.includes('3 products have no station') ?? false`))
  expect('and says the branch is not ready', (await page.ev(`document.querySelector('[data-testid=setup-readiness]')?.innerText ?? ''`)).includes('still needs'))

  // D6. a third station needs no warning (not the single-station case any more)
  await openAddStation('Grill')
  expect('no warning with two active stations: created directly', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done' && !document.querySelector('[data-step=assign]')`))
  await page.clickWithin('[role=dialog]', 'Done')

  // D8. uncertain create AND the follow-up list read fails; the server did apply the create. The retry then hits a name clash.
  await reset('Owner')
  await page.goto('/restaurant/setup/stations')
  await control('/__fail/lateCreate/x')
  await control('/__fail/listStations/server')
  await page.clickText('Add station')
  await waitDialog()
  await page.typeInto('[role=dialog] input[name="resto-name"]', 'Bar')
  await page.ev(`document.querySelector('[role=dialog] input[name="resto-name"]').form.requestSubmit()`)
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  expect('"Add without assigning" (so no other station-list read consumes the injected failure)', await page.clickWithin('[role=dialog]', 'Add without assigning'))
  expect('create is "Not confirmed"', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'unknown'`))
  const unreadable = await summaryText()
  expect('unreadable list: says so and does not claim whether it was added', unreadable.includes('could not be checked') && unreadable.includes('not known whether it was added') && !/“Bar” was added|has been added|has not been added|failed/.test(unreadable), unreadable)
  expect('server DID create it (the dialog could not know)', (await serverState()).stations.filter((s) => s.name === 'Bar').length === 1)
  expect('retry', await page.clickWithin('[role=dialog]', 'Add station'))
  expect('name clash with an earlier uncertain attempt is reconciled by checking the list', await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`))
  expect('wording says it is in the list (checked), not "added by this request"', (await summaryText()).includes('is now in the station list') && (await summaryText()).includes('the list was checked'))
  expect('still exactly one Bar on the server', (await serverState()).stations.filter((s) => s.name === 'Bar').length === 1)
  await page.clickWithin('[role=dialog]', 'Done')
  // a clash with a name that EXISTED BEFORE the dialog is never presented as reconciled
  await openAddStation('kitchen')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('already exists')`)
  expect('a genuine pre-existing name clash stays a plain failure', (await dialogOpen()) && (await step('create')) !== 'done')
  await page.key('Escape')

  // D7. disable-station copy
  await reset('Owner')
  await page.goto('/restaurant/setup/stations')
  expect('disable the station', await page.clickText('Disable Kitchen'))
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('kitchen display')`)
  const sd = await dialogText()
  expect('station copy: tickets stay, drafts stay, no new items', sd.includes('No new items') && sd.includes('3 tickets') && sd.includes('2 draft items'), sd.slice(0, 220))
  await page.key('Escape')

  // ================= E. Product → station assignment =================
  await reset('Owner')
  await page.goto('/restaurant/setup/stations')
  await openAddStation('Bar')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  await page.clickWithin('[role=dialog]', 'Add without assigning')
  await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`)
  await page.clickWithin('[role=dialog]', 'Done')
  await page.goto('/restaurant/setup/assignments')
  await page.shot('setup-assignments-1280x800')
  expect('three products shown as Unassigned', (await page.ev(`[...document.querySelectorAll('tbody tr')].filter((r) => r.innerText.toLowerCase().includes('unassigned')).length`)) === 3)
  expect('summary strip shows 3 unassigned', (await page.ev(`document.querySelector('[data-testid=assignment-summary]')?.innerText ?? ''`)).toLowerCase().includes('3 unassigned'))
  expect('assign Chicken Inasal to Bar (s2 id from the stub)', await page.selectValue('select[aria-label="Station for Chicken Inasal"]', (await serverState()).stations.find((s) => s.name === 'Bar').id))
  await page.sleep(500)
  expect('server stored the explicit assignment', (await serverState()).assignments.some((a) => a.productId === 'p1'))
  expect('row now Assigned and offers Clear', await page.ev(`(() => { const r = [...document.querySelectorAll('tbody tr')].find((x) => x.innerText.includes('Chicken Inasal')); const t = r?.innerText.toLowerCase() ?? ''; return !!r && t.includes('assigned') && !t.includes('unassigned') && !!r.querySelector('button[aria-label="Clear station for Chicken Inasal"]') })()`))
  // disabled station is NOT the same as unassigned
  await page.goto('/restaurant/setup/stations')
  await page.clickText('Disable Bar')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('assigned to it')`)
  expect('station disable copy counts the assigned product', (await dialogText()).includes('1 product is assigned'))
  await page.clickWithin('[role=dialog]', 'Disable station')
  await waitDialog(false)
  await page.goto('/restaurant/setup/assignments')
  expect('product on a disabled station is labelled as such (not "Unassigned")', await page.ev(`(() => { const r = [...document.querySelectorAll('tbody tr')].find((x) => x.innerText.includes('Chicken Inasal')); const t = r?.innerText.toLowerCase() ?? ''; return !!r && t.includes('disabled station') && t.includes('bar') && !t.includes('unassigned') })()`))
  expect('state filter "On a disabled station" shows only it', await (async () => {
    await page.selectValue('select[name="state"]', 'AssignedDisabled')
    await page.sleep(700)
    return page.ev(`document.querySelectorAll('tbody tr').length === 1 && document.querySelector('tbody').innerText.includes('Chicken Inasal')`)
  })())
  expect('the disabled station is not offered as a choice', await page.ev(`![...document.querySelector('select[aria-label="Station for Chicken Inasal"]').options].some((o) => o.textContent === 'Bar')`))
  await page.selectValue('select[name="state"]', '')
  await page.sleep(600)
  // bulk: failure first (nothing changes), then success
  expect('choose a station for the bulk action', await page.selectValue('select[name="bulk-station"]', 's1'))
  await control('/__fail/bulk/conflict')
  expect('"Assign all" opens the confirmation', (await page.clickText('Assign all')) && (await waitDialog()))
  expect('confirmation states the count and that it is all-or-nothing', (await dialogText()).includes('all-or-nothing') && /\d+ products? without/.test(await dialogText()), (await dialogText()).slice(0, 200))
  const stBefore = JSON.stringify((await serverState()).assignments)
  expect('confirm', await page.clickWithin('[role=dialog]', 'Assign'))
  expect('conflict is reported as "nothing was changed"', await page.waitFor(`document.body.innerText.includes('nothing was changed')`))
  expect('server assignments unchanged by the failed bulk', JSON.stringify((await serverState()).assignments) === stBefore)
  expect('retry the bulk', (await page.clickText('Assign all')) && (await waitDialog()) && (await page.clickWithin('[role=dialog]', 'Assign')))
  expect('every product now has a row', await page.waitFor(`document.body.innerText.includes('assigned to “Kitchen”')`))
  expect('server: 3 explicit rows', (await serverState()).assignments.length === 3)

  // ================= E2. Assignment pagination (12 per page) =================
  await reset('Owner')
  await control('/__products/30')
  await page.goto('/restaurant/setup/assignments?branchId=b1')
  const pageInfo = () => page.ev(`(() => ({
    rows: [...document.querySelectorAll('tbody tr')].map((r) => r.querySelector('td')?.innerText.trim()),
    range: [...document.querySelectorAll('p')].map((p) => p.innerText).find((t) => /\\d+–\\d+ of \\d+/.test(t)) ?? null,
    next: [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Next')?.disabled ?? null,
    prev: [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Previous')?.disabled ?? null,
    search: location.search,
  }))()`)
  const p1 = await pageInfo()
  await page.shot('setup-assignments-page1-of-3')
  expect('page 1 shows 12 rows and "1–12 of 33"', p1.rows.length === 12 && p1.range === '1–12 of 33', JSON.stringify([p1.rows.length, p1.range]))
  expect('Previous is disabled on page 1, Next is enabled', p1.prev === true && p1.next === false)
  expect('summary counts all 33 products', (await page.ev(`document.querySelector('[data-testid=assignment-summary]').innerText.toLowerCase()`)).includes('33 active products'))
  expect('Next → page 2 (URL carries page=2, branch kept)', (await page.clickText('Next')) && (await page.waitFor(`location.search.includes('page=2')`)) && (await page.ev(`location.search.includes('branchId=b1')`)))
  await page.sleep(500)
  const p2 = await pageInfo()
  expect('page 2 shows the next 12 rows and "13–24 of 33"', p2.rows.length === 12 && p2.range === '13–24 of 33' && p2.rows[0] !== p1.rows[0], JSON.stringify([p2.rows.length, p2.range]))
  expect('Next → page 3 (9 rows, "25–33 of 33", Next disabled)', (await page.clickText('Next')) && (await page.waitFor(`location.search.includes('page=3')`)) && (await (async () => { await page.sleep(500); const x = await pageInfo(); return x.rows.length === 9 && x.range === '25–33 of 33' && x.next === true && x.prev === false })()))
  const p3 = await pageInfo()
  const seen = [...p1.rows, ...p2.rows, ...p3.rows]
  expect('across the three pages: 33 distinct products, none repeated or missing', new Set(seen).size === 33 && seen.length === 33)
  expect('and in a stable alphabetical order', seen.every((n, i) => i === 0 || seen[i - 1].localeCompare(n) <= 0), seen.slice(0, 4).join(', '))
  expect('Previous goes back to page 2', (await page.clickText('Previous')) && (await page.waitFor(`location.search.includes('page=2')`)))
  await page.goto('/restaurant/setup/assignments?branchId=b1&page=2')
  expect('a reload / shared link at page=2 shows page 2 again', (await pageInfo()).range === '13–24 of 33')
  expect('an action on page 2 keeps you on page 2', await (async () => {
    const name = (await pageInfo()).rows[0]
    const target = await page.ev(`document.querySelector('select[aria-label^="Station for "]').getAttribute('aria-label')`)
    const ok = await page.selectValue(`select[aria-label="${target}"]`, 's1')
    await page.sleep(700)
    const after = await pageInfo()
    return ok && after.search.includes('page=2') && after.range === '13–24 of 33' && after.rows[0] === name
  })())
  expect('changing the search returns to page 1 and narrows the list', await (async () => {
    await page.typeInto('input[aria-label="Search products"]', 'Item 02')
    await page.sleep(1200)
    const x = await pageInfo()
    return !x.search.includes('page=') && x.rows.length === 10 && x.rows.every((n) => n.startsWith('Item 02')) && x.next === null
  })())
  await page.typeInto('input[aria-label="Search products"]', '')
  await page.sleep(1000)
  // filter + page: a second station makes everything Unassigned; the state filter resets to page 1
  await reset('Owner')
  await control('/__products/30')
  await page.goto('/restaurant/setup/stations')
  await page.clickText('Add station')
  await waitDialog()
  await page.typeInto('[role=dialog] input[name="resto-name"]', 'Bar')
  await page.ev(`document.querySelector('[role=dialog] input[name="resto-name"]').form.requestSubmit()`)
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  await page.clickWithin('[role=dialog]', 'Add without assigning')
  await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`)
  await page.clickWithin('[role=dialog]', 'Done')
  await page.goto('/restaurant/setup/assignments?branchId=b1&page=3')
  expect('on page 3 before filtering', (await pageInfo()).range === '25–33 of 33')
  expect('choose the "Unassigned" filter', await page.selectValue('select[name="state"]', 'Unassigned'))
  await page.sleep(800)
  const f1 = await pageInfo()
  expect('changing the filter from page 3 returns to page 1 (no stale page)', !f1.search.includes('page=') && f1.search.includes('state=Unassigned') && f1.rows.length === 12 && f1.range === '1–12 of 33', JSON.stringify([f1.search, f1.range]))
  // the list shrinks under the user: last page, filtered, the only row gets a station
  await reset('Owner')
  await control('/__products/10') // 13 products: pages of 12 + 1
  await page.goto('/restaurant/setup/stations')
  await page.clickText('Add station')
  await waitDialog()
  await page.typeInto('[role=dialog] input[name="resto-name"]', 'Bar')
  await page.ev(`document.querySelector('[role=dialog] input[name="resto-name"]').form.requestSubmit()`)
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  await page.clickWithin('[role=dialog]', 'Add without assigning')
  await page.waitFor(`document.querySelector('[data-step=create]')?.getAttribute('data-status') === 'done'`)
  await page.clickWithin('[role=dialog]', 'Done')
  await page.goto('/restaurant/setup/assignments?branchId=b1&state=Unassigned&page=2')
  const lone = await pageInfo()
  expect('last filtered page holds exactly one row ("13–13 of 13")', lone.rows.length === 1 && lone.range === '13–13 of 13', JSON.stringify([lone.rows.length, lone.range]))
  const loneTarget = await page.ev(`document.querySelector('select[aria-label^="Station for "]').getAttribute('aria-label')`)
  expect('give that last row a station (it leaves the Unassigned filter)', await page.selectValue(`select[aria-label="${loneTarget}"]`, 's1'))
  expect('the emptied page says so and offers the way back instead of "no products"', await page.waitFor(`document.body.innerText.includes('This page is now empty') && !document.body.innerText.includes('No products match')`))
  await page.shot('setup-assignments-emptied-page')
  expect('"Go to the last page" lands on page 1 with the remaining 12', (await page.clickText('Go to the last page')) && (await page.waitFor(`!location.search.includes('page=2')`)) && await (async () => { await page.sleep(600); return (await pageInfo()).rows.length === 12 })())

  // ================= F. Menu options: Owner =================
  await reset('Owner')
  await page.goto('/restaurant/setup/menu')
  await page.shot('setup-menu-owner-1280x800')
  expect('Owner has no read-only notice', !(await page.ev(`!!document.querySelector('[data-testid=read-only-notice]')`)))
  expect('groups listed with option counts and attachment counts', (await body()).includes('Size') && (await body()).includes('Extras') && (await body()).includes('Attached to 1 product'))
  expect('Owner can add a group', await has('Add modifier group'))
  expect('open Add modifier group', (await page.clickText('Add modifier group')) && (await waitDialog()))
  expect('selection type is stated as permanent', (await dialogText()).includes('cannot be changed after the group is created'))
  expect('duplicate group name (different case)', await page.typeInto('[role=dialog] input[name="group-name"]', 'size'))
  expect('create', await page.clickWithin('[role=dialog]', 'Create group'))
  await page.sleep(600)
  expect('duplicate group shown on the field, dialog open', (await dialogOpen()) && (await dialogText()).includes('already exists'))
  expect('new group with an initial option', await page.typeInto('[role=dialog] input[name="group-name"]', 'Spice level'))
  expect('add an option row', await page.clickWithin('[role=dialog]', 'Add option row'))
  expect('type the option name', await page.typeInto('[role=dialog] input[name="opt-name-0"]', 'Hot'))
  expect('create again', await page.clickWithin('[role=dialog]', 'Create group'))
  expect('group appears', (await waitDialog(false)) && (await page.waitFor(`document.body.innerText.includes('Spice level')`)))
  expect('add an option with an invalid price is blocked client-side', await (async () => {
    await page.clickText('Add option to Spice level')
    await waitDialog()
    await page.typeInto('[role=dialog] input[name="option-name"]', 'Mild')
    await page.typeInto('[role=dialog] input[name="option-price"]', '-5')
    await page.clickWithin('[role=dialog]', 'Save option')
    await page.sleep(300)
    const stillOpen = (await dialogOpen()) && (await dialogText()).includes('0 or more')
    await page.key('Escape')
    return stillOpen
  })())
  expect('Disabling a group explains the real effect', (await page.clickText('Disable group Extras')) && (await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('not offered when ordering')`)))
  expect('and that placed orders are untouched', (await dialogText()).includes('already placed'))
  await page.key('Escape')

  // attachments
  expect('open Chicken Inasal groups', (await page.clickText('Edit modifier groups for Chicken Inasal')) && (await waitDialog()))
  await page.waitFor(`document.querySelectorAll('[role=dialog] ol li').length === 2`)
  expect('attached groups listed in stored order, Size required', await page.ev(`(() => { const li = [...document.querySelectorAll('[role=dialog] ol li')]; return li[0].innerText.includes('Size') && li[0].innerText.includes('Required') && li[1].innerText.includes('Extras') })()`))
  expect('boundary buttons disabled (first can not move up, last can not move down)', await page.ev(`document.querySelector('[role=dialog] button[aria-label="Move Size up"]').disabled && document.querySelector('[role=dialog] button[aria-label="Move Extras down"]').disabled`))
  expect('Save is disabled until something changes', !(await page.ev(`!![...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Save groups' && !b.disabled)`)))
  expect('move Extras up', await page.clickWithin('[role=dialog]', 'Move Extras up'))
  expect('only ACTIVE unattached groups can be added (Sauces is disabled, Spice level is active)', await page.ev(`(() => { const o = [...document.querySelectorAll('[role=dialog] select[name=add-group] option')].map((x) => x.textContent); return o.includes('Spice level') && !o.includes('Sauces') })()`))
  expect('add Spice level', (await page.selectValue('[role=dialog] select[name=add-group]', (await page.ev(`[...document.querySelectorAll('[role=dialog] select[name=add-group] option')].find((x) => x.textContent === 'Spice level').value`)))) && (await page.clickWithin('[role=dialog]', 'Add group')))
  expect('mark it required', await page.clickWithin('[role=dialog]', 'Required: Spice level'))
  await page.shot('setup-attachments-modal')
  expect('save', await page.clickWithin('[role=dialog]', 'Save groups'))
  expect('modal closes after save', await waitDialog(false))
  const saved = (await log()).filter((e) => e.startsWith('PUT /api/resto/products/p1/modifier-groups')).pop() ?? ''
  const payload = saved.slice(saved.indexOf('{'))
  const sentGroups = payload ? JSON.parse(payload).groups : []
  expect('PUT is a full replace with contiguous display orders 1..3 in on-screen order', sentGroups.map((g) => `${g.modifierGroupId}:${g.displayOrder}:${g.isRequired}`).join(',') === 'g2:1:false,g1:2:true,' + sentGroups[2]?.modifierGroupId + ':3:true', saved)
  await page.goto('/restaurant/setup/menu')
  await page.clickText('Edit modifier groups for Chicken Inasal')
  await waitDialog()
  await page.waitFor(`document.querySelectorAll('[role=dialog] ol li').length === 3`)
  expect('after a reload the saved order is shown', await page.ev(`[...document.querySelectorAll('[role=dialog] ol li')].map((li) => li.innerText.split('\\n')[0]).join('|') === 'Extras|Size|Spice level'`))
  await page.key('Escape')
  await modalContract('attachments modal', 'Edit modifier groups for Pork Sisig', TEAL)

  // --- unsaved changes: discard confirmation ---
  const groupOrder = () => page.ev(`[...document.querySelectorAll('[role=dialog] ol li')].map((li) => li.innerText.split('\\n')[0]).join('|')`)
  const confirmation = () => page.ev(`!!document.querySelector('[data-testid=discard-confirmation]')`)
  const putCount = async () => (await log()).filter((e) => e.startsWith('PUT /api/resto/products/p1/modifier-groups')).length
  const openChicken = async () => { await page.goto('/restaurant/setup/menu'); await page.clickText('Edit modifier groups for Chicken Inasal'); await waitDialog(); await page.waitFor(`document.querySelectorAll('[role=dialog] ol li').length === 3`) }

  await openChicken()
  expect('saved order is Extras|Size|Spice level', (await groupOrder()) === 'Extras|Size|Spice level')
  expect('UNCHANGED dialog closes on Escape with no prompt', (await page.key('Escape'), !(await dialogOpen())))
  await openChicken()
  await page.clickWithin('[role=dialog]', 'Move Spice level up')
  expect('edit made (order changed)', (await groupOrder()) === 'Extras|Spice level|Size')
  const putsBefore = await putCount()
  await page.key('Escape')
  expect('Escape with unsaved changes asks first (dialog stays open)', (await dialogOpen()) && (await confirmation()))
  const question = await dialogText()
  expect('the question names the product and says nothing was saved', question.includes('Discard your changes to Chicken Inasal?') && question.includes('have not saved'), question.slice(0, 160))
  expect('"Keep editing" is focused and both choices are offered', await page.ev(`document.activeElement?.textContent.trim() === 'Keep editing'`) && (await hasInDialog('Discard changes')))
  await page.shot('setup-attachments-discard-confirmation')
  await page.key('Escape')
  expect('Escape on the question means "keep editing": edits are intact', !(await confirmation()) && (await groupOrder()) === 'Extras|Spice level|Size')
  await page.clickWithin('[role=dialog]', 'Cancel')
  expect('Cancel also asks', (await confirmation()) && (await dialogOpen()))
  await page.clickWithin('[role=dialog]', 'Keep editing')
  expect('Keep editing returns to the edits, unchanged', !(await confirmation()) && (await groupOrder()) === 'Extras|Spice level|Size')
  await page.ev(`document.querySelector('[role=dialog] [data-modal-close]').click()`)
  expect('the X button asks too', (await confirmation()) && (await dialogOpen()))
  await page.clickWithin('[role=dialog]', 'Keep editing')
  await page.ev(`document.querySelector('button[aria-label=Close][aria-hidden=true]').click()`)
  expect('clicking the backdrop asks too', (await confirmation()) && (await dialogOpen()))
  expect('Discard changes closes the dialog', (await page.clickWithin('[role=dialog]', 'Discard changes')) && (await waitDialog(false)))
  expect('discarding sent nothing to the server', (await putCount()) === putsBefore)
  await openChicken()
  expect('reopening shows the SAVED order, not the discarded edit', (await groupOrder()) === 'Extras|Size|Spice level')
  await page.clickWithin('[role=dialog]', 'Move Spice level up')
  await page.clickWithin('[role=dialog]', 'Move Spice level down')
  expect('moving a group and moving it back is not a change: Escape closes without a prompt', (await page.key('Escape'), !(await dialogOpen())))
  await openChicken()
  await page.clickWithin('[role=dialog]', 'Move Spice level up')
  expect('saving closes without a prompt and persists', (await page.clickWithin('[role=dialog]', 'Save groups')) && (await waitDialog(false)) && (await putCount()) === putsBefore + 1)
  await openChicken()
  expect('the saved edit is what reopens', (await groupOrder()) === 'Extras|Spice level|Size')
  await page.key('Escape')

  // ================= G. Manager: branch-owned editing yes, shared menu read-only =================
  await reset('Manager', { secondBranch: true })
  await page.goto('/restaurant/setup/menu')
  await page.shot('setup-menu-manager-readonly')
  expect('Manager sees the read-only explanation', (await page.ev(`document.querySelector('[data-testid=read-only-notice]')?.innerText ?? ''`)).includes('only an Owner or Admin'))
  expect('no "Add modifier group"', !(await has('Add modifier group')))
  expect('no group Rename/Disable controls', await page.ev(`![...document.querySelectorAll('button')].some((b) => /^(Rename group|Disable group|Enable group|Edit option|Add option to)/.test(b.getAttribute('aria-label') ?? b.textContent.trim()))`))
  expect('groups and options are still visible', (await body()).includes('Size') && (await body()).includes('Large'))
  expect('product rows offer "View groups" (not Edit)', (await has('View modifier groups for Chicken Inasal')) && !(await has('Edit modifier groups for Chicken Inasal')))
  expect('open the product read-only', (await page.clickText('View modifier groups for Chicken Inasal')) && (await waitDialog()))
  await page.waitFor(`document.querySelectorAll('[role=dialog] ol li').length === 2`)
  expect('read-only dialog lists the groups but has no move/remove/required/add/save controls', await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); const t = [...d.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent.trim()); return d.querySelectorAll('ol li').length === 2 && !t.some((x) => /^(Move|Remove|Save groups|Add group)/.test(x)) && !d.querySelector('[role=switch]') && !d.querySelector('select') })()`))
  await page.key('Escape')
  const mgrLog = await log()
  expect('the Manager session made no write to modifier groups or attachments', !mgrLog.some((e) => /^(POST|PUT)/.test(e) && (e.includes('/modifier-groups') || e.includes('/products/'))))

  await page.goto('/restaurant/setup/tables')
  expect('branch bar is a fixed label with no picker', await page.ev(`!document.querySelector('select[name=branch]') && document.querySelector('[data-testid=branch-bar]').innerText.includes('Main Branch')`))
  expect('only their own branch exists for them (BGC is not offered)', !(await body()).includes('BGC'))
  expect('Manager can add a table in their own branch', (await page.clickText('Add table')) && (await waitDialog()) && (await page.typeInto('[role=dialog] input[name="resto-name"]', 'Bar counter')) && (await page.clickWithin('[role=dialog]', 'Add table')))
  expect('and it appears', await page.waitFor(`document.body.innerText.includes('Bar counter')`))
  await page.goto('/restaurant/setup/tables?branchId=b2')
  expect('a hand-edited ?branchId= for a branch they cannot see falls back to their own', await page.ev(`document.querySelector('[data-testid=branch-bar]').innerText.includes('Main Branch') && !document.body.innerText.includes('BGC')`))
  expect('Manager can edit stations of their own branch', await (async () => { await page.goto('/restaurant/setup/stations'); return has('Rename Kitchen') })())

  // ================= H. Owner with two branches: picker, URL persistence, no stale data =================
  await reset('Owner', { secondBranch: true })
  await page.goto('/restaurant/setup/tables')
  expect('picker is offered with both branches', await page.ev(`[...document.querySelector('select[name=branch]').options].map((o) => o.textContent).join('|') === 'Main Branch|BGC Branch'`))
  expect('Main Branch tables shown', (await body()).includes('Table 1'))
  expect('switch to BGC', await page.selectValue('select[name=branch]', 'b2'))
  expect('URL carries ?branchId=b2', await page.waitFor(`location.search.includes('branchId=b2')`))
  expect('BGC has no tables and Main\'s are not shown (no stale data)', await page.waitFor(`document.body.innerText.includes('No tables yet') && !document.body.innerText.includes('Table 1')`))
  await page.goto('/restaurant/setup/tables?branchId=b2')
  expect('a refresh / shared link keeps BGC', await page.ev(`document.querySelector('select[name=branch]').value === 'b2' && document.body.innerText.includes('No tables yet')`))
  await page.clickText('Order types')
  await page.sleep(900)
  expect('tabs keep the branch in the URL', await page.ev(`location.pathname === '/restaurant/setup/service-types' && location.search.includes('branchId=b2')`))
  expect('BGC order types reflect BGC (Bill out off)', await page.ev(`document.querySelector('[role=switch][aria-label="Bill out"]').getAttribute('aria-checked') === 'false'`))

  // ================= I. Other roles are blocked =================
  for (const role of ['Cashier', 'KitchenStaff']) {
    await reset(role)
    await page.goto('/restaurant/setup/tables')
    expect(`${role}: setup shows the forbidden view`, (await body()).includes('have access to this page'))
    expect(`${role}: no setup controls rendered`, await page.ev(`!document.querySelector('nav[aria-label="Restaurant setup sections"]')`))
    await page.goto('/restaurant')
    expect(`${role}: sidebar has no "Restaurant setup" entry`, await page.ev(`![...document.querySelectorAll('aside a')].some((a) => a.textContent.trim() === 'Restaurant setup')`))
  }

  // ================= J. Landscape tablet =================
  await reset('Owner')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  for (const path of ['/restaurant/setup', '/restaurant/setup/tables', '/restaurant/setup/assignments', '/restaurant/setup/menu']) {
    await page.goto(path)
    await noHScroll(`${path} @1024x768`)
  }
  await page.shot('setup-menu-1024x768')
  await openAddStation('Bar')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('no station')`)
  await page.shot('setup-stations-warning-1024x768')
  await fit('station warning @1024x768')
  await page.key('Escape')
  await page.goto('/restaurant/setup/menu')
  await page.clickText('Edit modifier groups for Chicken Inasal')
  await waitDialog()
  await page.waitFor(`document.querySelectorAll('[role=dialog] ol li').length >= 2`)
  await fit('attachments modal @1024x768')
  await page.key('Escape')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

  // ================= K. Leaving Resto: Retail stays blue =================
  await reset('Owner')
  await page.goto('/restaurant/setup')
  await page.ev(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('data-module-option') === 'retail')?.click()`)
  await page.sleep(800)
  expect('in-app navigation to Sales works', await page.spaNavigate('Sales'))
  await page.ev(`[...document.querySelectorAll('a')].find((n) => n.textContent.trim() === '#MAIN-000042')?.click()`)
  await page.sleep(1500)
  expect('arrived at the retail sale', await page.ev(`location.pathname === '/sales/retail-1'`))
  await modalContract('retail modal after Resto setup', 'Void sale', BLUE, false)
  expect('no .theme-resto left in the document', await page.ev(`!document.querySelector('.theme-resto')`))

  const unknown = await control('/__unknown')
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err?.stack ?? err))
} finally {
  fs.writeFileSync(`${outDir}/setup-results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
