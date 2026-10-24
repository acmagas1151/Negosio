import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Screenshots + measured colours for the Restaurant-experience theme, STUB API only. Run once before and once after a theme
// change with a different label and compare:
//   node tools/visual/serve.mjs tools/visual/theme-shots.mjs <outDir> <label>
// Captures: restaurant landing (/dashboard), counter, an item dialog, and a Retail regression set (Retail dashboard, Sales,
// a Retail dialog). When the app has a module switcher the Retail set selects Retail through it first.
const outDir = process.argv[2]
const label = process.argv[3] ?? 'run'
const control = async (path) => (await fetch(`${API}${path}`)).json()
const measured = {}

const page = await launch(outDir)
try {
  await page.seedToken()
  await control('/__reset')
  await control('/__role/Owner')
  const colors = (name) => page.ev(`(() => {
    const px = (el) => (el ? getComputedStyle(el).backgroundColor : null)
    const brand = document.querySelector('aside span[aria-hidden="true"]')
    const active = document.querySelector('aside a[aria-current="page"]')
    const primaryBtn = [...document.querySelectorAll('main button, main a')].find((b) => /bg-primary-600/.test(b.className))
    const header = document.querySelector('header')
    return { brandBadge: px(brand), activeNav: px(active), activeNavText: active ? getComputedStyle(active).color : null, primaryAction: px(primaryBtn),
      avatar: px(header?.querySelector('summary span')), token600: getComputedStyle(document.body).getPropertyValue('--color-primary-600').trim() || getComputedStyle(document.querySelector('[data-module], .theme-resto') ?? document.documentElement).getPropertyValue('--color-primary-600').trim() }
  })()`).then((c) => { measured[name] = c })

  // ---- restaurant landing ----
  await page.goto('/dashboard')
  await page.sleep(800)
  await colors('landing')
  await page.shot(`theme-${label}-1-landing`)

  // ---- counter + dialog ----
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  await colors('counter')
  await page.shot(`theme-${label}-2-counter`)
  await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].find((b) => b.getAttribute('aria-label') === 'Pork Sisig')?.click()`)
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  measured.dialog = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Add to order'); return { primary: getComputedStyle(d).getPropertyValue('--color-primary-600').trim(), addButton: b ? getComputedStyle(b).backgroundColor : null } })()`)
  await page.shot(`theme-${label}-3-dialog`)
  await page.key('Escape')

  // ---- Retail regression: select Retail through the switcher when there is one ----
  const hasSwitcher = await page.ev(`!![...document.querySelectorAll('button')].find((b) => b.getAttribute('data-module-option') === 'retail')`)
  measured.hasSwitcher = hasSwitcher
  await page.goto('/dashboard')
  if (hasSwitcher) {
    await page.ev(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('data-module-option') === 'retail').click()`)
    await page.sleep(900)
  }
  await colors('retailDashboard')
  await page.shot(`theme-${label}-4-retail-dashboard`)
  await page.goto('/sales')
  await page.sleep(600)
  await colors('retailSales')
  await page.shot(`theme-${label}-5-retail-sales`)
  await page.ev(`[...document.querySelectorAll('a')].find((n) => n.textContent.trim() === '#MAIN-000042')?.click()`)
  await page.sleep(1500)
  await page.clickText('Void sale')
  await page.waitFor(`document.querySelector('[role=dialog]')`, 4000)
  measured.retailDialog = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); return { primary: getComputedStyle(d).getPropertyValue('--color-primary-600').trim(), inResto: !!d.closest('.theme-resto') } })()`)
  await page.shot(`theme-${label}-6-retail-dialog`)
  fs.writeFileSync(`${outDir}/theme-${label}-measured.json`, JSON.stringify(measured, null, 2))
  console.log(JSON.stringify(measured, null, 2))
} finally {
  page.close()
}
