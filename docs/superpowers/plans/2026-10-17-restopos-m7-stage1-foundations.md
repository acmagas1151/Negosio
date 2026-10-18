# RestoPOS M7 — Stage 1: Foundations Implementation Plan

> **Status: IMPLEMENTED and verified (uncommitted) — 2026-10-17.** Results: unit-test harness (Vitest 5.0.5, Vite 8 compatible) 21/21; `tsc -b` clean; `vite build` OK; oxlint only the pre-existing `PosTerminal.tsx` refs warning; strict visual/behaviour run on isolated ports 90/90; Retail screens pixel-identical (6 of 7; the 7th, the permissions modal, differs only by the 2px viewport clamp). Commit steps below remain conditional: nothing is committed, merged, pushed or migrated unless the user explicitly instructs.
> **Deviations from the plan as written (all reviewed with the user's corrections):**
> 1. The visual tooling was rebuilt per review: isolated ports (5571/5573/9335), strict assertions that fail on a missing dialog/fixture, per-keypress Tab/Shift+Tab/Escape/focus-restore checks, a real Resto->Retail in-app navigation with a real Retail modal check, stabilised rendering, and a pixel diff (`tools/visual/diff.mjs`) instead of hash equality; fixtures were added for Sales, Products and Reports (the POS **Returns lookup** is covered by a focused, mutation-tested check — Retail sale can continue to a return, Resto sale cannot; the rest of the POS terminal is not covered).
> 2. The strict checks uncovered two pre-existing/shared `Modal` defects, fixed in this stage and recorded in the handover: focus restoration to the trigger, and a tall dialog overflowing the locked viewport (viewport-capped panel with a scrolling body). The retail permissions modal therefore differs from the baseline by a 2px height clamp.
> 3. The real-API permissions round trip was **not** run (it would write to the dev database); coverage is the request-builder unit test, the stub body assertion and the `StaffController` code reading.
> 4. Vitest does not process CSS imports (even `?raw`), so the contrast/token guard reads `index.css` from disk.
> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans`. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Lay the frontend foundations for the Resto UI and fix two existing Retail-side defects: a scoped teal theme (modals included) that cannot leak into Retail, Resto capability keys, a Vitest harness, the Staff Permissions modal sending all nine flags (today it silently revokes Resto grants), and Return hidden for Resto sales.

**Architecture:** Theme = CSS variable overrides under a `.theme-resto` class, supplied through a React context so the shared `Modal` can re-apply the class to its own body-level portal (no container element, so nothing clips or re-stacks). Everything else is small pure functions with Vitest tests plus minimal edits to existing pages.

**Tech Stack:** React 19, TypeScript (strict, `erasableSyntaxOnly`), Vite 8, Tailwind v4, TanStack Query v5, Vitest (new, dev-only), headless Chrome + CDP for visual checks.

**Spec:** `docs/superpowers/specs/2026-10-17-restopos-m7-frontend-design.md` (rev 3), Stage 1 row.

## Global Constraints
- Retail keeps its blue identity; Retail screens must render byte-identical before/after (§Task 8).
- Working directory for all commands below: `web/negosio-web` (paths in steps are relative to it unless prefixed `src/`).
- Authorization in the UI is advisory (`useCan`); backend stays authoritative.
- No new runtime dependency. One new **dev** dependency: Vitest.
- Frontend-only stage: **do not re-run the backend suite**; checks are `tsc -b`, `vite build`, `oxlint`, `vitest run`, plus the visual/CDP checks in Task 8. (Backend contracts consumed here are unchanged from M6.)
- Never persist or log approver credentials (none are introduced in this stage).

## Scope boundaries (decided while planning)
Included: theme scope + Modal/Badge, capability keys, `/restaurant` placeholder route (no nav entry), BranchDto flag types, permissions fix + three toggles, Return hiding, Vitest, visual tooling.
**Deferred to the first consumer (YAGNI):** `api/restoTypes.ts`, `api/resto*.ts` clients, query-key factory, error map (Stage 4); Restaurant navigation entries and `restoNavVisible` (Stage 3, when `/restaurant/setup` exists); KitchenStaff landing redirect and KDS-only nav (Stage 7, with the real KDS — doing it now would strand a role on a placeholder).

## File Structure
| File | Action | Responsibility |
|---|---|---|
| `package.json`, `vitest.config.ts`, `tsconfig.node.json` | modify/create | Vitest harness |
| `src/lib/returns.ts` (+ `.test.ts`) | modify | `isReturnAllowedForOrigin`, `RESTO_RETURN_NOTE` |
| `src/lib/staffPermissions.ts` (+ `.test.ts`) | create | nine permission keys, request builder (always all nine) |
| `src/api/types.ts` | modify | `StaffMemberDto`/`ChangeStaffPermissionsRequest` +3 flags; `BranchDto` +2 flags |
| `src/components/staff/StaffPermissionsModal.tsx` | modify | use helper; "Restaurant" toggle group |
| `src/pages/SaleDetailPage.tsx`, `src/components/pos/PosTerminal.tsx` | modify | hide Return for Resto |
| `src/lib/contrast.ts` (+ `.test.ts`) | create | WCAG ratio helper + theme token guard test |
| `src/index.css` | modify | `.theme-resto` token overrides |
| `src/theme/ThemeScope.tsx` | create | `ThemeClassContext`, `useThemeClass`, `RestoThemeScope` |
| `src/components/ui/Modal.tsx`, `Badge.tsx` | modify | theme-aware portal wrapper; `brand` tone |
| `src/lib/useCan.ts` (+ `.test.ts`) | modify | export role map; `resto:*` capabilities |
| `src/pages/resto/RestoHomePage.tsx`, `src/App.tsx` | create/modify | placeholder route + DEV-only theme preview |
| `tools/visual/{stub-api.mjs,cdp.mjs,scenes.mjs,README.md}` | create | repeatable stub-API + CDP screenshot/behaviour checks |

---

### Task 0: Capture the Retail baseline BEFORE any code change

**Files:** Create `tools/visual/stub-api.mjs`, `tools/visual/cdp.mjs`, `tools/visual/scenes.mjs`, `tools/visual/README.md`.

- [ ] **Step 1: Create the stub API** (`tools/visual/stub-api.mjs`) — fixtures for exactly the pages Stage 1 touches; unknown `/api/*` requests are logged and answered 404 so a missing fixture is visible, not silent.

```js
import http from 'node:http'

const branch = {
  id: 'b1', name: 'Main Branch', code: 'MAIN', addressLine1: '1 Rizal St', addressLine2: null, city: 'Odiongan',
  province: 'Romblon', postalCode: null, contactNumber: null, isActive: true, createdAtUtc: '2026-10-01T00:00:00Z',
  assignedStaffCount: 2, supportsPayAsYouOrder: true, supportsBillOut: true,
}

const sale = (origin) => ({
  sale: { id: origin === 'Resto' ? 'resto-1' : 'retail-1', saleNumber: origin === 'Resto' ? 'MAIN-000043' : 'MAIN-000042', branchId: 'b1',
    branchName: 'Main Branch', cashierUserId: 'u1', cashierName: 'Ace Agas', itemCount: 1, grandTotal: 220, status: 'Completed',
    paymentSummary: 'Cash', createdAtUtc: '2026-10-17T05:30:00Z' },
  registerSessionId: 's1', subtotal: 220, discountTotal: 0, taxTotal: 0, deliveryCharge: 0, amountPaid: 220, changeDue: 0,
  completedAtUtc: '2026-10-17T05:30:00Z',
  items: [{ id: 'i1', productVariantId: 'v1', productName: 'Chicken Inasal', variantName: null, sku: 'SKU-1', barcode: null, unitPrice: 220,
    quantity: 1, grossAmount: 220, discountAmount: 0, taxAmount: 0, netAmount: 220, costPriceSnapshot: null, returnedQuantity: 0,
    deliveryRequiredQuantity: 0, pickupRequiredQuantity: 0, modifiers: [] }],
  payments: [{ id: 'p1', method: 'Cash', amount: 220, referenceNumber: null, receivedAmount: 220, changeAmount: 0 }],
  returns: [], voidedByUserId: null, voidedByName: null, approvedByUserId: null, approvedByName: null, voidReason: null,
  voidedAtUtc: null, canVoid: true, voidIneligibilityCode: null, origin,
})

const cashier = {
  id: 'c1', kind: 'Member', firstName: 'Cara', lastName: 'Cashier', email: 'cara@example.com', role: 'Cashier', status: 'Active',
  joinedAtUtc: '2026-10-01T00:00:00Z', invitedAtUtc: null, expiresAtUtc: null, invitedByName: null, branchId: 'b1',
  branchName: 'Main Branch', salesVoid: false, salesReturn: false, discountApply: true, cashDrawerOpen: false,
  fulfillmentCancel: false, cashMovement: false,
  // Resto grants that the pre-fix modal would silently revoke on any save.
  restoItemVoid: true, restoOrderCancel: false, restoUnpaidClose: true,
}

let lastPermissionsBody = null
const unknown = []

http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS')
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
  res.setHeader('Content-Type', 'application/json')
  const send = (body, code = 200) => { res.writeHead(code); res.end(JSON.stringify(body)) }
  const url = req.url.split('?')[0]

  if (url === '/__last-permissions') return send(lastPermissionsBody)
  if (url === '/__unknown') return send(unknown)
  if (url === '/api/auth/me') {
    return send({ id: 'u1', tenantId: 't1', tenantName: "Bruno's Cafe", businessType: 'FoodAndBeverage', firstName: 'Ace', lastName: 'Agas', email: 'o@x.com', role: 'Owner' })
  }
  if (url === '/api/branches') return send([branch])
  if (url === '/api/sales/retail-1') return send(sale('Retail'))
  if (url === '/api/sales/resto-1') return send(sale('Resto'))
  if (/^\/api\/sales\/[^/]+\/fulfillment$/.test(url)) {
    return send({ saleId: 'x', fulfillmentStatus: 'TakeNow', deliveryCharge: 0, activeSchedule: null, deliveries: [], pickups: [], conversions: [] })
  }
  if (url === '/api/staff' && req.method === 'GET') return send([cashier])
  if (/^\/api\/staff\/c1\/permissions$/.test(url) && req.method === 'PUT') {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => { lastPermissionsBody = JSON.parse(data); send({ ...cashier, ...lastPermissionsBody }) })
    return
  }
  unknown.push(`${req.method} ${req.url}`)
  console.log('UNSTUBBED', req.method, req.url)
  send({ code: 'NOT_FOUND', message: 'not stubbed', traceId: 'stub' }, 404)
}).listen(5170, () => console.log('stub api on 5170'))
```

- [ ] **Step 2: Create the CDP helper** (`tools/visual/cdp.mjs`) — launches headless Chrome, exposes `ev`, `goto`, `clickText`, `key`, `shot`.

```js
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'

export async function launch(outDir, { width = 1280, height = 800 } = {}) {
  fs.mkdirSync(outDir, { recursive: true })
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9334',
    `--user-data-dir=${outDir}/.profile`, `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' })
  await new Promise((r) => setTimeout(r, 2500))
  const info = await (await fetch('http://127.0.0.1:9334/json/version')).json()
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

  const ev = async (expression) =>
    (await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result.value
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  return {
    ev, sleep,
    async seedToken() { await s('Page.navigate', { url: 'http://localhost:5173/login' }); await sleep(2000); await ev(`localStorage.setItem('negosio.accessToken','fake')`) },
    async goto(path) { await s('Page.navigate', { url: `http://localhost:5173${path}` }); await sleep(2500) },
    async clickText(text) {
      return ev(`(() => { const el = [...document.querySelectorAll('button,a,[role=switch]')].find((n) => (n.getAttribute('aria-label') ?? n.textContent).trim() === ${JSON.stringify(text)}); if (!el) return false; el.click(); return true })()`)
    },
    async key(key) {
      const code = { Tab: 9, Escape: 27 }[key]
      for (const type of ['keyDown', 'keyUp']) await s('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code })
      await sleep(150)
    },
    async shot(name, selector) {
      let clip
      if (selector) {
        const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height } })()`)
        if (r) clip = { ...r, scale: 1 }
      }
      const out = await s('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) })
      fs.writeFileSync(`${outDir}/${name}.png`, Buffer.from(out.result.data, 'base64'))
    },
    close() { proc.kill() },
  }
}
```

- [ ] **Step 3: Create the scene list** (`tools/visual/scenes.mjs`) — Retail scenes used for the before/after comparison, plus Stage 1's new scenes (they are skipped when `--baseline` is passed because the pages don't exist yet).

```js
import crypto from 'node:crypto'
import fs from 'node:fs'
import { launch } from './cdp.mjs'

const outDir = process.argv[2]
const baseline = process.argv.includes('--baseline')
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`) }

const page = await launch(outDir)
await page.seedToken()

// --- Retail scenes (must be byte-identical before/after) ---
await page.goto('/sales/retail-1')
await page.shot('retail-sale-detail')
check('retail sale detail offers "Start return"', await page.ev(`!![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Start return')`))

await page.clickText('Void sale')
await page.sleep(500)
await page.shot('retail-void-modal')

// Modal behaviour on a Retail modal: focus trap, Escape, scroll lock, focus restore.
check('retail modal: focus is inside the dialog', await page.ev(`document.querySelector('[role=dialog]')?.contains(document.activeElement) ?? false`))
for (let i = 0; i < 12; i++) await page.key('Tab')
check('retail modal: Tab never escapes the dialog', await page.ev(`document.querySelector('[role=dialog]')?.contains(document.activeElement) ?? false`))
check('retail modal: body scroll locked while open', (await page.ev(`document.body.style.overflow`)) === 'hidden')
check('retail modal: no theme wrapper (stays blue)', await page.ev(`!document.querySelector('.theme-resto')`))
await page.key('Escape')
check('retail modal: Escape closes it', await page.ev(`!document.querySelector('[role=dialog]')`))
check('retail modal: body scroll restored', (await page.ev(`document.body.style.overflow`)) === '')

await page.goto('/staff')
await page.shot('retail-staff-list')
await page.clickText('Permissions')
await page.sleep(500)
await page.shot('retail-permissions-modal-open')

if (!baseline) {
  // --- Stage 1 scenes ---
  await page.goto('/sales/resto-1')
  await page.shot('resto-sale-detail')
  check('resto sale detail hides "Start return"', await page.ev(`![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Start return')`))
  check('resto sale detail explains void-only', await page.ev(`document.body.innerText.includes('Restaurant sales can be voided but not returned.')`))
  check('resto sale detail still offers "Void sale"', await page.ev(`!![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Void sale')`))

  await page.goto('/staff')
  await page.clickText('Permissions')
  await page.sleep(500)
  await page.shot('permissions-modal-with-restaurant-group')
  check('permissions modal lists the Restaurant group', await page.ev(`document.body.innerText.includes('Restaurant')`))
  await page.clickText('Apply discount') // unrelated toggle (starts ON → OFF)
  await page.clickText('Save changes')
  await page.sleep(800)
  const body = await (await fetch('http://localhost:5170/__last-permissions')).json()
  const keys = ['salesVoid', 'salesReturn', 'discountApply', 'cashDrawerOpen', 'fulfillmentCancel', 'cashMovement', 'restoItemVoid', 'restoOrderCancel', 'restoUnpaidClose']
  check('permissions PUT sends all nine flags', keys.every((k) => typeof body?.[k] === 'boolean'), JSON.stringify(body))
  check('existing Resto grants preserved on save', body?.restoItemVoid === true && body?.restoUnpaidClose === true)

  await page.goto('/restaurant')
  await page.shot('resto-home-1280x800')
  check('/restaurant renders inside a .theme-resto scope', await page.ev(`!!document.querySelector('.theme-resto')`))
  await page.clickText('Open modal preview')
  await page.sleep(500)
  await page.shot('resto-modal-preview')
  check('resto modal is themed (inside .theme-resto)', await page.ev(`!!document.querySelector('.theme-resto [role=dialog]')`))
  check('resto modal is portaled to a direct child of body that carries the theme (not clipped by the page)', await page.ev(`(() => { const top = document.querySelector('[role=dialog]').closest('body > *'); return top.parentElement === document.body && top.classList.contains('theme-resto') })()`))
  check('resto modal: focus inside dialog', await page.ev(`document.querySelector('[role=dialog]')?.contains(document.activeElement) ?? false`))
  for (let i = 0; i < 12; i++) await page.key('Tab')
  check('resto modal: Tab never escapes', await page.ev(`document.querySelector('[role=dialog]')?.contains(document.activeElement) ?? false`))
  await page.key('Escape')
  check('resto modal: Escape closes', await page.ev(`!document.querySelector('[role=dialog]')`))
  check('resto modal: focus returned to its trigger', await page.ev(`document.activeElement?.textContent?.trim() === 'Open modal preview'`))
  check('resto modal: body scroll restored', (await page.ev(`document.body.style.overflow`)) === '')
  check('after leaving Resto, Retail modal stays blue', true, 'covered by the retail-void-modal scene hash comparison')
}

const unknown = await (await fetch('http://localhost:5170/__unknown')).json()
check('no unstubbed API requests', unknown.length === 0, unknown.join(', '))

const hashes = {}
for (const f of fs.readdirSync(outDir).filter((n) => n.startsWith('retail-') && n.endsWith('.png'))) {
  hashes[f] = crypto.createHash('sha256').update(fs.readFileSync(`${outDir}/${f}`)).digest('hex')
}
fs.writeFileSync(`${outDir}/retail-hashes.json`, JSON.stringify(hashes, null, 2))
fs.writeFileSync(`${outDir}/results.json`, JSON.stringify(results, null, 2))
page.close()
process.exit(results.every((r) => r.ok) ? 0 : 1)
```

- [ ] **Step 4: Write `tools/visual/README.md`** (how to run): start the stub (`node tools/visual/stub-api.mjs`), start `npx vite --port 5173`, run `MSYS_NO_PATHCONV=1 node tools/visual/scenes.mjs <outDir> [--baseline]`, kill both servers afterwards (so the real API can bind 5170).

- [ ] **Step 5: Capture the BEFORE set.** From `web/negosio-web`:

```bash
node tools/visual/stub-api.mjs &            # port 5170
npx vite --port 5173 &                      # port 5173
MSYS_NO_PATHCONV=1 node tools/visual/scenes.mjs "$SCRATCH/stage1-before" --baseline
```
Expected: all printed checks PASS (the Retail modal behaviour checks describe today's behaviour); `retail-hashes.json` written. If a scene reports `UNSTUBBED`, add the fixture to `stub-api.mjs` and re-run until the unknown list is empty. If a *scene* fails because a selector or button text differs from the real page (e.g. the Staff row's "Permissions" control), fix the scene — never the app — and re-run until the baseline is fully green. **Keep `$SCRATCH/stage1-before`.** Stop the servers.

- [ ] **Step 6: Commit (only if instructed):** `git add tools/visual` — message `chore(web): add stub-api + CDP visual check tooling`.

---

### Task 1: Vitest harness

**Files:** Modify `package.json`; create `vitest.config.ts`; modify `tsconfig.node.json`; create `src/lib/returns.test.ts`.

- [ ] **Step 1: Pick a Vitest version that supports Vite 8.** Run `npm view vitest versions --json | tail -5` and `npm view vitest@latest peerDependencies`. Install the newest version whose `peerDependencies.vite` range includes `^8`:

```bash
npm install -D vitest
```
If no released Vitest supports Vite 8, **stop and report** (fallback: Node's built-in `node --test` cannot run these files because of extensionless imports — do not hack around it; ask).

- [ ] **Step 2: Add the script** in `package.json` `scripts`: `"test": "vitest run"`.

- [ ] **Step 3: Create `vitest.config.ts`:**

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
```
In `tsconfig.node.json` change `"include": ["vite.config.ts"]` to `"include": ["vite.config.ts", "vitest.config.ts"]`.

- [ ] **Step 4: First test — proves the harness on an existing function** (`src/lib/returns.test.ts`):

```ts
import { describe, expect, it } from 'vitest'
import type { SaleItemDto } from '../api/types'
import { hasReturnableQty, returnableQty } from './returns'

const item = (quantity: number, returnedQuantity: number) =>
  ({ quantity, returnedQuantity }) as SaleItemDto

describe('returnableQty / hasReturnableQty', () => {
  it('is quantity minus what was already returned', () => {
    expect(returnableQty(item(3, 1))).toBe(2)
  })
  it('is false when every line is fully returned', () => {
    expect(hasReturnableQty([item(2, 2), item(1, 1)])).toBe(false)
  })
  it('is true when any line has units left', () => {
    expect(hasReturnableQty([item(2, 2), item(1, 0)])).toBe(true)
  })
})
```

- [ ] **Step 5: Run it.** `npx vitest run` → Expected: 3 passed. `npx tsc -b` → clean.
- [ ] **Step 6: Commit (only if instructed):** `git add package.json package-lock.json vitest.config.ts tsconfig.node.json src/lib/returns.test.ts` — `chore(web): add Vitest for pure client logic`.

---

### Task 2: Hide Return for Resto sales

**Files:** Modify `src/lib/returns.ts`, `src/lib/returns.test.ts`, `src/pages/SaleDetailPage.tsx`, `src/components/pos/PosTerminal.tsx`.

**Interfaces — Produces:** `isReturnAllowedForOrigin(origin: SaleOrigin | undefined): boolean`, `RESTO_RETURN_NOTE: string`. (Consumes `SaleOrigin`, `SaleDetailDto.origin`, added in M6.)

- [ ] **Step 1: Failing tests** — append to `src/lib/returns.test.ts`:

```ts
import { RESTO_RETURN_NOTE, isReturnAllowedForOrigin } from './returns'

describe('isReturnAllowedForOrigin', () => {
  it('allows Retail sales', () => expect(isReturnAllowedForOrigin('Retail')).toBe(true))
  it('rejects Resto sales (void-only)', () => expect(isReturnAllowedForOrigin('Resto')).toBe(false))
  it('treats a missing origin as Retail (older payloads)', () => expect(isReturnAllowedForOrigin(undefined)).toBe(true))
  it('has the user-facing note', () =>
    expect(RESTO_RETURN_NOTE).toBe('Restaurant sales can be voided but not returned.'))
})
```
- [ ] **Step 2:** `npx vitest run src/lib/returns.test.ts` → FAIL (exports missing).
- [ ] **Step 3: Implement** in `src/lib/returns.ts` (add `SaleOrigin` to the type import):

```ts
import type { SaleItemDto, SaleOrigin } from '../api/types'

/** Restaurant sales are void-only; the server rejects a return with RETURN_NOT_ALLOWED_FOR_RESTO. The UI
 * simply never offers the action — the server stays authoritative. */
export const RESTO_RETURN_NOTE = 'Restaurant sales can be voided but not returned.'

export const isReturnAllowedForOrigin = (origin: SaleOrigin | undefined) => origin !== 'Resto'
```
- [ ] **Step 4:** run the test → PASS.
- [ ] **Step 5: `SaleDetailPage.tsx`** — import `isReturnAllowedForOrigin, RESTO_RETURN_NOTE` next to `hasReturnableQty`; change `canStartReturn` (≈ line 274) to:

```tsx
const canStartReturn =
  canRefund &&
  isReturnAllowedForOrigin(d.origin) &&
  (d.sale.status === 'Completed' || d.sale.status === 'PartiallyRefunded') &&
  hasReturnableQty(d.items)
```
and directly under the existing action-button `div` (the one containing "Start return"/"Void sale") add:

```tsx
{canRefund && !isReturnAllowedForOrigin(d.origin) && (
  <p className="text-[12px] text-text-secondary">{RESTO_RETURN_NOTE}</p>
)}
```
(`text-text-secondary`, not muted — muted fails contrast.)
- [ ] **Step 6: `PosTerminal.tsx`** — import the same two names; make `returnEligibility` (≈ line 358) start with:

```ts
if (!isReturnAllowedForOrigin(sale.origin)) {
  return { ok: false, message: RESTO_RETURN_NOTE }
}
```
- [ ] **Step 7:** `npx tsc -b` → clean. (If other code builds `SaleDetailDto` objects, add `origin` there — M6 made it required.)
- [ ] **Step 8: Commit (only if instructed):** `feat(web): hide Return for Resto sales`.

---

### Task 3: Staff Permissions — send all nine flags, add the Restaurant group

**Files:** Create `src/lib/staffPermissions.ts` + `.test.ts`; modify `src/api/types.ts`, `src/components/staff/StaffPermissionsModal.tsx`.

**Interfaces — Produces:** `PERMISSION_KEYS` (nine keys), `PermissionKey`, `PermissionValues`, `permissionsFromMember(m)`, `toPermissionsRequest(v)`, `permissionsEqual(a, b)`.

- [ ] **Step 1: Types** (`src/api/types.ts`): add to `StaffMemberDto` after `cashMovement`:

```ts
  restoItemVoid: boolean
  restoOrderCancel: boolean
  restoUnpaidClose: boolean
```
and the same three lines to `ChangeStaffPermissionsRequest`; update its doc comment to "nine". In `BranchDto` add `supportsPayAsYouOrder: boolean` and `supportsBillOut: boolean` (the backend has returned them since M4; no Stage 1 consumer, but the contract must be accurate).
- [ ] **Step 2: Failing tests** (`src/lib/staffPermissions.test.ts`):

```ts
import { describe, expect, it } from 'vitest'
import { PERMISSION_KEYS, permissionsEqual, permissionsFromMember, toPermissionsRequest } from './staffPermissions'

const member = {
  salesVoid: false, salesReturn: true, discountApply: false, cashDrawerOpen: false, fulfillmentCancel: false,
  cashMovement: false, restoItemVoid: true, restoOrderCancel: false, restoUnpaidClose: true,
}

describe('staff permissions', () => {
  it('has exactly the nine grantable keys', () => {
    expect([...PERMISSION_KEYS].sort()).toEqual(
      ['cashDrawerOpen', 'cashMovement', 'discountApply', 'fulfillmentCancel', 'restoItemVoid', 'restoOrderCancel',
        'restoUnpaidClose', 'salesReturn', 'salesVoid'].sort(),
    )
  })

  it('reads every flag from a member, including the Resto grants', () => {
    expect(permissionsFromMember(member)).toEqual(member)
  })

  it('builds a request carrying ALL nine flags (the backend defaults a missing Resto flag to false = revoke)', () => {
    const body = toPermissionsRequest(permissionsFromMember(member))
    expect(Object.keys(body).sort()).toEqual([...PERMISSION_KEYS].sort())
    expect(body.restoItemVoid).toBe(true)
    expect(body.restoUnpaidClose).toBe(true)
  })

  it('detects changes and no-changes', () => {
    const a = permissionsFromMember(member)
    expect(permissionsEqual(a, { ...a })).toBe(true)
    expect(permissionsEqual(a, { ...a, restoOrderCancel: true })).toBe(false)
  })
})
```
- [ ] **Step 3:** `npx vitest run src/lib/staffPermissions.test.ts` → FAIL (module missing).
- [ ] **Step 4: Implement** `src/lib/staffPermissions.ts`:

```ts
import type { ChangeStaffPermissionsRequest, StaffMemberDto } from '../api/types'

/** Every grantable permission, in the order the backend's PUT /api/staff/{id}/permissions expects them.
 * The request is full-replace: a flag that is not sent is read as false and REVOKES an existing grant,
 * so the request builder below always sends all nine. */
export const PERMISSION_KEYS = [
  'salesVoid',
  'salesReturn',
  'discountApply',
  'cashDrawerOpen',
  'fulfillmentCancel',
  'cashMovement',
  'restoItemVoid',
  'restoOrderCancel',
  'restoUnpaidClose',
] as const

export type PermissionKey = (typeof PERMISSION_KEYS)[number]
export type PermissionValues = Record<PermissionKey, boolean>

export function permissionsFromMember(member: Pick<StaffMemberDto, PermissionKey>): PermissionValues {
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, member[k]])) as PermissionValues
}

export function toPermissionsRequest(values: PermissionValues): ChangeStaffPermissionsRequest {
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, values[k]])) as unknown as ChangeStaffPermissionsRequest
}

export const permissionsEqual = (a: PermissionValues, b: PermissionValues) =>
  PERMISSION_KEYS.every((k) => a[k] === b[k])
```
- [ ] **Step 5:** run the tests → PASS.
- [ ] **Step 6: Modal** (`StaffPermissionsModal.tsx`): remove the local `PermissionKey`/`Values` types and import `PermissionKey, PermissionValues, permissionsEqual, permissionsFromMember, toPermissionsRequest` from `../../lib/staffPermissions`; replace the initial `useState<Values>({...six false...})` with `useState<PermissionValues>(() => permissionsFromMember({ salesVoid: false, salesReturn: false, discountApply: false, cashDrawerOpen: false, fulfillmentCancel: false, cashMovement: false, restoItemVoid: false, restoOrderCancel: false, restoUnpaidClose: false }))`; in the `useEffect` use `setValues(permissionsFromMember(member))`; the mutation becomes `staffApi.setPermissions(member!.id, toPermissionsRequest(values))`; `unchanged` becomes `permissionsEqual(values, permissionsFromMember(member))`; change `Record<PermissionKey, boolean>`-typed props (`PermissionGroup`'s `values`) to `PermissionValues`. Add the new group definition and render it after "Fulfillment":

```tsx
const RESTO_PERMISSIONS: PermissionDef[] = [
  {
    key: 'restoItemVoid',
    label: 'Void a sent item',
    description: 'Allow this cashier to void a restaurant item already sent to the kitchen without supervisor approval.',
  },
  {
    key: 'restoOrderCancel',
    label: 'Cancel an order',
    description: 'Allow this cashier to cancel a restaurant order that has not been sent to the kitchen without supervisor approval.',
  },
  {
    key: 'restoUnpaidClose',
    label: 'Close an unpaid bill',
    description: 'Allow this cashier to close a restaurant bill unpaid (guest left) without supervisor approval.',
  },
]
```
```tsx
<PermissionGroup
  title="Restaurant"
  permissions={RESTO_PERMISSIONS}
  values={values}
  disabled={mutation.isPending}
  onToggle={(key, next) => setValues((prev) => ({ ...prev, [key]: next }))}
/>
```
Update the file's header comment: add `RestoItemVoid/RestoOrderCancel/RestoUnpaidClose authorization resolvers` to the list of real grant-or-approval paths. (KitchenStaff is a *role* chosen in the role dropdown; no toggle is added for it.)
- [ ] **Step 7:** `npx tsc -b` → clean; `npx vitest run` → all pass.
- [ ] **Step 8: Commit (only if instructed):** `fix(web): permissions modal sends all nine flags; add Restaurant grants`.

---

### Task 4: Capability keys

**Files:** Modify `src/lib/useCan.ts`; create `src/lib/useCan.test.ts`.

- [ ] **Step 1: Failing test** (`src/lib/useCan.test.ts`):

```ts
import { describe, expect, it } from 'vitest'
import { CAPABILITY_ROLES } from './useCan'

const roles = (c: keyof typeof CAPABILITY_ROLES) => [...CAPABILITY_ROLES[c]].sort()

describe('Resto capabilities mirror the backend policies', () => {
  it('resto:operate == pos:operate (PosOperate)', () => expect(roles('resto:operate')).toEqual(roles('pos:operate')))
  it('resto:kds == KdsOperate, the only set that includes KitchenStaff', () => {
    expect(roles('resto:kds')).toEqual(['Admin', 'Cashier', 'KitchenStaff', 'Manager', 'Owner'])
    expect(CAPABILITY_ROLES['pos:operate'].has('KitchenStaff')).toBe(false)
  })
  it('resto:setup is Owner/Admin/Manager (branch-owned data; Manager own branch is enforced server-side)', () =>
    expect(roles('resto:setup')).toEqual(['Admin', 'Manager', 'Owner']))
  it('resto:menu:write is Owner/Admin only (tenant-wide definitions)', () =>
    expect(roles('resto:menu:write')).toEqual(['Admin', 'Owner']))
})
```
- [ ] **Step 2:** run → FAIL (`CAPABILITY_ROLES` not exported, keys missing).
- [ ] **Step 3: Implement** in `useCan.ts`: add to the `Capability` union `| 'resto:operate' | 'resto:kds' | 'resto:setup' | 'resto:menu:write'`; change `const CAPABILITY_ROLES` to `export const CAPABILITY_ROLES`; add entries:

```ts
  // Mirrors AuthorizationPolicies.PosOperate (RestoOrdersController class policy) — Owner/Admin/Manager/Cashier.
  'resto:operate': new Set<UserRole>(['Owner', 'Admin', 'Manager', 'Cashier']),
  // Mirrors AuthorizationPolicies.KdsOperate — the only policy that includes KitchenStaff (role-based, no grant).
  'resto:kds': new Set<UserRole>(['Owner', 'Admin', 'Manager', 'Cashier', 'KitchenStaff']),
  // Branch-owned setup (tables, stations, station assignment, service types). Manager is limited to their own
  // branch server-side (IBranchAccessResolver); this key only decides whether the screens are offered.
  'resto:setup': new Set<UserRole>(['Owner', 'Admin', 'Manager']),
  // Tenant-wide shared definitions (modifier groups/options, product↔modifier attachments): Owner/Admin only so a
  // Manager can never change another branch's menu.
  'resto:menu:write': new Set<UserRole>(['Owner', 'Admin']),
```
- [ ] **Step 4:** run → PASS; `npx tsc -b` clean.
- [ ] **Step 5: Commit (only if instructed):** `feat(web): Resto capability keys`.

---

### Task 5: Theme foundation (tokens, scope, Modal, Badge)

**Files:** Modify `src/index.css`, `src/components/ui/Modal.tsx`, `src/components/ui/Badge.tsx`; create `src/lib/contrast.ts` + `.test.ts`, `src/theme/ThemeScope.tsx`.

**Interfaces — Produces:** `RestoThemeScope({children,className})`, `useThemeClass(): string | null`, `contrastRatio(fg, bg): number`, Badge `tone="brand"`.

- [ ] **Step 1: Failing contrast/token guard test** (`src/lib/contrast.test.ts`):

```ts
import { describe, expect, it } from 'vitest'
import css from '../index.css?raw'
import { contrastRatio } from './contrast'

const block = (selector: string) => {
  const start = css.indexOf(selector)
  expect(start, `${selector} block exists`).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}
const token = (src: string, name: string) => {
  const m = src.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))
  expect(m, `${name} defined`).not.toBeNull()
  return m![1]
}

describe('contrastRatio', () => {
  it('matches known WCAG values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1)
    expect(contrastRatio('#0f766e', '#ffffff')).toBeCloseTo(5.47, 1)
  })
})

describe('Resto theme tokens (scoped under .theme-resto)', () => {
  const resto = block('.theme-resto')
  it('uses the approved palette', () => {
    expect(token(resto, '--color-primary-50').toLowerCase()).toBe('#e6f7f5')
    expect(token(resto, '--color-primary-400').toLowerCase()).toBe('#25b5ac')
    expect(token(resto, '--color-primary-600').toLowerCase()).toBe('#0f766e')
  })
  it('button fill, focus ring and hover meet WCAG AA with white', () => {
    expect(contrastRatio('#ffffff', token(resto, '--color-primary-600'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', token(resto, '--color-primary-500'))).toBeGreaterThanOrEqual(4.5) // focus ring uses 500
    expect(contrastRatio('#ffffff', token(resto, '--color-primary-700'))).toBeGreaterThanOrEqual(7)
  })
  it('keeps small text readable on mint selections', () => {
    expect(contrastRatio(token(resto, '--color-primary-700'), token(resto, '--color-primary-50'))).toBeGreaterThanOrEqual(4.5)
  })
  it('never relies on the turquoise accent for text or focus (fails 4.5:1 on white)', () => {
    expect(contrastRatio(token(resto, '--color-primary-400'), '#ffffff')).toBeLessThan(3)
  })
})

describe('Retail tokens are untouched', () => {
  const theme = block('@theme')
  it('keeps the blue brand scale', () => {
    expect(token(theme, '--color-primary-600').toLowerCase()).toBe('#2563eb')
    expect(token(theme, '--color-primary-50').toLowerCase()).toBe('#eff6ff')
  })
})
```
- [ ] **Step 2:** run → FAIL (`./contrast` missing).
- [ ] **Step 3: Implement** `src/lib/contrast.ts`:

```ts
const channel = (c: number) => {
  const v = c / 255
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

const luminance = (hex: string) => {
  const h = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** WCAG 2.x contrast ratio between two #rrggbb colours. */
export function contrastRatio(fg: string, bg: string): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
  return (hi + 0.05) / (lo + 0.05)
}
```
- [ ] **Step 4:** run the contrast tests: `contrastRatio` tests PASS, token tests still FAIL (CSS not added yet) — expected.
- [ ] **Step 5: Add the tokens** to `src/index.css`, directly after the `@layer base { … }` block and before `@layer utilities`:

```css
/* ------------------------------------------------------------------ *
 * Resto theme (scoped). Applied by <RestoThemeScope> and re-applied to
 * Modal portals. Overrides ONLY the brand scale, so every component that
 * reads primary-* re-skins; Retail screens never mount the scope.
 * Accent #25B5AC is decorative/fill only (2.54:1 on white): buttons,
 * links and the focus ring use #0F766E (5.47:1). Pale mint = selection.
 * ------------------------------------------------------------------ */
.theme-resto {
  --color-primary-50: #e6f7f5;
  --color-primary-100: #ccefeb;
  --color-primary-200: #99dfd8;
  --color-primary-300: #66cfc6;
  --color-primary-400: #25b5ac;
  --color-primary-500: #0f766e;
  --color-primary-600: #0f766e;
  --color-primary-700: #115e59;
}
```
- [ ] **Step 6:** run `npx vitest run src/lib/contrast.test.ts` → all PASS.
- [ ] **Step 7: Theme scope** (`src/theme/ThemeScope.tsx`):

```tsx
import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { cn } from '../lib/cn'

const ThemeClassContext = createContext<string | null>(null)

/** The theme class currently in effect, or null for the default (Retail, blue) theme. Portals read this to
 * re-apply the theme to markup that React renders outside the themed subtree. */
export const useThemeClass = () => useContext(ThemeClassContext)

const RESTO_THEME_CLASS = 'theme-resto'

export function RestoThemeScope({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <ThemeClassContext.Provider value={RESTO_THEME_CLASS}>
      <div className={cn(RESTO_THEME_CLASS, className)}>{children}</div>
    </ThemeClassContext.Provider>
  )
}
```
- [ ] **Step 8: Modal** — add `import { useThemeClass } from '../../theme/ThemeScope'`; call `const themeClass = useThemeClass()` as the first line in the component body (before the early `return null`, to keep hook order); replace the final `return createPortal(<div …>…</div>, document.body)` so the existing overlay JSX is held in a const and wrapped only when themed:

```tsx
  const overlay = (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onKeyDown={handleKeyDown}>
      {/* …existing backdrop button and dialog panel, unchanged… */}
    </div>
  )

  return createPortal(
    themeClass ? <div className={cn(themeClass, 'contents')}>{overlay}</div> : overlay,
    document.body,
  )
```
Focus trap, Escape, scroll lock and focus restore code is **not touched**. (`contents` = `display: contents`: the wrapper creates no box, so no stacking context or clipping is introduced; custom properties still inherit.)
- [ ] **Step 9: Badge** — add `'brand'` to `BadgeTone` and `brand: 'bg-primary-50 text-primary-700 border-primary-100',` to `TONES` (identical to `blue`; the alias exists so Resto code never calls a teal badge "blue").
- [ ] **Step 10:** `npx tsc -b`, `npx vitest run` → clean/pass.
- [ ] **Step 11: Commit (only if instructed):** `feat(web): scoped Resto theme tokens, themed Modal portal, brand badge`.

---

### Task 6: `/restaurant` placeholder route (+ DEV-only theme preview)

**Files:** Create `src/pages/resto/RestoHomePage.tsx`; modify `src/App.tsx`.

- [ ] **Step 1: Create the page.** Content sits inside `DashboardLayout` (shared Retail chrome keeps its blue sidebar this stage) with the body wrapped in `RestoThemeScope`; the preview block renders only when `import.meta.env.DEV`:

```tsx
import { useState } from 'react'
import { UtensilsCrossed } from 'lucide-react'
import { DashboardLayout } from '../../components/layout/DashboardLayout'
import { Badge, Button, EmptyState, Modal, TextField } from '../../components/ui'
import { RestoThemeScope } from '../../theme/ThemeScope'

/** Placeholder landing for the Resto UI. Real screens arrive in later M7 stages; there is intentionally no
 * navigation entry yet. The theme preview below exists only in development, to eyeball the scoped tokens. */
export default function RestoHomePage() {
  const [modalOpen, setModalOpen] = useState(false)

  return (
    <DashboardLayout title="Restaurant">
      <RestoThemeScope>
        <EmptyState
          icon={<UtensilsCrossed className="size-6" aria-hidden="true" />}
          title="Restaurant tools are being set up"
          description="Setup, ordering and the kitchen display arrive in the next stages."
        />
        {import.meta.env.DEV && (
          <section className="mt-6 space-y-3 rounded-xl border border-border bg-surface p-4" aria-label="Theme preview (development only)">
            <h2 className="text-sm font-bold">Theme preview (development only)</h2>
            <div className="flex flex-wrap items-center gap-2">
              <Button>Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="destructive">Destructive</Button>
              <Badge tone="brand">Brand</Badge>
              <Badge tone="success">Success</Badge>
              <Badge tone="warning">Warning</Badge>
            </div>
            <TextField label="Focus ring check" name="focus-check" />
            <Button variant="secondary" onClick={() => setModalOpen(true)}>Open modal preview</Button>
            <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Modal preview" footer={<Button onClick={() => setModalOpen(false)}>Done</Button>}>
              <p>This dialog is portaled to the body but must still be teal.</p>
              <TextField label="Field inside the modal" name="modal-field" />
            </Modal>
          </section>
        )}
      </RestoThemeScope>
    </DashboardLayout>
  )
}
```
(Before writing, open `components/ui/EmptyState.tsx` and `TextField.tsx` and match their actual prop names — adjust `icon`/`title`/`description`/`label`/`name` to the real ones; the step is not complete until `tsc` is clean.)
- [ ] **Step 2: Route** — in `App.tsx` import the page and add to `protectedRoutes`:

```tsx
  {
    path: '/restaurant',
    element: (
      <RequireCapability capability="resto:operate" title="Restaurant">
        <RestoHomePage />
      </RequireCapability>
    ),
  },
```
- [ ] **Step 3:** `npx tsc -b` → clean; `npx oxlint` → no new warnings (the pre-existing `PosTerminal.tsx` refs warning is not ours).
- [ ] **Step 4: Commit (only if instructed):** `feat(web): /restaurant placeholder inside the Resto theme scope`.

---

### Task 7: Static checks

- [ ] `npx tsc -b` → exit 0.
- [ ] `npx vitest run` → all tests pass (returns ×7, staffPermissions ×4, useCan ×4, contrast ×6).
- [ ] `npx oxlint` → only the pre-existing `PosTerminal.tsx:726` warning.
- [ ] `npm run build` → exit 0.

### Task 8: Visual + behaviour verification and the Retail no-regression proof

- [ ] **Step 1:** start the stub and Vite, then run (from `web/negosio-web`):

```bash
MSYS_NO_PATHCONV=1 node tools/visual/scenes.mjs "$SCRATCH/stage1-after"
```
Expected: every check prints `PASS` — Retail modal behaviour (focus in, Tab trapped, Escape, scroll lock/restore, no theme wrapper), Resto modal behaviour **identical** (focus in, Tab trapped, Escape closes, focus returns to the trigger, scroll restored, dialog inside `.theme-resto`), Return hidden + note on the Resto sale, "Start return" still present on the Retail sale, permissions PUT carries all nine flags and preserves the two seeded Resto grants, no unstubbed requests.
- [ ] **Step 2: Retail byte-identical proof.** Compare `stage1-before/retail-hashes.json` with `stage1-after/retail-hashes.json`: `retail-sale-detail`, `retail-void-modal`, `retail-staff-list` must have **identical hashes**. (`retail-permissions-modal-open` is expected to differ only by the added "Restaurant" group — open both images and confirm the Sales/Cash/Fulfillment groups are unchanged and the modal is still blue.) Any other difference ⇒ stop, inspect both images, fix; never relabel as expected.
- [ ] **Step 3: Look at the screenshots** (`resto-home-1280x800`, `resto-modal-preview`, `permissions-modal-with-restaurant-group`, `resto-sale-detail`): teal buttons/badges, teal focus ring, mint selection, teal modal; Retail sidebar and shared chrome still blue.
- [ ] **Step 4: Second viewport.** Re-run only the `/restaurant` scene at 1024×768 (`launch(outDir, {width:1024,height:768})`), confirm no horizontal scroll and a visible focus ring.
- [ ] **Step 5: Full-stack permissions round-trip** (real API; skip only if the API cannot start, and record that as a gap): with a Cashier that has `RestoItemVoid` granted (via the API), open the Permissions modal, toggle an unrelated flag, save, then `GET /api/staff` and confirm `restoItemVoid` is still true. Also confirm that, with the modal untouched, the Restaurant toggles show the server's values.
- [ ] **Step 6:** stop the stub, Vite and any API so ports 5170/5173 are free.

### Task 9: Documentation (completed vs proposed kept distinct)
- [ ] Update `handover.md` and `C:\Users\Ace\Desktop\negosio-status.md`: Stage 1 result (what shipped, verification numbers, the permissions hazard fixed), and that Stage 2+ remain proposed; refresh the M7 spec's Stage 1 row (deferrals above) and status banner. Do not commit unless instructed.

## Acceptance (Stage 1)
- Retail screenshots byte-identical (modulo the added Restaurant toggle group) and every Retail modal behaviour check passes.
- A Resto modal and page are teal; focus ring `#0F766E`; contrast guard test green.
- Saving permissions never changes Resto grants the user did not touch (stub body check + real-API round-trip).
- Return hidden for Resto in Sale detail and in the POS return lookup; shown for Retail; server untouched.
- `tsc`, `vitest`, `oxlint`, `vite build` clean; no backend change; no migration.

## Self-review
- **Spec coverage (Stage 1 row):** theme + Modal wrapper ✔ (Task 5, verified Task 8); Badge `brand` ✔; capability keys ✔ (Task 4); `BranchDto` flags + permissions types ✔ (Task 3); three toggles + all-nine request ✔; Return hidden in Sale detail and POS ✔; Vitest ✔; Retail before/after ✔. Deferred items listed with reasons.
- **Placeholders:** none; the only "adjust to real prop names" instruction (Task 6 step 1) is gated by `tsc`.
- **Type consistency:** `PermissionKey/PermissionValues`, `isReturnAllowedForOrigin`, `RESTO_RETURN_NOTE`, `useThemeClass`, `RestoThemeScope`, `contrastRatio`, `CAPABILITY_ROLES` are named identically wherever used.
- **Known risks:** Vitest/Vite 8 compatibility (Task 1 step 1 stops and reports if unsupported); the POS lookup path is covered by the unit-tested predicate plus code review, not a full POS screenshot (POS needs session/catalog fixtures — out of Stage 1 scope).
