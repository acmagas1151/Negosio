import { launch } from './cdp.mjs'

// Renders docs/superpowers/plans/screenshots/theme/compare.html (before/after pairs) into one PNG.
// Usage: node tools/visual/compare-sheet.mjs <screenshotsDir>   (needs no API or web server)
const dir = process.argv[2]
const page = await launch(dir, { width: 1450, height: 800 })
try {
  await page.send('Page.navigate', { url: `file:///${dir.replace(/\\/g, '/')}/compare.html` })
  await page.sleep(1500)
  const height = await page.ev('Math.ceil(document.documentElement.scrollHeight)')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1450, height, deviceScaleFactor: 1, mobile: false })
  await page.sleep(800)
  await page.shot('theme-before-after-sheet')
  console.log(`sheet height ${height}`)
} finally {
  page.close()
}
