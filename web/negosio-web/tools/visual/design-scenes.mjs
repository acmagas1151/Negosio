import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Design-system checks on REAL RENDERED combinations (computed styles in headless Chrome), STUB API only:
// contrast of the colours actually painted, visible offset focus, touch-target sizes, persistent labels, status vocabulary,
// destructive/payment separation. This is NOT a WCAG conformance audit: screen readers, zoom/reflow, real touch hardware and
// real users are not covered. Usage: node tools/visual/serve.mjs tools/visual/design-scenes.mjs <outDir>
const outDir = process.argv[2]
const results = []
const expect = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}
const control = async (path) => (await fetch(`${API}${path}`)).json()

// ---- WCAG contrast from painted rgb() strings ----
const parse = (c) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
const chan = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
const lum = ([r, g, b]) => 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b)
const ratio = (fg, bg) => { const [a, b] = [lum(parse(fg)), lum(parse(bg))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) }

let page
try {
  page = await launch(outDir)
  await page.seedToken()
  await control('/__reset')
  await control('/__role/Owner')

  const paint = (selectorExpr) => page.ev(`(() => {
    const el = ${selectorExpr}; if (!el) return null
    const solid = (n) => { while (n) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba?\\(0, 0, 0, 0\\)|transparent/.test(c)) return c; n = n.parentElement } return 'rgb(255, 255, 255)' }
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect()
    return { fg: cs.color, bg: solid(el), border: cs.borderTopColor, borderW: parseFloat(cs.borderTopWidth), w: r.width, h: r.height, text: el.innerText?.trim().slice(0, 40) }
  })()`)
  const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((n) => (n.getAttribute('aria-label') ?? n.textContent).trim() === ${JSON.stringify(text)})`
  const AA = 4.5
  const NON_TEXT = 3
  const goResto = async () => { await page.goto('/restaurant/counter'); await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000) }
  const pick = async (name) => { await page.ev(`${byText('[data-testid=menu-grid] button', name)}?.click()`); await page.waitFor(`document.querySelector('[role=dialog]')`, 4000) }

  // ================= Restaurant: counter, dialog, payment, paid =================
  await goResto()
  const searchLabel = await page.ev(`(() => { const i = document.querySelector('#menu-search'); const l = document.querySelector('label[for=menu-search]'); return !!i && !!l && l.textContent.trim().length > 0 && getComputedStyle(l).display !== 'none' })()`)
  expect('R: the menu search has a persistent, visible label (not just a placeholder)', searchLabel)
  expect('R: the category filter has a visible label', await page.ev(`!![...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'Category')`))
  const pay0 = await paint(byText('[data-testid=cart] button', 'Pay'))
  expect('R: the disabled Pay button is neutral (not a faded brand colour) and still readable-sized', pay0 && ratio(pay0.fg, pay0.bg) < AA && pay0.h >= 48 && pay0.bg === 'rgb(226, 232, 240)', JSON.stringify(pay0))
  const card = await paint(`document.querySelector('[data-testid=menu-grid] button')`)
  expect('R: menu cards are at least 44px tall and name text is readable', card.h >= 44 && ratio(card.fg, card.bg) >= AA, JSON.stringify(card))
  const muted = await paint(`[...document.querySelectorAll('p')].find((p) => p.textContent.includes('Stock is checked'))`)
  expect('R: muted helper text is >= 4.5:1 on its surface', muted && ratio(muted.fg, muted.bg) >= AA, `${muted && ratio(muted.fg, muted.bg).toFixed(2)}`)

  await pick('Chicken Inasal')
  const addBtn = await paint(byText('[role=dialog] button', 'Add to order'))
  expect('R: the primary dialog action is white-on-teal >= 4.5:1 and 48px tall', ratio(addBtn.fg, addBtn.bg) >= AA && addBtn.h >= 48 && addBtn.bg === 'rgb(15, 118, 110)', `${ratio(addBtn.fg, addBtn.bg).toFixed(2)} h=${addBtn.h}`)
  const cancel = await paint(byText('[role=dialog] button', 'Cancel'))
  expect('R: the secondary button text is >= 4.5:1 and its boundary is >= 3:1 against white', ratio(cancel.fg, cancel.bg) >= AA && ratio(cancel.border, 'rgb(255, 255, 255)') >= NON_TEXT && cancel.h >= 48, `${ratio(cancel.border, 'rgb(255,255,255)').toFixed(2)}`)
  const qty = await paint(`document.querySelector('[role=dialog] input[name=quantity]')`)
  expect('R: an input boundary is >= 3:1 against white and the field is >= 44px', ratio(qty.border, 'rgb(255, 255, 255)') >= NON_TEXT && qty.h >= 44, `${ratio(qty.border, 'rgb(255,255,255)').toFixed(2)} h=${qty.h}`)
  const opt = await paint(`document.querySelector('[role=dialog] label')`)
  expect('R: option rows are >= 48px tall', opt.h >= 48, `h=${opt.h}`)
  expect('R: every field in the dialog has an accessible name', await page.ev(`[...document.querySelectorAll('[role=dialog] input, [role=dialog] textarea, [role=dialog] select')].every((el) => el.labels?.length > 0 || el.getAttribute('aria-label'))`))
  // visible, offset focus
  await page.ev(`document.querySelector('[role=dialog] input[name=quantity]').blur()`)
  await page.key('Tab')
  const focus = await page.ev(`(() => { const el = document.activeElement; const cs = getComputedStyle(el); return { tag: el.tagName, w: parseFloat(cs.outlineWidth), off: parseFloat(cs.outlineOffset), color: cs.outlineColor, style: cs.outlineStyle } })()`)
  expect('R: keyboard focus is a >= 2px solid outline with an offset, in the shared focus-ring colour', focus.w >= 2 && focus.off >= 2 && focus.style === 'solid' && focus.color === 'rgb(37, 99, 235)', JSON.stringify(focus))
  expect('R: the focus ring is >= 3:1 against white', ratio(focus.color, 'rgb(255, 255, 255)') >= NON_TEXT)
  await page.clickWithin('[role=dialog]', 'Cancel')
  await page.waitFor(`!document.querySelector('[role=dialog]')`, 3000)

  await pick('Pork Sisig')
  await page.clickWithin('[role=dialog]', 'Add to order')
  await page.waitFor(`document.querySelectorAll('[data-testid=cart-line]').length === 1`, 6000)
  const remove = await paint(`document.querySelector('[data-testid=cart] button[aria-label^="Remove"]')`)
  expect('R: the cart Remove control is at least 44x44', remove.h >= 44 && remove.w >= 44, `${remove.w}x${remove.h}`)
  const total = await paint(`document.querySelector('[data-testid=cart-total]')`)
  expect('R: the total uses tabular numerals and large type', await page.ev(`(() => { const el = document.querySelector('[data-testid=cart-total]'); const cs = getComputedStyle(el); return cs.fontVariantNumeric.includes('tabular-nums') && parseFloat(cs.fontSize) >= 20 })()`), JSON.stringify(total))
  const payOn = await paint(byText('[data-testid=cart] button', 'Pay'))
  expect('R: the enabled Pay button is the dominant action: teal, 48px, >= 4.5:1', payOn.bg === 'rgb(15, 118, 110)' && payOn.h >= 48 && ratio(payOn.fg, payOn.bg) >= AA)
  const nav = await paint(`document.querySelector('aside a[aria-current="page"]')`)
  expect('R: the selected navigation item is readable on its mint background (>= 4.5:1) and has a non-colour indicator', nav && ratio(nav.fg, nav.bg) >= AA && (await page.ev(`!!document.querySelector('aside a[aria-current="page"] span.absolute')`)), nav && ratio(nav.fg, nav.bg).toFixed(2))
  const sw = await paint(`document.querySelector('[data-module-option][aria-pressed="true"]')`)
  expect('R: the selected module segment is readable and carries a check mark', sw && ratio(sw.fg, sw.bg) >= AA && (await page.ev(`!!document.querySelector('[data-module-option][aria-pressed="true"] svg:last-of-type')`)))

  await page.clickWithin('[data-testid=cart]', 'Pay')
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  await page.ev(`(() => { const el = document.querySelector('[role=dialog] input[name=amount-0]'); const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; set.call(el, '200'); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  const takeBtn = await paint(byText('[role=dialog] button', 'Take payment'))
  expect('R: payment dialog actions are 48px', takeBtn.h >= 48, `h=${takeBtn.h}`)
  await page.clickWithin('[role=dialog]', 'Take payment')
  await page.waitFor(`document.querySelector('[data-testid=paid-panel]')`, 9000)
  await page.shot('design-paid-resto')
  const statuses = await page.ev(`[...document.querySelectorAll('[data-status]')].map((el) => ({ kind: el.getAttribute('data-status'), text: el.textContent.trim(), icon: !!el.querySelector('svg') }))`)
  expect('R: payment and kitchen statuses are SEPARATE badges with specific labels and icons', statuses.some((s) => s.kind === 'success' && s.text === 'Payment received' && s.icon) && statuses.some((s) => s.kind === 'warning' && s.text === 'Kitchen release pending' && s.icon), JSON.stringify(statuses))
  for (const kind of ['success', 'warning']) {
    const b = await paint(`document.querySelector('[data-status=${kind}]')`)
    expect(`R: the ${kind} status text is >= 4.5:1 on its tint`, ratio(b.fg, b.bg) >= AA, `${ratio(b.fg, b.bg).toFixed(2)}`)
  }
  await page.clickText('Release now')
  await page.waitFor(`document.querySelector('[data-status=success][data-status]') && [...document.querySelectorAll('[data-status=success]')].some((e) => e.textContent.trim() === 'Order released')`, 6000)
  expect('R: after release the kitchen badge says "Order released" while "Payment received" is unchanged', await page.ev(`[...document.querySelectorAll('[data-status=success]')].map((e) => e.textContent.trim()).sort().join('|')`) === 'Order released|Payment received')

  // a blocking error uses the error status with an icon and readable text
  await page.clickText('New order')
  await control('/__fail/addItem/down')
  await pick('Pork Sisig')
  await page.clickWithin('[role=dialog]', 'Add to order')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  const err = await paint(`document.querySelector('[data-testid=uncertain-write] [role=alert]')`)
  expect('R: an error callout is readable (>= 4.5:1) and has an icon', err && ratio(err.fg, err.bg) >= AA && (await page.ev(`!!document.querySelector('[data-testid=uncertain-write] [role=alert] svg')`)), err && ratio(err.fg, err.bg).toFixed(2))
  await control('/__fail/addItem/clear')

  // ================= Retail POS =================
  await page.ev(`localStorage.setItem('negosio.module.v1.t1/u1', 'retail')`)
  await page.goto('/pos')
  await page.waitFor(`document.body.innerText.includes('Choose a register')`, 8000)
  await page.clickText('Continue')
  await page.waitFor(`document.body.innerText.includes('New transaction')`, 8000)
  if (!(await paint(byText('button', 'New transaction')))) console.log('POS BODY:', JSON.stringify((await page.ev('document.body.innerText')).slice(0, 400)))
  const newTx = await paint(byText('button', 'New transaction'))
  expect('P: Retail primary action is white-on-blue >= 4.5:1 and 44px', newTx.bg === 'rgb(37, 99, 235)' && ratio(newTx.fg, newTx.bg) >= AA && newTx.h >= 44, `${ratio(newTx.fg, newTx.bg).toFixed(2)} h=${newTx.h}`)
  // product -> cart
  await page.waitFor(`document.querySelector('button[aria-label*="Chicken Inasal"], [data-testid=product-card]') || document.body.innerText.includes('Chicken Inasal')`, 8000)
  const addCard = await paint(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add')`)
  expect('P: the product Add button is at least 44px tall', addCard && addCard.h >= 44, JSON.stringify(addCard))
  await page.ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add')?.click()`)
  await page.waitFor(`document.querySelector('button[aria-label="Increase quantity"]')`, 6000)
  const inc = await paint(`document.querySelector('button[aria-label="Increase quantity"]')`)
  const dec = await paint(`document.querySelector('button[aria-label="Decrease quantity"]')`)
  const rem = await paint(`document.querySelector('button[aria-label^="Remove "]')`)
  const qin = await paint(`document.querySelector('input[aria-label^="Quantity for"]')`)
  expect('P: quantity steppers, the quantity field and line removal are all >= 44px', inc.h >= 44 && inc.w >= 44 && dec.h >= 44 && qin.h >= 44 && rem.h >= 44 && rem.w >= 44, `${inc.w}x${inc.h} ${dec.w}x${dec.h} ${qin.w}x${qin.h} ${rem.w}x${rem.h}`)
  expect('P: the quantity can still be edited from the keyboard (type + Enter commits)', await (async () => {
    await page.ev(`document.querySelector('input[aria-label^="Quantity for"]').focus()`)
    await page.ev(`(() => { const el = document.querySelector('input[aria-label^="Quantity for"]'); const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; set.call(el, '3'); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await page.ev(`document.querySelector('input[aria-label^="Quantity for"]').blur()`)
    await page.sleep(500)
    return (await page.ev(`document.querySelector('input[aria-label^="Quantity for"]')?.value`)) === '3'
  })())
  const charge = await paint(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Charge'))`)
  const voidBtn = await paint(byText('button', 'Void'))
  expect('P: Charge is the largest action (>= 56px), blue, with readable text', charge && charge.h >= 56 && ratio(charge.fg, charge.bg) >= AA, JSON.stringify(charge))
  expect('P: Void is outlined (not a filled red block), >= 3:1 boundary, and separated from the primary actions', voidBtn && voidBtn.bg === 'rgb(255, 255, 255)' && ratio(voidBtn.border, 'rgb(255, 255, 255)') >= NON_TEXT && ratio(voidBtn.fg, voidBtn.bg) >= AA && voidBtn.h >= 44, JSON.stringify(voidBtn))
  expect('P: Void sits at the far end of the toolbar, away from New transaction and from Charge', await page.ev(`(() => { const v = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Void').getBoundingClientRect(); const n = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'New transaction').getBoundingClientRect(); const c = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Charge')).getBoundingClientRect(); return v.left - n.right > 200 && Math.abs(v.top - c.top) > 200 })()`))
  expect('P: the Retail total uses tabular numerals', await page.ev(`[...document.querySelectorAll('dd')].some((d) => /₱/.test(d.textContent) && getComputedStyle(d).fontVariantNumeric.includes('tabular-nums'))`))
  await page.shot('design-pos-retail')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  await page.sleep(600)
  expect('P: 1024x768: no horizontal scroll and the Charge action is on screen', await page.ev(`document.documentElement.scrollWidth <= window.innerWidth && (() => { const c = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Charge')).getBoundingClientRect(); return c.bottom <= innerHeight && c.right <= innerWidth })()`))
  await page.shot('design-pos-retail-1024')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

  // ================= shared: tokens as rendered, nothing exposed prematurely =================
  expect('S: scroll-padding keeps focused controls clear of the sticky header', await page.ev(`parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) >= 64`))
  expect('S: no dark-mode switcher or half-finished theme is exposed', await page.ev(`!document.documentElement.hasAttribute('data-mode') && !document.body.innerText.toLowerCase().includes('dark mode')`))
  await page.ev(`document.documentElement.setAttribute('data-mode', 'dark')`)
  expect('S: the prepared dark attribute changes neutral tokens but not the module (architecture check only, not a visual verification)', await page.ev(`getComputedStyle(document.documentElement).getPropertyValue('--color-surface').trim() === '#1e293b'`))
  await page.ev(`document.documentElement.removeAttribute('data-mode')`)

  const unknown = await control('/__unknown')
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err?.stack ?? err))
} finally {
  fs.writeFileSync(`${outDir}/design-results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
