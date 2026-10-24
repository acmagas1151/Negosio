import http from 'node:http'
import { fileURLToPath } from 'node:url'

// A tiny dependency-free reverse proxy for CONTROLLED lost-response testing against the real API.
//
//   browser (web dev server, VITE_API_BASE_URL=http://localhost:5171)  ->  this proxy (5171)  ->  real API (5170)
//
// It passes everything through untouched until you ARM a fault for the next matching request(s):
//   lose-response  the request IS forwarded and the API answers (and commits), but the browser gets a synthetic 504.
//                  The log records what the API really answered - that is the proof that the server committed while the
//                  client saw nothing. (A refresh with Slow 3G is NOT proof: you cannot see what the server did.)
//   hang-response  forwarded and recorded, but the browser never gets an answer (its fetch stays pending) until /__proxy/release.
//   drop-request   NOT forwarded; the browser gets a synthetic 504. The API never sees it.
//
// Controls (same port, never forwarded):
//   GET /__proxy/arm?mode=<mode>&match=<text in the path>&method=POST&count=1   arm the next `count` matching requests
//   GET /__proxy/disarm                                                         remove all armed faults
//   GET /__proxy/release                                                        end all hung responses
//   GET /__proxy/log                                                            what happened (see below)
//   GET /__proxy/clear                                                          empty the log
// The log keeps, per request: seq, time, method, path, fault applied, what the API answered (status + a body preview) and what
// the browser saw. Request bodies are not logged except for /api/resto/ paths, with passwords redacted.

export function startProxy({ listen = 5171, target = 'http://localhost:5170' } = {}) {
  const upstream = new URL(target)
  const armed = []
  const log = []
  const hung = new Set()
  let seq = 0

  // Secrets never reach the log: passwords, tokens and Authorization values, in plain JSON ("k":"v") or JSON escaped inside
  // another JSON string (\"k\":\"v\"). Headers are never logged at all.
  const SECRET_KEYS = 'approverPassword|password|passwordHash|accessToken|refreshToken|token|authorization|secret'
  const secretRe = new RegExp('((?:' + SECRET_KEYS + ')\\\\?"\\s*:\\s*\\\\?")[^"\\\\]*', 'gi')
  const redact = (text) => text.replace(secretRe, '$1***')
  // Only Restaurant traffic is logged in detail. Other paths keep their route shape but lose the query string and any
  // long token-like segment (e.g. an invitation token).
  const isResto = (path) => path.startsWith('/api/resto/')
  const safePath = (u) => (isResto(u.pathname) ? u.pathname + u.search : u.pathname.split('/').map((seg) => (seg.length >= 24 ? '***' : seg)).join('/'))

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://proxy')

    // ---- controls ----
    if (url.pathname.startsWith('/__proxy/')) {
      const json = (body) => { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(body)) }
      const cmd = url.pathname.slice('/__proxy/'.length)
      if (cmd === 'arm') {
        const mode = url.searchParams.get('mode')
        if (!['lose-response', 'hang-response', 'drop-request'].includes(mode)) return json({ ok: false, error: 'mode must be lose-response, hang-response or drop-request' })
        armed.push({ mode, match: url.searchParams.get('match') ?? '', method: (url.searchParams.get('method') ?? 'POST').toUpperCase(), remaining: Number(url.searchParams.get('count') ?? 1) })
        return json({ ok: true, armed })
      }
      if (cmd === 'disarm') { armed.length = 0; return json({ ok: true }) }
      if (cmd === 'release') { for (const r of hung) r.destroy(); const n = hung.size; hung.clear(); return json({ ok: true, released: n }) }
      if (cmd === 'log') return json(log)
      if (cmd === 'clear') { log.length = 0; return json({ ok: true }) }
      return json({ ok: false, error: 'unknown control' })
    }

    // ---- pass-through / faults ----
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    const fault = armed.find((a) => a.remaining > 0 && a.method === req.method && url.pathname.includes(a.match))
    if (fault) fault.remaining -= 1
    const entry = {
      seq: ++seq, at: new Date().toISOString(), method: req.method, path: safePath(url), fault: fault?.mode ?? null,
      requestBody: isResto(url.pathname) && body.length ? redact(body.toString('utf8')).slice(0, 2000) : undefined,
      apiAnswered: null, browserSaw: null,
    }
    log.push(entry)

    const synthetic504 = (origin) => {
      entry.browserSaw = '504 (synthetic, from the proxy)'
      res.writeHead(504, { 'content-type': 'application/json', ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}) })
      res.end(JSON.stringify({ code: 'GATEWAY_TIMEOUT', message: 'The proxy dropped this exchange on purpose.' }))
    }

    if (fault?.mode === 'drop-request') { entry.apiAnswered = '(never forwarded)'; return synthetic504(req.headers.origin) }

    const headers = { ...req.headers, host: upstream.host }
    delete headers.connection
    const forward = http.request({ hostname: upstream.hostname, port: upstream.port, path: req.url, method: req.method, headers }, (up) => {
      const parts = []
      up.on('data', (c) => parts.push(c))
      up.on('end', () => {
        const payload = Buffer.concat(parts)
        entry.apiAnswered = { status: up.statusCode, bodyPreview: isResto(url.pathname) ? redact(payload.toString('utf8')).slice(0, 600) : '(not logged: not a Restaurant route)' }
        if (fault?.mode === 'lose-response') return synthetic504(req.headers.origin)
        if (fault?.mode === 'hang-response') { entry.browserSaw = 'nothing (held open)'; hung.add(req.socket); return }
        entry.browserSaw = `${up.statusCode} (the API's own answer)`
        const out = { ...up.headers }
        delete out['transfer-encoding']
        out['content-length'] = String(payload.length)
        res.writeHead(up.statusCode ?? 502, out)
        res.end(payload)
      })
    })
    forward.on('error', (e) => {
      entry.apiAnswered = { error: String(e.message) }
      entry.browserSaw = '502 (API unreachable)'
      res.writeHead(502, { 'content-type': 'application/json', 'access-control-allow-origin': req.headers.origin ?? '*' })
      res.end(JSON.stringify({ code: 'BAD_GATEWAY', message: 'The proxy could not reach the API.' }))
    })
    forward.end(body)
  })

  return new Promise((resolve) => {
    server.listen(listen, '127.0.0.1', () => resolve({ server, port: server.address().port, log, close: () => new Promise((r) => { for (const s of hung) s.destroy(); server.close(() => r()) }) }))
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
  const listen = Number(arg('listen', '5171'))
  const target = arg('target', 'http://localhost:5170')
  const { port } = await startProxy({ listen, target })
  console.log(`fault proxy on http://127.0.0.1:${port} -> ${target}   (controls: /__proxy/arm|disarm|release|log|clear)`)
}
