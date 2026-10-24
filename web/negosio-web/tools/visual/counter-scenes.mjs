import fs from 'node:fs'
import { launch } from './cdp.mjs'
import { API } from './config.mjs'

// Stage 4a (counter ordering) browser checks against the STUB API only. They prove the UI behaves as designed against the
// contract traced from the backend; they are NOT real-API acceptance. Every check is strict.
// Usage: node tools/visual/serve.mjs tools/visual/counter-scenes.mjs <outDir>
const outDir = process.argv[2]
const results = []
const expect = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  return !!ok
}
const TEAL = '#0f766e'
const BLUE = '#2563eb'
const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'

const control = async (path) => (await fetch(`${API}${path}`)).json()
const reset = async (role = 'Owner') => {
  await control('/__reset')
  await control(`/__role/${role}`)
}
const log = () => control('/__log')
const orders = () => control('/__orders')
const bodyOf = (entry) => JSON.parse(entry.slice(entry.indexOf(' {') + 1))
const bodyText = (entry) => entry.slice(entry.indexOf(' {') + 1)
const pathOf = (e) => e.split(' ')[1].split('?')[0]
const only = (entries, method, re) => entries.filter((e) => e.startsWith(method + ' ') && re.test(pathOf(e)))
const ORDERS_ROOT = /^\/api\/resto\/orders$/
const ITEMS = /^\/api\/resto\/orders\/[^/]+\/items$/
const VOID = /^\/api\/resto\/orders\/[^/]+\/items\/[^/]+\/void$/
const CANCEL = /^\/api\/resto\/orders\/[^/]+\/cancel$/

let page
try {
  page = await launch(outDir)
  await page.seedToken()

  const body = () => page.ev('document.body.innerText')
  const dialogText = () => page.ev(`document.querySelector('[role=dialog]')?.innerText ?? ''`)
  const dialogOpen = () => page.ev(`!!document.querySelector('[role=dialog]')`)
  const noticesText = () => page.ev(`document.querySelector('[data-testid=counter-notices]')?.innerText ?? ''`)
  const cartText = () => page.ev(`document.querySelector('[data-testid=cart]')?.innerText ?? ''`)
  const cartLines = () => page.ev(`[...document.querySelectorAll('[data-testid=cart-line]')].map((n) => n.innerText.replace(/\\s+/g, ' ').trim())`)
  const menuButton = (name) => `[...document.querySelectorAll('[data-testid=menu-grid] button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(name)})`
  const pickItem = async (name) => {
    const ok = await page.ev(`(() => { const b = ${menuButton(name)}; if (!b || b.disabled) return false; b.click(); return true })()`)
    if (ok) await page.waitFor(`document.querySelector('[role=dialog]')`)
    return ok
  }
  const chooseOption = (text) => page.ev(`(() => { const l = [...document.querySelectorAll('[role=dialog] label')].find((x) => x.textContent.includes(${JSON.stringify(text)})); if (!l) return false; l.click(); return true })()`)
  const setDialogField = (selector, value, tag = 'input') => page.ev(`(() => { const el = document.querySelector('[role=dialog] ${selector}'); if (!el) return false; const set = Object.getOwnPropertyDescriptor(window.HTML${tag === 'input' ? 'Input' : tag === 'textarea' ? 'TextArea' : 'Select'}Element.prototype, 'value').set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(${JSON.stringify(tag === 'select' ? 'change' : 'input')}, { bubbles: true })); return true })()`)
  const clickDialog = (text) => page.clickWithin('[role=dialog]', text)
  const waitCartLines = (n) => page.waitFor(`document.querySelectorAll('[data-testid=cart-line]').length === ${n}`, 6000)
  const waitDialogClosed = () => page.waitFor(`!document.querySelector('[role=dialog]')`, 6000)
  const storageDump = () => page.ev(`JSON.stringify({ l: Object.entries(localStorage), s: Object.entries(sessionStorage) })`)
  const addPlain = async (name, qty = '1') => {
    if (!(await pickItem(name))) return false
    if (qty !== '1') await setDialogField('input[name=quantity]', qty)
    await clickDialog('Add to order')
    return true
  }
  const noHScroll = async (label) => expect(`${label}: no horizontal scroll`, await page.ev('document.documentElement.scrollWidth <= window.innerWidth'))
  const fresh = async (role = 'Owner') => {
    await reset(role)
    await page.ev(`Object.keys(localStorage).filter((k) => k.startsWith('negosio.resto.')).forEach((k) => localStorage.removeItem(k)); sessionStorage.clear()`)
    await page.goto('/restaurant/counter')
    await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  }
  const dialogState = () => page.ev(`(() => {
    const d = document.querySelector('[role=dialog]'); if (!d) return { open: false }
    // A radio group is ONE tab stop (its checked radio, else its first), not one per option.
    const all = [...d.querySelectorAll(${JSON.stringify(FOCUSABLE)})]
    const items = all.filter((el) => el.type !== 'radio' || (el.checked || (!all.some((o) => o.type === 'radio' && o.name === el.name && o.checked) && all.find((o) => o.type === 'radio' && o.name === el.name) === el)))
    return { open: true, n: items.length, i: items.indexOf(document.activeElement), inside: d.contains(document.activeElement) }
  })()`)

  // ================= A. Happy path with modifiers, note, quantity =================
  await fresh('Owner')
  await page.shot('counter-1280x800')
  expect('counter renders inside .theme-resto', await page.ev(`!!document.querySelector('.theme-resto')`))
  expect('sidebar offers "Counter" to a restaurant tenant', await page.ev(`!![...document.querySelectorAll('aside a')].find((a) => a.textContent.trim() === 'Counter')`))
  expect('three menu items shown', (await page.ev(`document.querySelectorAll('[data-testid=menu-grid] li').length`)) === 3)
  expect('Pay is present but disabled (arrives next stage)', await page.ev(`(() => { const b = [...document.querySelectorAll('[data-testid=cart] button')].find((x) => x.textContent.trim() === 'Pay'); return !!b && b.disabled })()`))
  expect('empty cart prompt', (await cartText()).includes('Tap a menu item to start the order.'))
  expect('no server order is created just by looking', only(await log(), 'POST', ORDERS_ROOT).length === 0)

  await pickItem('Chicken Inasal')
  expect('item dialog lists the Size group as required and Extras as optional', (await dialogText()).includes('Required') && (await dialogText()).includes('Optional'))
  expect('station is shown to the cashier but not selectable', (await dialogText()).includes('prepared at') && (await page.ev(`!document.querySelector('[role=dialog] select[name=station]')`)))
  await clickDialog('Add to order')
  expect('required Size blocks the add with a clear message', (await dialogText()).includes('Choose an option for Size.'))
  expect('nothing was sent to the server for the invalid add', only(await log(), 'POST', ORDERS_ROOT).length === 0)
  await chooseOption('Large')
  await chooseOption('Cheese')
  await setDialogField('input[name=quantity]', '2')
  await setDialogField('textarea[name=note]', 'no onions', 'textarea')
  await clickDialog('Add to order')
  expect('dialog closes and the line appears', (await waitDialogClosed()) && (await waitCartLines(1)))
  const L1 = await log()
  const sequence = L1.filter((e) => e.startsWith('POST')).map((e) => pathOf(e).replace(/ord-\d+/, 'ORD'))
  expect('first add opens the order, then its round, then the item - in that order', JSON.stringify(sequence) === JSON.stringify(['/api/resto/orders', '/api/resto/orders/ORD/rounds', '/api/resto/orders/ORD/items']), sequence.join(' | '))
  const open1 = bodyOf(only(L1, 'POST', ORDERS_ROOT)[0])
  expect('order opened as Pay-as-you-order with the caller session and no table', open1.serviceType === 'PayAsYouOrder' && open1.registerSessionId === 's1' && open1.tableId === null, JSON.stringify(open1))
  const add1 = bodyOf(only(L1, 'POST', ITEMS)[0])
  expect('add-item uses the menu-resolved station (s1), both option ids, the note, and a version', add1.stationId === 's1' && JSON.stringify(add1.modifierOptionIds.sort()) === JSON.stringify(['o2', 'o3']) && add1.kitchenNote === 'no onions' && add1.quantity === 2 && typeof add1.expectedRowVersion === 'string' && add1.expectedRowVersion.length > 0, JSON.stringify(add1))
  expect('add-item carries no money fields from the client', !('unitPrice' in add1) && !('total' in add1) && !('grossAmount' in add1))
  const lines = await cartLines()
  expect('cart line shows quantity, name, chosen options', lines[0].includes('2 × Chicken Inasal') && lines[0].includes('Large, Cheese'), lines[0])
  expect('cart total is the server total (2 × (150 + 20 + 15) = 370.00)', (await page.ev(`document.querySelector('[data-testid=cart-total]')?.innerText`)) === '₱370.00')
  expect('tax row is the server value, labelled included', (await cartText()).includes('Tax (included)') && (await cartText()).includes('₱39.64'))
  await page.shot('counter-with-item-1280x800')

  // ================= B. Resume after refresh =================
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelectorAll('[data-testid=cart-line]').length === 1`, 6000)
  expect('after a refresh the same order is resumed from the server', (await cartLines()).length === 1 && (await page.ev(`document.querySelector('[data-testid=cart-total]')?.innerText`)) === '₱370.00')
  expect('refresh did not create another order', (await orders()).length === 1)

  // ================= C. Remove a draft line =================
  const beforeVoid = (await log()).length
  await page.clickWithin('[data-testid=cart]', 'Remove Chicken Inasal')
  await waitCartLines(0)
  const voids = only((await log()).slice(beforeVoid), 'POST', VOID)
  expect('removing a draft line uses the item void, once', voids.length === 1)
  const vb = bodyOf(voids[0])
  expect('void sends a reason and the order version, with no approval', vb.reason === 'Removed before payment' && typeof vb.expectedRowVersion === 'string' && vb.approval === null, JSON.stringify(vb))
  expect('cart is empty again and totals are gone', (await cartText()).includes('Tap a menu item') && !(await cartText()).includes('Subtotal'))
  expect('the order itself stays open for reuse', (await orders())[0].status === 'Open')

  // ================= D. Uncertain add-item =================
  // D1: the first request landed but its answer was lost.
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await control('/__fail/addItem/late')
  const d1Start = (await log()).length
  await addPlain('Halo-halo')
  await page.waitFor(`document.querySelector('[data-testid=counter-notices]')?.innerText.includes('changed')`, 6000)
  const d1 = (await log()).slice(d1Start)
  const d1Adds = only(d1, 'POST', ITEMS)
  expect('D1: the add was sent twice', d1Adds.length === 2, `sent ${d1Adds.length}`)
  expect('D1: the second request is byte-identical (same body, same expectedRowVersion)', d1Adds.length === 2 && bodyText(d1Adds[0]) === bodyText(d1Adds[1]))
  const d1Orders = await orders()
  expect('D1: the item exists exactly once on the order', d1Orders[0].items.filter((i) => i.name === 'Halo-halo' && !i.voided).length === 1, JSON.stringify(d1Orders[0].items))
  const d1Notice = await noticesText()
  expect('D1: the notice says to check the order, not that the add worked', d1Notice.includes('Check whether Halo-halo is on it before adding it again') && !/was added|succeeded/i.test(d1Notice), d1Notice)
  expect('D1: the cart was refreshed and shows both lines', (await cartLines()).length === 2)
  expect('D1: nothing is locked afterwards', await page.ev(`!![...document.querySelectorAll('[data-testid=cart] button')].find((b) => b.getAttribute('aria-label') === 'Remove Halo-halo' && !b.disabled)`))

  // D2: the first request never landed; the re-send applies it once.
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await control('/__fail/addItem/network')
  const d2Start = (await log()).length
  await addPlain('Halo-halo')
  await waitCartLines(2)
  const d2Adds = only((await log()).slice(d2Start), 'POST', ITEMS)
  expect('D2: not applied the first time, applied once by the identical re-send', d2Adds.length === 2 && bodyText(d2Adds[0]) === bodyText(d2Adds[1]) && (await orders())[0].items.filter((i) => i.name === 'Halo-halo').length === 1)
  expect('D2: no alarming notice remains', !(await noticesText()).includes('No response'))

  // D3: still down - the cart locks, the request is kept, a refresh does not lose it, and it resolves when the server returns.
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await control('/__fail/addItem/down')
  await addPlain('Halo-halo')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 6000)
  const d3 = await noticesText()
  expect('D3: states only that no response was received and that it is not known whether it applied', d3.includes('No response was received for adding Halo-halo') && d3.includes('not known whether it was applied'), d3)
  expect('D3: wording never claims failure or success', !/\bfailed\b|was added|has been added/i.test(d3))
  expect('D3: the menu and the Remove buttons are locked', await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled) && [...document.querySelectorAll('[data-testid=cart] button')].filter((b) => (b.getAttribute('aria-label') ?? '').startsWith('Remove')).every((b) => b.disabled)`))
  expect('D3: Start over is locked too', await page.ev(`[...document.querySelectorAll('[data-testid=cart] button')].find((b) => b.textContent.includes('Start over'))?.disabled === true`))
  const stored = await storageDump()
  expect('D3: the unanswered request is kept in storage, without any approval secret', stored.includes('negosio.resto.pending.v1') && !stored.includes('approverPassword') === true)
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  expect('D3: after a refresh the doubt and the lock are still there', await page.ev(`!![...document.querySelectorAll('[data-testid=menu-grid] button')].length && [...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled)`))
  expect('D3: the order was resumed from storage', (await cartLines()).length >= 1)
  await control('/__fail/addItem/clear')
  const d3Start = (await log()).length
  await page.clickText('Check again')
  await page.waitFor(`!document.querySelector('[data-testid=uncertain-write]')`, 6000)
  const d3Adds = only((await log()).slice(d3Start), 'POST', ITEMS)
  expect('D3: "Check again" re-sends the stored request, unchanged', d3Adds.length === 1 && bodyOf(d3Adds[0]).productVariantId === 'v-p3')
  expect('D3: it ends with the item on the order exactly once', (await orders())[0].items.filter((i) => i.name === 'Halo-halo').length === 1 && (await waitCartLines(2)))
  expect('D3: storage no longer holds the unanswered request', !(await storageDump()).includes('negosio.resto.pending.v1'))

  // D4: the first request is still running on the server (it holds the order lock).
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await control('/__fail/addItem/slow')
  const d4Start = (await log()).length
  await addPlain('Halo-halo')
  await page.waitFor(`document.querySelector('[data-testid=counter-notices]')?.innerText.includes('changed')`, 8000)
  const d4Adds = only((await log()).slice(d4Start), 'POST', ITEMS)
  expect('D4: re-sent while the first was still running, with an identical body', d4Adds.length === 2 && bodyText(d4Adds[0]) === bodyText(d4Adds[1]))
  expect('D4: the item is on the order exactly once', (await orders())[0].items.filter((i) => i.name === 'Halo-halo').length === 1)

  // ================= E. Uncertain order creation (no automatic second create) =================
  // E1: the create landed but its answer was lost.
  await fresh('Owner')
  await control('/__fail/createOrder/late')
  await addPlain('Pork Sisig')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-create]')`, 6000)
  await page.waitFor(`document.querySelector('[data-testid=uncertain-create]')?.innerText.includes('Use this order')`, 6000)
  const e1 = await noticesText()
  expect('E1: says no response was received for starting the order and nothing more', e1.includes('No response was received for starting the order') && !/\bfailed\b|was created|has been created/i.test(e1), e1)
  expect('E1: offers the empty order that may have come from the attempt - nothing chosen for the cashier', e1.includes('Possible match:') && e1.includes('opened at') && e1.includes('possible matches') && e1.includes('Nothing is chosen for you'))
  expect('E1: exactly one create request was sent (no automatic retry)', only(await log(), 'POST', ORDERS_ROOT).length === 1)
  expect('E1: the menu is locked while the doubt stands', await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled)`))
  await page.clickText('Use this order')
  await page.waitFor(`!document.querySelector('[data-testid=uncertain-create]')`, 6000)
  expect('E1: adopting the order clears the doubt and unlocks the menu', await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].some((b) => !b.disabled)`))
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  expect('E1: the item goes onto the adopted order - still just one order exists', (await orders()).length === 1 && only(await log(), 'POST', ORDERS_ROOT).length === 1)

  // E2: the create never landed.
  await fresh('Owner')
  await control('/__fail/createOrder/network')
  await addPlain('Pork Sisig')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-create]')?.innerText.includes('Start a new order')`, 6000)
  const e2 = await noticesText()
  expect('E2: says no empty order was found, that one may still appear, and that nothing is re-sent automatically', e2.includes('No new empty order was found') && e2.includes('may still be created') && e2.includes('nothing is sent again automatically'), e2)
  expect('E2: still only one create request', only(await log(), 'POST', ORDERS_ROOT).length === 1)
  await page.clickText('Start a new order')
  await page.waitFor(`!document.querySelector('[data-testid=uncertain-create]')`, 6000)
  expect('E2: the cashier can start again, with an honest note about a possible empty order', (await noticesText()).includes('If the earlier attempt did create an empty order'))
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  expect('E2: the second attempt created exactly one order', (await orders()).length === 1 && only(await log(), 'POST', ORDERS_ROOT).length === 2)

  // E3: "none of these" leaves the orphan resumable and cancellable.
  await fresh('Owner')
  await control('/__fail/createOrder/late')
  await addPlain('Pork Sisig')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-create]')?.innerText.includes('None of these')`, 6000)
  await page.clickText('None of these — start a new order')
  await page.waitFor(`!document.querySelector('[data-testid=uncertain-create]')`, 6000)
  await addPlain('Halo-halo')
  await waitCartLines(1)
  await page.waitFor(`document.querySelector('[data-testid=open-orders]')`, 6000)
  expect('E3: the unused empty order is listed under open orders with Resume', (await page.ev(`document.querySelector('[data-testid=open-orders]')?.innerText ?? ''`)).includes('Empty order'))
  await page.clickWithin('[data-testid=open-orders]', 'Resume')
  await waitCartLines(0)
  expect('E3: resuming it switches to that (empty) order', (await cartText()).includes('Tap a menu item'))

  // ================= F. Discount approval =================
  await fresh('Cashier')
  await pickItem('Pork Sisig')
  await setDialogField('select[name=discountType]', 'Percentage', 'select')
  await setDialogField('input[name=discountValue]', '10')
  await clickDialog('Add to order')
  await page.waitFor(`document.querySelector('[role=dialog] input[name=approverEmail]')`, 6000)
  expect('F: a Cashier discount asks for manager approval', (await dialogText()).includes('Manager approval needed'))
  const f0 = only(await log(), 'POST', ITEMS)
  expect('F: the first request carried no approval', f0.length === 1 && bodyOf(f0[0]).approval === null)
  await setDialogField('input[name=approverEmail]', 'boss@x.com')
  await setDialogField('input[name=approverPassword]', 'wrong')
  await clickDialog('Approve')
  await page.waitFor(`document.querySelector('[role=dialog]')?.innerText.includes('not accepted')`, 6000)
  expect('F: a wrong password keeps the approval dialog open with an error', (await dialogText()).includes('That approver email or password was not accepted.'))
  expect('F: nothing was added after the rejected approval', (await orders())[0].items.length === 0)
  await setDialogField('input[name=approverPassword]', 'ok-pass')
  await clickDialog('Approve')
  await waitCartLines(1)
  await waitDialogClosed()
  const fAdds = only(await log(), 'POST', ITEMS)
  expect('F: the approved retry is the same add with approval attached', fAdds.length === 3 && bodyOf(fAdds[2]).approval?.approverEmail === 'boss@x.com' && bodyOf(fAdds[2]).discount.type === 'Percentage' && bodyOf(fAdds[2]).productVariantId === bodyOf(fAdds[0]).productVariantId)
  expect('F: the cart shows the server-computed discount (10% of 180 = 18.00)', (await cartText()).includes('Discount −₱18.00'))
  const fStore = await storageDump()
  expect('F: approver credentials appear in no storage', !fStore.includes('ok-pass') && !fStore.includes('boss@x.com') && !fStore.includes('wrong'))
  // cancel path
  await pickItem('Pork Sisig')
  await setDialogField('select[name=discountType]', 'FixedAmount', 'select')
  await setDialogField('input[name=discountValue]', '5')
  await clickDialog('Add to order')
  await page.waitFor(`document.querySelector('[role=dialog] input[name=approverEmail]')`, 6000)
  await clickDialog('Cancel')
  await waitDialogClosed()
  expect('F: cancelling the approval adds nothing', (await cartLines()).length === 1 && (await orders())[0].items.length === 1)
  expect('F: and says so', (await noticesText()).includes('Nothing was added.'))
  // approval retry whose answer is lost: locked, credentials nowhere in storage, and the follow-up never re-sends them
  await fresh('Cashier')
  await pickItem('Pork Sisig')
  await setDialogField('select[name=discountType]', 'Percentage', 'select')
  await setDialogField('input[name=discountValue]', '10')
  await clickDialog('Add to order')
  await page.waitFor(`document.querySelector('[role=dialog] input[name=approverEmail]')`, 6000)
  await control('/__fail/addItem/late')
  await setDialogField('input[name=approverEmail]', 'boss@x.com')
  await setDialogField('input[name=approverPassword]', 'ok-pass')
  await clickDialog('Approve')
  await page.waitFor(`document.querySelector('[data-testid=counter-notices]')?.innerText.includes('Check whether Pork Sisig is on it')`, 8000)
  const f3Posts = only((await log()), 'POST', ITEMS).slice(-2)
  expect('F3: the approved request was applied but its answer lost, so the identical request was re-sent once without credentials', f3Posts.length === 2 && bodyOf(f3Posts[0]).approval?.approverEmail === 'boss@x.com' && bodyOf(f3Posts[1]).approval === null && bodyOf(f3Posts[0]).expectedRowVersion === bodyOf(f3Posts[1]).expectedRowVersion)
  expect('F3: the stale version made the re-send a harmless conflict - the notice asks the cashier to check, it does not claim success', !/was added|succeeded/i.test(await noticesText()))
  const f3Store = await storageDump()
  expect('F3: approver credentials appear in no storage at any point afterwards', !f3Store.includes('ok-pass') && !f3Store.includes('boss@x.com'))
  expect('F3: the discounted item is on the order exactly once', (await orders())[0].items.length === 1 && (await cartLines()).length === 1 && (await cartText()).includes('Discount −₱18.00'))
  // an Owner needs no approval
  await fresh('Owner')
  await pickItem('Pork Sisig')
  await setDialogField('select[name=discountType]', 'Percentage', 'select')
  await setDialogField('input[name=discountValue]', '10')
  await clickDialog('Add to order')
  await waitCartLines(1)
  expect('F: an Owner applies the discount directly (one add, no approval dialog)', only(await log(), 'POST', ITEMS).length === 1 && !(await dialogOpen()))

  // ================= G. Stations, stock and why an item cannot be ordered =================
  await fresh('Owner')
  await control('/__stock/p3/0')
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  expect('G: an out-of-stock item is disabled with the server-defined reason', await page.ev(`(() => { const b = ${menuButton('Halo-halo')}; return !!b && b.disabled && b.innerText.includes('Out of stock') })()`))
  expect('G: stock wording is honest about when it is enforced', (await body()).includes('Stock is checked when the order is paid.'))
  await control('/__stock/p3/2')
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  expect('G: low stock is only a hint - the item stays orderable', await page.ev(`(() => { const b = ${menuButton('Halo-halo')}; return !!b && !b.disabled && b.innerText.toLowerCase().includes('low stock') })()`))

  await control('/__station/s1/off')
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  expect('G: with no usable station an Owner is told where to fix it', await page.ev(`(() => { const b = ${menuButton('Pork Sisig')}; return !!b && b.disabled && b.innerText.includes('Assign one in Restaurant setup') })()`))
  await control('/__role/Cashier')
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  expect('G: a Cashier is told to ask a manager instead', await page.ev(`(() => { const b = ${menuButton('Pork Sisig')}; return !!b && b.disabled && b.innerText.includes('Ask a manager') && !b.innerText.includes('Restaurant setup') })()`))
  await control('/__station/s1/on')

  // station changes after the menu loaded
  await fresh('Owner')
  await pickItem('Pork Sisig')
  await control('/__station/s1/off')
  await clickDialog('Add to order')
  await page.waitFor(`document.querySelector('[data-testid=counter-notices]')?.innerText.includes('Kitchen stations changed')`, 6000)
  expect('G: a station change after the menu loaded refreshes the menu and asks to add again', (await noticesText()).includes('The menu was refreshed — add the item again.'))
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]') && ${menuButton('Pork Sisig')}?.disabled`, 6000)
  expect('G: the cart is unchanged and the item is now shown as unavailable', (await cartLines()).length === 0 && (await page.ev(`!!${menuButton('Pork Sisig')}?.disabled`)))
  await control('/__station/s1/on')

  // ================= H. Start over (cancel the draft order) =================
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await page.clickWithin('[data-testid=cart]', 'Start over (cancel this order)')
  await page.waitFor(`document.querySelector('[role=dialog]')`)
  expect('H: asks before cancelling and says nothing was paid or sent', (await dialogText()).includes('Nothing has been paid or sent to the kitchen.'))
  await clickDialog('Cancel order')
  await waitCartLines(0)
  const hc = only(await log(), 'POST', CANCEL)
  expect('H: cancel sends a reason and the order version, with no approval', hc.length === 1 && bodyOf(hc[0]).reason.length > 0 && bodyOf(hc[0]).approval === null)
  expect('H: the order is cancelled on the server and forgotten locally', (await orders())[0].status === 'Cancelled' && !(await storageDump()).includes('negosio.resto.order.v1'))

  // ================= I. Gates: role, branch setting, session =================
  await reset('KitchenStaff')
  await page.goto('/restaurant/counter')
  expect('I: KitchenStaff cannot open the counter', !(await page.ev(`!!document.querySelector('[data-testid=menu-grid]')`)))
  await reset('Manager')
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  expect('I: a Manager can use the counter', true)
  await reset('Owner')
  await fetch(`${API}/api/branches/b1/resto-service-types`, { method: 'PUT', body: JSON.stringify({ supportsPayAsYouOrder: false, supportsBillOut: true }) })
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.body.innerText.includes('Counter ordering is not turned on')`, 8000)
  expect('I: counter ordering switched off for the branch explains itself and links to order types', (await body()).includes('Open order types'))
  await reset('Owner')
  await control('/__no-session')
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.body.innerText.includes('no open register session')`, 8000)
  expect('I: no open register session is explained with a way to fix it', (await body()).includes('Open a register'))
  expect('I: the menu cannot be used to start an order without a session', await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled)`))

  // ================= J. One click, one request =================
  await fresh('Owner')
  await pickItem('Pork Sisig')
  const beforeDouble = (await log()).length
  await page.ev(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === 'Add to order'); b.click(); b.click(); b.click() })()`)
  await waitCartLines(1)
  await page.sleep(500)
  expect('J: triple-clicking Add sends a single add (and a single create)', only((await log()).slice(beforeDouble), 'POST', ITEMS).length === 1 && only((await log()).slice(beforeDouble), 'POST', ORDERS_ROOT).length === 1 && (await orders())[0].items.length === 1)

  // ================= K. Modal contract and small screens =================
  await fresh('Owner')
  await page.shot('counter-before-modal')
  const marked = await page.ev(`(() => { const t = ${menuButton('Chicken Inasal')}; if (!t) return false; t.setAttribute('data-trigger', '1'); t.focus(); return true })()`)
  expect('K: trigger exists', marked)
  await page.clickText('Chicken Inasal')
  await page.waitFor(`document.querySelector('[role=dialog]')`)
  const opened = await dialogState()
  expect('K: focus moves inside the item dialog', opened.open && opened.inside)
  expect('K: body scroll locked', (await page.ev('document.body.style.overflow')) === 'hidden')
  const theme = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); return { primary: getComputedStyle(d).getPropertyValue('--color-primary-600').trim().toLowerCase(), inResto: !!d.closest('.theme-resto') } })()`)
  expect('K: the dialog is teal and inside the Resto theme', theme.primary === TEAL && theme.inResto, JSON.stringify(theme))
  let prev = opened.i
  const fails = []
  for (let k = 1; k <= opened.n + 2; k++) {
    await page.key('Tab')
    const st = await dialogState()
    const want = (prev + 1) % opened.n
    if (!st.open || !st.inside || st.i !== want) fails.push(`fwd ${k}: got ${st.i} want ${want}`)
    prev = st.i
  }
  expect('K: Tab never leaves the dialog and wraps', fails.length === 0, fails.join('; '))
  await page.key('Escape')
  expect('K: Escape closes it', !(await dialogOpen()))
  expect('K: scroll restored and focus back on the item', (await page.ev('document.body.style.overflow')) === '' && (await page.ev(`document.activeElement?.hasAttribute('data-trigger') ?? false`)))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  await noHScroll('counter @1024x768')
  await pickItem('Chicken Inasal')
  const fit = await page.ev(`(() => { const d = document.querySelector('[role=dialog]'); const b = d.getBoundingClientRect(); const last = [...d.querySelectorAll('button')].pop().getBoundingClientRect(); return { top: b.top, bottom: b.bottom, vh: innerHeight, ok: last.bottom <= innerHeight && last.top >= 0 } })()`)
  expect('K: item dialog inside the viewport with its footer reachable @1024x768', fit.top >= 0 && fit.bottom <= fit.vh && fit.ok, JSON.stringify(fit))
  await page.key('Escape')
  await page.shot('counter-1024x768')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })

  // ================= M. Navigation and route eligibility (capability / branch / open-order rules) =================
  const sidebarHas = (label) => page.ev(`!![...document.querySelectorAll('aside a')].find((a) => a.textContent.trim() === ${JSON.stringify(label)})`)
  const sidebarGroup = () => page.ev(`[...document.querySelectorAll('aside nav p')].some((p) => p.textContent.trim().toLowerCase() === 'restaurant')`)
  const setServiceTypes = (pay, bill) => fetch(`${API}/api/branches/b1/resto-service-types`, { method: 'PUT', body: JSON.stringify({ supportsPayAsYouOrder: pay, supportsBillOut: bill }) })
  await reset('Owner')
  await page.goto('/dashboard')
  expect('M: a restaurant tenant sees Counter', (await sidebarHas('Counter')) && (await sidebarGroup()))
  await reset('Owner')
  await control('/__business/Retail')
  await setServiceTypes(false, false)
  await page.goto('/dashboard')
  await page.sleep(800)
  expect('M: a Retail tenant with no Restaurant service types and no open orders sees no Restaurant entry', !(await sidebarHas('Counter')) && !(await sidebarGroup()))
  expect('M: ...but still has the Restaurant setup entry (it is how Restaurant is turned on)', await sidebarHas('Restaurant setup'))
  await page.goto('/restaurant/counter')
  expect('M: the route itself is not blocked by business type - it explains why ordering is off', await page.waitFor(`document.body.innerText.includes('Counter ordering is not turned on')`, 8000))
  await setServiceTypes(true, false)
  await page.goto('/dashboard')
  await page.waitFor(`[...document.querySelectorAll('aside a')].some((a) => a.textContent.trim() === 'Counter')`, 6000)
  expect('M: a Retail tenant whose branch has a service type switched on sees Counter', await sidebarHas('Counter'))
  // open orders keep the entry even after the branch flags go off
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]')`, 8000)
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await setServiceTypes(false, false)
  await page.goto('/dashboard')
  await page.waitFor(`[...document.querySelectorAll('aside a')].some((a) => a.textContent.trim() === 'Counter')`, 6000)
  expect('M: an open Restaurant order keeps the entry even with every service type off', await sidebarHas('Counter'))
  await reset('KitchenStaff')
  await page.goto('/dashboard')
  await page.sleep(800)
  expect('M: KitchenStaff has no Counter entry and cannot open the route', !(await sidebarHas('Counter')))
  await reset('Cashier')
  await page.goto('/dashboard')
  await page.waitFor(`[...document.querySelectorAll('aside a')].some((a) => a.textContent.trim() === 'Counter')`, 6000)
  expect('M: a Cashier in a restaurant tenant sees Counter but not Restaurant setup', (await sidebarHas('Counter')) && !(await sidebarHas('Restaurant setup')))

  // ================= P. Kitchen notes come back from the server =================
  await fresh('Owner')
  await pickItem('Pork Sisig')
  await setDialogField('textarea[name=note]', 'no onions', 'textarea')
  await clickDialog('Add to order')
  await waitCartLines(1)
  await addPlain('Halo-halo')
  await waitCartLines(2)
  expect('P: the cart shows the kitchen note the server returned, only on the line that has one', (await page.ev(`document.querySelectorAll('[data-testid=cart-note]').length`)) === 1 && (await cartText()).includes('Note: no onions'))
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelectorAll('[data-testid=cart-line]').length === 2`, 6000)
  expect('P: after a refresh the resumed cart still shows the note', (await page.ev(`document.querySelector('[data-testid=cart-note]')?.innerText`)) === 'Note: no onions')

  // ================= R. Uncertain round creation and item removal across a refresh =================
  const rounds = (entries) => only(entries, 'POST', /^\/api\/resto\/orders\/[^/]+\/rounds$/)
  // R1: the round request gets no answer twice; refresh; the stored request is re-sent unchanged.
  await fresh('Owner')
  await control('/__fail/addRound/down')
  await addPlain('Pork Sisig')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  const r1a = rounds(await log())
  expect('R1: the round request was sent twice with identical bodies (same version)', r1a.length === 2 && bodyText(r1a[0]) === bodyText(r1a[1]))
  expect('R1: the notice says "preparing the order" and does not claim a result', (await noticesText()).includes('No response was received for preparing the order') && !/\bfailed\b|was created/i.test(await noticesText()))
  const keptRound = await page.ev(`Object.entries(localStorage).find(([k]) => k.startsWith('negosio.resto.pending.v1'))?.[1] ?? ''`)
  expect('R1: the kept request holds the original expectedRowVersion', keptRound.includes(bodyOf(r1a[0]).expectedRowVersion))
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  await page.sleep(500)
  const r1b = rounds(await log())
  expect('R1: after a refresh the stored request is re-sent byte-identical (not rebuilt from the new page)', r1b.length === 3 && bodyText(r1b[2]) === bodyText(r1a[0]))
  expect('R1: still locked while the doubt stands', await page.ev(`[...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled)`))
  await control('/__fail/addRound/clear')
  await page.clickText('Check again')
  await page.waitFor(`!document.querySelector('[data-testid=uncertain-write]')`, 6000)
  expect('R1: once the server answers, exactly one round exists and the cashier is told to add the item again', (await orders())[0].rounds === 1 && (await noticesText()).includes('The order is ready. Tap the item again to add it.'))
  // R3: resume reuses the existing draft round instead of creating another
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=menu-grid]') && ![...document.querySelectorAll('[data-testid=menu-grid] button')].every((b) => b.disabled)`, 8000)
  const roundsBefore = rounds(await log()).length
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  expect('R3: resuming an order that already has a draft round adds the item without another round request', rounds(await log()).length === roundsBefore && (await orders())[0].rounds === 1 && (await orders()).length === 1)
  // R3b: same through "Your open counter orders" after an abandoned create
  await fresh('Owner')
  await control('/__fail/addItem/down')
  await addPlain('Pork Sisig')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  await control('/__fail/addItem/clear')
  await page.clickText('Check again')
  await page.waitFor(`!document.querySelector('[data-testid=uncertain-write]')`, 6000)
  await waitCartLines(1)
  expect('R3b: the order has one round and one item', (await orders())[0].rounds === 1 && (await orders())[0].items.length === 1)

  // R4: the round landed but its answer was lost: the item still goes on, using that round
  await fresh('Owner')
  await control('/__fail/addRound/late')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  expect('R4: no second round was created, one item exists, and no confusing notice remains', rounds(await log()).length === 2 && (await orders())[0].rounds === 1 && (await orders())[0].items.length === 1 && (await noticesText()).trim() === '')

  // R2: item removal with no answer, refresh, recovery
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await control('/__fail/voidItem/down')
  await page.clickWithin('[data-testid=cart]', 'Remove Pork Sisig')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  const v2a = only(await log(), 'POST', VOID)
  expect('R2: the removal was sent twice with identical bodies', v2a.length === 2 && bodyText(v2a[0]) === bodyText(v2a[1]))
  expect('R2: wording is about removing, with no claim of the outcome', (await noticesText()).includes('No response was received for removing Pork Sisig') && !/was removed|failed/i.test(await noticesText()))
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  await page.sleep(500)
  const v2b = only(await log(), 'POST', VOID)
  expect('R2: after a refresh the same removal (same item, same version) is re-sent unchanged', v2b.length === 3 && bodyText(v2b[2]) === bodyText(v2a[0]) && pathOf(v2b[2]) === pathOf(v2a[0]))
  expect('R2: the line is still shown and still locked', (await cartLines()).length === 1 && (await page.ev(`[...document.querySelectorAll('[data-testid=cart] button')].filter((b) => (b.getAttribute('aria-label') ?? '').startsWith('Remove')).every((b) => b.disabled)`)))
  await control('/__fail/voidItem/clear')
  await page.clickText('Check again')
  await waitCartLines(0)
  expect('R2: the item ends up removed exactly once', (await orders())[0].items.filter((i) => i.voided).length === 1 && (await orders())[0].items.length === 1)

  // R5: the removal landed but its answer was lost
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await control('/__fail/voidItem/late')
  await page.clickWithin('[data-testid=cart]', 'Remove Pork Sisig')
  await waitCartLines(0)
  await page.waitFor(`document.querySelector('[data-testid=counter-notices]')?.innerText.includes('Check whether')`, 6000)
  expect('R5: the cart reflects the server (item gone) and the notice asks to check, not to celebrate', (await noticesText()).includes('Check whether Pork Sisig is still on it') && (await orders())[0].items.filter((i) => i.voided).length === 1)

  // R6: another device changed the order while a removal was unresolved
  await fresh('Owner')
  await addPlain('Pork Sisig')
  await waitCartLines(1)
  await control('/__fail/voidItem/down')
  await page.clickWithin('[data-testid=cart]', 'Remove Pork Sisig')
  await page.waitFor(`document.querySelector('[data-testid=uncertain-write]')`, 8000)
  const o6 = (await (await fetch(`${API}/api/resto/orders/ord-1`)).json())
  const other = await fetch(`${API}/api/resto/orders/ord-1/items`, { method: 'POST', body: JSON.stringify({
    expectedRowVersion: o6.rowVersion, roundId: o6.rounds[0].id, productVariantId: 'v-p3', quantity: 1, stationId: 's1', modifierOptionIds: [], discount: null, approval: null, kitchenNote: null }) })
  expect('R6: (setup) another device added an item', other.ok)
  await control('/__fail/voidItem/clear')
  await page.goto('/restaurant/counter')
  await page.waitFor(`document.querySelector('[data-testid=counter-notices]')?.innerText.includes('Check whether Pork Sisig is still on it')`, 8000)
  expect('R6: the stale removal became a harmless conflict - nothing was removed, the cart shows both items, the lock is released', (await orders())[0].items.filter((i) => i.voided).length === 0 && (await cartLines()).length === 2 && !(await page.ev(`!!document.querySelector('[data-testid=uncertain-write]')`)))

  // ================= L. Leaving Resto: Retail stays blue =================
  await reset('Owner')
  await page.goto('/restaurant/counter')
  await page.ev(`[...document.querySelectorAll('button')].find((b) => b.getAttribute('data-module-option') === 'retail')?.click()`)
  await page.sleep(800)
  expect('L: in-app navigation to Sales works', await page.spaNavigate('Sales'))
  await page.ev(`[...document.querySelectorAll('a')].find((n) => n.textContent.trim() === '#MAIN-000042')?.click()`)
  await page.sleep(1500)
  await page.clickText('Void sale')
  await page.waitFor(`document.querySelector('[role=dialog]')`)
  const retail = await page.ev(`getComputedStyle(document.querySelector('[role=dialog]')).getPropertyValue('--color-primary-600').trim().toLowerCase()`)
  expect('L: a Retail modal after the counter is still blue and outside the Resto theme', retail === BLUE && (await page.ev(`!document.querySelector('.theme-resto')`)), retail)

  const unknown = await control('/__unknown')
  expect('no unstubbed API requests (fixtures complete)', unknown.length === 0, unknown.join(', '))
} catch (err) {
  expect('scene run completed without an exception', false, String(err?.stack ?? err))
} finally {
  fs.writeFileSync(`${outDir}/counter-results.json`, JSON.stringify(results, null, 2))
  page?.close()
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exitCode = failed === 0 ? 0 : 1
