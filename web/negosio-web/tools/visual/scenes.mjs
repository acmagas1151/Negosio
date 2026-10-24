import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Usage: node tools/visual/scenes.mjs <outDir> [--baseline]
// --baseline captures only the Retail scenes (used for the before/after comparison). Every check is strict: a missing
// dialog, button or fixture FAILS the run — nothing is skipped or hard-coded to pass.
const outDir = process.argv[2]
const baseline = process.argv.includes('--baseline')
const results = []
const expect = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'

let page
try {
  page = await launch(outDir)
  await page.seedToken()
  // The Retail regression set runs with Retail explicitly selected (the module is a choice, not derived from the business type).
  await page.ev(`localStorage.setItem('negosio.module.v1.t1/u1', 'retail')`)

  const dialogState = () => page.ev(`(() => {
    const d = document.querySelector('[role=dialog]'); if (!d) return { open: false }
    const items = [...d.querySelectorAll(${JSON.stringify(FOCUSABLE)})]
    return { open: true, n: items.length, i: items.indexOf(document.activeElement), inside: d.contains(document.activeElement) }
  })()`)

  /** Opens a modal from its trigger and checks the whole contract: opens, focus lands inside, every Tab / Shift+Tab press
   * moves exactly one step and wraps inside the dialog, Escape closes, body scroll is locked then restored, focus returns
   * to the trigger, and the theme in effect is the expected one. */
  async function modalContract(label, triggerText, expected, shotName) {
    const marked = await page.ev(`(() => { document.querySelectorAll('[data-trigger]').forEach((n) => n.removeAttribute('data-trigger')); const t = [...document.querySelectorAll('button')].find((n) => n.textContent.trim() === ${JSON.stringify(triggerText)}); if (!t) return false; t.setAttribute('data-trigger', '1'); t.focus(); return true })()`)
    if (!expect(`${label}: trigger "${triggerText}" exists`, marked)) return
    await page.clickText(triggerText)
    const opened = await dialogState()
    if (!expect(`${label}: dialog opened`, opened.open)) return
    if (shotName) await page.shot(shotName)

    expect(`${label}: focus moved inside the dialog on open`, opened.inside, `index ${opened.i} of ${opened.n}`)
    expect(`${label}: dialog has at least two focusable controls (so the trap is testable)`, opened.n >= 2, `n=${opened.n}`)
    expect(`${label}: body scroll locked while open`, (await page.ev('document.body.style.overflow')) === 'hidden')

    const theme = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); return { primary: getComputedStyle(d).getPropertyValue('--color-primary-600').trim().toLowerCase(), inResto: !!d.closest('.theme-resto'), restoAnywhere: !!document.querySelector('.theme-resto') } })()`)
    expect(`${label}: primary token is ${expected.primary}`, theme.primary === expected.primary, `got ${theme.primary}`)
    expect(`${label}: ${expected.resto ? 'inside' : 'outside'} .theme-resto`, theme.inResto === expected.resto)
    if (!expected.resto) expect(`${label}: no .theme-resto anywhere in the document`, !theme.restoAnywhere)

    // Forward Tab: each press advances exactly one control, wrapping at the end.
    let prev = (await dialogState()).i
    const forwardFailures = []
    for (let k = 1; k <= opened.n + 2; k++) {
      await page.key('Tab')
      const st = await dialogState()
      const want = (prev + 1) % opened.n
      if (!st.open || !st.inside || st.i !== want) forwardFailures.push(`press ${k}: got ${st.i} want ${want}`)
      prev = st.i
    }
    expect(`${label}: every Tab press advances one control and wraps inside the dialog`, forwardFailures.length === 0, forwardFailures.join('; '))

    // Backward: Shift+Tab, one step back each press, wrapping.
    const backFailures = []
    for (let k = 1; k <= opened.n + 2; k++) {
      await page.key('Tab', { shift: true })
      const st = await dialogState()
      const want = (prev - 1 + opened.n) % opened.n
      if (!st.open || !st.inside || st.i !== want) backFailures.push(`press ${k}: got ${st.i} want ${want}`)
      prev = st.i
    }
    expect(`${label}: every Shift+Tab press moves back one control and wraps inside the dialog`, backFailures.length === 0, backFailures.join('; '))

    await page.key('Escape')
    expect(`${label}: Escape closes the dialog`, !(await dialogState()).open)
    expect(`${label}: body scroll restored after close`, (await page.ev('document.body.style.overflow')) === '')
    expect(`${label}: focus returned to the trigger`, await page.ev(`document.activeElement?.hasAttribute('data-trigger') ?? false`))
  }


  /** A tall dialog must stay inside the viewport with header and footer on screen, and scroll only its content. */
  async function fitCheck(label) {
    const fit = await page.ev(`(() => {
      const d = document.querySelector('[role=dialog]'); if (!d) return null
      const r = d.getBoundingClientRect()
      const save = [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save changes')?.getBoundingClientRect()
      const title = d.querySelector('h2').getBoundingClientRect()
      const c = d.querySelector('.overflow-y-auto')
      c.scrollTop = c.scrollHeight
      const last = [...c.querySelectorAll('[role=switch]')].pop().getBoundingClientRect()
      const cr = c.getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, vh: innerHeight, titleTop: title.top, saveBottom: save ? save.bottom : null,
        scrollable: c.scrollHeight > c.clientHeight, lastVisible: last.top >= cr.top - 1 && last.bottom <= cr.bottom + 1 }
    })()`)
    if (!expect(`${label}: dialog present for the fit check`, fit)) return
    expect(`${label}: dialog sits inside the viewport`, fit.top >= 0 && fit.bottom <= fit.vh, JSON.stringify(fit))
    expect(`${label}: title and "Save changes" stay on screen`, fit.titleTop >= 0 && fit.saveBottom !== null && fit.saveBottom <= fit.vh)
    expect(`${label}: content scrolls inside the dialog`, fit.scrollable)
    expect(`${label}: scrolling reaches the last toggle`, fit.lastVisible)
  }

  const BLUE = '#2563eb'
  const TEAL = '#0f766e'
  const has = (text) => page.ev(`!![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`)

  // ================= Retail scenes (same set before and after) =================
  await page.goto('/sales')
  await page.shot('retail-sales-list')

  await page.goto('/sales/retail-1')
  expect('retail sale detail offers "Start return"', await has('Start return'))
  expect('retail sale detail offers "Void sale"', await has('Void sale'))
  await page.shot('retail-sale-detail')
  await modalContract('retail void modal', 'Void sale', { primary: BLUE, resto: false }, 'retail-void-modal')

  await page.goto('/staff')
  await page.shot('retail-staff-list')
  const permsOpened = await page.clickText('Permissions')
  expect('staff row offers a "Permissions" control', permsOpened)
  expect('permissions modal opened', (await dialogState()).open)
  await page.shot('retail-permissions-modal')

  await page.goto('/products')
  await page.shot('retail-products')

  await page.goto('/reports')
  await page.sleep(1500) // recharts animates in JS; let it finish before capture
  await page.shot('retail-reports-overview')

  if (!baseline) {
    // ================= Stage 1 scenes =================
    await page.goto('/sales/resto-1')
    await page.shot('resto-sale-detail')
    expect('resto sale detail hides "Start return"', !(await has('Start return')))
    expect('resto sale detail explains void-only', await page.ev(`document.body.innerText.includes('Restaurant sales can be voided but not returned.')`))
    expect('resto sale detail still offers "Void sale"', await has('Void sale'))

    await page.goto('/staff')
    expect('staff row offers a "Permissions" control (stage 1)', await page.clickText('Permissions'))
    expect('permissions modal opened (stage 1)', (await dialogState()).open)
    await page.shot('permissions-modal-with-restaurant-group')
    await fitCheck('permissions modal @1280x800')
    for (const label of ['Void a sent item', 'Cancel an order', 'Close an unpaid bill']) {
      expect(`permissions modal lists "${label}"`, await page.ev(`!!document.querySelector('[role=dialog] [role=switch][aria-label=${JSON.stringify(label)}]')`))
    }
    expect('Resto toggles reflect the server values (void-item ON, cancel OFF, close-unpaid ON)', await page.ev(`(() => { const v = (l) => document.querySelector('[role=switch][aria-label=' + JSON.stringify(l) + ']')?.getAttribute('aria-checked'); return v('Void a sent item') === 'true' && v('Cancel an order') === 'false' && v('Close an unpaid bill') === 'true' })()`))
    expect('"Apply discount" toggled off (unrelated flag)', await page.clickText('Apply discount'))
    expect('"Save changes" clicked', await page.clickText('Save changes'))
    await page.sleep(900)
    const sent = await (await fetch(`${API}/__last-permissions`)).json()
    const keys = ['salesVoid', 'salesReturn', 'discountApply', 'cashDrawerOpen', 'fulfillmentCancel', 'cashMovement', 'restoItemVoid', 'restoOrderCancel', 'restoUnpaidClose']
    expect('permissions PUT carried exactly the nine boolean flags', sent && keys.every((k) => typeof sent[k] === 'boolean') && Object.keys(sent).length === 9, JSON.stringify(sent))
    expect('untouched Resto grants preserved on save', sent?.restoItemVoid === true && sent?.restoUnpaidClose === true && sent?.restoOrderCancel === false)
    expect('the toggled flag changed as the user asked', sent?.discountApply === false)

    await page.goto('/restaurant')
    await page.shot('resto-home-1280x800')
    expect('/restaurant renders inside .theme-resto', await page.ev(`!!document.querySelector('.theme-resto')`))
    expect('/restaurant puts the whole shell (sidebar included) in the Restaurant theme, even with Retail selected', await page.ev(`(() => { const a = document.querySelector('aside'); return !!a && !!a.closest('.theme-resto') })()`))
    await modalContract('resto modal', 'Open modal preview', { primary: TEAL, resto: true }, 'resto-modal-preview')
    expect('resto modal portal is a direct child of body carrying the theme (not clipped by the page)', await (async () => {
      await page.clickText('Open modal preview')
      const r = await page.ev(`(() => { const top = document.querySelector('[role=dialog]')?.closest('body > *'); return !!top && top.parentElement === document.body && top.classList.contains('theme-resto') })()`)
      await page.key('Escape')
      return r
    })())

    // Real navigation Resto -> Retail (client-side, no reload) then a real Retail modal check.
    await page.goto('/restaurant')
    expect('in-app navigation to Sales works', await page.spaNavigate('Sales'))
    const openedRetail = await page.ev(`(() => { const el = [...document.querySelectorAll('a')].find((n) => n.textContent.trim() === '#MAIN-000042'); if (!el) return false; el.click(); return true })()`)
    expect('retail sale link found in the Sales list', openedRetail)
    await page.sleep(1500)
    expect('arrived at the retail sale detail via in-app navigation', await page.ev(`location.pathname === '/sales/retail-1'`), await page.ev('location.pathname'))
    await modalContract('retail modal after leaving Resto', 'Void sale', { primary: BLUE, resto: false }, 'retail-void-modal-after-resto')

    // POS return lookup (the changed returnEligibility path): a Retail sale can start a return, a Resto sale cannot.
    await page.goto('/pos')
    expect('POS register picker offers "Continue" (stubbed open session)', await page.clickText('Continue'))
    await page.sleep(1800)
    expect('POS terminal loaded (Returns action present)', await has('Returns'))
    expect('Returns lookup opens', (await page.clickText('Returns')) && (await dialogState()).open)

    const lookup = async (saleNumber) => {
      const typed = await page.typeInto('#lookup-sale-number', saleNumber)
      const found = await page.clickText('Find sale')
      await page.sleep(900)
      return typed && found
    }
    expect('lookup: typed and searched the retail sale number', await lookup('MAIN-000042'))
    expect('lookup shows the retail sale', await page.ev(`document.querySelector('[role=dialog]')?.innerText.includes('Sale #MAIN-000042') ?? false`))
    const retailContinue = await page.ev(`!![...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Continue to return')`)
    expect('retail sale: "Continue to return" is offered', retailContinue)
    expect('retail sale: no void-only warning', await page.ev(`!document.querySelector('[role=dialog]').innerText.includes('Restaurant sales can be voided but not returned.')`))
    await page.shot('pos-return-lookup-retail')

    expect('lookup: "Look up another sale" works', await page.clickText('Look up another sale'))
    expect('lookup: typed and searched the resto sale number', await lookup('MAIN-000043'))
    expect('lookup shows the resto sale', await page.ev(`document.querySelector('[role=dialog]')?.innerText.includes('Sale #MAIN-000043') ?? false`))
    expect('resto sale: "Continue to return" is NOT offered', !(await page.ev(`!![...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Continue to return')`)))
    expect('resto sale: void-only warning is shown', await page.ev(`document.querySelector('[role=dialog]').innerText.includes('Restaurant sales can be voided but not returned.')`))
    await page.shot('pos-return-lookup-resto')

    // The Retail path really does start a return (ReturnModal opens) — not merely "the button exists".
    expect('lookup: back to the retail sale', await page.clickText('Look up another sale'))
    expect('lookup: searched the retail sale again', await lookup('MAIN-000042'))
    expect('retail sale: clicking "Continue to return" opens the return dialog', await (async () => {
      await page.clickText('Continue to return')
      await page.sleep(900)
      return page.ev(`/return/i.test(document.querySelector('[role=dialog] h2')?.textContent ?? '') && !document.querySelector('[role=dialog]').innerText.includes('Find sale')`)
    })())
    await page.shot('pos-return-modal-retail')
    await page.key('Escape')

    // Second viewport: landscape tablet.
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
    await page.goto('/restaurant')
    await page.shot('resto-home-1024x768')
    expect('1024x768: no horizontal scroll', await page.ev('document.documentElement.scrollWidth <= window.innerWidth'))
    await page.goto('/staff')
    expect('1024x768: staff row offers "Permissions"', await page.clickText('Permissions'))
    await page.shot('permissions-modal-1024x768')
    await fitCheck('permissions modal @1024x768')
  }

  const unknown = await (await fetch(`${API}/__unknown`)).json()
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err))
} finally {
  fs.writeFileSync(`${outDir}/results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
// exitCode (not process.exit) so open handles drain cleanly on Windows.
process.exitCode = failed === 0 ? 0 : 1
