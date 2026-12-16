// The confirmations and gestures of DESIGN.md section 2a, in the real built app: what plays, what
// stays still, and what stays where it is.

import assert from 'node:assert/strict'
import { addItem, assertNoProblems, newUser, skipSetup } from './flows.test.mjs'
import { need, test } from './harness.mjs'

/** The names of the CSS animations running or waiting on the elements `selector` matches. */
const animationsOn = (page, selector) =>
  page.evaluate((sel) => [...document.querySelectorAll(sel)].flatMap((el) => el.getAnimations().map((a) => a.animationName ?? '')).filter(Boolean), selector)

test('feel: sharing and copying are each confirmed once, on the screen itself, and the copy button does not move', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-owner', state)
  const { page } = u
  await u.context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(baseUrl)
  await skipSetup(page)
  await addItem(page, baseUrl, { title: 'Reading lamp', price: '25' })
  await addItem(page, baseUrl, { title: 'Wool socks', price: '18' })
  state.mo = { owner: u }

  await page.goto(baseUrl + '#/list/main')
  await page.getByRole('button', { name: 'Share your wishlist' }).click()
  // The banner under the button says it was sent. No toast says it again; screen readers hear it.
  await page.getByText('Sent. Friends with the link can see it.').waitFor()
  const said = page.locator('[data-notify-quiet]')
  assert.match((await said.textContent()) ?? '', /^Shared\. Copy the link and send it\./)
  assert.equal(await page.locator('.toast-region:not(.toast-region--inline) .toast').filter({ hasText: 'Shared' }).count(), 0)

  const copy = page.getByRole('button', { name: 'Copy link' }).first()
  await copy.scrollIntoViewIfNeeded()
  const place = () =>
    copy.evaluate((b) => {
      const r = b.getBoundingClientRect()
      const icon = b.querySelector('.icon-swap').getBoundingClientRect()
      return { width: Math.round(r.width), iconX: Math.round(icon.x) }
    })
  const before = await place()
  // At rest the check inside the button does not play.
  assert.deepEqual(await animationsOn(page, '[data-share-copy] .success-check *'), [])
  await copy.click()
  const copied = page.locator('[data-share-copy]').first()
  await copied.locator('.icon-swap[data-swapped]').waitFor()
  assert.equal(await copied.evaluate((b) => b.getAttribute('aria-label') ?? b.querySelector('.label-swap__label:not([aria-hidden])')?.textContent), 'Copied')
  // The check is drawn (it does not just appear), and neither the button nor its icon has moved.
  assert.ok((await animationsOn(page, '[data-share-copy] .success-check *')).includes('success-draw'))
  assert.deepEqual(await place(), before)
  assert.match((await said.textContent()) ?? '', /^Link copied\./)
  assert.equal(await page.locator('.toast-region:not(.toast-region--inline) .toast').filter({ hasText: 'copied' }).count(), 0)
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).includes('#/l/'), true)
  // Two seconds later it is a copy button again.
  await page.getByRole('button', { name: 'Copy link' }).first().waitFor()
  assertNoProblems(u.problems)
})

test('feel: a setup step finished on another screen is ticked once Home has arrived, and is old news after that', async ({ baseUrl, state }) => {
  const { page, problems } = need(state, 'mo.owner', 'feel: sharing and copying are each confirmed once')
  await page.goto(baseUrl + '#/')
  await page.getByRole('heading', { name: /Get set up/ }).waitFor()
  // The wishlist was shared a moment ago, on its own page: that step's tick plays, the others stand still.
  const playing = page.locator('.success-check:not(.success-check--still)')
  await playing.first().waitFor()
  assert.equal(await playing.count(), 1)
  // It started while Home was still arriving, so it waits for the screen (--dur-page).
  const timing = await playing.first().evaluate((el) => ({
    late: el.classList.contains('success-check--late'),
    delay: el.querySelector('.success-check__mark').getAnimations()[0]?.effect.getComputedTiming().delay,
    transitions: typeof document.startViewTransition === 'function',
  }))
  if (timing.transitions) assert.deepEqual({ late: timing.late, delay: timing.delay }, { late: true, delay: 280 })
  // Opened afresh, nothing is news: every tick is shown without playing.
  await page.reload()
  await page.getByRole('heading', { name: /Get set up/ }).waitFor()
  await page.locator('.success-check').first().waitFor()
  assert.equal(await playing.count(), 0)
  assert.deepEqual(await animationsOn(page, '.success-check *'), [])
  assertNoProblems(problems)
})

test('feel: a sheet follows a pull on its header, springs back from a short one and leaves after a long one', async ({ baseUrl, state }) => {
  const { page, problems } = need(state, 'mo.owner', 'feel: sharing and copying are each confirmed once')
  await page.goto(baseUrl + '#/wishlist')
  const open = page.getByRole('button', { name: 'Sort and filter' })
  await open.click()
  const sheet = page.getByRole('dialog', { name: 'Sort and filter' })
  await sheet.waitFor()
  await page.waitForFunction(() => document.querySelector('dialog[open]')?.getAnimations().every((a) => a.playState !== 'running'))
  const head = sheet.locator('.bottom-sheet__head')
  const box = await head.boundingBox()
  const x = box.x + 60
  const y = box.y + box.height / 2
  const offset = () => sheet.evaluate((d) => new DOMMatrixReadOnly(getComputedStyle(d).transform).m42)

  // A short pull: the sheet is under the finger, then goes back when let go after a rest.
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 20, { steps: 2 })
  await page.mouse.move(x, y + 40, { steps: 2 })
  assert.ok(Math.abs((await offset()) - 40) <= 1, `the sheet follows the finger: ${await offset()}`)
  await page.waitForTimeout(250)
  await page.mouse.up()
  await page.waitForFunction(() => !document.querySelector('dialog[open]')?.hasAttribute('data-settling'))
  assert.equal(await sheet.isVisible(), true)
  assert.ok(Math.abs(await offset()) <= 1)

  // Pulled up it gives a little and no more.
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 150, { steps: 3 })
  await page.mouse.move(x, y - 300, { steps: 3 })
  const up = await offset()
  assert.ok(up < 0 && up > -48, `an upward pull is held back: ${up}`)
  await page.waitForTimeout(250)
  await page.mouse.up()
  await page.waitForFunction(() => !document.querySelector('dialog[open]')?.hasAttribute('data-settling'))
  assert.equal(await sheet.isVisible(), true)

  // A long pull dismisses it, and focus is back on the control that opened it.
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 100, { steps: 3 })
  await page.mouse.move(x, y + 220, { steps: 3 })
  await page.waitForTimeout(250)
  await page.mouse.up()
  await sheet.waitFor({ state: 'hidden' })
  assert.equal(await open.evaluate((el) => el === document.activeElement), true)
  assert.equal(await page.evaluate(() => document.querySelector('dialog.bottom-sheet').style.transform), '')
  assertNoProblems(problems)
})

test('feel: the floating Add a wish button sits over the picture column and never over a title or a price', async ({ baseUrl, state }) => {
  const { page, problems } = need(state, 'mo.owner', 'feel: sharing and copying are each confirmed once')
  for (const title of ['Notebook', 'Tea set', 'Board game', 'Garden gloves', 'Desk plant', 'Cook book']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/wishlist')
  const fab = page.getByRole('link', { name: 'Add a wish' })
  await fab.waitFor()
  await page.waitForTimeout(400)
  const overlap = () =>
    page.evaluate(() => {
      const f = document.querySelector('.screen__fab > *').getBoundingClientRect()
      const hit = (r) => r.width > 0 && r.left < f.right && r.right > f.left && r.top < f.bottom && r.bottom > f.top
      const texts = [...document.querySelectorAll('.list-row__title, .list-row__secondary, .list-row__trailing')]
      return texts.filter((el) => hit(el.getBoundingClientRect())).map((el) => el.textContent)
    })
  assert.deepEqual(await overlap(), [])
  await page.evaluate(() => window.scrollTo(0, 137))
  assert.deepEqual(await overlap(), [])
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  assert.deepEqual(await overlap(), [])
  const size = await fab.boundingBox()
  assert.ok(size.width >= 56 && size.height >= 56)
  assertNoProblems(problems)
})
