import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// SMOKE checks of the Retail payment, void and return dialogs (and narrow-screen search access) after the design-system pass.
// STUB API only; nothing is paid or voided for real. These are smoke checks, not a full audit of each dialog's content.
// Usage: node tools/visual/serve.mjs tools/visual/retail-dialog-scenes.mjs <outDir>
const outDir = process.argv[2]
const results = []
const expect = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}
const control = async (path) => (await fetch(`${API}${path}`)).json()
const parse = (c) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
const chan = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
const lum = ([r, g, b]) => 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b)
const ratio = (fg, bg) => { const [a, b] = [lum(parse(fg)), lum(parse(bg))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) }
const AA = 4.5
const NON_TEXT = 3

let page
try {
  page = await launch(outDir)
  await page.seedToken()
  await control('/__reset')
  await control('/__role/Owner')
  await page.ev(`localStorage.setItem('negosio.module.v1.t1/u1', 'retail')`)

  const paint = (expr) => page.ev(`(() => {
    const el = ${expr}; if (!el) return null
    const solid = (n) => { while (n) { const c = getComputedStyle(n).backgroundColor; if (c && !/rgba?\\(0, 0, 0, 0\\)|transparent/.test(c)) return c; n = n.parentElement } return 'rgb(255, 255, 255)' }
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect()
    return { fg: cs.color, bg: solid(el), border: cs.borderTopColor, w: r.width, h: r.height, text: el.innerText?.trim().slice(0, 30) }
  })()`)
  const inDialog = (text) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`
  const dialogFit = (label) => page.ev(`(() => {
    const d = document.querySelector('[role=dialog]'); if (!d) return null
    const b = d.getBoundingClientRect(); const btns = [...d.querySelectorAll('button')]; const last = btns[btns.length - 1]?.getBoundingClientRect()
    return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, vh: innerHeight, vw: innerWidth, footerOk: !!last && last.bottom <= innerHeight && last.top >= 0, hs: document.documentElement.scrollWidth <= innerWidth }
  })()`).then((r) => {
    expect(`${label}: inside the viewport, footer reachable, no horizontal scroll`, r && r.top >= 0 && r.bottom <= r.vh && r.left >= 0 && r.right <= r.vw && r.footerOk && r.hs, JSON.stringify(r))
  })
  const namesOk = () => page.ev(`[...document.querySelectorAll('[role=dialog] input, [role=dialog] textarea, [role=dialog] select')].filter((el) => el.type !== 'hidden').every((el) => el.labels?.length > 0 || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'))`)
  const trapHolds = async (label) => {
    const n = await page.ev(`document.querySelectorAll('[role=dialog]').length`)
    let stayed = true
    for (let i = 0; i < 12; i++) {
      await page.key('Tab')
      if (!(await page.ev(`!!document.activeElement && !!document.activeElement.closest('[role=dialog]')`))) stayed = false
    }
    expect(`${label}: Tab never leaves the dialog (focus trap intact)`, stayed && n >= 1)
  }

  // ================= narrow-screen search access =================
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
  await page.goto('/dashboard')
  await page.sleep(500)
  expect('N: at 390px the inline search box is hidden and a 44px search button is offered', await page.ev(`!![...document.querySelectorAll('header input[type=search]')].every((i) => i.offsetParent === null) && !!document.querySelector('[data-testid=search-toggle]')`))
  const tog = await paint(`document.querySelector('[data-testid=search-toggle]')`)
  expect('N: the search button is at least 44x44 and has an accessible name', tog.w >= 44 && tog.h >= 44 && (await page.ev(`document.querySelector('[data-testid=search-toggle]').getAttribute('aria-label')`)) === 'Search')
  await page.ev(`document.querySelector('[data-testid=search-toggle]').click()`)
  await page.waitFor(`document.querySelector('[data-testid=search-row] input')`, 3000)
  expect('N: opening it shows a labelled, focused, full-width search field and sets aria-expanded', await page.ev(`(() => { const i = document.querySelector('[data-testid=search-row] input'); const t = document.querySelector('[data-testid=search-toggle]'); return document.activeElement === i && i.getAttribute('aria-label') === 'Search' && t.getAttribute('aria-expanded') === 'true' && i.getBoundingClientRect().width > 250 })()`))
  expect('N: no horizontal scroll with the search row open', await page.ev('document.documentElement.scrollWidth <= window.innerWidth'))
  await page.shot('retail-narrow-search-390')
  await page.key('Escape')
  expect('N: Escape closes the row and returns focus to the search button', await page.ev(`!document.querySelector('[data-testid=search-row]') && document.activeElement === document.querySelector('[data-testid=search-toggle]')`))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 768, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.goto('/dashboard')
  await page.sleep(400)
  expect('N: at 768px the inline search box returns and the icon button is gone', await page.ev(`!!document.querySelector('header input[type=search]') && document.querySelector('header input[type=search]').offsetParent !== null && getComputedStyle(document.querySelector('[data-testid=search-toggle]')).display === 'none'`))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

  // ================= payment dialog (POS) =================
  await page.goto('/pos')
  await page.waitFor(`document.body.innerText.includes('Choose a register')`, 8000)
  await page.clickText('Continue')
  await page.waitFor(`document.body.innerText.includes('New transaction')`, 8000)
  await page.waitFor(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add')`, 8000)
  await page.ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add').click()`)
  await page.waitFor(`document.querySelector('button[aria-label="Increase quantity"]')`, 6000)
  const searchFocused = () => page.ev(`document.activeElement?.getAttribute('type') === 'search' || document.activeElement?.placeholder?.toLowerCase().includes('scan')`)
  await page.ev(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Charge')).click()`)
  await page.waitFor(`document.querySelector('[role=dialog]')`, 5000)
  await page.shot('retail-payment-dialog')
  expect('PAY: the payment dialog opens and moves focus inside', await page.ev(`!!document.activeElement?.closest('[role=dialog]')`))
  await dialogFit('PAY @1280x800')
  expect('PAY: every field has an accessible name', await namesOk())
  const payCta = await paint(`[...document.querySelectorAll('[role=dialog] button')].pop()`)
  const payCancel = await paint(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === 'Cancel')`)
  expect('PAY: the confirm and Cancel actions are 48px tall (the confirm is disabled until the tender is entered, so its colours are neutral)', payCta && payCancel && payCta.h >= 48 && payCancel.h >= 48 && ratio(payCancel.fg, payCancel.bg) >= AA, JSON.stringify({ payCta, payCancel }))
  expect('PAY: it stays blue (Retail selected) and outside the Restaurant theme', await page.ev(`!document.querySelector('.theme-resto') && getComputedStyle(document.querySelector('[role=dialog]')).getPropertyValue('--color-primary-600').trim() === '#2563eb'`))
  await trapHolds('PAY')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  await page.sleep(500)
  await dialogFit('PAY @1024x768')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await page.key('Escape')
  await page.sleep(400)
  expect('PAY: Escape closes it without charging anything', await page.ev(`!document.querySelector('[role=dialog]')`) && !(await control('/__log')).some((l) => /checkout/.test(l)))
  expect('PAY: scanner focus is back on the product search field after the dialog closes', await searchFocused())

  // ================= keyboard shortcut still works (F2 = Check price) =================
  await page.ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))`)
  await page.sleep(500)
  const f2 = await page.ev(`!!document.querySelector('[role=dialog]')`)
  expect('KEY: the existing F2 shortcut still opens Check price', f2)
  if (f2) await page.key('Escape')
  await page.sleep(300)

  // ================= void + return (sale detail) =================
  await page.goto('/sales')
  await page.sleep(500)
  await page.ev(`[...document.querySelectorAll('a')].find((n) => n.textContent.trim() === '#MAIN-000042')?.click()`)
  await page.sleep(1500)
  await page.clickText('Void sale')
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  await page.shot('retail-void-dialog')
  expect('VOID: the void dialog opens with focus inside', await page.ev(`!!document.activeElement?.closest('[role=dialog]')`))
  await dialogFit('VOID @1280x800')
  expect('VOID: the reason field has an accessible name', await namesOk())
  const voidBtn = await paint(inDialog('Void sale'))
  expect('VOID: the destructive confirm is at least 44px tall and starts disabled/neutral until a reason is typed', voidBtn && voidBtn.h >= 44 && ratio(voidBtn.fg, voidBtn.bg) < AA, JSON.stringify(voidBtn))
  await page.ev(`(() => { const el = document.querySelector('[role=dialog] input, [role=dialog] textarea'); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement; const set = Object.getOwnPropertyDescriptor(proto.prototype, 'value').set; set.call(el, 'Smoke check - not submitted'); el.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await page.sleep(300)
  const voidReady = await paint(inDialog('Void sale'))
  expect('VOID: once a reason is typed the destructive confirm is white on red >= 4.5:1', voidReady && ratio(voidReady.fg, voidReady.bg) >= AA, JSON.stringify(voidReady))
  const cancelBtn = await paint(inDialog('Cancel'))
  expect('VOID: Cancel is a distinct secondary action with a >= 3:1 boundary', cancelBtn && ratio(cancelBtn.border, 'rgb(255, 255, 255)') >= NON_TEXT, JSON.stringify(cancelBtn))
  await trapHolds('VOID')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  await page.sleep(500)
  await dialogFit('VOID @1024x768')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await page.key('Escape')
  await page.sleep(300)
  expect('VOID: Escape closes it and nothing was voided', await page.ev(`!document.querySelector('[role=dialog]')`) && !(await control('/__log')).some((l) => /void/.test(l)))

  const startReturn = await page.clickText('Start return')
  expect('RETURN: the Start return action is present on a Retail sale', startReturn)
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  await page.shot('retail-return-dialog')
  expect('RETURN: the return dialog opens with focus inside', await page.ev(`!!document.activeElement?.closest('[role=dialog]')`))
  await dialogFit('RETURN @1280x800')
  expect('RETURN: every field has an accessible name', await namesOk())
  const retInputs = await page.ev(`[...document.querySelectorAll('[role=dialog] input[type=number], [role=dialog] input[type=text]')].map((i) => Math.round(i.getBoundingClientRect().height))`)
  expect('RETURN: numeric/text inputs are at least 36px tall (smoke; this dialog was not retuned for 44px - see the remaining-work list)', retInputs.every((h) => h >= 36), JSON.stringify(retInputs))
  await trapHolds('RETURN')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  await page.sleep(500)
  await dialogFit('RETURN @1024x768')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await page.key('Escape')
  await page.sleep(300)
  expect('RETURN: Escape closes it and no return was created', await page.ev(`!document.querySelector('[role=dialog]')`) && !(await control('/__log')).some((l) => /returns/.test(l) && l.startsWith('POST')))

  const unknown = await control('/__unknown')
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err?.stack ?? err))
} finally {
  fs.writeFileSync(`${outDir}/retail-dialog-results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
