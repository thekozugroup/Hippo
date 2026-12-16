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
  state.mo.link = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(state.mo.link.includes('#/l/'), true)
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

test('feel: the floating Add a wish button is at the thumb side, steps aside while the list scrolls down, and never covers the last row', async ({ baseUrl, state }) => {
  const { page, problems } = need(state, 'mo.owner', 'feel: sharing and copying are each confirmed once')
  for (const title of ['Notebook', 'Tea set', 'Board game', 'Garden gloves', 'Desk plant', 'Cook book', 'Rain coat', 'Bike bell', 'Tent pegs', 'Head torch']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/wishlist')
  const fab = page.getByRole('link', { name: 'Add a wish' })
  await fab.waitFor()
  await page.waitForTimeout(400)
  const state2 = () =>
    page.evaluate(() => {
      const holder = document.querySelector('.screen__fab')
      const link = holder.firstElementChild
      const f = link.getBoundingClientRect()
      const hit = (r) => r.width > 0 && r.left < f.right && r.right > f.left && r.top < f.bottom && r.bottom > f.top
      const texts = [...document.querySelectorAll('.list-row__title, .list-row__secondary, .list-row__trailing')]
      return {
        away: document.documentElement.hasAttribute('data-fab-away'),
        opacity: Number(getComputedStyle(holder).opacity),
        presses: getComputedStyle(link).pointerEvents,
        under: texts.filter((el) => hit(el.getBoundingClientRect())).map((el) => el.textContent),
        endGap: Math.round(window.innerWidth - f.right),
        startGap: Math.round(f.left),
      }
    })
  // A real scroll in steps, as a finger or a wheel makes it.
  const scrollBy = async (dy) => {
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, dy / 6)
      await page.waitForTimeout(30)
    }
    await page.waitForTimeout(350)
  }
  await page.mouse.move(195, 400)

  // At rest: shown, at the inline end (the gutter from the edge), 56 px or more each way.
  const rest = await state2()
  assert.equal(rest.away, false)
  assert.equal(rest.opacity, 1)
  assert.ok(rest.endGap >= 16 && rest.endGap <= 24 && rest.startGap > 195, `at the inline end: ${JSON.stringify(rest)}`)
  const size = await fab.boundingBox()
  assert.ok(size.width >= 56 && size.height >= 56)

  // Scrolling down (reading the rows): it is gone and takes no presses, so no row is under a button.
  await scrollBy(240)
  const down = await state2()
  assert.equal(down.away, true)
  assert.equal(down.opacity, 0)
  assert.equal(down.presses, 'none')

  // On the way up it is back.
  await scrollBy(-60)
  const up = await state2()
  assert.equal(up.away, false)
  assert.equal(up.opacity, 1)
  assert.equal(up.presses, 'auto')

  // At the end of the page it is shown, and the last row is clear of it.
  await scrollBy(6000)
  const atEnd = await state2()
  assert.equal(atEnd.away, false)
  assert.equal(atEnd.opacity, 1)
  assert.deepEqual(atEnd.under, [])

  // Reached with the keyboard while aside, it shows: a focused control is never invisible.
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(100)
  await scrollBy(240)
  assert.equal((await state2()).away, true)
  await fab.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(300)
  const focused = await state2()
  assert.equal(await fab.evaluate((el) => el === document.activeElement), true)
  assert.equal(focused.opacity, 1)

  // Adding wishes one after another on a short phone: the wishlist comes back with the new row
  // brought into view. That scroll is the app's, not someone reading, so the button is there
  // for the next wish.
  await page.setViewportSize({ width: 360, height: 640 })
  try {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(300)
    await fab.click()
    await page.getByRole('heading', { level: 1, name: 'Add a wish' }).waitFor()
    await page.getByRole('textbox', { name: 'Name' }).fill('Kettle')
    await page.getByRole('button', { name: 'Add to wishlist' }).click()
    await page.getByRole('heading', { level: 1, name: 'Wishlist' }).waitFor()
    await page.locator('.list-row.is-fresh').waitFor()
    await page.waitForTimeout(600)
    const back = await state2()
    assert.equal(back.away, false, `the button is shown after a wish is added (page at ${await page.evaluate(() => scrollY)})`)
    assert.equal(back.opacity, 1)
    assert.equal(back.presses, 'auto')
  } finally {
    await page.setViewportSize({ width: 390, height: 844 })
  }
  assertNoProblems(problems)
})

test('feel: a first visit shows nothing over the first button', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-new', state)
  const { page } = u
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(baseUrl)
  const start = page.getByRole('button', { name: 'Get started' })
  await start.waitFor()
  // "Ready to work offline" arrives once the service worker has the app: said, never shown.
  await page.waitForFunction(() => document.querySelector('[data-notify-quiet]')?.textContent?.includes('ready to work offline'), null, { timeout: 15000 })
  assert.equal(await page.locator('.toast').count(), 0)
  assert.equal(
    await start.evaluate((b) => {
      const r = b.getBoundingClientRect()
      return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    }),
    true,
  )
  assertNoProblems(u.problems)
  await u.context.close()
})

test('feel: a one-press claim moves the cards below into place, and the waiting line leaves the end of the page clear', async ({ browser, relay, baseUrl, state }) => {
  const { link } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  const u = await newUser(browser, relay, 'mo-giver', state)
  const { page } = u
  await page.goto(baseUrl)
  await skipSetup(page)
  await page.goto(link)
  await page.getByRole('heading', { level: 2, name: 'Wishes' }).waitFor()
  await page.waitForTimeout(600)
  const tops = () =>
    page.evaluate(() => [...document.querySelectorAll('.giver-items > article, .giver-footer')].map((el) => Math.round(el.getBoundingClientRect().top + scrollY)))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Animation.enable')
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 })
  const before = await tops()
  const first = page.locator('.giver-items > article').first()
  await first.getByRole('button', { name: "I'll get this" }).click()
  await first.getByText("You're getting this").waitFor()
  const frames = []
  for (let i = 0; i < 6; i++) {
    frames.push(await tops())
    await page.waitForTimeout(200)
  }
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
  await page.waitForTimeout(600)
  const after = await tops()
  const grew = after[1] - before[1]
  assert.ok(grew > 20, `the card grew by its gift line (${grew})`)
  // Every part after the card (the other cards and what follows them) moves by the same amount, and
  // is seen on the way there: not at its new place in one frame.
  assert.deepEqual(after.slice(1).map((t, i) => t - before[i + 1]), after.slice(1).map(() => grew))
  for (const i of [1, after.length - 1]) {
    assert.ok(frames[0][i] - before[i] < grew / 2, `part ${i} starts from its old place: ${frames[0][i]} from ${before[i]} to ${after[i]}`)
    assert.ok(frames.some((f) => f[i] > before[i] + 1 && f[i] < after[i] - 1), `part ${i} is seen between its places`)
  }
  // One of one: nothing to change, so the card offers no "Change".
  assert.deepEqual(await first.getByRole('button').allTextContents(), ['Mark bought', 'Take back'])

  // "Take back" on that gift is one press too ("I'll get this" undoes it): no sheet, no toast, the
  // card is open again and focus is on the wish.
  await first.getByRole('button', { name: 'Take back' }).click()
  await first.getByRole('button', { name: "I'll get this" }).waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert.equal(await page.locator('.toast').count(), 0)
  assert.match((await page.locator('[data-notify-quiet]').textContent()) ?? '', /^Taken back\. Others will see it as open again\./)
  assert.equal(await first.evaluate((c) => c.contains(document.activeElement) && document.activeElement.tagName), 'H3')
  await page.waitForTimeout(500)

  // A phone turned on its side lays everything out again, and that is not a move: the next claim
  // glides the cards below by the line the card grew, not from where they were before the turn.
  await page.setViewportSize({ width: 844, height: 390 })
  await page.waitForTimeout(400)
  await first.scrollIntoViewIfNeeded()
  const scrolled = await page.evaluate(() => scrollY)
  await page.evaluate(() => {
    window.__glides = []
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, options) {
      const from = /translateY\((-?[\d.]+)px\)/.exec(String(frames?.[0]?.transform))
      if (from) window.__glides.push(Math.abs(Number(from[1])))
      return animate.call(this, frames, options)
    }
  })
  await first.getByRole('button', { name: "I'll get this" }).click()
  await first.getByText("You're getting this").waitFor()
  await page.waitForTimeout(500)
  const glides = await page.evaluate(() => window.__glides)
  assert.ok(glides.length > 0 && glides.every((g) => g < 80), `glides after a turn: ${glides.join(', ')}`)
  assert.equal(await page.evaluate(() => scrollY), scrolled, 'the page did not scroll under the press')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(400)

  // Focus is never left out of view: with the wish's name scrolled above the window and its
  // actions still in it, a press from the keyboard brings the name in by the shortest scroll.
  const nameInView = () =>
    page.evaluate(() => {
      const el = document.activeElement
      const r = el.getBoundingClientRect()
      return el.tagName === 'H3' && r.top >= 0 && r.bottom <= innerHeight
    })
  for (const [press, after] of [['Take back', "I'll get this"], ["I'll get this", 'Take back']]) {
    await first.locator('h3').evaluate((h) => window.scrollBy(0, h.getBoundingClientRect().bottom + 2))
    assert.ok(await first.locator('h3').evaluate((h) => h.getBoundingClientRect().bottom < 0), 'the name starts above the window')
    await first.getByRole('button', { name: press }).focus()
    await page.keyboard.press('Enter')
    await first.getByRole('button', { name: after }).waitFor()
    await page.waitForTimeout(400)
    assert.ok(await nameInView(), `after "${press}" the focused name is in the window`)
    // And it is seen to have focus: the button that was pressed is gone, so the ring is the only mark.
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid', `after "${press}" the focused name shows a ring`)
  }
  await page.waitForTimeout(400)
  // The same press with a finger or a mouse shows no focus, so it moves nothing: the name takes
  // focus where it is, and the page stays where the press was made.
  for (const [press, after] of [['Take back', "I'll get this"], ["I'll get this", 'Take back']]) {
    await first.locator('h3').evaluate((h) => window.scrollBy(0, h.getBoundingClientRect().bottom + 2))
    const before = await page.evaluate(() => scrollY)
    const box = await first.getByRole('button', { name: press }).boundingBox()
    assert.ok(box.y >= 0 && box.y + box.height <= 844, 'the button is in the window')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await first.getByRole('button', { name: after }).waitFor()
    await page.waitForTimeout(400)
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H3')
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none', 'no ring after a pointer press')
    assert.equal(await page.evaluate(() => scrollY), before, `a pointer press on "${press}" does not scroll the page`)
  }
  await page.waitForTimeout(400)

  // The card and the line say the same for as long as either says a gift waits: they come in
  // one render, both stay after the servers accept the gift until the list has been read again,
  // and they end together. Watched from before the press, on every change to the page.
  await page.evaluate(() => {
    window.__apart = []
    const look = () => {
      const line = document.querySelector('.giver-sending__line:not(.is-leaving):not(.giver-sending__line--sent)')
      const label = [...document.querySelectorAll('.giver-line__pending')].some((el) => el.textContent.includes('Not sent yet'))
      if (Boolean(line) !== label) window.__apart.push(line ? 'the line says it waits, the card does not' : 'the card says it waits, the line does not')
    }
    look()
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true })
  })
  // A gift that cannot be sent: the fixed line comes, and the page keeps room for it at its end.
  relay.pause()
  try {
    await page.locator('.giver-items > article').nth(1).getByRole('button', { name: "I'll get this" }).click()
    const line = page.locator('.giver-sending__line')
    await line.waitFor({ timeout: 8000 })
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(400)
    const under = await page.evaluate(() => {
      const p = document.querySelector('.giver-sending__line').getBoundingClientRect()
      return [...document.querySelectorAll('.screen__sheet button, .screen__sheet a, .screen__sheet p')]
        .filter((el) => {
          const r = el.getBoundingClientRect()
          return r.width > 0 && r.bottom > p.top && r.top < p.bottom && r.right > p.left && r.left < p.right
        })
        .map((el) => el.textContent.trim().slice(0, 40))
    })
    assert.deepEqual(under, [], 'nothing of the page is under the line at the end of the page')
    assert.equal(await page.getByText('Not sent yet', { exact: true }).count(), 1)
  } finally {
    relay.resume()
  }
  // Sent: the line itself says so, with the check, where the wait was said, and then goes. No toast.
  await page.locator('.giver-sending__line--sent').waitFor({ timeout: 20000 })
  // The wait fades out as "Sent." fades in, in one place; then "Sent." is all the line says.
  await page.locator('.giver-sending__line.is-leaving').waitFor({ state: 'detached', timeout: 2000 })
  assert.equal(await page.locator('.giver-sending').textContent(), 'Sent.')
  assert.equal(await page.locator('.toast').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.__apart), [], 'the card and the line agree')
  assert.equal(await page.getByText('Not sent yet').count(), 0)
  await page.locator('.giver-sending__line').waitFor({ state: 'detached', timeout: 6000 })

  // The same across a return from offline. A gift changed offline says so in both places at
  // once; back online both stay exactly as they are while it is sent (the card does not lose its
  // line a second before the screen's line changes), and both end with "Sent.".
  await u.context.setOffline(true)
  try {
    await first.getByRole('button', { name: 'Mark bought' }).click()
    await page.locator('.giver-sending__line').filter({ hasText: 'You are offline' }).waitFor({ timeout: 3000 })
    assert.equal(await first.getByText('Not sent yet').count(), 1)
    await page.waitForTimeout(600)
  } finally {
    await u.context.setOffline(false)
  }
  await page.locator('.giver-sending__line--sent').waitFor({ timeout: 20000 })
  assert.equal(await page.getByText('Not sent yet').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.__apart), [], 'the card and the line agree across a return from offline')
  // "Not sent yet. Hippo keeps trying." was never the line's reason: the gift went out as soon as it could.
  await page.locator('.giver-sending__line').waitFor({ state: 'detached', timeout: 6000 })
  assertNoProblems(u.problems.filter((p) => !/WebSocket|ERR_CONNECTION|ERR_INTERNET_DISCONNECTED|connection/i.test(p)))
  await u.context.close()
})

test('feel: a list made after the wishlist is shared is with friends at once, and its page never says otherwise', async ({ browser, relay, baseUrl, state }) => {
  const { owner, link } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  const { page } = owner
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('textbox', { name: 'List name' }).fill('Birthday')
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.getByRole('heading', { level: 1, name: 'Birthday' }).waitFor()
  // The wishlist (which shows the new list) is sent with the press. A send that is answered is not
  // a wait, so the page does not say "not reached friends yet" at any moment.
  for (let i = 0; i < 14; i++) {
    assert.equal(await page.getByText('Some changes have not reached friends yet').count(), 0)
    await page.waitForTimeout(250)
  }
  const u = await newUser(browser, relay, 'mo-late', state)
  await u.page.goto(baseUrl)
  await skipSetup(u.page)
  await u.page.goto(link)
  await u.page.getByRole('heading', { level: 2, name: 'Wishes' }).waitFor()
  await u.page.getByRole('button', { name: 'Birthday' }).waitFor({ timeout: 5000 })
  assertNoProblems(u.problems)
  assertNoProblems(owner.problems)

  // The other side of the same rule: a list that cannot be sent says so once it has waited, keeps
  // saying so while the servers are away, and stops when the list has reached them, with no press.
  const note = page.getByText('Some changes have not reached friends yet')
  relay.pause()
  try {
    await page.goto(baseUrl + '#/list/new')
    // The page left has a "List name" field too: wait for the new one.
    await page.getByRole('button', { name: 'Create list' }).waitFor()
    await page.getByRole('textbox', { name: 'List name' }).fill('Graduation')
    await page.getByRole('button', { name: 'Create list' }).click()
    await page.getByRole('heading', { level: 1, name: 'Graduation' }).waitFor()
    assert.equal(await note.count(), 0, 'the note waits before it shows')
    await note.waitFor({ timeout: 12000 })
  } finally {
    relay.resume()
  }
  await note.waitFor({ state: 'detached', timeout: 45000 })
  await u.page.getByRole('button', { name: 'Graduation' }).waitFor({ timeout: 10000 })
  await u.context.close()
})
