import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Report export dialog (Sales on /reports, Deliveries/Pickups on /reports/fulfillment) against the STUB API.
// Proves dialog behaviour only: defaults from the page filters, labels, keyboard/focus, loading + duplicate-click guard,
// cancel, server errors, the request the browser sends and the download it triggers. The stub returns a placeholder
// body — file CONTENTS are verified by the backend integration tests, not here. Stub-only: not real-API acceptance.
// Usage: node tools/visual/serve.mjs tools/visual/report-export-scenes.mjs <outDir>
const outDir = process.argv[2]
const results = []
const expect = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}
const control = async (path) => (await fetch(`${API}${path}`)).json()
const manilaToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const today = manilaToday()

let page
try {
  page = await launch(outDir)
  await page.seedToken()
  await control('/__reset')
  await control('/__role/Owner')
  await control('/__business/Retail')
  await control('/__export/ok')
  await page.ev(`localStorage.setItem('negosio.module.v1.t1/u1', 'retail')`)

  const captureDownloads = () => page.ev(`(() => {
    window.__downloads = []
    const original = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__downloads.push({ name: this.download, href: this.href }); return } return original.call(this) }
    return true
  })()`)
  const dialogOpen = () => page.ev(`!!document.querySelector('[role=dialog]')`)
  const dialogText = () => page.ev(`document.querySelector('[role=dialog]')?.innerText ?? ''`)
  const dateValues = () => page.ev(`[...document.querySelectorAll('[role=dialog] input[type=date]')].map((i) => i.value)`)
  const exportBtn = `[...document.querySelectorAll('[role=dialog] button')].find((b) => /^(Export|Exporting…)$/.test(b.textContent.trim()))`
  const setInput = (selector, value) => page.ev(`(() => { const el = ${selector}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
  const pageExportButton = `[...document.querySelectorAll('main button, button')].find((b) => b.textContent.trim() === 'Export' && !b.closest('[role=dialog]'))`
  const openDialog = async () => {
    await page.ev(`${pageExportButton}.focus()`)
    await page.ev(`${pageExportButton}.click()`)
    await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  }
  const namesOk = () => page.ev(`[...document.querySelectorAll('[role=dialog] input, [role=dialog] select')].every((el) => el.labels?.length > 0 || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'))`)
  const log = () => control('/__export-log')

  // ================= Sales export =================
  await page.goto('/reports?period=Last7Days')
  await page.waitFor(`document.body.innerText.includes('Track sales')`, 8000)
  await captureDownloads()
  expect('S1: the Reports page has an Export button', await page.ev(`!!${pageExportButton}`))
  await openDialog()
  await page.shot('export-sales-dialog')
  const text = await dialogText()
  expect('S1: dialog names the report', text.includes('Report: Sales report'), text.slice(0, 80))
  expect('S1: dialog explains the sale-date basis and Manila time', /sale dates/.test(text) && /Asia\/Manila/.test(text))
  const dates = await dateValues()
  expect('S1: From/To default to the page period (Last 7 days, Manila)', dates[0] === addDays(today, -6) && dates[1] === today, JSON.stringify(dates))
  expect('S1: every input and select has an accessible name', await namesOk())
  expect('S1: Excel is the default format and both formats are labelled radios', await page.ev(`(() => { const r = [...document.querySelectorAll('[role=dialog] input[type=radio]')]; return r.length === 2 && r[0].checked && r.every((x) => x.labels.length > 0) })()`))
  expect('S1: Owner sees Branch, Register and Cashier filters', ['Branch', 'Register', 'Cashier'].every((l) => text.includes(l)))
  const bg = await page.ev(`getComputedStyle(${exportBtn}).backgroundColor`)
  const [r, g, b] = (bg.match(/\d+/g) ?? []).map(Number)
  expect('S1: Export uses the Retail blue (#2563eb), not the Restaurant teal', r === 37 && g === 99 && b === 235, bg)

  let stayed = true
  for (let i = 0; i < 14; i++) { await page.key('Tab'); if (!(await page.ev(`!!document.activeElement?.closest('[role=dialog]')`))) stayed = false }
  expect('S2: Tab never leaves the dialog', stayed)
  await page.key('Escape')
  await page.sleep(300)
  expect('S2: Escape closes the dialog and focus returns to the Export button', !(await dialogOpen()) && (await page.ev(`document.activeElement === ${pageExportButton}`)))

  // Validation: To before From never reaches the server.
  await openDialog()
  const before = (await log()).length
  await setInput(`document.querySelectorAll('[role=dialog] input[type=date]')[1]`, addDays(today, -10))
  await page.ev(`${exportBtn}.click()`)
  await page.sleep(400)
  expect('S3: To before From shows an error and sends nothing', (await dialogText()).includes('cannot be before') && (await log()).length === before)
  expect('S3: the error is announced (role=alert)', await page.ev(`!!document.querySelector('[role=dialog] [role=alert]')`))
  await page.key('Escape')
  await page.sleep(300)

  // Success: PDF, request carries explicit Custom dates and the page filters, download gets the server name.
  await openDialog()
  await page.ev(`document.querySelectorAll('[role=dialog] input[type=radio]')[1].click()`)
  await page.ev(`${exportBtn}.click()`)
  await page.waitFor(`!document.querySelector('[role=dialog]')`, 5000)
  const last = (await log()).at(-1) ?? ''
  expect('S4: request is the sales export with format=pdf and explicit Custom dates',
    last.startsWith('/api/reports/exports/sales?') && last.includes('format=pdf') && last.includes('period=Custom') &&
    last.includes(`fromDate=${addDays(today, -6)}`) && last.includes(`toDate=${today}`), last)
  const downloads = await page.ev(`window.__downloads`)
  expect('S4: the file downloads with the server name Negosio_Sales_<from>_to_<to>.pdf',
    downloads.length === 1 && downloads[0].name === `Negosio_Sales_${addDays(today, -6)}_to_${today}.pdf`, JSON.stringify(downloads))
  expect('S4: a success toast names the file', await page.ev(`document.body.innerText.includes('Sales report downloaded')`))
  expect('S4: focus returns to the Export button after success', await page.ev(`document.activeElement === ${pageExportButton}`))

  // Loading state + duplicate-click guard + cancel.
  await control('/__export/slow')
  await openDialog()
  const countBefore = (await log()).length
  await page.ev(`(() => { const b = ${exportBtn}; b.click(); b.click(); b.click(); return true })()`)
  await page.sleep(1200) // long enough for any duplicate request to reach the stub
  await page.shot('export-sales-loading')
  expect('S5: while generating the button says Exporting…, is disabled and busy',
    await page.ev(`(() => { const b = ${exportBtn}; return b.textContent.trim() === 'Exporting…' && b.disabled && b.getAttribute('aria-busy') === 'true' })()`))
  expect('S5: a status message explains the wait', (await dialogText()).includes('Preparing your file'))
  expect('S5: three rapid clicks send exactly one request', (await log()).length === countBefore + 1)
  const cancelled = await page.clickWithin('[role=dialog]', 'Cancel')
  await page.sleep(2000)
  const afterCancel = {
    cancelled, open: await dialogOpen(), downloads: await page.ev(`window.__downloads.length`),
    requests: (await log()).length - countBefore, lastDownload: await page.ev(`window.__downloads.at(-1)?.name`),
  }
  expect('S5: Cancel closes the dialog and no download happens afterwards',
    afterCancel.cancelled && !afterCancel.open && afterCancel.downloads === 1, JSON.stringify(afterCancel))

  // Server errors stay in the dialog with the server's message.
  for (const [mode, needle] of [['toolarge', 'limit is 20,000'], ['changed', 'changed while the export'], ['busy', 'Other exports']]) {
    await control(`/__export/${mode}`)
    await openDialog()
    await page.ev(`${exportBtn}.click()`)
    await page.waitFor(`document.querySelector('[role=dialog] [role=alert]')`, 4000)
    expect(`S6: ${mode} — the server message is shown, the dialog stays open and Export is usable again`,
      (await dialogText()).includes(needle) && (await page.ev(`!${exportBtn}.disabled`)), mode)
    if (mode === 'toolarge') await page.shot('export-sales-too-large')
    await page.key('Escape')
    await page.sleep(300)
  }
  await control('/__export/network')
  await openDialog()
  await page.ev(`${exportBtn}.click()`)
  await page.waitFor(`document.querySelector('[role=dialog] [role=alert]')`, 6000)
  expect('S6: a network failure shows the connection message', (await dialogText()).includes('Unable to reach the server'))
  await page.key('Escape')
  await control('/__export/ok')

  // Narrow screen: the dialog fits without horizontal scrolling.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
  await page.goto('/reports')
  await page.waitFor(`document.body.innerText.includes('Track sales')`, 8000)
  await openDialog()
  await page.shot('export-sales-390')
  expect('S7: at 390px the dialog fits and the page has no horizontal scroll', await page.ev(`(() => { const d = document.querySelector('[role=dialog]').getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth })()`))
  await page.key('Escape')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

  // Manager: no branch picker; the server applies their branch.
  await control('/__role/Manager')
  await page.goto('/reports?period=Today')
  await page.waitFor(`document.body.innerText.includes('Track sales')`, 8000)
  await captureDownloads()
  await openDialog()
  expect('S8: a Manager gets no branch picker and is told their branch applies', !(await page.ev(`!!document.querySelector('[role=dialog] select[name=export-branch]')`)) && (await dialogText()).includes('your branch'))
  await page.ev(`${exportBtn}.click()`)
  await page.waitFor(`!document.querySelector('[role=dialog]')`, 5000)
  expect('S8: a Manager export never sends a branchId', !((await log()).at(-1) ?? '').includes('branchId='))
  await control('/__role/Owner')

  // ================= Fulfillment exports =================
  await page.goto('/reports/fulfillment?preset=Overdue&q=Ayala')
  await page.waitFor(`document.body.innerText.includes('Fulfillment Reports')`, 8000)
  await captureDownloads()
  expect('F1: Delivery schedule view has an Export button', await page.ev(`!!${pageExportButton}`))
  await openDialog()
  await page.shot('export-deliveries-dialog')
  let ftext = await dialogText()
  let fdates = await dateValues()
  const firstOfMonthOrPrev = today.slice(8) === '01' ? `${addDays(today, -1).slice(0, 8)}01` : `${today.slice(0, 8)}01`
  expect('F1: Overdue preset becomes Pending, scheduled up to yesterday', fdates[1] === addDays(today, -1) && fdates[0] === firstOfMonthOrPrev &&
    (await page.ev(`document.querySelector('[role=dialog] select[name=export-status]').value`)) === 'Pending', JSON.stringify(fdates))
  expect('F1: dialog explains the scheduled-delivery-date basis and the one-row-per-schedule rule', /scheduled delivery dates/.test(ftext) && /one delivery schedule/.test(ftext))
  expect('F1: page search carries over', (await page.ev(`document.querySelector('[role=dialog] input[name=export-search]').value`)) === 'Ayala')
  expect('F1: status option uses "Delivered" wording', ftext.includes('Delivered'))
  await page.ev(`${exportBtn}.click()`)
  await page.waitFor(`!document.querySelector('[role=dialog]')`, 5000)
  const flast = (await log()).at(-1) ?? ''
  expect('F1: request is the deliveries export with explicit dates, status and search', flast.startsWith('/api/reports/exports/deliveries?') &&
    flast.includes('status=Pending') && flast.includes('search=Ayala') && flast.includes(`toDate=${addDays(today, -1)}`), flast)
  expect('F1: download name is Negosio_Deliveries_…xlsx', (await page.ev(`window.__downloads[0]?.name ?? ''`)).startsWith('Negosio_Deliveries_'))

  await page.clickText('Sale fulfillment')
  await page.sleep(400)
  expect('F2: the Sale fulfillment view (no date basis) has no Export button', !(await page.ev(`!!${pageExportButton}`)))

  await page.goto('/reports/fulfillment?tab=pickups&preset=Claimed')
  await page.waitFor(`document.body.innerText.includes('Fulfillment Reports')`, 8000)
  await openDialog()
  ftext = await dialogText()
  fdates = await dateValues()
  expect('F3: Pickups — Claimed preset becomes Completed this month, labelled Claimed', fdates[0] === `${today.slice(0, 8)}01` && fdates[1] === today &&
    (await page.ev(`document.querySelector('[role=dialog] select[name=export-status]').value`)) === 'Completed' && ftext.includes('Claimed'), JSON.stringify(fdates))
  expect('F3: dialog explains the scheduled-pickup-date basis', /scheduled pickup dates/.test(ftext))
  expect('F3: every input and select has an accessible name', await namesOk())
  await page.key('Escape')

  const unknown = await control('/__unknown')
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err?.stack ?? err))
} finally {
  fs.writeFileSync(`${outDir}/report-export-results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
