// The confirmations and gestures of DESIGN.md section 2a, in the real built app: what plays, what
// stays still, and what stays where it is.

import assert from 'node:assert/strict'
import { addItem, assertNoProblems, newUser, skipSetup } from './flows.test.mjs'
import { need, test, transitionDone } from './harness.mjs'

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
  await page.getByRole('button', { name: 'Share your wishlist' }).waitFor()
  await page.waitForFunction(() => document.documentElement.dataset.booted !== undefined)
  // (A press while the page is still arriving is replayed, and the window scrolled for it: the
  // section's top would be out of view, and the window would go with the link's box.)
  await transitionDone(page)
  const stopWatching = await watchTop(page, '.list-editor__share + *')
  // The servers take a moment to answer: until they have, the button is busy and nothing else is said.
  await page.evaluate(() => {
    window.__notReached = 0
    const look = () => {
      if (document.body.textContent.includes('has not heard back from the sync servers')) window.__notReached++
      requestAnimationFrame(look)
    }
    look()
  })
  relay.setLatency(500)
  await page.getByRole('button', { name: 'Share your wishlist' }).click()
  await page.locator('button[aria-busy="true"]', { hasText: 'Share your wishlist' }).waitFor()
  // The banner under the button says it was sent. No toast says it again; screen readers hear it.
  await page.getByText('Sent. Friends with the link can see it.').waitFor({ timeout: 20000 })
  relay.setLatency(0)
  assert.equal(await page.evaluate(() => window.__notReached), 0, 'a send on its way is not called a failure')
  // The link's box and the banner unfold where the button was, and never is the page told that
  // the servers were not reached. What follows them glides down to make room: it does not jump.
  await page.waitForTimeout(450)
  const pushed = travel(await stopWatching())
  assert.ok(pushed.whole > 100, `the link takes room (${pushed.whole}px)`)
  assert.ok(pushed.glides, `what follows glides down (largest step ${pushed.step.toFixed(1)}px beyond its glide of ${pushed.whole}px)`)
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
    // (The line that is there now: under load one that is leaving may still be in the page.)
    const line = page.locator('.giver-sending__line:not(.is-leaving)')
    await line.waitFor({ timeout: 8000 })
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(400)
    const under = await page.evaluate(() => {
      const p = document.querySelector('.giver-sending__line:not(.is-leaving)').getBoundingClientRect()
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
  await page.waitForFunction(() => document.querySelectorAll('.giver-sending__line.is-leaving').length === 0, null, { timeout: 2000 })
  assert.equal(await page.locator('.giver-sending').textContent(), 'Sent.')
  assert.equal(await page.locator('.toast').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.__apart), [], 'the card and the line agree')
  assert.equal(await page.getByText('Not sent yet').count(), 0)
  await page.waitForFunction(() => document.querySelectorAll('.giver-sending__line').length === 0, null, { timeout: 6000 })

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
  await page.waitForFunction(() => document.querySelectorAll('.giver-sending__line').length === 0, null, { timeout: 6000 })

  // Two lines that swap stay one solid surface: half way through, nothing behind shows through
  // them. Staged on a copy of the region over a red band, with both animations held half way.
  const clip = await page.evaluate(() => {
    const band = document.createElement('div')
    band.style.cssText = 'position:fixed;inset:auto 0 0 0;height:160px;background:rgb(255,0,0);z-index:39'
    const copy = document.querySelector('.giver-sending').cloneNode(false)
    copy.removeAttribute('role')
    copy.setAttribute('aria-hidden', 'true')
    const words = 'Not sent yet. Hippo keeps trying.'
    copy.innerHTML = `<span class="giver-sending__line is-leaving is-swapped">${words}</span><span class="giver-sending__line is-swap">${words}</span>`
    document.body.append(band, copy)
    const held = copy.getAnimations({ subtree: true })
    for (const a of held) {
      a.pause()
      a.currentTime = Number(a.effect.getComputedTiming().duration) / 2
    }
    const r = copy.firstElementChild.getBoundingClientRect()
    return { held: held.length, x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width), height: Math.ceil(r.height) }
  })
  assert.equal(clip.held, 2, 'both lines are held half way')
  const { held: _held, ...box } = clip
  // In the padding beside the words, and in the red band beside the line.
  const inside = [10, Math.round(box.height / 2)]
  const half = await pixels(u.context, await page.screenshot({ clip: box }), [inside])
  await page.evaluate(() => {
    for (const a of document.querySelector('.giver-sending[aria-hidden]').getAnimations({ subtree: true })) a.finish()
  })
  const whole = await pixels(u.context, await page.screenshot({ clip: box }), [inside])
  const apart = Math.max(...half[0].map((v, i) => Math.abs(v - whole[0][i])))
  assert.ok(apart <= 3, `half way through a swap the line is as solid as at rest (${half[0]} against ${whole[0]})`)
  assert.ok(whole[0][1] > 100 || whole[0][0] < 150, `the line covers the red band behind it (${whole[0]})`)
  assertNoProblems(u.problems.filter((p) => !/WebSocket|ERR_CONNECTION|ERR_INTERNET_DISCONNECTED|connection/i.test(p)))
  await u.context.close()
})

/** The colours at some points of a screenshot ([x, y] in CSS pixels of the shot), as [r, g, b]. */
async function pixels(context, png, points) {
  const reader = await context.newPage()
  try {
    return await reader.evaluate(
      async ({ data, points }) => {
        const img = new Image()
        img.src = `data:image/png;base64,${data}`
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const g = canvas.getContext('2d')
        g.drawImage(img, 0, 0)
        const scale = devicePixelRatio
        return points.map(([x, y]) => [...g.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data].slice(0, 3))
      },
      { data: png.toString('base64'), points },
    )
  } finally {
    await reader.close()
  }
}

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

/**
 * Records, every frame from now on, where `selector`'s first match is seen on the page (from the
 * page's top, so scrolling does not count; null while it takes no room). `stop()` gives the samples
 * (and, as `times` on them, when each was taken).
 * `stop.glides()` gives the time, in ms, of every glide seen on it or on a part it is inside
 * (animations started by script, which is how what follows a part is moved): how long a glide
 * takes is the same on a busy machine, where a frame that is dropped makes one step look large.
 */
async function watchTop(page, selector) {
  await page.evaluate((sel) => {
    window.__tops = []
    window.__topTimes = []
    window.__glides = new Set()
    window.__watching = true
    const look = () => {
      if (!window.__watching) return
      const el = document.querySelector(sel)
      window.__tops.push(el && el.getClientRects().length > 0 ? Math.round((el.getBoundingClientRect().top + window.scrollY) * 10) / 10 : null)
      // (The frame's own time, which is the time the animations are drawn for.)
      window.__topTimes.push(Number(document.timeline.currentTime ?? performance.now()))
      for (let part = el; part && !part.classList.contains('sheet'); part = part.parentElement) {
        for (const a of part.getAnimations()) if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) window.__glides.add(a.effect.getTiming().duration)
      }
      requestAnimationFrame(look)
    }
    look()
  }, selector)
  const stop = async () => {
    const seen = await page.evaluate(() => {
      window.__watching = false
      return { tops: window.__tops, times: window.__topTimes, glides: [...window.__glides] }
    })
    // (The samples, as before; when each was taken goes with them, and how long the glide on
    // the part takes, for `travel`.)
    return Object.assign(seen.tops, { times: seen.times, glideMs: Math.max(0, ...seen.glides) })
  }
  stop.glides = () => page.evaluate(() => [...window.__glides])
  return stop
}

/** A duration token of the app (`--dur-exit`), in ms. */
const durationOf = (page, token) =>
  page.evaluate((token) => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
    return Number.parseFloat(raw) * (raw.endsWith('ms') ? 1 : 1000)
  }, token)

const FRAME_MS = 1000 / 60

/** A timing function as its four numbers: `cubic-bezier(…)`, or one of the named ones. */
const curveOf = (name) => {
  const named = { linear: [0, 0, 1, 1], ease: [0.25, 0.1, 0.25, 1], 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1] }
  const own = /cubic-bezier\(([^)]+)\)/.exec(name)
  return own ? own[1].split(',').map(Number) : (named[name.trim()] ?? named.linear)
}
/** How far along a curve is at `x` of its time. */
const alongCurve = ([x1, y1, x2, y2], x) => {
  if (x <= 0) return 0
  if (x >= 1) return 1
  let lo = 0
  let hi = 1
  for (let i = 0; i < 40; i++) {
    const s = (lo + hi) / 2
    if (3 * (1 - s) ** 2 * s * x1 + 3 * (1 - s) * s * s * x2 + s ** 3 < x) lo = s
    else hi = s
  }
  const s = (lo + hi) / 2
  return 3 * (1 - s) ** 2 * s * y1 + 3 * (1 - s) * s * s * y2 + s ** 3
}
/** The app's curve for a move (`--ease-move`). */
const EASE_MOVE = [0.3, 0, 0, 1]
/** The most of its way an animation on a curve covers in any stretch that is `part` of its time. */
const mostOfWay = (part, curve = EASE_MOVE) => {
  let most = 0
  for (let i = 0; i <= 200; i++) most = Math.max(most, alongCurve(curve, i / 200 + part) - alongCurve(curve, i / 200))
  return most
}

/**
 * The largest step between two samples that a glide does not account for.
 *
 * `glide`: the whole way and how long the glide takes (`{ whole, ms }`). A step counts for what
 * it has beyond the most such a glide covers in the time since the sample before it. A frame
 * that comes late on a busy machine holds the travel of the frames it stands for, and no more:
 * a jump made in a slow frame is still a jump, and so is all of a step where nothing glided
 * (`ms` 0). Without `times`, every step counts in full.
 */
function largestStep(values, times, glide) {
  let step = 0
  let last = -1
  values.forEach((v, i) => {
    if (v === null || v === undefined) return
    if (last >= 0) {
      const by = Math.abs(v - values[last])
      const glided = times && glide && glide.ms > 0 ? Math.abs(glide.whole) * mostOfWay(Math.max(FRAME_MS, times[i] - times[last]) / glide.ms) : 0
      step = Math.max(step, by - glided)
    }
    last = i
  })
  return step
}
/** What a step may have beyond its glide and still be no jump: reading and rounding, not travel. */
const noJump = (whole) => Math.max(2, Math.abs(whole) * 0.08)

/**
 * The largest step in a run of positions that its glide does not account for (`largestStep`)
 * and the change from first to last. `glides`: it got there over frames: no step is a jump,
 * and it was seen at a place between its two ends. `ms`: how long the glide takes (read from
 * the page by the recorder).
 */
function travel(tops, times = tops.times, ms = tops.glideMs ?? 0) {
  const seen = tops.filter((t) => t !== null)
  const whole = seen.at(-1) - seen[0]
  const step = largestStep(tops, times, { whole, ms })
  const places = new Set(seen.map((t) => Math.round(t))).size
  return { step, whole, glides: step <= noJump(whole) && places >= 3 }
}

test('feel: a field that a chip opens unfolds, and what follows it glides to make room and back', async ({ baseUrl, state }) => {
  const { owner } = need(state, 'mo')
  const { page } = owner
  await page.goto(baseUrl + '#/item/new')
  const chip = page.getByRole('button', { name: 'New category' })
  await chip.waitFor()
  await page.waitForFunction(() => document.documentElement.dataset.booted !== undefined)
  await chip.scrollIntoViewIfNeeded()
  const field = page.locator('.item-form__newcat')
  // Closed, the part the chip names is there and takes no room.
  assert.equal(await field.count(), 1)
  assert.equal(await field.isHidden(), true)

  // Opening: "More details" is pushed down by the field, over the page's time and not in one frame.
  let stop = await watchTop(page, '.item-more')
  await chip.click()
  await page.getByLabel('Category name').waitFor()
  assert.deepEqual(await animationsOn(page, '.item-form__newcat'), ['motion-unfold'])
  await page.waitForTimeout(450)
  const down = travel(await stop())
  assert.ok(down.whole > 60, `the field takes room (${down.whole}px)`)
  assert.ok(down.glides, `what follows glides down (largest step ${down.step.toFixed(1)}px beyond its glide of ${down.whole}px)`)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('placeholder')), 'Kitchen')

  // Closing: the field is wiped out while "More details" glides back up; then it is gone.
  stop = await watchTop(page, '.item-more')
  await chip.click()
  assert.deepEqual(await animationsOn(page, '.item-form__newcat'), ['motion-fold'])
  assert.equal(await field.getAttribute('inert'), '')
  // The field and what follows it go together: the same time and the same curve, so the room
  // closes as the field empties and neither is ahead of the other.
  const clocks = await page.evaluate(() => {
    const part = getComputedStyle(document.querySelector('.item-form__newcat'))
    const glide = document.querySelector('.item-more').getAnimations()[0]?.effect.getTiming()
    const token = getComputedStyle(document.documentElement).getPropertyValue('--dur-exit').trim()
    const exit = Number.parseFloat(token) * (token.endsWith('ms') ? 1 : 1000)
    return { exit, part: [Number.parseFloat(part.animationDuration) * 1000, part.animationTimingFunction], glide: glide ? [glide.duration, glide.easing] : null }
  })
  assert.deepEqual(clocks.glide, clocks.part, 'the field folds and what follows glides on one clock')
  assert.equal(clocks.part[0], clocks.exit, 'and that is the time things take to leave')
  await page.waitForTimeout(450)
  const tops = await stop()
  const up = travel(tops)
  assert.ok(Math.abs(up.whole + down.whole) < 1, `back where it was (${up.whole}px after ${down.whole}px)`)
  // The way back is short (`--dur-exit`): it is seen on the way, not only at its two ends.
  assert.ok(new Set(tops.filter((t) => t !== null)).size >= 4, `what follows glides up (${[...new Set(tops)].length} places seen)`)
  assert.equal(await field.isHidden(), true)
  assert.equal(await page.getByLabel('Category name').count(), 0)

  // With reduced motion both are immediate, and nothing is left half way.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await chip.click()
  await page.getByLabel('Category name').waitFor()
  await chip.click()
  assert.equal(await field.isHidden(), true)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assertNoProblems(owner.problems)
})

test('feel: in forced colours a segmented control keeps its edge and fills the chosen option', async ({ baseUrl, state }) => {
  const { owner } = need(state, 'mo')
  const { page } = owner
  await page.goto(baseUrl + '#/item/new')
  await page.locator('.segmented').first().waitFor()
  await page.emulateMedia({ forcedColors: 'active' })
  const read = () =>
    page.evaluate(() => {
      const box = document.querySelector('.segmented')
      const fill = (el) => getComputedStyle(el).backgroundColor
      const labels = [...box.querySelectorAll('.segmented__option')].map((o) => ({
        checked: o.querySelector('input').checked,
        fill: fill(o.querySelector('.segmented__label')),
        ink: getComputedStyle(o.querySelector('.segmented__label')).color,
      }))
      const s = getComputedStyle(box)
      return { edge: `${s.outlineStyle} ${s.outlineWidth}`, labels }
    })
  const seen = await read()
  // Forced colours drop the shadow that draws the edge, so an outline draws it.
  assert.equal(seen.edge, 'solid 1px')
  const chosen = seen.labels.filter((l) => l.checked)
  const rest = seen.labels.filter((l) => !l.checked)
  assert.equal(chosen.length, 1)
  assert.ok(rest.length >= 1)
  // The chosen option differs by its fill and its text colour, not by weight alone.
  for (const other of rest) {
    assert.notEqual(chosen[0].fill, other.fill)
    assert.notEqual(chosen[0].ink, other.ink)
  }
  await page.emulateMedia({ forcedColors: 'none' })
  assert.equal((await read()).edge.startsWith('none'), true)
  assertNoProblems(owner.problems)
})

test("feel: a list's name changes its letters only once it has left the sheet, on a phone and on a wide window", async ({ baseUrl, state }) => {
  const { owner } = need(state, 'mo')
  const { page } = owner
  const names = ['Skiing', 'Pottery', 'Orchard', 'Violin']
  for (const name of names) {
    await page.goto(baseUrl + '#/list/new')
    // The page of the list made before has a "List name" field too: wait for the form itself.
    await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
    await page.getByRole('textbox', { name: 'List name' }).fill(name)
    await page.getByRole('button', { name: 'Create list' }).click()
    await page.getByRole('heading', { level: 1, name }).waitFor()
  }
  const size = page.viewportSize()
  // Holds the move at its start and reads it: when the letters change, and where the name is then.
  const held = (name) =>
    page.evaluate(async (name) => {
      const root = document.documentElement
      const row = [...document.querySelectorAll('.list-row__title')].find((el) => el.textContent === name)
      row.click()
      const until = performance.now() + 3000
      const part = (a, what) => a.effect.pseudoElement === `::view-transition-${what}(hippo-object)`
      let all = []
      while (performance.now() < until) {
        all = document.getAnimations()
        if (root.dataset.navObject !== undefined && all.some((a) => part(a, 'group'))) break
        await new Promise((r) => requestAnimationFrame(r))
      }
      for (const a of all) a.pause()
      const group = all.find((a) => part(a, 'group'))
      const letters = all.find((a) => part(a, 'new'))
      const page = all.find((a) => a.effect.pseudoElement === '::view-transition-new(hippo-page)')
      if (!group || !letters || !page) return null
      const change = letters.effect.getTiming().delay
      const whole = group.effect.getTiming().duration
      group.currentTime = change
      const box = getComputedStyle(root, '::view-transition-group(hippo-object)')
      const middle = new DOMMatrix(box.transform).m42 + parseFloat(box.height) / 2
      const edge = document.querySelector('.screen:not(.screen--contained) > .screen__body .screen__sheet').getBoundingClientRect().top
      const seen = { clear: root.style.getPropertyValue('--object-clear'), change, whole, pageWaits: page.effect.getTiming().delay, middle, edge }
      group.currentTime = 0
      for (const a of all) a.play()
      return seen
    }, name)
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height })
    for (const name of [names.at(-1), names[0]]) {
      await page.goto(baseUrl + '#/lists')
      await page.locator('.list-row__title', { hasText: name }).waitFor()
      await page.waitForFunction(() => document.documentElement.dataset.booted !== undefined && document.documentElement.dataset.navDir === undefined)
      await page.waitForTimeout(400)
      const seen = await held(name)
      const where = `${name} at ${width}`
      assert.ok(seen, `${where}: the name travels`)
      await page.getByRole('heading', { level: 1, name }).waitFor()
      await page.waitForFunction(() => document.documentElement.dataset.navDir === undefined)
      const clear = Number(seen.clear)
      assert.ok(clear >= 0.3 && clear <= 0.6, `${where}: the letters change between 30% and 60% of the move (${seen.clear})`)
      assert.ok(Math.abs(seen.change - clear * seen.whole) < 1, `${where}: the letters change when the name is clear (${seen.change} of ${seen.whole} ms, ${clear})`)
      assert.ok(Math.abs(seen.pageWaits - seen.change) < 1, `${where}: the page under the name waits as long (${seen.pageWaits} ms)`)
      // Unless the edge is so near the title that the change would come too late to finish.
      if (clear < 0.6) assert.ok(seen.middle <= seen.edge + 1, `${where}: by then the name's middle is off the sheet (${seen.middle} against the edge at ${seen.edge})`)
    }
  }
  await page.setViewportSize(size)

  // Going deeper and back on a phone with no name that travels: two pages' rows and fields are
  // not drawn over each other. The page that leaves is gone within a press's time, and the one
  // that arrives starts as it is nearly gone and ends with the move.
  const pages = () =>
    page.evaluate(async () => {
      const until = performance.now() + 3000
      const of = (all, what) => all.find((a) => a.effect?.pseudoElement === `::view-transition-${what}(hippo-page)`)?.effect.getTiming()
      while (performance.now() < until) {
        const all = document.getAnimations()
        const old = of(all, 'old')
        const fresh = of(all, 'new')
        if (old && fresh) return { dir: document.documentElement.dataset.navDir, leaves: old.duration, waits: fresh.delay, arrives: fresh.delay + fresh.duration }
        await new Promise((r) => requestAnimationFrame(r))
      }
      return null
    })
  await page.goto(baseUrl + '#/wishlist')
  const wish = page.getByRole('link', { name: /Reading lamp/ }).first()
  await wish.waitFor()
  await page.waitForFunction(() => document.documentElement.dataset.booted !== undefined && document.documentElement.dataset.navDir === undefined)
  await page.waitForTimeout(400)
  for (const [dir, go] of [
    ['forward', () => wish.click()],
    ['back', () => page.getByRole('link', { name: 'Back to wishlist' }).click()],
  ]) {
    const reading = pages()
    await go()
    const seen = await reading
    assert.ok(seen, `${dir}: the pages move`)
    assert.equal(seen.dir, dir)
    assert.ok(seen.leaves <= 100, `${dir}: the page that leaves is gone within a press's time (${seen.leaves} ms)`)
    assert.ok(seen.waits >= seen.leaves * 0.6 - 1, `${dir}: the page that arrives starts as the other is nearly gone (${seen.waits} ms)`)
    assert.ok(Math.abs(seen.arrives - 280) < 1, `${dir}: and ends with the move (${seen.arrives} ms)`)
    await page.waitForFunction(() => document.documentElement.dataset.navDir === undefined)
    await page.waitForTimeout(300)
  }
  assertNoProblems(owner.problems)
})

test('feel: a gift whose connection drops for a moment goes out with the next try, and nothing on the page says it waits', async ({ browser, relay, baseUrl, state }) => {
  const { owner, link } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  await addItem(owner.page, baseUrl, { title: 'Teapot', price: '30' })
  const u = await newUser(browser, relay, 'mo-blip', state)
  const { page } = u
  await page.goto(baseUrl)
  await skipSetup(page)
  await page.goto(link)
  const card = page.locator('.giver-items > article', { hasText: 'Teapot' })
  await card.getByRole('button', { name: "I'll get this" }).waitFor({ timeout: 20000 })
  await page.waitForTimeout(600)
  // Everything the page says of a wait (the card's label, the fixed line), at every change to it.
  await page.evaluate(() => {
    window.__waits = []
    const look = () => {
      for (const el of document.querySelectorAll('.giver-line__pending, .giver-sending__line')) window.__waits.push(el.textContent)
    }
    look()
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true })
  })
  const waits = () => page.evaluate(() => window.__waits)
  const seen = new Set(relay.events.map((e) => e.id))
  const arrived = () => relay.events.some((e) => !seen.has(e.id))

  // The servers drop every connection for a moment, as the press is made.
  relay.pause()
  const back = setTimeout(() => relay.resume(), 300)
  const pressed = Date.now()
  try {
    await card.getByRole('button', { name: "I'll get this" }).click()
    await card.getByText("You're getting this").waitFor()
    while (!arrived() && Date.now() - pressed < 10000) await page.waitForTimeout(50)
  } finally {
    clearTimeout(back)
    relay.resume()
  }
  const took = Date.now() - pressed
  // The send ends when its connection is lost, so the first retry (2 s later) is not held up by
  // a send that waits for an answer that cannot come.
  assert.ok(arrived(), 'the gift reached the servers')
  assert.ok(took < 3000, `it went out with the first retry (${took} ms after the press)`)
  // A wait is only said once it has lasted: this one was over before that, so nothing was said,
  // and no "Sent." follows a wait nobody was told of.
  await page.waitForTimeout(Math.max(0, 3600 - (Date.now() - pressed)))
  assert.deepEqual(await waits(), [], 'nothing says the gift waits')

  // Taking it back later is a send of its own: its wait is counted from this press, not from the
  // first one, so nothing is said of it either.
  for (const e of relay.events) seen.add(e.id)
  await card.getByRole('button', { name: 'Take back' }).click()
  await card.getByRole('button', { name: "I'll get this" }).waitFor()
  const from = Date.now()
  while (!arrived() && Date.now() - from < 10000) await page.waitForTimeout(50)
  assert.ok(arrived(), 'the take-back reached the servers')
  await page.waitForTimeout(600)
  assert.deepEqual(await waits(), [], 'nothing says the take-back waits')
  assert.equal(await page.locator('.toast').count(), 0)
  assertNoProblems(u.problems)
})

test('feel: the notice that the sync servers are not reached unfolds over the list, and the cards glide for it both ways', async ({ browser, relay, baseUrl, state }) => {
  const { link } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  const u = await newUser(browser, relay, 'mo-away', state)
  const { page } = u
  await page.goto(baseUrl)
  await skipSetup(page)
  await page.goto(link)
  await page.locator('.giver-items > article').first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(600)
  // Opened again while the servers are away: the list this device saved shows, and the notice
  // comes once the servers have had their time to answer.
  relay.pause()
  try {
    await page.reload()
    await page.locator('.giver-items > article').first().waitFor({ timeout: 20000 })
    const notice = page.getByText('Hippo cannot reach its sync servers')
    assert.equal(await notice.count(), 0, 'not said before the servers had time to answer')
    let stop = await watchTop(page, '.giver-items')
    await notice.waitFor({ timeout: 20000 })
    await page.waitForTimeout(500)
    // Judged by the glide's own time and by places seen on the way, not by the size of one
    // step: a frame dropped on a busy machine makes a step large, and is no jump.
    const places = (tops) => new Set(tops.filter((t) => t !== null)).size
    const coming = await stop()
    const down = travel(coming)
    assert.ok(down.whole > 100, `the notice takes room (${down.whole}px)`)
    assert.deepEqual(await stop.glides(), [await durationOf(page, '--dur-page')], 'the cards glide down for it over the time the notice takes to unfold')
    assert.ok(places(coming) >= 4, `and are seen on the way (${places(coming)} places)`)
    stop = await watchTop(page, '.giver-items')
    relay.resume()
    await notice.waitFor({ state: 'detached', timeout: 30000 })
    await page.waitForTimeout(400)
    const going = await stop()
    const up = travel(going)
    assert.ok(up.whole < -100, `the notice gives its room back (${up.whole}px)`)
    assert.deepEqual(await stop.glides(), [await durationOf(page, '--dur-exit')], 'the cards glide back up over the time the notice takes to fold')
    assert.ok(places(going) >= 3, `and are seen on the way (${places(going)} places)`)
  } finally {
    relay.resume()
  }
})

test('feel: a notice that comes above a giver who has scrolled down moves nothing in view, and the line about a waiting gift stays until the notice is seen', async ({ browser, relay, baseUrl, state }) => {
  const { link } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  const u = await newUser(browser, relay, 'mo-low', state)
  const { page } = u
  // A short window, so that also a list of two wishes scrolls its top out of it.
  await page.setViewportSize({ width: 390, height: 520 })
  await page.goto(baseUrl)
  await skipSetup(page)
  await page.goto(link)
  await page.locator('.giver-items > article').first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(600)
  // The last wish that is still open: far enough down that the top of the list is out of the window.
  const open = page.locator('.giver-items > article').filter({ has: page.getByRole('button', { name: "I'll get this" }) })
  const wish = await open.last().locator('.giver-item__title').textContent()
  const card = page.locator('.giver-items > article').filter({ has: page.locator('.giver-item__title', { hasText: wish }) })
  const low = () => card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  // Where the card is seen in the window, every frame from now on.
  const watch = async () => {
    await card.evaluate((el) => {
      window.__seen = []
      window.__on = true
      const look = () => {
        if (!window.__on) return
        window.__seen.push(Math.round(el.getBoundingClientRect().top))
        requestAnimationFrame(look)
      }
      look()
    })
    return () => page.evaluate(() => ((window.__on = false), window.__seen))
  }
  const spread = (tops) => Math.max(...tops) - Math.min(...tops)
  const notice = page.getByText('Hippo cannot reach its sync servers')
  const line = page.locator('.giver-sending__line:not(.is-leaving)')
  relay.pause()
  try {
    await page.reload()
    await card.waitFor({ timeout: 20000 })
    await low()
    await page.waitForTimeout(400)
    let stop = await watch()
    await card.getByRole('button', { name: "I'll get this" }).click()
    await line.filter({ hasText: 'not sent yet' }).waitFor({ timeout: 8000 })
    // The notice comes in above the window: the browser's scroll anchoring and the app's glide do
    // not both answer it, so the card that is being read stays where it is.
    await notice.waitFor({ state: 'attached', timeout: 20000 })
    await page.waitForTimeout(700)
    const coming = await stop()
    assert.ok((await notice.evaluate((el) => el.getBoundingClientRect().bottom)) <= 0, 'the notice is above the window')
    assert.ok(spread(coming) <= 2, `the card in view stays where it is while the notice comes (${spread(coming)}px)`)
    // The notice says the wait, but not to someone who cannot see it: the line stays for them.
    assert.equal(await line.filter({ hasText: 'not sent yet' }).count(), 1, 'the line stays while the notice is out of the window')
    // With the notice in view the wait is said once, by the notice.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.waitForFunction(() => document.querySelectorAll('.giver-sending__line').length === 0, null, { timeout: 4000 })
    await low()
    await line.filter({ hasText: 'not sent yet' }).waitFor({ timeout: 4000 })
    await page.waitForTimeout(400)
    stop = await watch()
    relay.resume()
    await notice.waitFor({ state: 'detached', timeout: 30000 })
    // The line that said the wait says its end.
    await page.locator('.giver-sending__line--sent').waitFor({ timeout: 30000 })
    await page.waitForTimeout(500)
    const going = await stop()
    assert.ok(spread(going) <= 2, `and stays while the notice goes (${spread(going)}px)`)
  } finally {
    relay.resume()
  }
  await card.getByRole('button', { name: 'Take back' }).click()
  await card.getByRole('button', { name: "I'll get this" }).waitFor()
  await u.context.close()
})

test('feel: a share that fails, a stop and "Share again" each show their parts in place: revealed, busy until sent, and never drawn over what follows', async ({ relay, baseUrl, state }) => {
  const { owner } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  const { page } = owner
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Regatta')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  await page.getByRole('checkbox', { name: 'Reading lamp' }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await page.getByText('Share on its own').click()
  const own = page.getByRole('button', { name: 'Make its own link' })
  await own.waitFor()
  await page.waitForTimeout(400)
  // Every frame: where the named parts are seen, and the reveals that start.
  const film = async (parts) => {
    await page.evaluate((parts) => {
      window.__film = []
      window.__filmGlides = new Set()
      window.__filming = true
      window.__reveals ??= (document.addEventListener('animationstart', (e) => e.animationName === 'motion-unfold' && window.__reveals.push(e.target.textContent), true), [])
      window.__reveals.length = 0
      const look = () => {
        if (!window.__filming) return
        const row = {}
        for (const [name, sel, text] of parts) {
          const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0 && (!text || e.textContent.trim().startsWith(text)))
          if (el) row[name] = [el.getBoundingClientRect().top + window.scrollY, el.getBoundingClientRect().bottom + window.scrollY]
        }
        // (The frame's own time, which is the time the animations are drawn for.)
        row.t = Number(document.timeline.currentTime ?? performance.now())
        window.__film.push(row)
        for (const a of document.getAnimations()) {
          if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) window.__filmGlides.add(Number(a.effect?.getTiming().duration) || 0)
        }
        requestAnimationFrame(look)
      }
      look()
    }, parts)
    // (`glideMs`: how long the longest glide took that script started, for `travel`.)
    return () => page.evaluate(() => ((window.__filming = false), { frames: window.__film, reveals: window.__reveals.slice(), glideMs: Math.max(0, ...window.__filmGlides) }))
  }
  const over = (frames, a, b) => frames.filter((f) => f[a] && f[b] && Math.min(f[a][1], f[b][1]) - Math.max(f[a][0], f[b][0]) > 1).length
  const PRICES = ['prices', 'label', 'Show prices']
  const NEW = ['new', 'button', 'Make a new link']
  const DETAILS = ['details', '#details-title']

  // 1. No server takes the link: the warning and "Try again" are revealed as one part, and what
  // follows glides to make room for them.
  relay.pause()
  let stop
  try {
    stop = await film([PRICES])
    await own.click()
    await page.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 20000 })
    await page.waitForTimeout(500)
    const seen = await stop()
    assert.ok(seen.reveals.some((t) => t.includes('Not shared yet') && t.includes('Try again')), `the warning and its button are revealed together (${JSON.stringify(seen.reveals)})`)
    const moved = travel(seen.frames.map((f) => f.prices?.[0] ?? null), seen.frames.map((f) => f.t), seen.glideMs)
    assert.ok(moved.whole > 40, `the warning takes room (${moved.whole}px)`)
    assert.ok(moved.glides, `what follows glides for it (largest step ${moved.step.toFixed(1)}px beyond its glide of ${moved.whole}px)`)
    await page.getByText('Hippo has not heard back from the sync servers yet. The link shows here once it has.').waitFor()
  } finally {
    relay.resume()
  }
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 20000 })
  await page.waitForTimeout(600)

  // 2. "Stop sharing" on a slow connection: the button stays in its place, busy, until the stop
  // has been sent. "Share again" is not offered while a press on it would be refused.
  relay.setLatency(1500)
  try {
    await page.getByRole('button', { name: 'Stop sharing' }).click()
    // Watched in the page, frame by frame, from the press that confirms: a look from here some
    // hundreds of milliseconds later would be past the servers' answer on a slow machine.
    await page.evaluate(() => {
      const seen = { pressed: null, again: null, busy: [], nowhere: [], ghost: [], done: false }
      window.__stopSeen = seen
      document.addEventListener('click', () => (seen.pressed ??= performance.now()), { capture: true, once: true })
      const named = (b) => (b.querySelector('.label-swap__label:not([aria-hidden])') ?? b).textContent.trim()
      const look = () => {
        const now = performance.now()
        if (seen.again !== null && now - seen.again > 600) return void (seen.done = true)
        const buttons = [...document.querySelectorAll('button')].filter((b) => b.closest('.ghost') === null)
        if (seen.pressed !== null) {
          // (The words that show: a busy button also holds the words it says after a long wait.)
          if (seen.again === null) for (const b of buttons) if (b.getAttribute('aria-busy') === 'true' && !seen.busy.includes(named(b))) seen.busy.push(named(b))
          if (seen.again === null && buttons.some((b) => named(b) === 'Share again')) seen.again = now
          // Focus is on something that can be used in every frame: not on the page as a whole,
          // and not left in a part that is going.
          const at = document.activeElement
          if (at === null || at === document.body || at.closest('[inert]') !== null) seen.nowhere.push(Math.round(now - seen.pressed))
          // The link that was shown is still seen, where it was, while it fades.
          const ghost = document.querySelector('.ghost')
          if (ghost !== null) {
            const box = ghost.getBoundingClientRect()
            seen.ghost.push({ t: Math.round(now - seen.pressed), top: Math.round(box.top), link: ghost.querySelector('input[readonly]') !== null, inert: ghost.inert, opacity: Number(getComputedStyle(ghost).opacity) })
          }
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    const linkTop = await page.getByRole('textbox', { name: 'Link on its own' }).evaluate((el) => Math.round(el.closest('.app-stack').getBoundingClientRect().top))
    await page.getByRole('dialog').getByRole('button', { name: 'Stop sharing' }).click()
    await page.getByRole('button', { name: 'Share again' }).waitFor({ timeout: 30000 })
    await page.waitForFunction(() => window.__stopSeen.done)
    const seen = await page.evaluate(() => window.__stopSeen)
    assert.deepEqual(seen.nowhere, [], 'focus is on something that can be used in every frame, from the press to "Share again"')
    assert.ok(await page.getByRole('button', { name: 'Share again' }).evaluate((el) => el === document.activeElement), 'and ends on "Share again"')
    // The link's box does not vanish in one frame: a copy of it stays where it was and fades.
    assert.ok(seen.ghost.length >= 3, `the link that was shown stays for some frames while it fades (${seen.ghost.length})`)
    assert.ok(seen.ghost.every((g) => g.link && g.inert), 'it holds the link, and cannot be used or read')
    assert.ok(seen.ghost.every((g) => Math.abs(g.top - linkTop) <= 1), `at the place the link was (${linkTop}; seen at ${[...new Set(seen.ghost.map((g) => g.top))].join(', ')})`)
    assert.ok(seen.ghost.at(-1).t - seen.ghost[0].t <= 400, `and is gone within its fade (${seen.ghost.at(-1).t - seen.ghost[0].t} ms)`)
    assert.ok(seen.ghost.at(-1).opacity < seen.ghost[0].opacity, 'fading')
    assert.equal(await page.locator('.ghost').count(), 0, 'nothing of it is left')
    assert.deepEqual(seen.busy, ['Stop sharing'], 'the pressed button is busy in its place, and no other')
    assert.ok(seen.again - seen.pressed >= 1400, `"Share again" is not offered before the stop is sent: it comes with the servers' answer (${Math.round(seen.again - seen.pressed)} ms)`)
    // (The part that held "Stop sharing" folds away as it was, busy button and all, and cannot
    // be used or read meanwhile: it is `inert`. Nothing that can be used is busy.)
    const stillBusy = await page.locator('button[aria-busy="true"]').evaluateAll((all) => all.filter((b) => b.closest('[inert]') === null).map((b) => b.textContent.trim()))
    assert.deepEqual(stillBusy, [], 'and nothing is busy any more')
  } finally {
    relay.setLatency(0)
  }
  await page.waitForTimeout(600)

  // 3. "Share again": "Stop sharing" is revealed above "Make a new link", which glides with what
  // follows it and is never drawn over the next section's heading.
  await page.getByRole('button', { name: 'Make a new link' }).scrollIntoViewIfNeeded()
  stop = await film([NEW, DETAILS])
  await page.getByRole('button', { name: 'Share again' }).click()
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 20000 })
  await page.waitForTimeout(600)
  const again = await stop()
  // (A button's text holds the words it says after a long wait as well.)
  assert.ok(again.reveals.some((t) => /^Stop sharing(Still sending…)?$/.test(t.trim())), `"Stop sharing" is revealed (${JSON.stringify(again.reveals)})`)
  assert.equal(over(again.frames, 'new', 'details'), 0, '"Make a new link" is never drawn over the Details heading')
  const pushed = travel(again.frames.map((f) => f.new?.[0] ?? null), again.frames.map((f) => f.t), again.glideMs)
  assert.ok(pushed.whole > 40 && pushed.glides, `"Make a new link" glides down for it (largest step ${pushed.step.toFixed(1)}px beyond its glide of ${pushed.whole}px)`)

  // 4. A new link that no server takes: the words say that the old link stays on, since it does.
  relay.pause()
  try {
    await page.getByRole('button', { name: 'Make a new link' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Make a new link' }).click()
    await page.getByText('New link not sent yet', { exact: true }).waitFor({ timeout: 20000 })
    await page.getByText('Hippo has not heard back from the sync servers yet. Until it has, the old link stays on.').waitFor()
  } finally {
    relay.resume()
  }
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 45000 })
  assert.equal(await page.getByText('New link not sent yet', { exact: true }).count(), 0)
})

/**
 * Presses, and waits for the toast that answers the press: one whose words were put in the page
 * after it (a new node each time a message is shown), not one that was there already, late
 * from the step before.
 */
async function pressForToast(page, press) {
  await page.evaluate(() => {
    for (const said of document.querySelectorAll('.toast__message')) said.__before = true
  })
  await press()
  await page.waitForFunction(
    () => {
      const said = document.querySelector('.toast:not(.is-leaving) .toast__message')
      return said !== null && said.__before !== true
    },
    null,
    { timeout: 8000 },
  )
}

/**
 * Every frame from now on: what `read` (a function, run in the page) returns. The stop function
 * gives the frames.
 */
async function eachFrame(page, read) {
  await page.evaluate((src) => {
    const read = new Function(`return (${src})`)()
    const frames = []
    const times = []
    const glides = new Set()
    window.__frames = frames
    window.__frameTimes = times
    window.__frameGlides = glides
    const look = () => {
      if (window.__frames !== frames) return
      frames.push(read())
      // (The frame's own time, which is the time the animations are drawn for.)
      times.push(Number(document.timeline.currentTime ?? performance.now()))
      // How long the glides take that script has started (what follows a part is moved so).
      for (const a of document.getAnimations()) {
        if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) glides.add(Number(a.effect?.getTiming().duration) || 0)
      }
      requestAnimationFrame(look)
    }
    look()
  }, read.toString())
  return async () => {
    const seen = await page.evaluate(() => {
      const frames = window.__frames
      window.__frames = null
      return { frames, times: window.__frameTimes, glides: [...window.__frameGlides] }
    })
    // (The frames, as before; when each was read goes with them, and how long the longest
    // glide took, for `glideOf`.)
    return Object.assign(seen.frames, { times: seen.times, glideMs: Math.max(0, ...seen.glides) })
  }
}

/** How far a value strays from its first reading over a run of frames. */
const strays = (values) => {
  const seen = values.filter((v) => v !== null && v !== undefined)
  return seen.length === 0 ? Number.NaN : Math.max(...seen.map((v) => Math.abs(v - seen[0])))
}

test('feel: a stop and "Share again" on a link part that the window\'s top cuts move nothing that is in view', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-cut', state)
  const { page } = u
  // A short window: the link part is taller than what is left under the hero.
  await page.setViewportSize({ width: 390, height: 520 })
  await page.goto(baseUrl)
  await skipSetup(page)
  for (const title of ['Lamp', 'Socks', 'Kettle', 'Kite', 'Mug']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Kites')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  await page.getByRole('checkbox', { name: 'Lamp' }).check()
  await page.getByRole('checkbox', { name: 'Kite' }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  const focused = () => page.evaluate(() => (document.activeElement?.querySelector('.label-swap__label:not([aria-hidden])') ?? document.activeElement)?.textContent?.trim())
  const stopIt = async () => {
    await page.getByRole('button', { name: 'Stop sharing' }).click()
    const yes = page.getByRole('dialog').getByRole('button', { name: 'Stop sharing' })
    await yes.waitFor()
    await page.waitForTimeout(500)
    return yes
  }

  // 1. A list's own link, with "Stop sharing" in the window and the link itself above it. The
  // stop takes the link away: the window goes with that, and the switch that is read stays.
  await page.getByText('Share on its own').click()
  await page.getByRole('button', { name: 'Make its own link' }).click()
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 20000 })
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: 'Stop sharing' }).evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - 200, behavior: 'instant' }))
  await page.waitForTimeout(400)
  const parts = () => {
    const top = (el) => (el && el.getClientRects().length > 0 ? el.getBoundingClientRect().top : null)
    const text = (sel, t) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().startsWith(t) && !e.closest('dialog'))
    return { y: window.scrollY, prices: top(text('label', 'Show prices')), manage: top(text('h2', 'Manage')), result: top(document.querySelector('[data-link-result]')), box: top(document.querySelector('input[readonly]')) }
  }
  let yes = await stopIt()
  const before = await page.evaluate(parts)
  assert.ok(before.box < 0 && before.prices > 0 && before.prices < 520, `the link is above the window and the switch is in it (${JSON.stringify(before)})`)
  let stop = await eachFrame(page, parts)
  await yes.click()
  await page.getByRole('button', { name: 'Share again' }).waitFor({ timeout: 30000 })
  await page.waitForTimeout(900)
  let frames = await stop()
  assert.ok(Math.abs(frames.at(-1).y - frames[0].y) > 20, `the window went with the link that left (${frames[0].y} to ${frames.at(-1).y})`)
  assert.ok(strays(frames.map((f) => f.prices)) <= 2, `the switch in view stays where it is (strays ${strays(frames.map((f) => f.prices))}px)`)
  assert.equal(await focused(), 'Share again')

  // 2. The wishlist's own page, at its end: the page keeps its length, so nothing is pushed.
  await page.goto(baseUrl + '#/list/main')
  await page.getByRole('button', { name: 'Share your wishlist' }).click()
  await page.locator('input[readonly]').first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(900)
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  await page.waitForTimeout(500)
  yes = await stopIt()
  stop = await eachFrame(page, parts)
  await yes.click()
  await page.getByRole('button', { name: 'Share again' }).waitFor({ timeout: 30000 })
  await page.waitForTimeout(900)
  frames = await stop()
  assert.ok(frames[0].manage > 0 && frames[0].manage < 520, `"Manage" is in the window (${frames[0].manage})`)
  assert.ok(strays(frames.map((f) => f.manage)) <= 2, `"Manage" stays where it is at the page's end (strays ${strays(frames.map((f) => f.manage))}px)`)
  assert.equal(await focused(), 'Share again')

  // 3. "Share again" with its button cut by the window's top, and the focus on it (it is where
  // the stop left it, and where a tap puts it). The button and the note above it go and the link
  // comes: the browser lays the page out as the focused button is taken away, half-way through.
  // What is read under it stays all the same.
  const againBtn = page.getByRole('button', { name: 'Share again' })
  await againBtn.evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top + 40, behavior: 'instant' }))
  await page.waitForTimeout(400)
  await againBtn.evaluate((el) => el.focus({ preventScroll: true }))
  stop = await eachFrame(page, parts)
  // (Not a pointer press: that would scroll the button into the window first.)
  await againBtn.evaluate((el) => el.click())
  await page.locator('input[readonly]').first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(900)
  frames = await stop()
  assert.ok(frames[0].result > 0 && frames[0].result < 520, `the words about the stop are in the window (${frames[0].result})`)
  assert.ok(frames.at(-1).y - frames[0].y > 20, `the window went with the link that came (${frames[0].y} to ${frames.at(-1).y})`)
  assert.ok(strays(frames.map((f) => f.manage)) <= 2, `what follows stays where it is (strays ${strays(frames.map((f) => f.manage))}px)`)
  assert.ok(strays(frames.map((f) => f.result)) <= 2, `the result is where the words about the stop were (strays ${strays(frames.map((f) => f.result))}px)`)
  assertNoProblems(u.problems)
  await u.context.close()
})

test('feel: a share that takes long says so in its own button, and nothing on the page moves for it', async ({ relay, baseUrl, state }) => {
  const { owner } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  const { page } = owner
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Slow boat')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  await page.getByRole('checkbox', { name: 'Reading lamp' }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await page.getByText('Share on its own').click()
  const own = page.getByRole('button', { name: 'Make its own link' })
  await own.waitFor()
  await page.waitForTimeout(400)
  relay.setLatency(6000)
  try {
    const stop = await eachFrame(page, () => {
      const prices = [...document.querySelectorAll('label')].find((e) => e.textContent.includes('Show prices'))
      const b = document.querySelector('button[aria-busy="true"]')
      const box = b?.getBoundingClientRect()
      return {
        at: performance.now(),
        prices: prices ? prices.getBoundingClientRect().top + window.scrollY : null,
        says: b ? (b.querySelector('.label-swap__label:not([aria-hidden])') ?? b).textContent.trim() : null,
        size: box ? `${Math.round(box.width)}x${Math.round(box.height)}` : null,
      }
    })
    await own.click()
    // Under the six seconds after which the first answer may change the page.
    await page.waitForTimeout(5700)
    const frames = await stop()
    const busy = frames.filter((f) => f.says !== null)
    assert.ok(busy.length > 0, 'the button is busy')
    assert.equal(busy[0].says, 'Make its own link')
    const late = busy.find((f) => f.says === 'Still sending…')
    assert.ok(late, `the button says that it is still sending (${[...new Set(busy.map((f) => f.says))].join(', ')})`)
    const after = late.at - busy[0].at
    assert.ok(after > 4000 && after < 5600, `after about five seconds (${Math.round(after)} ms)`)
    assert.deepEqual([...new Set(busy.map((f) => f.size))].length, 1, `the button keeps its size (${[...new Set(busy.map((f) => f.size))].join(', ')})`)
    assert.ok(strays(frames.map((f) => f.prices)) <= 0.5, `nothing under it moves (strays ${strays(frames.map((f) => f.prices))}px)`)
    // Said once, quietly, for a reader who does not see the button; no toast comes over the page.
    assert.match(await page.locator('[data-notify-quiet]').textContent(), /Still sending/)
    assert.equal(await page.locator('.toast').count(), 0, 'no toast for it')
  } finally {
    relay.setLatency(0)
  }
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 60000 })
})

test('feel: a link opened for the first time shows its wishes once, each at its place, and never the end of the page alone', async ({ browser, relay, baseUrl, state }) => {
  const { link } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  for (const latency of [40, 250]) {
    const u = await newUser(browser, relay, `mo-first-${latency}`, state)
    const { page } = u
    await page.goto(baseUrl)
    await skipSetup(page)
    relay.setLatency(latency)
    try {
      const stop = await eachFrame(page, () => {
        const top = (el) => (el && el.getClientRects().length > 0 ? Math.round((el.getBoundingClientRect().top + window.scrollY) * 2) / 2 : null)
        const shows = (el) => !!el && el.getClientRects().length > 0 && Number(getComputedStyle(el).opacity) > 0.01
        const cards = [...document.querySelectorAll('.giver-items > article')]
        return {
          hero: !!document.querySelector('.app-hero'),
          cards: cards.length,
          tops: cards.map(top).join(' '),
          intro: top(document.querySelector('.giver-intro')),
          waits: [...document.querySelectorAll('.skeleton')].some(shows),
          end: shows(document.querySelector('.giver-footer[aria-label]')),
        }
      })
      await page.evaluate((to) => (location.href = to), link)
      await page.locator('.giver-items > article').first().waitFor({ timeout: 20000 })
      await page.waitForTimeout(1200)
      const frames = await stop()
      assert.ok(frames.every((f) => f.hero), `the hero is there on every frame (latency ${latency})`)
      const from = frames.findIndex((f) => f.cards > 0)
      const shown = frames.slice(from)
      assert.equal(new Set(shown.map((f) => f.cards)).size, 1, `all the wishes come in one frame (latency ${latency}: ${[...new Set(shown.map((f) => f.cards))].join(', ')})`)
      assert.equal(new Set(shown.map((f) => f.tops)).size, 1, `and none of them changes place after that (latency ${latency}: ${[...new Set(shown.map((f) => f.tops))].join(' | ')})`)
      // (The words above them rise in, by the few pixels of any entrance, and are then still.)
      const intro = shown.map((f) => f.intro).filter((t) => t !== null)
      assert.ok(Math.max(...intro) - Math.min(...intro) <= 8.5 && intro.every((t, i) => i === 0 || t <= intro[i - 1]), `the words above them only rise into place (latency ${latency}: ${[...new Set(intro)].join(', ')})`)
      const alone = frames.filter((f) => f.end && f.cards === 0 && !f.waits).length
      assert.equal(alone, 0, `the end of the page is never shown by itself (latency ${latency}: ${alone} frames)`)
    } finally {
      relay.setLatency(0)
    }
    assertNoProblems(u.problems)
    await u.context.close()
  }
})

test('feel: on a first visit that no sync server answers, the placeholders fold away as the notice comes, and the end of the page glides to its place', async ({ browser, relay, baseUrl, state }) => {
  const { link } = need(state, 'mo', 'feel: sharing and copying are each confirmed once')
  const u = await newUser(browser, relay, 'mo-first-silent', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  relay.silence()
  try {
    await page.evaluate((to) => (location.href = to), link)
    await page.locator('[aria-label="Loading the list"]').waitFor({ timeout: 10000 })
    await page.waitForTimeout(3000)
    const read = () => {
      const top = (el) => (el && el.getClientRects().length > 0 ? el.getBoundingClientRect().top : null)
      return {
        y: window.scrollY,
        end: top(document.querySelector('.giver-footer[aria-label]')),
        notice: top(document.querySelector('main .app-banner')),
        waits: document.querySelector('[aria-label="Loading the list"]') !== null,
      }
    }
    const before = await page.evaluate(read)
    assert.ok(before.waits && before.notice === null && before.end !== null, `the placeholders wait, with the end of the page under them (${JSON.stringify(before)})`)
    const stop = await eachFrame(page, read)
    await page.getByText(/has not heard back/).first().waitFor({ timeout: 20000 })
    await page.waitForTimeout(900)
    const frames = await stop()
    const last = frames.at(-1)
    assert.ok(last.notice !== null && !last.waits, 'the notice stands where the placeholders were')
    const alone = frames.filter((f) => !f.waits && f.notice === null).length
    assert.equal(alone, 0, `the end of the page is at no moment alone on the sheet (${alone} frames)`)
    assert.ok(strays(frames.map((f) => f.y)) <= 1, 'the window stays')
    // The notice is shorter than the placeholders: the end of the page goes up to it in one
    // glide, with no step back (two glides on it, one for each part, showed the slower one
    // again when the quicker one was over).
    const { onTheWay, outside, step, glides } = glideOf(frames.map((f) => f.end), before.end, last.end, frames)
    assert.ok(Math.abs(last.end - before.end) > 20, `the end of the page has moved for it (${before.end} to ${last.end})`)
    assert.ok(glides, `and glided there (${onTheWay} frames on the way, ${outside}px outside its way, largest step ${step.toFixed(1)}px beyond its glide)`)
    const ends = frames.map((f) => f.end).filter((v) => v !== null)
    const back = Math.max(0, ...ends.slice(1).map((v, i) => (last.end < before.end ? v - ends[i] : ends[i] - v)))
    assert.ok(back <= 1 && outside <= 1, `on one way, with no step back (${back.toFixed(1)}px back, ${outside}px outside its way)`)
  } finally {
    relay.speak()
  }
  // The servers speak: the list takes the notice's place.
  await page.locator('.giver-items > article').first().waitFor({ timeout: 30000 })
  assertNoProblems(u.problems)
  await u.context.close()
})

test('feel: the line about a waiting gift turns round from where it is seen, and a label that comes on a card far up moves nothing in view', async ({ browser, relay, baseUrl, state }) => {
  const o = await newUser(browser, relay, 'mo-turn-o', state)
  await o.page.goto(baseUrl)
  await skipSetup(o.page)
  for (const title of ['Lamp', 'Socks', 'Kettle', 'Scarf', 'Mug', 'Kite', 'Puzzle', 'Book']) await addItem(o.page, baseUrl, { title, price: '12' })
  await o.page.goto(baseUrl + '#/list/main')
  await o.page.getByRole('button', { name: 'Share your wishlist' }).click()
  const box = o.page.locator('input[readonly]').first()
  await box.waitFor({ timeout: 20000 })
  const link = await box.inputValue()
  const u = await newUser(browser, relay, 'mo-turn', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 520 })
  await page.goto(baseUrl)
  await skipSetup(page)
  await page.goto(link)
  const cards = page.locator('.giver-items > article')
  await cards.first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(600)
  relay.pause()
  try {
    // Opened again while the servers are away, so that the notice about that comes as well.
    await page.reload()
    await cards.first().waitFor({ timeout: 20000 })
    await page.waitForTimeout(400)
    // 1. A gift on the first card that cannot go out. Its card gets a line saying so a moment
    // later, when the reader is at a card far down: that card stays where it is.
    await cards.first().getByRole('button', { name: "I'll get this" }).click()
    await page.waitForTimeout(300)
    await cards.nth(5).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(200)
    let stop = await eachFrame(page, () => ({ y: window.scrollY, card: document.querySelectorAll('.giver-items > article')[5].getBoundingClientRect().top, tall: document.querySelector('.giver-items > article').getBoundingClientRect().height }))
    const tall = await cards.first().evaluate((el) => el.getBoundingClientRect().height)
    await page.waitForFunction((tall) => document.querySelector('.giver-items > article').getBoundingClientRect().height > tall + 10, tall, { timeout: 15000 })
    await page.waitForTimeout(700)
    let frames = await stop()
    assert.ok(frames.at(-1).tall - frames[0].tall > 10, `the first card got its line (${frames[0].tall} to ${frames.at(-1).tall}px)`)
    assert.ok(strays(frames.map((f) => f.card)) <= 1, `the card that is read stays where it is (strays ${strays(frames.map((f) => f.card))}px)`)

    // 2. The notice that the servers are not reached comes above the list. The line at the end
    // of the window is shown while less than about half of that notice is in view.
    await page.getByText('Hippo cannot reach its sync servers').waitFor({ state: 'attached', timeout: 20000 })
    await page.waitForTimeout(700)
    const notice = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.unfold')].find((e) => e.textContent.includes('cannot reach'))
      const r = el.getBoundingClientRect()
      return { top: r.top + window.scrollY, height: r.height }
    })
    const showing = (share) => page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), Math.round(notice.top + notice.height * (1 - share)))
    await showing(0.2)
    await page.waitForTimeout(600)
    const line = () => {
      const lines = [...document.querySelectorAll('.giver-sending__line')]
      // (The frame's own time, which is the time the animations are drawn for; and each line's
      // curve and time, for how far it may go between two frames.)
      const clock = (l) => `${getComputedStyle(l).animationTimingFunction}|${Number.parseFloat(getComputedStyle(l).animationDuration) * 1000}`
      return { t: Math.round(Number(document.timeline.currentTime ?? performance.now())), seen: Math.max(0, ...lines.map((l) => Number(getComputedStyle(l).opacity))), state: lines.map((l) => (l.classList.contains('is-leaving') ? 'L' : 'S')).join(''), clocks: lines.map(clock) }
    }
    // Close to the half, either side of it: the line does not come and go.
    stop = await eachFrame(page, line)
    for (const share of [0.55, 0.45, 0.55, 0.45]) {
      await showing(share)
      await page.waitForTimeout(120)
    }
    frames = await stop()
    assert.equal(new Set(frames.map((f) => f.state)).size, 1, `the line keeps its state near the half (${[...new Set(frames.map((f) => f.state))].join(', ')})`)
    // Well past the half and back, quicker than the line's own animation (`--dur-exit`, 160ms):
    // it turns round from the opacity it has. An animation starts with the frame after the
    // change, so where frames come late (other pages open in the same browser) a turn after
    // 70ms can find the line where it started: the stay is then made longer, still short of the
    // animation, until a turn was caught on the way.
    let turns = 0
    let midway = 0
    let jump = 0
    let at = ''
    let trace = ''
    for (const stay of [70, 100, 125]) {
      stop = await eachFrame(page, line)
      for (let round = 0; round < 4; round++) {
        await showing(0.85)
        await page.waitForTimeout(stay)
        await showing(0.15)
        await page.waitForTimeout(stay)
      }
      await page.waitForTimeout(500)
      frames = await stop()
      // The most the line's opacity may change in a stretch of time: what the quickest of its
      // animations (as the page gives their curves and times) covers in it.
      const clocks = [...new Set(frames.flatMap((f) => f.clocks))].map((c) => c.split('|')).filter(([, ms]) => Number(ms) > 0)
      const most = (ms) => Math.max(0, ...clocks.map(([curve, whole]) => mostOfWay(ms / Number(whole), curveOf(curve))))
      for (let i = 1; i < frames.length; i++) {
        // Every pair of frames, not only the two about a turn: a line that turned and then
        // dropped a frame later has jumped as well. A frame that came late is not read as a jump.
        const ms = Math.max(FRAME_MS, frames[i].t - frames[i - 1].t)
        const over = Math.abs(frames[i].seen - frames[i - 1].seen) - most(ms)
        if (over > jump) at = `${frames[i - 1].seen.toFixed(2)} to ${frames[i].seen.toFixed(2)} in ${Math.round(ms)}ms`
        jump = Math.max(jump, over)
        if (frames[i].state === frames[i - 1].state) continue
        turns += 1
        if (frames[i - 1].seen > 0.05 && frames[i - 1].seen < 0.95) midway += 1
      }
      trace = frames.map((f) => `${f.t - frames[0].t}:${f.state || '-'}${f.seen.toFixed(2)}`).join(' ')
      if (midway >= 2) break
    }
    assert.ok(turns >= 2 && midway >= 1, `the line turned round while it was coming or going (${midway} of ${turns} turns: ${trace})`)
    assert.ok(jump <= 0.2, `and went on from the opacity it had, in every frame (${at}; ${midway} of ${turns} turns midway)`)
  } finally {
    relay.resume()
  }
  await u.context.close()
  await o.context.close()
})

/**
 * A value that goes from `from` to `to` over frames: how many frames show it on the way, how far
 * it ever is outside the two, and its largest step that the glide does not account for
 * (`largestStep`, with the frames' times and how long their glide takes). `glides`: it is seen
 * on the way, stays between its two ends, and no step is a jump.
 */
const glideOf = (values, from, to, frames) => {
  const lo = Math.min(from, to)
  const hi = Math.max(from, to)
  const onTheWay = values.filter((v) => v > lo + 2 && v < hi - 2).length
  const outside = Math.max(0, ...values.map((v) => Math.max(lo - v, v - hi)))
  const step = largestStep(values, frames.times, { whole: hi - lo, ms: frames.glideMs })
  return { onTheWay, outside, step, glides: onTheWay >= 1 && outside <= 1 && step <= noJump(hi - lo) }
}

test('feel: a wish taken off a list moves nothing above its row, the rows after it glide, and no line comes and goes for the send', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-rows', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  for (const title of ['Lamp', 'Socks', 'Kettle', 'Kite', 'Mug', 'Book', 'Pen', 'Cup']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Kites')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of ['Lamp', 'Kite', 'Socks', 'Kettle', 'Mug', 'Pen', 'Cup']) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await transitionDone(page)
  // With a link of its own, so that the first change's result has a link's box to leave: it is
  // said in the page's status line from then on, in the same commit in which the row goes.
  await page.getByText('Share on its own').click()
  await page.getByRole('button', { name: 'Make its own link' }).click()
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 20000 })
  await page.waitForTimeout(1200)

  const read = () => {
    const rows = {}
    for (const x of document.querySelectorAll('.list-editor__wishes li button[aria-label^="Take "]')) if (x.getClientRects().length > 0) rows[x.getAttribute('aria-label')] = x.closest('li').getBoundingClientRect().top
    const words = document.querySelector('main')?.textContent ?? ''
    return { rows, said: ['Updating', 'Everything was already up to date.', 'Not sent'].filter((w) => words.includes(w)).join(', '), focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName }
  }
  // (The row is taken out when its change is stored: on a busy machine that can take longer
  // than the frames that are watched after it.)
  const rowGone = (name) => page.waitForFunction((name) => ![...document.querySelectorAll('.list-editor__wishes li button[aria-label^="Take "]')].some((x) => x.getClientRects().length > 0 && x.getAttribute('aria-label') === name), name, { timeout: 8000 })
  /** Takes the `n`th wish off and checks every frame from the press until 1.5 s after the row is gone. */
  const takeOff = async (where, n, key = false) => {
    const before = await page.evaluate(read)
    const names = Object.keys(before.rows)
    const x = page.getByRole('button', { name: names[n], exact: true })
    const stop = await eachFrame(page, read)
    if (key) {
      await x.focus()
      await page.keyboard.press('Enter')
    } else await x.click()
    await rowGone(names[n])
    await page.waitForTimeout(1500)
    const frames = await stop()
    const last = frames.at(-1)
    assert.ok(!(names[n] in last.rows), `${where}: the wish is off the list (${names[n]})`)
    for (const name of names.slice(0, n)) {
      const off = strays(frames.map((f) => f.rows[name]))
      assert.ok(off <= 1, `${where}: a row above the one that went stays where it is (${name} strays ${off}px)`)
    }
    const pitch = before.rows[names[n + 1]] - before.rows[names[n]]
    for (const name of names.slice(n + 1)) {
      const tops = frames.map((f) => f.rows[name])
      const { onTheWay, outside, step, glides } = glideOf(tops, before.rows[name], before.rows[name] - pitch, frames)
      assert.ok(Math.abs(last.rows[name] - (before.rows[name] - pitch)) <= 1, `${where}: a row after it ends one row up (${name}: ${before.rows[name]} to ${last.rows[name]}, a row is ${pitch}px)`)
      assert.ok(glides, `${where}: and glides there (${name}: ${onTheWay} frames on the way, ${outside}px outside its way, largest step ${step.toFixed(1)}px beyond its glide)`)
    }
    assert.deepEqual([...new Set(frames.map((f) => f.said))], [''], `${where}: no line comes for the send, and it is not called "already up to date" or "not sent"`)
    assert.equal(last.focus, names[n + 1], `${where}: focus is on the next row's button`)
  }

  // At the end of the page: the page gets shorter, and keeps its length so that the window stays.
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  await page.waitForTimeout(600)
  await takeOff('at the end of the page', 1)
  // Mid page, in a short window.
  await page.setViewportSize({ width: 390, height: 480 })
  await page.locator('.list-editor__wishes li').nth(1).evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - 150, behavior: 'instant' }))
  await page.waitForTimeout(600)
  await takeOff('mid page', 1)
  // By keyboard, a moment after the press before (the send in the background may take this one).
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  await page.waitForTimeout(600)
  await takeOff('by keyboard', 1, true)
  await takeOff('at once after it', 0)
  assertNoProblems(u.problems)
  await u.context.close()
})

test('feel: a change puts no result on the page: nothing moves for it, and its words come in one toast', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-status', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 520 })
  await page.goto(baseUrl)
  await skipSetup(page)
  for (const title of ['Lamp', 'Socks', 'Kettle', 'Kite']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/main')
  await transitionDone(page)
  await page.getByRole('button', { name: 'Share your wishlist' }).click()
  await page.locator('input[readonly]').first().waitFor({ timeout: 20000 })
  await page.waitForTimeout(800)
  // Opened again: the page shows no result of the share.
  const open = async () => {
    await page.reload()
    await page.getByRole('button', { name: 'Choose wishes' }).waitFor()
    await page.waitForTimeout(1000)
  }
  const read = () => {
    const top = (el) => (el && el.getClientRects().length > 0 ? el.getBoundingClientRect().top : null)
    const label = (t) => [...document.querySelectorAll('label')].find((e) => e.textContent.trim().startsWith(t))
    const toasts = [...document.querySelectorAll('.toast:not(.is-leaving) .toast__message')].map((e) => e.textContent.trim())
    return {
      y: window.scrollY,
      results: document.querySelectorAll('.list-editor__share .app-banner, [data-link-result]').length,
      toasts,
      prices: top(label('Show prices')),
      notes: top(label('Show notes')),
      wishes: top(document.querySelector('.list-editor__wishes')),
    }
  }
  const SENT = /Friends will see the update\.$/
  const change = async (name, parts) => {
    const before = await page.evaluate(read)
    assert.equal(before.results, 0, 'a page that was opened again shows no result')
    const stop = await eachFrame(page, read)
    await page.getByRole('switch', { name }).evaluate((el) => el.click())
    await page.locator('.toast:not(.is-leaving) .toast__message', { hasText: SENT }).waitFor({ timeout: 15000 })
    await page.waitForTimeout(900)
    const frames = await stop()
    // No line comes under the link or in the status line, at the press or a moment later.
    assert.equal(Math.max(...frames.map((f) => f.results)), 0, 'no result is put on the page for a change')
    assert.ok(strays(frames.map((f) => f.y)) <= 1, `the window stays (strays ${strays(frames.map((f) => f.y))}px)`)
    for (const part of parts) assert.ok(strays(frames.map((f) => f[part])) <= 1, `nothing on the page moves for the change (${part} strays ${strays(frames.map((f) => f[part]))}px)`)
    // The change is confirmed once, in its own words.
    const said = [...new Set(frames.flatMap((f) => f.toasts))]
    assert.equal(said.length, 1, `one toast (${JSON.stringify(said)})`)
    assert.match(said[0], SENT)
    assert.ok(Math.max(...frames.map((f) => f.toasts.length)) === 1, 'and never two at a time')
  }

  // 1. With the link's part in view.
  await open()
  await change(/Show prices/, ['prices', 'notes', 'wishes'])

  // 2. With the link's part above the window.
  await open()
  await page.getByRole('switch', { name: /Show notes/ }).evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - 120, behavior: 'instant' }))
  await page.waitForTimeout(500)
  await change(/Show notes/, ['notes', 'wishes'])
  assertNoProblems(u.problems)
  await u.context.close()
})

test('feel: at 200% text a wish taken off at the page\'s end moves nothing above its row, and no button is taller for a label it does not show', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-rows-200', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  const titles = ['Lamp', 'Socks', 'Kettle', 'Kite', 'Mug', 'Book', 'Pen', 'Cup', 'Hat', 'Scarf']
  for (const title of titles) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Kites')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of titles) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await transitionDone(page)
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  // (The link's part draws its buttons once the list is read.)
  await page.locator('button .label-swap[data-fit]').first().waitFor({ timeout: 15000 })
  await page.waitForTimeout(800)

  // A button whose words change while it is busy holds both labels. The one that does not show
  // is laid out at its own width: in the width of the shorter one it would wrap, and make the
  // button a line taller than a button with the same words alone.
  const tall = await page.evaluate(() => {
    const swapping = [...document.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0 && b.querySelector('.label-swap[data-fit]'))
    return swapping.map((b) => {
      const labels = [...b.querySelectorAll('.label-swap__label')]
      const lines = (el) => Math.round(el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight))
      return { name: labels[0].textContent, shown: lines(labels[0]), other: lines(labels[1]) }
    })
  })
  assert.ok(tall.length > 0, 'the page has a button whose words change while it is busy')
  for (const b of tall) assert.ok(b.other <= Math.max(1, b.shown), `"${b.name}": the label that does not show takes no more lines than the one that shows (${b.other} against ${b.shown})`)

  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  await page.waitForTimeout(600)
  const read = () => {
    const rows = {}
    for (const x of document.querySelectorAll('.list-editor__wishes li button[aria-label^="Take "]')) if (x.getClientRects().length > 0) rows[x.getAttribute('aria-label')] = x.closest('li').getBoundingClientRect().top
    return { y: window.scrollY, rows }
  }
  // Six in a row, by keyboard: the page keeps its length each time, so the window stays.
  for (let i = 0; i < 6; i++) {
    const before = await page.evaluate(read)
    const names = Object.keys(before.rows)
    const stop = await eachFrame(page, read)
    await page.getByRole('button', { name: names[1], exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction((name) => ![...document.querySelectorAll('.list-editor__wishes li button[aria-label^="Take "]')].some((x) => x.getClientRects().length > 0 && x.getAttribute('aria-label') === name), names[1], { timeout: 8000 })
    await page.waitForTimeout(900)
    const frames = await stop()
    assert.ok(!(names[1] in frames.at(-1).rows), `the wish is off the list (${names[1]})`)
    assert.ok(strays(frames.map((f) => f.y)) <= 1, `${names[1]}: the window stays (strays ${strays(frames.map((f) => f.y))}px)`)
    assert.ok(strays(frames.map((f) => f.rows[names[0]])) <= 1, `${names[1]}: the row above it stays where it is (strays ${strays(frames.map((f) => f.rows[names[0]]))}px)`)
  }
  await u.context.close()
})

test('feel: the wishlist\'s part of a list\'s page folds away and comes back, and "Share on its own" opens and closes, while what follows glides', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-parts', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  for (const title of ['Lamp', 'Socks', 'Kettle']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Kites')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of ['Lamp', 'Socks']) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await transitionDone(page)
  await page.waitForTimeout(800)
  const read = () => {
    const top = (el) => (el && el.getClientRects().length > 0 ? el.getBoundingClientRect().top : null)
    return { y: window.scrollY, details: top(document.querySelector('#details-title')), wishes: top(document.querySelector('.list-editor__wishes')) }
  }
  const onWishlist = page.getByRole('switch', { name: /Show on your wishlist/ })
  const own = page.getByRole('button', { name: 'Share on its own' })
  // Each press changes the height of a part above "Details" and the wishes: both glide to their
  // new place (the wishlist is not shared here, which is where the part used to jump).
  for (const [what, press, way] of [
    ['"Show on your wishlist" off', () => onWishlist.evaluate((el) => el.click()), -1],
    ['"Show on your wishlist" on', () => onWishlist.evaluate((el) => el.click()), 1],
    ['"Share on its own" opened', () => own.click(), 1],
    ['"Share on its own" closed', () => own.click(), -1],
  ]) {
    const before = await page.evaluate(read)
    const stop = await eachFrame(page, read)
    await press()
    await page.waitForTimeout(900)
    const frames = await stop()
    const last = frames.at(-1)
    assert.ok(strays(frames.map((f) => f.y)) <= 1, `${what}: the window stays (strays ${strays(frames.map((f) => f.y))}px)`)
    for (const part of ['details', 'wishes']) {
      const { onTheWay, outside, step, glides } = glideOf(frames.map((f) => f[part]), before[part], last[part], frames)
      assert.ok((last[part] - before[part]) * way > 40, `${what}: what follows has moved for it (${part}: ${before[part]} to ${last[part]})`)
      assert.ok(glides, `${what}: and glided there (${part}: ${onTheWay} frames on the way, ${outside}px outside its way, largest step ${step.toFixed(1)}px beyond its glide)`)
    }
  }
  assert.equal(await own.getAttribute('aria-expanded'), 'false')

  // With the wishlist shared the part holds the link's box. Turned off, the part is wiped out
  // with the box in it: the box is not taken away a frame before (the stored list and its place
  // on the wishlist change one after the other), which left a blank band to close.
  await page.getByRole('button', { name: 'Share this list' }).click()
  await page.locator('.list-editor__share > .unfold input[readonly]').waitFor({ timeout: 30000 })
  await page.waitForTimeout(1200)
  await page.evaluate(() => window.scrollTo(0, 0))
  const readPart = () => {
    const top = (el) => (el && el.getClientRects().length > 0 ? el.getBoundingClientRect().top : null)
    const part = document.querySelector('.list-editor__share > .unfold')
    return { y: window.scrollY, shown: !part.hidden, leaving: part.classList.contains('is-leaving'), box: part.querySelector('input[readonly]') !== null, details: top(document.querySelector('#details-title')) }
  }
  const before = await page.evaluate(readPart)
  const stop = await eachFrame(page, readPart)
  await onWishlist.evaluate((el) => el.click())
  await page.waitForTimeout(900)
  const frames = await stop()
  const leaving = frames.filter((f) => f.leaving).length
  assert.ok(leaving >= 3, `shared, the part folds away (${leaving} frames leaving)`)
  const emptied = frames.filter((f) => f.shown && !f.box).length
  assert.equal(emptied, 0, `and holds the link's box until it is gone (${emptied} frames shown without it)`)
  const glided = glideOf(frames.map((f) => f.details), before.details, frames.at(-1).details, frames)
  assert.ok(before.details - frames.at(-1).details > 100, `what follows has moved up for it (${before.details} to ${frames.at(-1).details})`)
  assert.ok(glided.glides, `and glided there (${glided.onTheWay} frames on the way, ${glided.outside}px outside its way, largest step ${glided.step.toFixed(1)}px beyond its glide)`)

  // The same on a page that was opened again, which shows no result, with servers that answer
  // late: the change puts no result line on the page when it is sent. (A line that came then,
  // some hundreds of milliseconds after the fold, moved what follows back down the way it came.)
  await onWishlist.evaluate((el) => el.click())
  await page.locator('.list-editor__share > .unfold input[readonly]').waitFor({ timeout: 30000 })
  await page.waitForTimeout(1200)
  await page.reload()
  await page.locator('.list-editor__share > .unfold input[readonly]').waitFor({ timeout: 30000 })
  await page.waitForTimeout(800)
  const readLines = () => ({ ...readPart(), lines: document.querySelectorAll('.list-editor__share > .app-banner, .list-editor__share > .app-note, .list-editor__share > [role="status"]:not(:empty)').length })
  relay.setLatency(300)
  try {
    const rest = await page.evaluate(readPart)
    const stopLate = await eachFrame(page, `(() => { const readPart = ${readPart}; return (${readLines})() })`)
    await onWishlist.evaluate((el) => el.click())
    await page.waitForTimeout(1600)
    const late = await stopLate()
    const end = late.at(-1).details
    assert.ok(rest.details - end > 100, `opened again, what follows has moved up for it (${rest.details} to ${end})`)
    const back = Math.max(0, ...late.map((f) => (f.details === null ? 0 : end - f.details)))
    assert.ok(back <= 1, `and is never further up than where it ends: nothing comes a moment later to move it back down (${back.toFixed(1)}px)`)
    const lines = Math.max(...late.map((f) => f.lines))
    assert.equal(lines, 0, 'no result line comes for the switch')
  } finally {
    relay.setLatency(0)
  }
  assertNoProblems(u.problems)
  await u.context.close()
})

test('feel: on a shared list, focus never falls to the page after a first share, "Make a new link" does not move under the finger, a toast leaves the pressed switch clear, and a deleted list is left at once', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-press', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  for (const title of ['Lamp', 'Socks', 'Mug']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Kites')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of ['Lamp', 'Socks', 'Mug']) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await transitionDone(page)
  await page.getByText('Share on its own').click()
  await page.getByRole('button', { name: 'Make its own link' }).waitFor()
  await page.waitForTimeout(400)

  // Every frame from now on: what has focus, where the named button is, what the page says.
  const watch = (name) =>
    page.evaluate((name) => {
      const seen = { on: true, frames: [] }
      window.__press = seen
      const t0 = performance.now()
      const look = () => {
        if (!seen.on) return
        const at = document.activeElement
        const button = name === null ? null : [...document.querySelectorAll('main button')].find((b) => b.textContent.trim().startsWith(name) && b.closest('[inert], .ghost') === null)
        seen.frames.push({
          t: Math.round(performance.now() - t0),
          nowhere: document.querySelector('dialog[open]') === null && (at === null || at === document.body || at.closest('[inert]') !== null),
          heading: at?.tagName === 'H1',
          top: button ? Math.round(button.getBoundingClientRect().top * 10) / 10 : null,
          notFound: document.body.textContent.includes('Not found.'),
          hash: location.hash,
          toast: document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent ?? '',
          sending: [...document.querySelectorAll('main .held-swap [role="status"]')].some((e) => e.closest('[inert]') === null && e.textContent.includes('Sending the new link')),
        })
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, name)
  const watched = () => page.evaluate(() => ((window.__press.on = false), window.__press.frames))

  // 1. A first share on a slow connection: the button that was pressed is busy, then the link's
  // "Copy link" has focus. In no frame between is focus on the page as a whole.
  relay.setLatency(300)
  try {
    await watch(null)
    // (And what the link's box shows of itself while the pressed button's copy fades: the
    // field, which comes where the button was, and "Copy link", which comes under it.)
    await page.evaluate(() => {
      const seen = { on: true, frames: [] }
      window.__first = seen
      const main = document.querySelector('main')
      const strength = (el) => {
        let o = 1
        for (let e = el; e && e !== main; e = e.parentElement) o *= Number(getComputedStyle(e).opacity)
        return o
      }
      const look = () => {
        if (!seen.on) return
        const copy = document.querySelector('.ghost[data-share-start]')
        const field = [...main.querySelectorAll('input')].find((i) => i.readOnly && i.closest('[inert]') === null) ?? null
        const button = main.querySelector('[data-share-copy]')
        if (copy !== null && field !== null && button !== null) {
          const at = (el) => el.getBoundingClientRect()
          seen.frames.push({
            copy: Number(getComputedStyle(copy).opacity),
            field: strength(field),
            button: strength(button),
            fieldUnder: at(field).bottom > at(copy).top + 2 && at(field).top < at(copy).bottom - 2,
            buttonUnder: at(button).bottom > at(copy).top + 2 && at(button).top < at(copy).bottom - 2,
          })
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    await page.getByRole('button', { name: 'Make its own link' }).click()
    await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 30000 })
    await page.waitForTimeout(700)
    const frames = await watched()
    assert.deepEqual(frames.filter((f) => f.nowhere).map((f) => f.t), [], 'focus is on something that can be used in every frame of a first share')
    assert.deepEqual(frames.filter((f) => f.heading).map((f) => f.t), [], 'and never on the page\'s heading on its way from the button to the link')
    assert.ok(await page.locator('[data-share-copy]').first().evaluate((el) => el === document.activeElement), 'and ends on "Copy link"')
    // The pressed button's copy holds back what comes under it, and nothing else: the field
    // waits until the copy is weak, while "Copy link", which is clear of the copy, comes with
    // the box as it unfolds (held back as well, the box would be a band of nothing under the
    // copy while the page makes room for it).
    const first = await page.evaluate(() => ((window.__first.on = false), window.__first.frames))
    const told = first.map((f) => `${f.copy.toFixed(2)}:${f.field.toFixed(2)}/${f.button.toFixed(2)}`).join(' ')
    assert.ok(first.length >= 2, `the button's copy is seen over the link's box while it fades (${first.length} frames)`)
    assert.ok(first.every((f) => f.fieldUnder && !f.buttonUnder), 'the field is where the button was, and "Copy link" is clear of it')
    assert.deepEqual(first.filter((f) => f.copy > 0.5 && f.field > 0.5).length, 0, `the field is not read through the copy (copy:field/button per frame: ${told})`)
    assert.deepEqual(first.filter((f) => f.copy <= 0.45 && f.button < 0.6).length, 0, `"Copy link" has not waited for the copy: it is there when the copy is weak (${told})`)
    assert.ok(first.some((f) => f.button > f.field + 0.3), `it comes before the field does (${told})`)
  } finally {
    relay.setLatency(0)
  }
  await page.waitForTimeout(600)

  // 2. "Make a new link" on a slow connection: what was said of the old link gives way to
  // "Sending the new link…" and then to the new result in a place that keeps its height, so the
  // button that was pressed (it is below that place) is where it was in every frame.
  relay.setLatency(400)
  try {
    const fresh = page.getByRole('button', { name: 'Make a new link' })
    await fresh.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    const before = await page.getByRole('textbox', { name: 'Link on its own' }).inputValue()
    await fresh.click()
    const sheet = page.getByRole('dialog', { name: 'Make a new link?' })
    await sheet.waitFor()
    await watch('Make a new link')
    await sheet.getByRole('button', { name: /new link/i }).click()
    await page.waitForFunction((old) => { const now = document.querySelector('main input[readonly]')?.value; return now !== undefined && now !== old }, before, { timeout: 30000 })
    await page.waitForTimeout(1500)
    const frames = await watched()
    const tops = [...new Set(frames.map((f) => f.top).filter((t) => t !== null))]
    assert.ok(frames.some((f) => f.sending), 'the page says the new link is being sent')
    assert.ok(frames.every((f) => f.top !== null), 'the button is there in every frame')
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `"Make a new link" does not move while its link is sent and answered (seen at ${tops.join(', ')})`)
    assert.deepEqual(frames.filter((f) => f.nowhere || f.heading).map((f) => f.t), [], 'and focus is never on the page as a whole, or on its heading')
  } finally {
    relay.setLatency(0)
  }
  await page.evaluate(() => document.querySelector('.toast__close')?.click())
  await page.waitForTimeout(600)

  // 3. A switch that is where a toast comes: the toast about its change is put above the row
  // (and the rows next to it), so a second press lands on the switch and not on the toast.
  await page.setViewportSize({ width: 360, height: 640 })
  await page.waitForTimeout(300)
  const prices = page.getByRole('switch', { name: /Show prices/ })
  for (const offset of [0, -60, 60]) {
    await page.evaluate(() => document.querySelector('.toast__close')?.click())
    await page.waitForTimeout(400)
    // (The toast's own place is about 112 to 176 px above the window's end.)
    await prices.evaluate((el, y) => {
      const r = el.closest('label').getBoundingClientRect()
      window.scrollBy({ top: r.top + r.height / 2 - y, behavior: 'instant' })
    }, 640 - 144 + offset)
    await page.waitForTimeout(200)
    const row = await prices.evaluate((el) => {
      const r = el.closest('label').getBoundingClientRect()
      return { top: r.top, bottom: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await pressForToast(page, () => page.mouse.click(row.x, row.y))
    await page.waitForTimeout(500)
    const seen = await page.evaluate(({ x, y }) => {
      const t = document.querySelector('.toast:not(.is-leaving)').getBoundingClientRect()
      const hit = document.elementFromPoint(x, y)
      return { top: t.top, bottom: t.bottom, onToast: hit?.closest('.toast') != null, onRow: hit?.closest('label.switch') != null }
    }, row)
    assert.ok(seen.bottom <= row.top || seen.top >= row.bottom, `the toast (${Math.round(seen.top)} to ${Math.round(seen.bottom)}) is clear of the pressed row (${Math.round(row.top)} to ${Math.round(row.bottom)}), offset ${offset}`)
    assert.ok(seen.onRow && !seen.onToast, 'a second press at the same place lands on the switch')
    assert.ok(seen.top >= 0, 'and the toast is in the window')
  }
  await page.evaluate(() => document.querySelector('.toast__close')?.click())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(400)

  // 4. Deleting the shared list on a slow connection: the page is left with the press, for the
  // lists, with the words about it. Its link is cut off behind that, and the page never says
  // "Not found" of a list the person has just deleted.
  relay.setLatency(3000)
  try {
    const del = page.getByRole('button', { name: 'Delete list' })
    await del.scrollIntoViewIfNeeded()
    await del.click()
    const sheet = page.getByRole('dialog', { name: 'Delete this list?' })
    await sheet.waitFor()
    await watch(null)
    await page.evaluate(() => document.addEventListener('click', () => (window.__press.pressed = window.__press.frames.at(-1)?.t ?? 0), { capture: true, once: true }))
    await sheet.getByRole('button', { name: 'Delete list' }).click()
    await page.waitForURL((url) => url.hash === '#/lists')
    // (Watched while the servers answer the cut-off, one send after the other, for a quarter of a minute after the press.)
    await page.waitForTimeout(15000)
    const pressed = await page.evaluate(() => window.__press.pressed)
    const frames = (await watched()).filter((f) => f.t >= pressed)
    assert.deepEqual(frames.filter((f) => f.notFound).map((f) => f.t), [], 'the page never says "Not found"')
    const left = frames.find((f) => f.hash === '#/lists')
    const said = frames.find((f) => f.toast.startsWith('Deleted Kites.'))
    // (The servers answer after three seconds. A slow device takes some hundred ms to leave.)
    assert.ok(left && left.t - pressed < 1500, `the page is left with the press, not with the servers' answer (${left ? left.t - pressed : 'never'} ms)`)
    assert.ok(said && said.t - pressed < 1500, `and the words come with it (${said ? said.t - pressed : 'never'} ms)`)
    assert.equal(await page.getByText('Kites', { exact: true }).count(), 0, 'the list is not among the lists')
    // The servers are slow, and they answer: nothing is said of the link that would have to
    // be taken back when they have (the cut-off is answered some seconds after the press).
    assert.ok(frames.at(-1).t - pressed > 13500, 'watched for long enough')
    assert.deepEqual([...new Set(frames.map((f) => f.toast).filter((t) => t !== ''))], ['Deleted Kites. Wishes stay in your wishlist.'], 'a slow connection that answers gets the one message')
  } finally {
    relay.setLatency(0)
  }
  assertNoProblems(u.problems)
  await u.context.close()
})

test('feel: focus the person put on the page stays there when a failed share goes through and when a slow send ends, "Make a new link" with nothing said moves its button once, a stopped link\'s copy is never read through what replaces it, a toast is clear of the pressed row at 200% text, a delete that no server answers says so, and the delete of a list that was never out says nothing of a link', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'mo-after', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  for (const title of ['Lamp', 'Socks', 'Mug']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Boats')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of ['Lamp', 'Socks', 'Mug']) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await transitionDone(page)
  await page.getByText('Share on its own').click()
  await page.getByRole('button', { name: 'Make its own link' }).waitFor()
  await page.waitForTimeout(400)
  const link = page.getByRole('textbox', { name: 'Link on its own' })

  // 1. A share that no sync server takes, by keyboard: focus is on "Try again". The person then
  // clicks on the page's text, so focus is on nothing. When the link goes out by itself and
  // takes the button's place, focus is left where the person put it: not moved to the heading.
  relay.pause()
  try {
    await page.getByRole('button', { name: 'Make its own link' }).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.matches('[data-share-retry]') === true, null, { timeout: 30000 })
    const text = await page.getByRole('heading', { name: 'Sharing' }).first().boundingBox()
    await page.mouse.click(text.x + 5, text.y + text.height / 2)
    await page.waitForTimeout(100)
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'BODY', 'a click on text leaves focus on the page')
    await page.evaluate(() => {
      const seen = { on: true, tags: [] }
      window.__focus = seen
      const look = () => {
        if (!seen.on) return
        const tag = document.activeElement?.tagName ?? 'none'
        if (seen.tags.at(-1) !== tag) seen.tags.push(tag)
        requestAnimationFrame(look)
      }
      look()
    })
    relay.resume()
    await link.waitFor({ timeout: 60000 })
    await page.waitForTimeout(1200)
    assert.deepEqual(await page.evaluate(() => ((window.__focus.on = false), window.__focus.tags)), ['BODY'], 'focus is where the person put it in every frame while the link takes the button\'s place')
  } finally {
    relay.resume()
  }

  // 2. "Make a new link" on a slow connection with nothing said of the link (the page was
  // opened anew): no line comes for the send, the pressed button is busy, and it moves once,
  // when the result comes.
  await page.reload()
  await link.waitFor({ timeout: 30000 })
  await transitionDone(page)
  await page.waitForTimeout(800)
  relay.setLatency(400)
  try {
    const fresh = page.getByRole('button', { name: 'Make a new link' })
    await fresh.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    const before = await link.inputValue()
    await fresh.click()
    const sheet = page.getByRole('dialog', { name: 'Make a new link?' })
    await sheet.waitFor()
    await page.evaluate(() => {
      const seen = { on: true, frames: [] }
      window.__fresh = seen
      const t0 = performance.now()
      const look = () => {
        if (!seen.on) return
        const button = [...document.querySelectorAll('main button')].find((b) => b.textContent.trim().startsWith('Make a new link') && b.closest('[inert], .ghost') === null)
        seen.frames.push({
          t: Math.round(performance.now() - t0),
          top: button ? Math.round(button.getBoundingClientRect().top) : null,
          busy: button?.getAttribute('aria-busy') === 'true',
          line: [...document.querySelectorAll('main [role="status"]')].some((e) => e.closest('[inert]') === null && e.textContent.includes('Sending the new link')),
        })
        requestAnimationFrame(look)
      }
      look()
    })
    await sheet.getByRole('button', { name: /new link/i }).click()
    await page.waitForFunction((old) => { const now = document.querySelector('main input[readonly]')?.value; return now !== undefined && now !== old }, before, { timeout: 30000 })
    await page.waitForFunction(() => document.querySelector('main button[aria-busy="true"]') === null, null, { timeout: 30000 })
    await page.waitForTimeout(1200)
    const frames = await page.evaluate(() => ((window.__fresh.on = false), window.__fresh.frames))
    // A move: frames in which the button's place changes, with no rest of 300 ms between them.
    const moves = []
    for (let i = 1; i < frames.length; i++) {
      if (frames[i].top === frames[i - 1].top) continue
      if (moves.length === 0 || frames[i].t - moves.at(-1).to > 300) moves.push({ from: frames[i - 1].top, at: frames[i].t, to: frames[i].t })
      else moves.at(-1).to = frames[i].t
    }
    assert.ok(frames.every((f) => f.top !== null), 'the button is there in every frame')
    assert.ok(frames.some((f) => f.busy), 'the pressed button is busy while the link is sent')
    assert.ok(!frames.some((f) => f.line), 'no line comes for the send where nothing was said')
    assert.ok(moves.length <= 1, `the button moves once, for the result (${moves.map((m) => `${m.at}–${m.to} ms`).join(', ')})`)
    const busyUntil = frames.findLast((f) => f.busy).t
    assert.ok(moves.length === 0 || moves[0].at >= busyUntil - 100, `and not before the send is over (moved at ${moves[0]?.at} ms, busy until ${busyUntil} ms)`)
  } finally {
    relay.setLatency(0)
  }
  await page.evaluate(() => document.querySelector('.toast__close')?.click())
  await page.waitForTimeout(600)

  // 3. "Stop sharing": the link's box leaves a copy that fades, and what takes its place comes
  // after it. In no frame is the copy strong (above half) over text that can be read (above
  // half): with the box's top in the window, and with it above the window's top, where the page
  // comes down in the window and what was above the box is where the box's top was.
  // (`words`: of the copies that are there, the one with these words in it.)
  const watchCopy = (words = '') =>
    page.evaluate((words) => {
    const seen = { on: true, frames: [] }
    window.__copy = seen
    const strength = (el, stop) => {
      let o = 1
      for (let e = el; e && e !== stop; e = e.parentElement) o *= Number(getComputedStyle(e).opacity)
      return o
    }
    // (Text that is drawn: not in a closed `details`, not in a part that is `hidden`.)
    const texts = (root, skip) =>
      [...root.querySelectorAll('*')].filter((e) => (!skip || e.closest(skip) === null) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '') && e.getClientRects().length > 0 && e.checkVisibility({ visibilityProperty: true }))
    const look = () => {
      if (!seen.on) return
      const ghost = [...document.querySelectorAll('.ghost')].find((g) => g.textContent.includes(words)) ?? null
      // (When the copy is gone, what came in its place is looked at for a little longer, where
      // the copy's words were: it is still coming in then, `gone`.)
      if (ghost !== null || (seen.where !== undefined && performance.now() - seen.last < 250)) {
        const main = document.querySelector('main')
        if (ghost !== null) {
          const cut = ghost.getBoundingClientRect().top + Number.parseFloat((getComputedStyle(ghost).clipPath.match(/inset\(([\d.]+)px/) ?? [])[1] ?? '0')
          seen.where = texts(ghost).map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right, top: Math.max(r.top, cut, 0), bottom: Math.min(r.bottom, innerHeight) })).filter((r) => r.bottom - r.top > 2)
          seen.last = performance.now()
        }
        const copy = seen.where
        const under = []
        for (const e of texts(main, '.ghost, [inert], dialog')) {
          const r = e.getBoundingClientRect()
          const o = strength(e, main)
          if (o > 0.02 && copy.some((g) => g.right > r.left && g.left < r.right && Math.min(g.bottom, r.bottom) - Math.max(g.top, r.top) > 2)) under.push({ words: e.textContent.trim().slice(0, 24), strength: o })
        }
        seen.frames.push({ gone: ghost === null, strength: ghost === null ? 0 : Number(getComputedStyle(ghost).opacity), under })
      }
      requestAnimationFrame(look)
    }
    look()
  }, words)
  // What is drawn where the share button is, frame by frame: the button, the copy it leaves,
  // the link's box that takes its place.
  const watchPlace = () =>
    page.evaluate(() => {
      const seen = { on: true, frames: [] }
      window.__place = seen
      const main = document.querySelector('main')
      const strength = (el) => {
        let o = 1
        for (let e = el; e && e !== main; e = e.parentElement) o *= Number(getComputedStyle(e).opacity)
        return o
      }
      const look = () => {
        if (!seen.on) return
        const button = main.querySelector('[data-share-start]:not(.ghost)')
        const copy = document.querySelector('.ghost[data-share-start]')
        const field = [...main.querySelectorAll('input')].find((i) => i.readOnly && i.closest('[inert]') === null) ?? null
        const at = button?.getBoundingClientRect() ?? null
        seen.frames.push({
          button: at === null ? null : { top: at.top, bottom: at.bottom },
          copy: copy === null ? null : { top: copy.getBoundingClientRect().top, strength: Number(getComputedStyle(copy).opacity) },
          box: field === null ? 0 : strength(field),
        })
        requestAnimationFrame(look)
      }
      look()
    })
  for (const top of [120, -60]) {
    await link.evaluate((el, top) => window.scrollBy({ top: el.getBoundingClientRect().top - top, behavior: 'instant' }), top)
    await page.waitForTimeout(300)
    relay.setLatency(400)
    try {
      await page.getByRole('button', { name: 'Stop sharing' }).click()
      const yes = page.getByRole('dialog').getByRole('button', { name: 'Stop sharing' })
      await yes.waitFor()
      await watchCopy()
      // (Whether the warning of a stop that no server took is put in the page at any time.)
      await page.evaluate(() => {
        window.__warned = false
        window.__warnedBy = new MutationObserver(() => {
          if (document.querySelector('main [data-share-retry]') !== null) window.__warned = true
        })
        window.__warnedBy.observe(document.querySelector('main'), { childList: true, subtree: true })
      })
      await yes.click()
      await page.getByRole('button', { name: 'Share again' }).waitFor({ timeout: 30000 })
      await page.waitForTimeout(900)
      // The stop was taken by the server: "Sharing not stopped yet" is at no time in the page,
      // not for the moment between the send's end and the next answer from the device (it
      // would be drawn under the box's copy, and "Share again" would come in its place at
      // full strength a few frames later).
      assert.equal(await page.evaluate(() => (window.__warnedBy.disconnect(), window.__warned)), false, `a stop that the server took is never shown as one that waits (box at ${top})`)
      const all = await page.evaluate(() => ((window.__copy.on = false), window.__copy.frames))
      const frames = all.filter((f) => !f.gone)
      // (Two frames: on a machine that is busy a fade of 160 ms is drawn in few frames. Without the copy there are none.)
      assert.ok(frames.length >= 2, `the copy is seen while it fades (${frames.length} frames; box at ${top})`)
      const said = (f, under) => `${f.strength.toFixed(2)} over ${under.map((u) => `${u.words} at ${u.strength.toFixed(2)}`).join(' | ')}`
      const both = frames.map((f) => [f, f.under.filter((u) => u.strength > 0.5)]).filter(([f, under]) => f.strength > 0.5 && under.length > 0)
      assert.deepEqual(both.map(([f, under]) => said(f, under)), [], `the copy is never strong over text that can be read (box at ${top})`)
      // What comes in its place is held back until the copy has faded: the two do not cross
      // at half strength, each is weak while the other can be read.
      const arriving = frames.map((f) => [f, f.under.filter((u) => u.strength > 0.4 && u.strength < 0.999)]).filter(([f, under]) => f.strength > 0.4 && under.length > 0)
      assert.deepEqual(arriving.map(([f, under]) => said(f, under)), [], `what takes the copy's place comes after it, not through it (box at ${top})`)
      // (Also in the frames right after the copy has gone: on a busy machine none may be drawn
      // in the 80 ms in which both are there.)
      assert.ok(all.some((f) => f.under.some((u) => u.strength < 0.999)), `and it is seen to come in, under the copy's last frames or right after them (box at ${top})`)
    } finally {
      relay.setLatency(0)
    }
    await page.waitForTimeout(500)
    // "Share again": the link's box comes where the button was, and "Sharing stopped." under
    // the button leaves the same way: a copy of it fades where it was seen, and is never
    // strong over text that can be read ("Show prices", which glides down to make room, is
    // never under words of the result).
    await page.getByText('Sharing stopped.').first().waitFor({ timeout: 8000 })
    relay.setLatency(400)
    try {
      // (Where the result is seen before the press: its copy is there, and not where the result
      // is once the button above it is gone.)
      const resultAt = await page.evaluate(() => {
        const result = [...document.querySelectorAll('main [data-link-result]')].find((e) => e.textContent.includes('Sharing stopped.') && e.closest('[inert]') === null)
        const top = result.closest('.unfold').getBoundingClientRect().top
        new MutationObserver((_, o) => {
          const ghost = [...document.querySelectorAll('.ghost')].find((g) => g.textContent.includes('Sharing stopped.'))
          if (!ghost) return
          window.__ghostTop = ghost.getBoundingClientRect().top
          o.disconnect()
        }).observe(document.body, { childList: true, subtree: true })
        return top
      })
      await watchCopy('Sharing stopped.')
      await watchPlace()
      await page.getByRole('button', { name: 'Share again' }).click()
      await link.waitFor({ timeout: 30000 })
      await page.waitForTimeout(900)
      const frames = (await page.evaluate(() => ((window.__copy.on = false), window.__copy.frames))).filter((f) => !f.gone)
      // The pressed button is not gone in one frame with nothing in its place: a copy of it
      // fades where it was, and the link's box comes in after it. (Where the button is in the
      // window: above the window's top there is nothing to see of it.)
      const place = await page.evaluate(() => ((window.__place.on = false), window.__place.frames))
      const gone = place.findIndex((f) => f.button === null)
      assert.ok(gone > 0, `the button is taken away while it is watched (box at ${top})`)
      const was = place[gone - 1].button
      if (was.bottom > 0) {
        const after = place.slice(gone)
        const seenCopy = after.filter((f) => f.copy !== null)
        assert.ok(seenCopy.length >= 2, `the pressed button leaves a copy that is seen while it fades (${seenCopy.length} frames; box at ${top})`)
        assert.ok(Math.abs(seenCopy[0].copy.top - was.top) <= 1, `where the button was (button at ${Math.round(was.top)}, copy at ${Math.round(seenCopy[0].copy.top)}; box at ${top})`)
        const empty = after.filter((f) => Math.max(f.copy?.strength ?? 0, f.box) < 0.1)
        assert.equal(empty.length, 0, `in no frame is the button's place empty: its copy or the link's box is there (${empty.length} of ${after.length} frames; box at ${top})`)
        const through = after.filter((f) => (f.copy?.strength ?? 0) > 0.5 && f.box > 0.5)
        assert.equal(through.length, 0, `and the link's box is not read through the button's copy (box at ${top})`)
      }
      assert.ok(frames.length >= 2, `the result's copy is seen while it fades (${frames.length} frames; box at ${top})`)
      const ghostAt = await page.evaluate(() => window.__ghostTop)
      assert.ok(Math.abs(ghostAt - resultAt) <= 1, `the copy is where the result was seen (result at ${Math.round(resultAt)}, copy at ${Math.round(ghostAt)}; box at ${top})`)
      const said = (f, under) => `${f.strength.toFixed(2)} over ${under.map((u) => `${u.words} at ${u.strength.toFixed(2)}`).join(' | ')}`
      const both = frames.map((f) => [f, f.under.filter((u) => u.strength > 0.5)]).filter(([f, under]) => f.strength > 0.5 && under.length > 0)
      assert.deepEqual(both.map(([f, under]) => said(f, under)), [], `the result's copy is never strong over text that can be read (share again, box at ${top})`)
      const arriving = frames.map((f) => [f, f.under.filter((u) => u.strength > 0.4 && u.strength < 0.999)]).filter(([f, under]) => f.strength > 0.4 && under.length > 0)
      assert.deepEqual(arriving.map(([f, under]) => said(f, under)), [], `the link's box comes after the result's copy, not through it (share again, box at ${top})`)
      assert.equal(await page.locator('.ghost').count(), 0, 'and nothing of it is left')
      assert.equal(await page.locator('main .unfold.is-leaving').count(), 0, 'nor a part that is still folding away')
    } finally {
      relay.setLatency(0)
    }
    await page.waitForTimeout(600)
  }
  await page.evaluate(() => document.querySelector('.toast__close')?.click())

  // 3b. Focus the person puts on the page while a stop or a share is still being sent (a click
  // on the page's text, seconds into a slow send) is theirs: when the send ends and another
  // control takes the pressed one's place, focus is not moved to it, nor to the heading.
  const textPoint = () =>
    page.evaluate(() => {
      for (const el of document.querySelectorAll('main h2, main p')) {
        if (el.closest('button, a, label, input, summary, details, [tabindex], [inert], .toast') !== null || el.textContent.trim() === '') continue
        const r = el.getBoundingClientRect()
        const at = { x: r.left + 6, y: r.top + r.height / 2 }
        if (r.top < 80 || r.bottom > innerHeight - 120 || document.elementFromPoint(at.x, at.y) !== el) continue
        return at
      }
      return null
    })
  const watchFocus = () =>
    page.evaluate(() => {
      const seen = { on: true, tags: [] }
      window.__focus = seen
      const look = () => {
        if (!seen.on) return
        const el = document.activeElement
        const tag = el === null ? 'none' : el.tagName === 'BUTTON' ? `BUTTON:${el.textContent.trim()}` : el.tagName
        if (seen.tags.at(-1) !== tag) seen.tags.push(tag)
        requestAnimationFrame(look)
      }
      look()
    })
  const focusSeen = () => page.evaluate(() => ((window.__focus.on = false), window.__focus.tags))
  // (On the page's text, and on its heading: the heading takes focus from a press, and that
  // focus is the person's too. The app may take focus from the heading only where it parked it.)
  const headingPoint = async () => {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.waitForTimeout(200)
    return page.evaluate(() => {
      const el = document.querySelector('main h1, h1')
      const r = el.getBoundingClientRect()
      const at = { x: r.left + 6, y: r.top + r.height / 2 }
      return el.contains(document.elementFromPoint(at.x, at.y)) ? at : null
    })
  }
  relay.setLatency(2000)
  try {
    for (const on of ['text', 'heading']) {
      const point = on === 'text' ? textPoint : headingPoint
      const tag = on === 'text' ? 'BODY' : 'H1'
      await page.getByRole('button', { name: 'Stop sharing' }).scrollIntoViewIfNeeded()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: 'Stop sharing' }).click()
      const yes = page.getByRole('dialog').getByRole('button', { name: 'Stop sharing' })
      await yes.waitFor()
      await yes.focus()
      await page.keyboard.press('Enter')
      await page.waitForTimeout(700)
      const at = await point()
      assert.ok(at, `there is ${on} on the page to click on`)
      await page.mouse.click(at.x, at.y)
      await page.waitForTimeout(100)
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), tag, `a click on the ${on} during the stop puts focus there`)
      assert.equal(await page.getByRole('button', { name: 'Share again' }).count(), 0, 'the stop is still being sent then')
      await watchFocus()
      await page.getByRole('button', { name: 'Share again' }).waitFor({ timeout: 30000 })
      await page.waitForTimeout(1400)
      assert.deepEqual(await focusSeen(), [tag], `focus is where the person put it (${on}) in every frame while "Share again" takes the button's place`)
      // The same for the share: pressed by keyboard, then a click while it is sent.
      await page.getByRole('button', { name: 'Share again' }).scrollIntoViewIfNeeded()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: 'Share again' }).focus()
      await page.keyboard.press('Enter')
      await page.waitForTimeout(600)
      const then = await point()
      assert.ok(then, `there is ${on} on the page to click on`)
      await page.mouse.click(then.x, then.y)
      await page.waitForTimeout(100)
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), tag, `a click on the ${on} during the share puts focus there`)
      assert.equal(await link.count(), 0, 'the share is still being sent then')
      await watchFocus()
      await link.waitFor({ timeout: 30000 })
      await page.waitForTimeout(1400)
      assert.deepEqual(await focusSeen(), [tag], `focus is where the person put it (${on}) in every frame while the link takes the button's place`)
      await page.waitForTimeout(600)
      await page.evaluate(() => document.querySelector('.toast__close')?.click())
    }
  } finally {
    relay.setLatency(0)
  }
  await page.waitForTimeout(600)
  await page.evaluate(() => document.querySelector('.toast__close')?.click())

  // 4. At 200% text on a small phone a row is taller than the room above the toast's own
  // place: the toast is put where it is clear of the pressed row (its own place, above the row,
  // or under it) and never over it, and it stays in the window.
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 640 })
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
    await page.waitForTimeout(400)
    const prices = page.getByRole('switch', { name: /Show prices/ })
    // (At 360 wide: a row far above the toast first, for the toast's own place; then rows near
    // it, where its own place is still clear; then a row that ends right above its own place,
    // where the nearest clear place is just under the row; then a row under its own place,
    // with no room under it and room above.)
    let own = null
    for (const y of width === 360 ? [60, 130, 200, 270, 320, 420] : [130, 200, 270]) {
      await page.evaluate(() => document.querySelector('.toast__close')?.click())
      await page.waitForTimeout(400)
      await prices.evaluate((el, y) => {
        const r = el.closest('label').getBoundingClientRect()
        window.scrollBy({ top: r.top + r.height / 2 - y, behavior: 'instant' })
      }, y)
      await page.waitForTimeout(200)
      const row = await prices.evaluate((el) => {
        const r = el.closest('label').getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      await pressForToast(page, () => page.mouse.click(row.x, row.y))
      await page.waitForTimeout(500)
      const seen = await page.evaluate(({ x, y }) => {
        const t = document.querySelector('.toast:not(.is-leaving)').getBoundingClientRect()
        const hit = document.elementFromPoint(x, y)
        // The other switches in the window: whether a tap on one would land on the toast.
        const others = [...document.querySelectorAll('label.switch [data-press-target]')]
          .map((part) => ({ part, box: part.getBoundingClientRect() }))
          .filter(({ part, box }) => part.closest('label') !== hit?.closest('label') && box.top >= 0 && box.bottom <= window.innerHeight)
          .map(({ part, box }) => ({ top: Math.round(box.top), bottom: Math.round(box.bottom), under: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('.toast') != null, name: part.closest('label').textContent.slice(0, 12) }))
        return { top: t.top, bottom: t.bottom, onToast: hit?.closest('.toast') != null, onRow: hit?.closest('label.switch') != null, others }
      }, row)
      const where = `${width} wide, row ${Math.round(row.top)} to ${Math.round(row.bottom)}, toast ${Math.round(seen.top)} to ${Math.round(seen.bottom)}`
      // The other switches in the window are clear of it too (a tap on the next switch does
      // not land on the toast), wherever a place for that exists.
      const clearOf = (top, bottom) => seen.others.every((o) => bottom <= o.top - 7 || top >= o.bottom + 7)
      const others = seen.others.map((o) => `${o.name.slice(0, 10)} ${o.top} to ${o.bottom}`).join(', ')
      // (A place: right above the pressed row, or right under one of the other switches, in
      // the window. At 320 wide the toast is 224 px of a 640 px window, and for a row in the
      // middle there is none: the toast then keeps clear of the pressed row alone.)
      const tall = seen.bottom - seen.top
      const fits = row.top - 8 - tall >= 8 || seen.others.some((o) => o.bottom + 8 >= row.bottom + 8 && o.bottom + 8 + tall <= 632)
      if (fits) assert.ok(seen.others.every((o) => !o.under) && clearOf(seen.top, seen.bottom), `a tap on another switch does not land on the toast, which keeps clear of it (${where}; ${others})`)
      assert.ok(seen.bottom <= row.top || seen.top >= row.bottom, `the toast is clear of the pressed row (${where})`)
      assert.ok(seen.onRow && !seen.onToast, `a second press at the same place lands on the switch (${where})`)
      assert.ok(seen.top >= 0 && seen.bottom <= 640, `and the toast is in the window (${where})`)
      if (width !== 360) continue
      if (y === 60) own = seen
      // (Its own place for the words it has now: it ends where it always ends.)
      const ownClear = own !== null && clearOf(own.bottom - (seen.bottom - seen.top), own.bottom)
      const underSwitch = seen.others.some((o) => Math.abs(seen.top - (o.bottom + 8)) <= 1)
      if (y === 60) assert.ok(clearOf(seen.top, seen.bottom), `its own place is clear of every switch here (${where}; ${others})`)
      else if (y < 320 && ownClear) assert.ok(Math.abs(seen.bottom - own.bottom) <= 1, `the toast stays at its own place (it ends at ${Math.round(own.bottom)}) where that is clear of the row and of the other switches (${where}; ${others})`)
      else if (y < 320) assert.ok(clearOf(seen.top, seen.bottom) && Math.abs(seen.bottom - own.bottom) <= 80, `where its own place lies on another switch, the toast is put at the nearest place that is clear of it (${where}; ${others})`)
      // (A row that ends right above the toast's own place. Just under it, the toast would lie
      // on the next row's switch here, and under that switch is out of the window: it is put
      // right above the pressed row. Where the next switch is out of the way, just under the row.)
      else if (y === 320) assert.ok(clearOf(seen.top, seen.bottom) && ((seen.top >= row.bottom + 7 && seen.top <= row.bottom + 9) || underSwitch || (seen.bottom <= row.top - 7 && seen.bottom >= row.top - 9)), `the toast is put at the nearest place that is clear of the row and of the next switch: right under the row, under that switch, or right above the row (${where}; ${others})`)
      else assert.ok(seen.bottom <= row.top && seen.bottom < own.bottom - 1, `the toast is put above a row that lies under its own place (${where}; ${others})`)
    }
    if (width === 320) {
      // The tallest row (a switch with three lines of words at this size). Where it lies on the
      // toast's own place and there is no room above it or under it for the toast, the toast
      // keeps clear of the switch itself, so that a second press still lands on it. Where the
      // row lies low, the toast is put above it (above the row alone: three rows have no room).
      const tall = page.getByRole('switch', { name: /Show on your wishlist/ })
      for (const y of [320, 400]) {
        await page.evaluate(() => document.querySelector('.toast__close')?.click())
        await page.waitForTimeout(400)
        await tall.evaluate((el, y) => {
          const r = el.closest('label').getBoundingClientRect()
          window.scrollBy({ top: r.top + r.height / 2 - y, behavior: 'instant' })
        }, y)
        await page.waitForTimeout(200)
        const at = await tall.evaluate((el) => {
          const row = el.closest('label').getBoundingClientRect()
          const part = el.closest('label').querySelector('[data-press-target]').getBoundingClientRect()
          return { top: row.top, bottom: row.bottom, part: { top: part.top, bottom: part.bottom, x: part.left + part.width / 2, y: part.top + part.height / 2 } }
        })
        assert.ok(Math.abs((at.top + at.bottom) / 2 - y) <= 2 && at.bottom - at.top > 180, `the tall row is where it is asked for (${Math.round(at.top)} to ${Math.round(at.bottom)}, asked ${y})`)
        await pressForToast(page, () => page.mouse.click(at.part.x, at.part.y))
        await page.waitForTimeout(500)
        const seen = await page.evaluate(({ x, y }) => {
          const t = document.querySelector('.toast:not(.is-leaving)').getBoundingClientRect()
          const hit = document.elementFromPoint(x, y)
          return { top: t.top, bottom: t.bottom, onToast: hit?.closest('.toast') != null, onRow: hit?.closest('label.switch') != null }
        }, at.part)
        const where = `row ${Math.round(at.top)} to ${Math.round(at.bottom)}, its switch ${Math.round(at.part.top)} to ${Math.round(at.part.bottom)}, toast ${Math.round(seen.top)} to ${Math.round(seen.bottom)}`
        if (y === 320) {
          assert.ok(at.top - 8 - (seen.bottom - seen.top) < 8 && at.bottom + 8 + (seen.bottom - seen.top) > 632, `no place is clear of the whole row (${where})`)
          assert.ok(seen.bottom <= at.part.top - 7 || seen.top >= at.part.bottom + 7, `the toast keeps clear of the switch where no place is clear of its row (${where})`)
        } else assert.ok(seen.bottom <= at.top - 7, `the toast is put above a tall row that lies low (${where})`)
        assert.ok(seen.onRow && !seen.onToast, `a second press lands on the switch (${where})`)
        assert.ok(seen.top >= 0 && seen.bottom <= 640, `and the toast is in the window (${where})`)
      }
    }
    if (width !== 360) continue
    // A toast that is showing, and a second press on a row it has to make room for: the row
    // that ends right above it, and a row that lies where it is. It does not travel through
    // the pressed row and its words are not changed in one frame: the old toast leaves where
    // it is (it cannot be pressed), and the new one comes in at the nearest place that is
    // clear of the row.
    // ('lower': a row that ends 4 px above where the new toast would be, so the toast is put
    // 4 px lower. It still lies on the place the old one has: the same hand-over as in place,
    // while the two glide those 4 px together.)
    const notes = page.getByRole('switch', { name: /Show notes/ })
    for (const near of ['above', 'on', 'lower']) {
      // What the next press of "Show notes" says, and where its toast is at its own place (the
      // switch says one of two things in turn: after two presses the first is next again).
      let own = null
      for (let i = 0; near === 'lower' && i < 2; i++) {
        await page.evaluate(() => document.querySelector('.toast__close')?.click())
        await page.waitForTimeout(400)
        await notes.evaluate((el) => {
          const r = el.closest('label').getBoundingClientRect()
          window.scrollBy({ top: r.top + r.height / 2 - 60, behavior: 'instant' })
        })
        await page.waitForTimeout(200)
        await notes.click()
        await page.locator('.toast:not(.is-leaving)').waitFor({ timeout: 8000 })
        await page.waitForTimeout(600)
        const t = await page.evaluate(() => {
          const t = document.querySelector('.toast:not(.is-leaving)')
          return { top: t.getBoundingClientRect().top, words: t.querySelector('.toast__message').textContent }
        })
        if (i === 0) own = t
      }
      await page.evaluate(() => document.querySelector('.toast__close')?.click())
      await page.waitForTimeout(400)
      await prices.evaluate((el) => {
        const r = el.closest('label').getBoundingClientRect()
        window.scrollBy({ top: r.top + r.height / 2 - 60, behavior: 'instant' })
      })
      await page.waitForTimeout(200)
      await prices.click()
      await page.locator('.toast:not(.is-leaving)').waitFor({ timeout: 8000 })
      await page.waitForTimeout(600)
      const first = await page.evaluate(() => {
        const t = document.querySelector('.toast:not(.is-leaving)')
        const r = t.getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, words: t.querySelector('.toast__message').textContent }
      })
      await notes.evaluate(
        (el, { near, top }) => {
          const r = el.closest('label').getBoundingClientRect()
          window.scrollBy({ top: near === 'on' ? r.top + r.height / 2 - 440 : r.bottom - (top - 4), behavior: 'instant' })
        },
        { near, top: near === 'lower' ? own.top : first.top },
      )
      await page.waitForTimeout(200)
      const pressedRow = await notes.evaluate((el) => {
        const r = el.closest('label').getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      const rowSaid = `row ${Math.round(pressedRow.top)} to ${Math.round(pressedRow.bottom)}, toast ${Math.round(first.top)} to ${Math.round(first.bottom)}`
      if (near === 'above') assert.ok(pressedRow.top >= 0 && Math.abs(pressedRow.bottom - (first.top - 4)) <= 1, `the row ends right above the toast that shows (${rowSaid})`)
      else if (near === 'lower') assert.ok(pressedRow.top >= 0 && Math.abs(pressedRow.bottom - (own.top - 4)) <= 1, `the row ends 4 px above where the new toast would be (${rowSaid}, the new one from ${Math.round(own.top)})`)
      else assert.ok(pressedRow.bottom > first.top + 20 && pressedRow.top < first.bottom - 20, `the row lies where the toast shows (${rowSaid})`)
      await page.evaluate(({ x, y }) => {
        const seen = { on: true, frames: [] }
        window.__toast = seen
        const look = () => {
          if (!seen.on) return
          seen.frames.push({
            hit: document.elementFromPoint(x, y)?.closest('.toast, .toast-gone') != null,
            toasts: [...document.querySelectorAll('.toast')].map((t) => {
              const r = t.getBoundingClientRect()
              const said = t.querySelector('.toast__message')
              return { top: r.top, bottom: r.bottom, leaving: t.matches('.is-leaving'), strength: Number(getComputedStyle(t).opacity), read: Number(getComputedStyle(t).opacity) * Number(getComputedStyle(said).opacity), words: said.textContent }
            }),
          })
          requestAnimationFrame(look)
        }
        look()
      }, pressedRow)
      // (A row under the toast cannot be pressed with a finger: its switch is pressed with the keyboard.)
      if (near === 'above') await page.mouse.click(pressedRow.x, pressedRow.y)
      else {
        await notes.focus({ preventScroll: true })
        await page.keyboard.press('Space')
      }
      // (The answer first, however long the machine takes for it; then the time of the change.)
      await page.waitForFunction((old) => [...document.querySelectorAll('.toast:not(.is-leaving) .toast__message')].some((m) => m.textContent !== old), first.words, { timeout: 8000 })
      await page.waitForTimeout(900)
      const toastFrames = await page.evaluate(() => ((window.__toast.on = false), window.__toast.frames))
      const came = toastFrames.findIndex((f) => f.toasts.some((t) => !t.leaving && t.words !== first.words))
      assert.ok(came > 0, `the new words come (${near})`)
      // (From the frame in which the press is answered: before it, the toast is where it was.)
      const after = toastFrames.slice(came)
      const showing = after.map((f) => f.toasts.filter((t) => !t.leaving))
      assert.ok(showing.every((f) => f.length === 1), `one toast shows in every frame (${near})`)
      const over = showing.map((f) => f[0]).filter((t) => t.bottom > pressedRow.top + 1 && t.top < pressedRow.bottom - 1)
      assert.deepEqual(over.map((t) => `${Math.round(t.top)} to ${Math.round(t.bottom)}`), [], `in no frame is the toast that shows over the pressed row (${near}; ${rowSaid})`)
      assert.equal(after.filter((f) => f.hit).length, 0, `and in no frame would a second press at the same place land on a toast (${near})`)
      assert.ok(showing[0][0].strength < 0.6, `the new words come in, and are not put in the toast in one frame (${near}; strength ${showing[0][0].strength.toFixed(2)} in their first frame)`)
      if (near !== 'on') {
        // In the same place the dark surface is whole in every frame (the new toast is drawn
        // over the old one, which fades under it), and nothing rises or sinks.
        const thin = after.filter((f) => {
          const now = f.toasts.find((t) => !t.leaving)
          const under = Math.max(0, ...f.toasts.filter((t) => t.leaving && t.bottom > now.top && t.top < now.bottom).map((t) => t.strength))
          return 1 - (1 - now.strength) * (1 - under) < 0.97
        })
        assert.equal(thin.length, 0, `the toast's surface is whole while the words change (${thin.length} frames in which the page shows through)`)
        // The old words go first: in no frame can both lines be read at once, one over the other.
        const both = after.filter((f) => f.toasts.some((t) => !t.leaving && t.read > 0.5) && f.toasts.some((t) => t.leaving && t.read > 0.5))
        assert.equal(both.length, 0, `the old words are gone before the new ones can be read (${both.length} frames with both above half strength)`)
        const ends = showing.map((f) => f[0].bottom)
        const endsSaid = `it ends at ${Math.round(Math.min(...ends))} to ${Math.round(Math.max(...ends))}`
        if (near === 'lower') {
          // Put 4 px lower, it glides there from where the old words are, one way and once,
          // with the old words under it all the way: the two are one surface in every frame
          // (drawn 4 px apart, each line would be seen twice, and a strip of the page would
          // show under the old toast's edge).
          assert.ok(ends.every((y, i) => i === 0 || y >= ends[i - 1] - 0.5) && Math.min(...ends) >= first.bottom - 0.5 && Math.max(...ends) <= first.bottom + 4.5, `the toast glides the 4 px down to its place, one way (${endsSaid}, from ${Math.round(first.bottom)}: ${ends.slice(0, 12).map((y) => y.toFixed(1)).join(' ')})`)
          const apart = after.flatMap((f) => {
            const now = f.toasts.find((t) => !t.leaving)
            const old = f.toasts.find((t) => t.leaving && t.words === first.words)
            return old !== undefined && Math.abs(old.bottom - now.bottom) > 1 ? [`${old.bottom.toFixed(1)}/${now.bottom.toFixed(1)}`] : []
          })
          assert.deepEqual(apart, [], 'and the old words are under it in every frame: nothing is drawn twice, 4 px apart')
        } else assert.ok(Math.max(...ends) - Math.min(...ends) <= 1, `and the toast does not move (${endsSaid})`)
      }
      const copies = after.filter((f) => f.toasts.some((t) => t.leaving && t.words === first.words && Math.abs(t.top - first.top) <= 10))
      assert.ok(copies.length >= 2, `while the old words leave where they were (${near}; ${copies.length} frames)`)
      const last = showing.at(-1)[0]
      assert.ok(last.strength > 0.99 && toastFrames.at(-1).toasts.length === 1, `and then the new toast is there alone (${near})`)
      const lastSaid = `${rowSaid}, then ${Math.round(last.top)} to ${Math.round(last.bottom)}`
      if (near === 'above') assert.ok(last.top >= pressedRow.bottom + 7 && last.bottom - first.bottom < 60, `at the nearest place that is clear of the row: its own place or just under the row, not a window higher (${lastSaid})`)
      else if (near === 'lower') assert.ok(last.words === own.words && last.top >= pressedRow.bottom + 7 && Math.abs(last.top - own.top - 4) <= 1, `4 px lower than its own place, clear of the row (${lastSaid}; its own place from ${Math.round(own.top)})`)
      else assert.ok(last.bottom <= pressedRow.top - 7 || last.top >= pressedRow.bottom + 7, `at a place that is clear of the row (${lastSaid})`)
      assert.ok(last.top >= 0 && last.bottom <= 640, `in the window (${near})`)
    }
  }
  await page.evaluate(() => document.querySelector('.toast__close')?.click())
  await page.evaluate(() => (document.documentElement.style.fontSize = ''))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(400)

  // 4b. A toast that is dismissed while it is still coming in with other words leaves from
  // where it is: it does not come in to the end first, and it is not gone in one frame. A
  // message that comes while the last toast is still leaving does not cut that one off: the
  // old words go on leaving in a copy, from the strength they had.
  {
    const notes = page.getByRole('switch', { name: /Show notes/ })
    const prices = page.getByRole('switch', { name: /Show prices/ })
    const watchToasts = () =>
      page.evaluate(() => {
        const seen = { on: true, frames: [] }
        window.__toasts = seen
        const look = () => {
          if (!seen.on) return
          seen.frames.push({
            t: performance.now(),
            toasts: [...document.querySelectorAll('.toast')].map((t) => ({ copy: t.closest('.toast-gone') !== null, leaving: t.matches('.is-leaving'), strength: Number(getComputedStyle(t).opacity), words: t.querySelector('.toast__message').textContent })),
          })
          requestAnimationFrame(look)
        }
        look()
      })
    const showFirst = async () => {
      await page.evaluate(() => document.querySelector('.toast__close')?.click())
      await page.waitForTimeout(500)
      await prices.scrollIntoViewIfNeeded()
      await prices.click()
      await page.locator('.toast:not(.is-leaving)').waitFor({ timeout: 8000 })
      await page.waitForTimeout(700)
      return page.evaluate(() => document.querySelector('.toast:not(.is-leaving) .toast__message').textContent)
    }
    // Dismissed while it comes in: the press on the toast's own button in the first frame
    // that draws it part of the way in, where a toast was showing (the words change: `after`)
    // and where none was (`first`). (By frames, not by a timer: a machine that is busy draws
    // the first frame late. Tried again where that frame had the toast nearly whole already.)
    for (const how of ['after', 'first']) {
      let tried = null
      const strengthsSeen = []
      for (let i = 0; i < 10 && tried === null; i++) {
        const old = await showFirst()
        if (how === 'first') {
          await page.evaluate(() => document.querySelector('.toast__close')?.click())
          await page.waitForTimeout(500)
        }
        await watchToasts()
        const at = await notes.evaluate(
          (el, { old, least }) =>
            new Promise((done) => {
              const at = { came: null, dismissed: null }
              const seen = new MutationObserver(() => {
                const now = document.querySelector('.toast:not(.is-leaving) .toast__message')
                if (now === null || now.textContent === old) return
                seen.disconnect()
                at.came = performance.now()
                const look = () => {
                  const toast = document.querySelector('.toast:not(.is-leaving)')
                  if (toast === null) return done(at)
                  // (How strong the toast is in this frame.)
                  const strength = Number(getComputedStyle(toast).opacity)
                  if (strength < least && performance.now() - at.came < 1000) return requestAnimationFrame(look)
                  at.dismissed = performance.now()
                  at.strength = strength
                  document.querySelector('.toast__close').click()
                  setTimeout(() => done(at), 700)
                }
                requestAnimationFrame(look)
              })
              seen.observe(document.body, { childList: true, subtree: true, characterData: true })
              el.click()
              setTimeout(() => done(at), 6000)
            }),
          // (A toast's first way in is fast at first, `--ease-sheet`: pressed as soon as it is seen.)
          { old, least: how === 'first' ? 0.1 : 0.2 },
        )
        const frames = await page.evaluate(() => ((window.__toasts.on = false), window.__toasts.frames))
        if (at.dismissed === null) continue
        const pill = (f) => f.toasts.find((t) => !t.copy && t.words !== old) ?? null
        strengthsSeen.push(at.strength.toFixed(2))
        if (at.strength >= 0.1 && at.strength <= 0.7) tried = { at, frames, pill, from: at.strength }
      }
      assert.ok(tried !== null, `a toast is dismissed while it comes in, part of the way (${how}; its strength at the press, each try: ${strengthsSeen.join(', ')})`)
      const { at, frames, pill, from } = tried
      const after = frames.filter((f) => f.t >= at.dismissed)
      const strengths = after.map((f) => pill(f)?.strength ?? 0)
      const said = `${how}; ${from.toFixed(2)} at the press, then ${strengths.slice(0, 14).map((x) => x.toFixed(2)).join(' ')}`
      assert.ok(strengths[0] <= from + 0.03, `dismissed while it comes in, the toast leaves from the strength it has: no step up (${said})`)
      assert.ok(strengths.every((x, i) => i === 0 || x <= strengths[i - 1] + 0.03), `it does not go on coming in: it gets weaker from the press on (${said})`)
      assert.ok(strengths.some((x) => x > 0.02), `and it is not gone in one frame (${said})`)
      assert.ok(strengths.at(-1) === 0 && frames.at(-1).toasts.length === 0, `then no toast is left (${how})`)
    }
    let tried = null
    // A message while the last toast leaves: the switch is pressed, and the toast that shows
    // is dismissed a moment before the press is answered (how long an answer takes is learnt
    // from the try before). The servers take 120 ms an answer here: on a fast machine a
    // press is otherwise answered within 30 to 50 ms, before a leaving toast (slow at first)
    // has got any weaker, and no try could show a step up.
    let wait = 0
    const gaps = []
    for (let i = 0; i < 10 && tried === null; i++) {
      const old = await showFirst()
      relay.setLatency(120)
      await watchToasts()
      const at = await notes.evaluate(
        (el, { old, wait }) =>
          new Promise((done) => {
            const at = { pressed: performance.now(), dismissed: null, came: null }
            const seen = new MutationObserver(() => {
              const now = document.querySelector('.toast:not(.is-leaving) .toast__message')
              if (now === null || now.textContent === old) return
              seen.disconnect()
              at.came = performance.now()
              setTimeout(() => done(at), 700)
            })
            seen.observe(document.body, { childList: true, subtree: true, characterData: true })
            el.click()
            const dismiss = () => {
              if (at.came !== null) return
              at.dismissed = performance.now()
              document.querySelector('.toast__close').click()
            }
            if (wait <= 0) dismiss()
            else setTimeout(dismiss, wait)
            setTimeout(() => done(at), 6000)
          }),
        { old, wait },
      )
      relay.setLatency(0)
      const frames = await page.evaluate(() => ((window.__toasts.on = false), window.__toasts.frames))
      const gap = at.dismissed === null || at.came === null ? null : at.came - at.dismissed
      // (The old toast as it was last drawn before the message: a leaving toast is slow at
      // first, so only a try in which it had got visibly weaker by then can show a step up.)
      const last = at.came === null ? null : (frames.filter((f) => f.t < at.came).map((f) => f.toasts.find((t) => !t.copy && t.words === old)).filter((t) => t != null).at(-1) ?? null)
      gaps.push(gap === null ? 'none' : `${Math.round(gap)} ms${last ? ` at ${last.strength.toFixed(2)}` : ''}`)
      if (gap !== null && gap >= 10 && gap <= 150 && last !== null && last.leaving && last.strength >= 0.05 && last.strength < 0.9) tried = { at, frames, old, gap, last }
      // (The answer came after `took` ms: the next try dismisses 90 ms before that.)
      else if (at.came !== null) wait = Math.max(0, Math.round(at.came - at.pressed - 90))
      else wait = Math.max(0, wait - 40)
    }
    assert.ok(tried !== null, `a message comes while the last toast is leaving and has got weaker (each try: ${gaps.join(', ')})`)
    {
      const { at, frames, old, gap, last } = tried
      const after = frames.filter((f) => f.t >= at.came)
      const copies = after.map((f) => f.toasts.find((t) => t.copy && t.words === old) ?? null)
      const withBoth = after.filter((f, i) => copies[i] !== null && f.toasts.some((t) => !t.copy && !t.leaving && t.words !== old))
      assert.ok(withBoth.length >= 1, `the old words go on leaving while the new toast comes (${withBoth.length} frames; the message came ${Math.round(gap)} ms after the dismissal)`)
      const first = copies.find((c) => c !== null)
      assert.ok(first.strength <= last.strength + 0.05, `from the strength they had, not anew (${last.strength.toFixed(2)} before, ${first.strength.toFixed(2)} in the copy's first frame)`)
      const end = frames.at(-1).toasts
      assert.ok(end.length === 1 && end[0].words !== old && end[0].strength > 0.99, 'and then the new toast is there alone')
    }
    // The two together: a toast is dismissed while it comes in, and the next message comes
    // while it leaves. Its words go on leaving in a copy from what was left of them, not
    // from full strength. (Offline, with the line about changes that wait out of the window:
    // a change is then answered in a toast without a send, about 150 ms after the press, so
    // the second message can be timed to some tens of ms after the dismissal. Online its
    // answer waits for a send, which takes longer than a toast's exit on a slow machine.)
    {
      let tried = null
      // When the second switch is pressed: so long after the first; at first, when the first
      // one's toast comes. Learnt from the try before.
      let lead = null
      const tries = []
      const [notesEl, pricesEl] = [await notes.elementHandle(), await prices.elementHandle()]
      const top = () => prices.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 16))
      const press = (el) => el.evaluate((el) => el.click())
      const settled = async () => {
        await page.evaluate(() => document.querySelector('.toast__close')?.click())
        await page.waitForTimeout(500)
      }
      await settled()
      // (A short window, scrolled so that the switches are at its top: the line, which comes
      // right above them, is then not whole in it.)
      await page.setViewportSize({ width: 390, height: 420 })
      await page.waitForTimeout(300)
      await top()
      await page.context().setOffline(true)
      try {
        // The first change offline brings the line (and takes a "Sent." above it away).
        await press(prices)
        await page.locator('[data-waiting-line]').first().waitFor({ timeout: 8000 })
        await page.waitForTimeout(1200)
        await top()
        await settled()
        for (let i = 0; i < 10 && tried === null; i++) {
          await settled()
          await press(prices)
          await page.locator('.toast:not(.is-leaving)').waitFor({ timeout: 8000 })
          await page.waitForTimeout(700)
          const old = await page.evaluate(() => document.querySelector('.toast:not(.is-leaving) .toast__message').textContent)
          await watchToasts()
          const at = await page.evaluate(
            ([first, second, { old, lead }]) =>
              new Promise((done) => {
                const at = { began: performance.now(), came: null, dismissed: null, pressed: null, next: null, early: null, words: null, strength: null }
                const pressSecond = () => {
                  if (at.pressed !== null) return
                  at.pressed = performance.now()
                  second.click()
                }
                const seen = new MutationObserver(() => {
                  const now = document.querySelector('.toast:not(.is-leaving) .toast__message')
                  if (now === null || now.textContent === old) return
                  if (at.came === null) {
                    at.came = performance.now()
                    at.words = now.textContent
                    if (lead === null) pressSecond()
                    const look = () => {
                      const toast = document.querySelector('.toast:not(.is-leaving)')
                      if (toast === null) return done(at)
                      const strength = Number(getComputedStyle(toast).opacity)
                      if (strength < 0.3 && performance.now() - at.came < 1000) return requestAnimationFrame(look)
                      at.dismissed = performance.now()
                      at.strength = strength
                      document.querySelector('.toast__close').click()
                    }
                    requestAnimationFrame(look)
                  } else if (at.dismissed !== null && now.textContent !== at.words) {
                    seen.disconnect()
                    at.next = performance.now()
                    setTimeout(() => done(at), 700)
                  } else if (at.dismissed === null && at.early === null && now.textContent !== at.words) {
                    // (The second answer came before the first toast could be dismissed: a
                    // frame was drawn late. Nothing to see in this try.)
                    at.early = performance.now()
                  }
                })
                seen.observe(document.body, { childList: true, subtree: true, characterData: true })
                first.click()
                if (lead !== null) setTimeout(pressSecond, lead)
                setTimeout(() => done(at), 6000)
              }),
            [notesEl, pricesEl, { old, lead }],
          )
          const frames = await page.evaluate(() => ((window.__toasts.on = false), window.__toasts.frames))
          const gap = at.dismissed === null || at.next === null ? null : at.next - at.dismissed
          const last = at.next === null ? null : (frames.filter((f) => f.t < at.next).map((f) => f.toasts.find((t) => !t.copy && t.words === at.words)).filter((t) => t != null).at(-1) ?? null)
          tries.push(gap === null ? `none (${JSON.stringify(at)})` : `${Math.round(gap)} ms, ${at.strength.toFixed(2)} at the press${last ? `, ${last.strength.toFixed(2)} before the message` : ''}`)
          // (A copy is made while the exit runs, 160 ms: a message 168 ms after the dismissal
          // finds a toast that has left, though the last frame drawn before it still showed it.)
          if (gap !== null && gap <= 140 && at.strength <= 0.8 && last !== null && last.leaving && last.strength >= 0.05 && last.strength <= 0.6) tried = { at, frames, last, gap, old }
          // (The next try has the second answer 70 ms after the dismissal.)
          else if (gap !== null && at.pressed !== null && at.came !== null) lead = Math.max(0, Math.round(at.dismissed - at.began + 70 - (at.next - at.pressed)))
          // (The same where the second answer came too early to be of use: pressed later.)
          else if (at.early !== null && at.pressed !== null && at.dismissed !== null) lead = Math.max(0, Math.round(at.dismissed - at.began + 70 - (at.early - at.pressed)))
        }
      } finally {
        await page.context().setOffline(false)
        await page.setViewportSize({ width: 390, height: 844 })
      }
      // Back online, what was changed is sent, and the line about changes that wait goes.
      await page.waitForFunction(() => document.querySelector('[data-waiting-line]') === null, null, { timeout: 30000 })
      assert.ok(tried !== null, `a toast is dismissed while it comes in, and a message comes while it leaves (each try: ${tries.join('; ')})`)
      const { at, frames, last, gap, old } = tried
      const after = frames.filter((f) => f.t >= at.next)
      const copies = after.map((f) => f.toasts.find((t) => t.copy && t.words === at.words) ?? null).filter((c) => c !== null)
      const said = `${at.strength.toFixed(2)} at the press, ${last.strength.toFixed(2)} before the message ${Math.round(gap)} ms later, then ${copies.slice(0, 10).map((c) => c.strength.toFixed(2)).join(' ')}`
      assert.ok(copies.length >= 1, `its words go on leaving in a copy while the next toast comes (${said})`)
      assert.ok(copies[0].strength <= last.strength + 0.05, `from what was left of them, not from full strength (${said})`)
      assert.ok(copies.every((c, i) => i === 0 || c.strength <= copies[i - 1].strength + 0.03), `and they only get weaker (${said})`)
      const end = frames.at(-1).toasts
      assert.ok(end.length === 1 && end[0].words !== at.words && end[0].words !== old && end[0].strength > 0.99, `and then the new toast is there alone (${end.map((t) => `${t.words} ${t.strength}`).join('; ')})`)
    }
    await page.evaluate(() => document.querySelector('.toast__close')?.click())
    await page.waitForTimeout(400)
  }

  // 5. Deleting the shared list while the sync servers take the connection and never answer:
  // the page is left at once with the usual words, and when the first send of the cut-off is
  // given up (the transport's limit, 8.5 seconds; the list has three wishes, whose cut-offs go
  // out together, and the run ends there) the person is told that the link has not stopped
  // yet, in words that give no reason.
  // (What the steps before sent is with the servers first: a send that is still under way when
  // they fall silent would be given up before the cut-off's first one, which waits its turn.)
  await page.waitForTimeout(1500)
  relay.silence(true)
  try {
    const del = page.getByRole('button', { name: 'Delete list' })
    await del.scrollIntoViewIfNeeded()
    await del.click()
    const sheet = page.getByRole('dialog', { name: 'Delete this list?' })
    await sheet.waitFor()
    await sheet.getByRole('button', { name: 'Delete list' }).click()
    const pressed = Date.now()
    await page.getByText('Deleted Boats. Wishes stay in your wishlist.').waitFor({ timeout: 4000 })
    await page.getByText('Deleted Boats. Its link has not stopped yet. Hippo keeps trying.').waitFor({ timeout: 24000 })
    const after = Date.now() - pressed
    // (Not with the second send that is given up, 17 seconds after the press.)
    assert.ok(after >= 7000 && after <= 13000, `the words about the link come when the first send is given up (${after} ms)`)
    assert.equal(await page.locator('.toast:not(.is-leaving)').count(), 1, 'in the one toast')
  } finally {
    relay.speak()
  }

  // 6. A list whose first link never reached a sync server: nobody has a link, so its delete
  // says nothing of one, at the press or later, whatever the servers do.
  await page.waitForTimeout(600)
  await page.evaluate(() => document.querySelector('.toast__close')?.click())
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Rafts')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  await page.getByRole('checkbox', { name: 'Lamp' }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await transitionDone(page)
  await page.getByText('Share on its own').click()
  await page.getByRole('button', { name: 'Make its own link' }).waitFor()
  await page.waitForTimeout(400)
  relay.pause()
  try {
    await page.getByRole('button', { name: 'Make its own link' }).click()
    await page.getByText('Not shared yet').first().waitFor({ timeout: 30000 })
    await page.waitForTimeout(600)
    await page.evaluate(() => document.querySelector('.toast__close')?.click())
    await page.waitForTimeout(400)
    const del = page.getByRole('button', { name: 'Delete list' })
    await del.scrollIntoViewIfNeeded()
    await del.click()
    const sheet = page.getByRole('dialog', { name: 'Delete this list?' })
    await sheet.waitFor()
    await page.evaluate(() => {
      const seen = { on: true, words: [] }
      window.__said = seen
      const look = () => {
        if (!seen.on) return
        const now = document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
        if (now && seen.words.at(-1) !== now) seen.words.push(now)
        requestAnimationFrame(look)
      }
      look()
    })
    await sheet.getByRole('button', { name: 'Delete list' }).click()
    await page.getByText('Deleted Rafts. Wishes stay in your wishlist.').waitFor({ timeout: 4000 })
    await page.waitForTimeout(4000)
    assert.deepEqual(await page.evaluate(() => ((window.__said.on = false), window.__said.words)), ['Deleted Rafts. Wishes stay in your wishlist.'], 'one toast for a list that was never out, and none about a link')
  } finally {
    relay.resume()
  }
  assertNoProblems(u.problems)
  await u.context.close()
})
