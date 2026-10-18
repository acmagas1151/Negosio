import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { API, API_PORT, WEB, WEB_PORT } from './config.mjs'

// Starts the stub API and a Vite dev server on ISOLATED ports (never 5170/5173), runs a script against them, and then
// stops exactly the processes it started. It refuses to start if a port is busy — it never kills anything it didn't spawn.
// Usage: node tools/visual/serve.mjs <script.mjs> [args...]
const [script, ...args] = process.argv.slice(2)

const free = (port) => new Promise((resolve) => {
  const s = net.createServer()
  s.once('error', () => resolve(false))
  s.once('listening', () => s.close(() => resolve(true)))
  s.listen(port, '127.0.0.1')
})
for (const p of [API_PORT, WEB_PORT]) {
  if (!(await free(p))) { console.error(`Port ${p} is already in use — refusing to start (nothing was touched).`); process.exit(2) }
}

const children = []
const stop = () => {
  for (const c of children) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' })
    else c.kill('SIGTERM')
  }
}
process.on('exit', stop)
process.on('SIGINT', () => { stop(); process.exit(130) })

const root = path.resolve(import.meta.dirname, '../..')
children.push(spawn(process.execPath, ['tools/visual/stub-api.mjs'], { cwd: root, stdio: 'inherit' }))
children.push(spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(WEB_PORT), '--strictPort'], {
  cwd: root, stdio: 'ignore', env: { ...process.env, VITE_API_BASE_URL: API },
}))

const until = async (url, label) => {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(url)).ok) return } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500))
  }
  console.error(`${label} did not come up`); process.exit(3)
}
await until(`${API}/__ready`, 'stub api')
await until(WEB, 'vite dev server')

const run = spawnSync(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit' })
process.exit(run.status ?? 1)
