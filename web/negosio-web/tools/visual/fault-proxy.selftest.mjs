import http from 'node:http'
import { startProxy } from './fault-proxy.mjs'

// Self-test for fault-proxy.mjs against a local fake "API" that counts how many times each request reached it. No real API,
// no database. Run: node tools/visual/fault-proxy.selftest.mjs
const results = []
const expect = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`) }

let hits = 0
const api = http.createServer((req, res) => {
  hits += 1
  const n = hits
  let data = ''
  req.on('data', (c) => (data += c))
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': 'http://localhost:5173' })
    res.end(JSON.stringify({ committed: n, echo: data }))
  })
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))
const apiPort = api.address().port
const proxy = await startProxy({ listen: 0, target: `http://127.0.0.1:${apiPort}` })
const base = `http://127.0.0.1:${proxy.port}`
const ctl = async (p) => (await fetch(`${base}/__proxy/${p}`)).json()
const post = (path, body = '{}') => fetch(`${base}${path}`, { method: 'POST', body, headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' } })

// 1. pass-through
let r = await post('/api/resto/orders/1/settle', '{"x":1}')
expect('pass-through returns the API answer unchanged', r.status === 200 && (await r.json()).committed === 1 && hits === 1)

// 2. lose-response: the API commits, the browser gets a 504, the log shows what the API really said
await ctl('arm?mode=lose-response&match=settle&count=1')
r = await post('/api/resto/orders/1/settle', '{"y":2}')
expect('lose-response: the browser sees a 504', r.status === 504 && (await r.json()).code === 'GATEWAY_TIMEOUT')
expect('lose-response: the API DID receive and answer the request', hits === 2)
let log = await ctl('log')
const lost = log.find((e) => e.fault === 'lose-response')
expect('lose-response: the log records the API\'s real answer (the proof that it committed)', lost?.apiAnswered?.status === 200 && lost.apiAnswered.bodyPreview.includes('"committed":2'))
expect('lose-response: and that the browser saw something else', lost?.browserSaw.startsWith('504'))
expect('lose-response: the synthetic 504 keeps CORS so the page can read it', r.headers.get('access-control-allow-origin') === 'http://localhost:5173')

// 3. a fault applies to exactly `count` requests, then traffic flows again
r = await post('/api/resto/orders/1/settle')
expect('after the armed count is used up, requests pass through again', r.status === 200 && hits === 3)

// 4. drop-request: the API never sees it
await ctl('arm?mode=drop-request&match=settle&count=1')
r = await post('/api/resto/orders/1/settle')
expect('drop-request: the browser sees a 504 and the API never saw the request', r.status === 504 && hits === 3)
log = await ctl('log')
expect('drop-request: the log says it was never forwarded', log.at(-1).apiAnswered === '(never forwarded)')

// 5. matching: a different path or method is untouched
await ctl('arm?mode=drop-request&match=settle&method=POST&count=1')
r = await post('/api/resto/orders/1/items')
expect('a non-matching path passes through', r.status === 200 && hits === 4)
r = await fetch(`${base}/api/resto/orders/1/settle`)
expect('a non-matching method passes through', r.status === 200 && hits === 5)
await ctl('disarm')

// 6. hang-response: forwarded, never answered, until released
await ctl('arm?mode=hang-response&match=settle&count=1')
const pending = post('/api/resto/orders/1/settle').then(() => 'answered', () => 'closed')
const raced = await Promise.race([pending, new Promise((r) => setTimeout(() => r('still pending'), 700))])
expect('hang-response: the browser gets no answer', raced === 'still pending')
expect('hang-response: the API DID receive it', hits === 6)
log = await ctl('log')
expect('hang-response: the log shows the API answered while the browser saw nothing', log.at(-1).apiAnswered?.status === 200 && log.at(-1).browserSaw.startsWith('nothing'))
const rel = await ctl('release')
expect('release ends the held connection', rel.released === 1 && (await pending) === 'closed')

// 7. secrets are not logged
await post('/api/resto/orders/1/items', '{"approval":{"approverEmail":"a@b.c","approverPassword":"hunter2"}}')
log = await ctl('log')
expect('approver passwords are redacted in the log', !JSON.stringify(log).includes('hunter2'))

// 8. non-Restaurant traffic (login) never has its bodies, tokens or secret-looking path segments logged
await post('/api/auth/login?x=secret', '{"email":"a@b.c","password":"hunter3"}')
await post('/api/invitations/abcdefghijklmnopqrstuvwxyz0123456789/accept', '{"password":"hunter4"}')
await fetch(`${base}/api/resto/orders/1/settle`, { method: 'POST', headers: { authorization: 'Bearer SECRETTOKEN', origin: 'http://localhost:5173' }, body: '{"accessToken":"tok123","password":"hunter5"}' })
log = await ctl('log')
const dump = JSON.stringify(log)
expect('no password, token or Authorization value appears anywhere in the log', !/hunter[2-5]|tok123|SECRETTOKEN/.test(dump))
expect('non-Restaurant bodies and query strings are not logged', !dump.includes('x=secret') && !dump.includes('abcdefghijklmnopqrstuvwxyz0123456789'))
expect('Restaurant route shapes are still logged', log.some((e) => e.path === '/api/resto/orders/1/settle'))

await proxy.close()
await new Promise((r) => api.close(r))
const failed = results.filter((x) => !x).length
console.log(`\n${results.length - failed}/${results.length} self-test checks passed`)
process.exit(failed === 0 ? 0 : 1)
