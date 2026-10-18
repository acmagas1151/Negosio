import fs from 'node:fs'
import { launch } from './cdp.mjs'

// Pixel comparison of two screenshot folders using Chrome's canvas (no image library needed).
// Usage: node tools/visual/diff.mjs <beforeDir> <afterDir> [--out report.json]
// Reports differing pixel counts and bounding boxes. Screenshots are SUPPORTING evidence: a difference is investigated by
// opening both images — it is never waved through, and identical bytes are not required as a rule.
const [beforeDir, afterDir] = process.argv.slice(2)
const names = fs.readdirSync(beforeDir).filter((n) => n.startsWith('retail-') && n.endsWith('.png') && fs.existsSync(`${afterDir}/${n}`))
const page = await launch(`${afterDir}/.diff`)
const report = []
for (const n of names) {
  const a = `data:image/png;base64,${fs.readFileSync(`${beforeDir}/${n}`).toString('base64')}`
  const b = `data:image/png;base64,${fs.readFileSync(`${afterDir}/${n}`).toString('base64')}`
  const r = await page.ev(`(async () => {
    const load = (u) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u })
    const [a, b] = await Promise.all([load(${JSON.stringify(a)}), load(${JSON.stringify(b)})])
    if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: [a.width, a.height, b.width, b.height] }
    const c = document.createElement('canvas'); c.width = a.width; c.height = a.height
    const x = c.getContext('2d', { willReadFrequently: true })
    x.drawImage(a, 0, 0); const da = x.getImageData(0, 0, c.width, c.height).data
    x.clearRect(0, 0, c.width, c.height); x.drawImage(b, 0, 0); const db = x.getImageData(0, 0, c.width, c.height).data
    let n = 0, minX = 1e9, minY = 1e9, maxX = -1, maxY = -1
    for (let p = 0; p < da.length; p += 4) {
      if (da[p] !== db[p] || da[p + 1] !== db[p + 1] || da[p + 2] !== db[p + 2] || da[p + 3] !== db[p + 3]) {
        n++; const px = (p / 4) % c.width, py = Math.floor(p / 4 / c.width)
        if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py
      }
    }
    return { diffPixels: n, bbox: n ? [minX, minY, maxX, maxY] : null, total: c.width * c.height }
  })()`)
  report.push({ name: n, ...r })
  const verdict = r.sizeMismatch ? `SIZE MISMATCH ${r.sizeMismatch}` : r.diffPixels === 0 ? 'identical' : `${r.diffPixels} px differ, bbox ${r.bbox}`
  console.log(`${n.padEnd(34)} ${verdict}`)
}
const out = process.argv.indexOf('--out')
if (out > -1) fs.writeFileSync(process.argv[out + 1], JSON.stringify(report, null, 2))
page.close()
process.exit(0)
