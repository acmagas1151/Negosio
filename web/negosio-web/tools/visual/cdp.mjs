import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { CDP_PORT, CHROME, WEB } from './config.mjs'

// Stabilisation: fixed viewport/scale, timezone, locale, colour profile and font hinting; animations/transitions/carets
// disabled; fonts awaited before every capture. Screenshots are still supporting evidence, not proof (see diff.mjs).
const STABILISE_CSS = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}'

export async function launch(outDir, { width = 1280, height = 800 } = {}) {
  fs.mkdirSync(outDir, { recursive: true })
  const proc = spawn(CHROME, [
    '--headless=new', '--disable-gpu', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${outDir}/.profile`,
    '--hide-scrollbars', '--disable-lcd-text', '--font-render-hinting=none', '--force-color-profile=srgb',
    `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: 'ignore' })
  let info
  for (let i = 0; i < 40; i++) {
    try { info = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json(); break } catch { await new Promise((r) => setTimeout(r, 250)) }
  }
  if (!info) throw new Error(`Chrome did not expose CDP on ${CDP_PORT}`)
  const ws = new WebSocket(info.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  })
  const send = (method, params = {}, sessionId) =>
    new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })) })
  const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' })
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true })
  const s = (m, p) => send(m, p, sessionId)
  await s('Page.enable'); await s('Runtime.enable')
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await s('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Manila' })
  await s('Emulation.setLocaleOverride', { locale: 'en-PH' })
  await s('Page.addScriptToEvaluateOnNewDocument', {
    source: `document.addEventListener('DOMContentLoaded',()=>{const st=document.createElement('style');st.textContent=${JSON.stringify(STABILISE_CSS)};document.head.appendChild(st)})`,
  })

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const ev = async (expression) => {
    const out = await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (out.result.exceptionDetails) throw new Error(`eval failed: ${out.result.exceptionDetails.text} :: ${expression.slice(0, 120)}`)
    return out.result.result.value
  }
  const settle = async () => { await ev('document.fonts.ready.then(() => true)'); await sleep(250) }

  return {
    ev, sleep, settle, send: s,
    async seedToken() { await s('Page.navigate', { url: `${WEB}/login` }); await sleep(2000); await ev(`localStorage.setItem('negosio.accessToken','fake')`) },
    async goto(path) { await s('Page.navigate', { url: `${WEB}${path}` }); await sleep(2200); await settle() },
    /** In-app (client-side) navigation — no page reload, so any leaked React/DOM state would survive. */
    async spaNavigate(linkText) {
      const ok = await ev(`(() => { const a = [...document.querySelectorAll('a')].find((n) => n.textContent.trim() === ${JSON.stringify(linkText)}); if (!a) return false; a.click(); return true })()`)
      await sleep(1200); await settle(); return ok
    },
    async clickText(text) {
      const ok = await ev(`(() => { const el = [...document.querySelectorAll('button,a,[role=switch]')].find((n) => (n.getAttribute('aria-label') ?? n.textContent).trim() === ${JSON.stringify(text)}); if (!el) return false; el.click(); return true })()`)
      await sleep(400); return ok
    },
    async typeInto(selector, text) {
      const ok = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
      await sleep(200); return ok
    },
    async key(key, { shift = false } = {}) {
      const code = { Tab: 9, Escape: 27 }[key]
      for (const type of ['rawKeyDown', 'keyUp']) {
        await s('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0 })
      }
      await sleep(120)
    },
    async shot(name) {
      await settle()
      const out = await s('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(`${outDir}/${name}.png`, Buffer.from(out.result.data, 'base64'))
    },
    close() { try { ws.close() } catch { /* already closed */ } proc.kill() },
  }
}
