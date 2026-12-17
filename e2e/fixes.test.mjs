// Final review fixes that need the real built app: silent sync servers, focus after sharing,
// 200% text size, and the first paint of a first visit.

import assert from 'node:assert/strict'
import { addItem, assertNoProblems, card, newUser, skipSetup } from './flows.test.mjs'
import { need, ownLinkButton, test } from './harness.mjs'

test('fixes: a first visit paints the setup background before anything renders, with a render-blocking entry', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'fx-first', state)
  // Record, when React first puts anything on the page, whether the boot state was already set.
  await u.context.addInitScript(() => {
    const seen = []
    window.__firstRender = seen
    new MutationObserver((_, obs) => {
      const root = document.getElementById('root')
      if (root && root.childElementCount > 0) {
        seen.push(document.documentElement.dataset.boot ?? 'none')
        obs.disconnect()
      }
    }).observe(document, { childList: true, subtree: true })
  })
  const html = await (await fetch(baseUrl)).text()
  assert.match(html, /<script type="module" crossorigin blocking="render" src=/)
  await u.page.goto(baseUrl)
  await u.page.getByRole('heading', { level: 1, name: /Make a wishlist/ }).waitFor()
  assert.deepEqual(await u.page.evaluate(() => window.__firstRender), ['setup'])
  // Once setup shows, the page background is normal again.
  await u.page.waitForFunction(() => document.documentElement.dataset.boot === undefined)
  await skipSetup(u.page)
  // A returning visit has the hint: no boot state at all.
  await u.page.reload()
  await u.page.getByRole('heading', { name: /Get set up/ }).waitFor()
  assert.deepEqual(await u.page.evaluate(() => window.__firstRender), ['none'])
  assertNoProblems(u.problems)
  state.fx = { owner: u }
})

test('fixes: after "Share list" with the keyboard, focus is on Copy link and the result is announced', async ({ baseUrl, state }) => {
  const { page, problems } = need(state, 'fx.owner', 'fixes: a first visit paints the setup background')
  await addItem(page, baseUrl, { title: 'Focus kettle' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('textbox', { name: 'List name' }).fill('Focus list')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  await page.getByRole('checkbox', { name: 'Focus kettle' }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await (await ownLinkButton(page)).focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.activeElement?.tagName === 'BUTTON' && document.activeElement.textContent?.includes('Copy link'))
  const trail = []
  for (let i = 0; i < 10; i++) {
    trail.push(await page.evaluate(() => `${document.activeElement?.tagName}:${document.activeElement?.textContent?.slice(0, 20)}`))
    await page.waitForTimeout(100)
  }
  assert.ok(trail.every((t) => t.includes('Copy link')), trail.join(' | '))
  // The banner under the button says the list was sent (no toast repeats it).
  await page.getByText('Sent. Friends with the link can see it.').first().waitFor()
  state.fx.link = await page.getByRole('textbox', { name: 'Link on its own' }).inputValue()
  assertNoProblems(problems)
})

test('fixes: when the sync servers accept the connection but never answer, a giver is told so and can try again', async ({ browser, relay, state }) => {
  const g = await newUser(browser, relay, 'fx-silent', state)
  relay.silence()
  try {
    await g.page.goto(need(state, 'fx.link', 'fixes: after "Share list" with the keyboard'))
    await g.page.getByText('Hippo has not heard back from its sync servers yet').waitFor({ timeout: 20_000 })
    assert.equal(await g.page.getByText('This list was not found.').count(), 0)
    assert.equal(await g.page.getByText('You are offline').count(), 0)
  } finally {
    relay.speak()
  }
  await g.page.getByRole('button', { name: 'Try again' }).click()
  await card(g.page, 'Focus kettle').waitFor()
  assertNoProblems(g.problems)
  await g.context.close()
})

test('fixes: at 200% text size the main screens keep everything readable, with no sideways scrolling', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'fx-zoom', state)
  const { page } = u
  await page.setViewportSize({ width: 320, height: 800 })
  const big = () => page.evaluate(() => (document.documentElement.style.fontSize = '200%'))
  const noSideScroll = async (where) => {
    const [sw, w] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])
    assert.ok(sw <= w, `${where}: page is ${sw}px wide in a ${w}px window`)
  }
  await page.goto(baseUrl)
  await page.getByRole('heading', { level: 1, name: /Make a wishlist/ }).waitFor()
  await big()
  await noSideScroll('setup')
  await page.getByRole('button', { name: 'Skip setup' }).click()
  await page.getByRole('heading', { name: /Get set up/ }).waitFor()
  await noSideScroll('home')
  // The bottom navigation fits.
  const nav = await page.getByRole('navigation', { name: 'Main' }).boundingBox()
  assert.ok(nav && nav.x >= 0 && nav.x + nav.width <= 320, 'bottom navigation fits at 320px')
  await page.goto(baseUrl + '#/item/new')
  await page.getByRole('heading', { level: 1, name: 'Add a wish' }).waitFor()
  await noSideScroll('wish editor')
  // The importance choices stack instead of overlapping.
  const boxes = await Promise.all(['Nice to have', 'Want', 'Would love'].map((n) => page.getByText(n, { exact: true }).boundingBox()))
  assert.ok(boxes[0] && boxes[1] && boxes[2] && boxes[0].y + boxes[0].height <= boxes[1].y + 1 && boxes[1].y + boxes[1].height <= boxes[2].y + 1, 'importance options stack')
  // Lists: the line that says where friends see a list is shown whole, not cut with an
  // ellipsis ("On your wishlist, not…" says something else than the whole line).
  await addItem(page, baseUrl, { title: 'Lamp' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Birthday 2027')
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
  await page.goto(baseUrl + '#/lists')
  const place = page.locator('.list-row', { hasText: 'Birthday 2027' }).locator('.list-row__secondary')
  await place.waitFor()
  await noSideScroll('lists')
  assert.match(await place.textContent(), /On your wishlist, not shared$/)
  assert.deepEqual(await place.evaluate((el) => [el.scrollHeight <= el.clientHeight + 1, getComputedStyle(el).display]), [true, 'block'], 'the line about where friends see the list is not cut')
  // The giver view and its name chip: the label wraps instead of being cut off.
  await page.goto(need(state, 'fx.link', 'fixes: after "Share list" with the keyboard'))
  await page.getByRole('heading', { level: 1, name: 'Focus list' }).waitFor()
  await noSideScroll('giver view')
  const chip = page.getByRole('button', { name: /^Add your name/ })
  assert.equal(await chip.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
  assertNoProblems(u.problems)
  await u.context.close()
})

/** A list with three wishes and a link of its own, on its page. */
/** Three wishes and a list "Kites" of them, on its page. */
async function ownListMade(page, baseUrl) {
  for (const title of ['Lamp', 'Socks', 'Mug']) await addItem(page, baseUrl, { title, price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
  await page.getByRole('textbox', { name: 'List name' }).fill('Kites')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of ['Lamp', 'Socks', 'Mug']) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
}

async function ownListShared(page, baseUrl) {
  await ownListMade(page, baseUrl)
  await (await ownLinkButton(page)).click()
  await page.locator('.list-own input[readonly]').waitFor({ timeout: 20000 })
  await page.waitForTimeout(800)
}

test('fixes: a switch and a wish taken off during an outage are with friends once the servers are back, and the page stops saying they are not; out of view of that, a toast says it', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'fx-outage', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  await ownListShared(page, baseUrl)
  const link = await page.locator('.list-own input[readonly]').inputValue()
  const line = page.locator('[data-waiting-line]')
  const said = () => page.evaluate(() => document.querySelector('[data-notify-quiet]')?.textContent?.trim() ?? '')
  relay.pause()
  try {
    // The switch signs every wish anew; one of them is then taken off while its event waits.
    await page.getByRole('switch', { name: /Show prices/ }).evaluate((el) => el.click())
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: 'Take Mug off this list' }).click()
    await line.waitFor({ timeout: 10000 })
    assert.match(await line.textContent(), /Some changes have not reached friends yet\. Hippo keeps trying\./)
    // The wish taken off is answered with the same news as the switch. Its row is at the
    // page's end and the line is with the link, out of view: the row leaves as if all were
    // well, so a toast says that it is not.
    await page.locator('.toast:not(.is-leaving) .toast__message').filter({ hasText: 'Mug taken off the list. Not sent to friends yet. Hippo keeps trying.' }).waitFor({ timeout: 8000 })
    const at = await line.boundingBox()
    assert.ok(at.y < 0 || at.y + at.height > 844, `the line was not whole in the window (${JSON.stringify(at)})`)
    await page.waitForTimeout(1500)
  } finally {
    relay.resume()
  }
  // Sent by the retry in the background: the line goes, and that is said.
  await line.waitFor({ state: 'detached', timeout: 15000 })
  assert.match(await said(), /Your changes have reached friends\./)
  assert.equal(await page.locator('.toast:not(.is-leaving) .toast__message').filter({ hasText: 'Not sent' }).count(), 0, 'no toast still says "not sent"')
  await page.waitForTimeout(6000)
  assert.equal(await line.count(), 0, 'and it does not come back')
  // A friend who opens the link sees both changes.
  const g = await newUser(browser, relay, 'fx-outage-g', state)
  await g.page.goto(baseUrl)
  await skipSetup(g.page)
  await g.page.goto(link)
  await g.page.locator('.giver-items > article').first().waitFor({ timeout: 20000 })
  await g.page.waitForTimeout(800)
  assert.deepEqual(await g.page.locator('.giver-items > article h3').allTextContents(), ['Lamp', 'Socks'])
  assert.equal(await g.page.getByText('12', { exact: false }).count(), 0, 'no price shows')
  await g.context.close()

  assertNoProblems(u.problems)
  await u.context.close()
})

test('fixes: a stop is said once, and a new link made during an outage is announced as a new link when it goes out', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'fx-newlink', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  await ownListShared(page, baseUrl)
  const box = page.locator('.list-own input[readonly]')
  const old = await box.inputValue()
  // (What was said of the first share is over.)
  await page.waitForFunction(() => (document.querySelector('[data-notify-quiet]')?.textContent?.trim() ?? '') === '', null, { timeout: 8000 })
  // Everything the link's part says, as the page draws it, frame by frame.
  await page.evaluate(() => {
    window.__said = new Set()
    const look = () => {
      for (const el of document.querySelectorAll('.list-own .app-banner__title, .list-own .app-note')) if (el.getClientRects().length > 0) window.__said.add(el.textContent.trim())
      const quiet = document.querySelector('[data-notify-quiet]')?.textContent?.trim()
      if (quiet) window.__said.add(`said: ${quiet}`)
      if (document.activeElement?.tagName === 'H1') window.__said.add('focus: the heading')
      requestAnimationFrame(look)
    }
    look()
  })
  relay.pause()
  try {
    await page.getByRole('button', { name: 'Make a new link' }).click()
    await page.getByRole('dialog', { name: /new link/i }).getByRole('button', { name: 'Make a new link' }).click()
    await page.locator('.list-own .app-banner__title', { hasText: 'New link not sent yet' }).waitFor({ timeout: 20000 })
    await page.waitForTimeout(2500)
  } finally {
    relay.resume()
  }
  await box.waitFor({ timeout: 20000 })
  assert.notEqual(await box.inputValue(), old, 'the new link is there')
  await page.waitForFunction(() => [...window.__said].some((s) => s.startsWith('said:') && s.includes('New link ready. The old link no longer works.')), null, { timeout: 8000 })
  let said = await page.evaluate(() => [...window.__said])
  assert.equal(said.some((s) => s === 'Not shared yet'), false, `the list was at no time shown as not shared (${said.join(' / ')})`)
  assert.equal(said.some((s) => s.includes('Shared. Copy the link')), false, 'and it is not said to be shared for the first time')
  // (No line said that changes waited: a warning stood in the link's place.)
  assert.equal(said.some((s) => s.includes('Your changes have reached friends')), false, `nor are changes said to have reached friends (${said.join(' / ')})`)
  // The warning stayed until all of the new link was out, so the link did not come with a line
  // under it about changes that wait (nobody had changed anything).
  assert.equal(said.some((s) => s.startsWith('Some changes have not reached friends')), false, `and no line spoke of changes that wait (${said.join(' / ')})`)
  // The pressed button went away with the sheet that confirmed it: focus went to "Try again",
  // and to the link's "Copy" after it, and was at no frame on the page's heading.
  assert.equal(said.includes('focus: the heading'), false, 'focus did not pass over the heading')

  // A stop: its result says it, and the note that says the same is not put over it.
  await page.evaluate(() => window.__said.clear())
  await page.getByRole('button', { name: 'Stop sharing' }).click()
  await page.getByRole('dialog', { name: 'Stop sharing this link?' }).getByRole('button', { name: 'Stop sharing' }).click()
  await page.locator('.list-own').getByRole('button', { name: 'Share again' }).waitFor({ timeout: 20000 })
  await page.locator('.list-own .app-banner__title', { hasText: 'Sharing stopped.' }).waitFor({ timeout: 8000 })
  await page.waitForTimeout(600)
  said = await page.evaluate(() => [...window.__said])
  assert.equal(said.some((s) => s.startsWith('Sharing is stopped.')), false, `the stop is on the page once (${said.join(' / ')})`)
  assert.equal(said.includes('focus: the heading'), false, 'focus went from "Stop sharing" to "Share again", not over the heading')
  // Opened again later there is no result, and the note says it.
  await page.reload()
  await page.getByRole('heading', { level: 1, name: 'Kites' }).waitFor()
  const own = page.getByRole('button', { name: 'Share on its own' })
  if ((await own.getAttribute('aria-expanded')) !== 'true') await own.click()
  await page.locator('.list-own').getByText('Sharing is stopped. People with the link see it is no longer shared.').waitFor({ timeout: 8000 })
  assertNoProblems(u.problems)
  await u.context.close()
})

test('fixes: a list shared for the first time during an outage and changed under its warning: each change is answered at once, and the link comes with no line about changes', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'fx-first', state)
  const { page } = u
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl)
  await skipSetup(page)
  await ownListMade(page, baseUrl)
  const toast = (words) => page.locator('.toast:not(.is-leaving) .toast__message').filter({ hasText: words })
  // Whether the line about changes that wait is drawn, frame by frame.
  await page.evaluate(() => {
    window.__lineFrames = 0
    const look = () => {
      for (const el of document.querySelectorAll('[data-waiting-line]')) if (el.getClientRects().length > 0) window.__lineFrames++
      requestAnimationFrame(look)
    }
    look()
  })
  const share = await ownLinkButton(page)
  relay.pause()
  try {
    await share.click()
    await page.locator('.list-own').getByText('Not shared yet', { exact: true }).waitFor({ timeout: 20000 })
    await page.waitForTimeout(400)
    // The page says that the list is not with the servers, and a try is under way in the
    // background. A change is answered now, and not when its own send has given up too (that
    // send waits its turn behind the try: it took seven to eight seconds).
    for (const [name, words] of [
      [/Show prices/, 'Prices are hidden. Not sent to friends yet. Hippo keeps trying.'],
      [/Show notes/, 'Notes are hidden. Not sent to friends yet. Hippo keeps trying.'],
    ]) {
      const pressed = Date.now()
      await page.getByRole('switch', { name }).click()
      await toast(words).waitFor({ timeout: 3000 })
      assert.ok(Date.now() - pressed < 2500, `the change is answered at once (${Date.now() - pressed} ms)`)
    }
    await page.waitForTimeout(2500)
  } finally {
    relay.resume()
  }
  // The link comes when all of the list is out, and is revealed once: no line about changes
  // that wait shows under it for a moment (a send that found nothing left to send marked the
  // list as waiting when it began).
  const box = page.locator('.list-own input[readonly]')
  await box.waitFor({ timeout: 30000 })
  await page.waitForTimeout(2000)
  assert.equal(await page.evaluate(() => window.__lineFrames), 0, 'the line about changes that wait was drawn in no frame')
  assert.equal(await toast('Not sent').count(), 0, 'no toast still says "not sent"')
  // A friend who opens the link sees the list as it was changed.
  const link = await box.inputValue()
  const g = await newUser(browser, relay, 'fx-first-g', state)
  await g.page.goto(baseUrl)
  await skipSetup(g.page)
  await g.page.goto(link)
  await g.page.locator('.giver-items > article').first().waitFor({ timeout: 20000 })
  await g.page.waitForTimeout(800)
  assert.deepEqual(await g.page.locator('.giver-items > article h3').allTextContents(), ['Lamp', 'Socks', 'Mug'])
  assert.equal(await g.page.getByText('12', { exact: false }).count(), 0, 'no price shows')
  await g.context.close()
  assertNoProblems(u.problems)
  await u.context.close()
})

test('fixes: sync servers that take the connection and never answer: a stop and a first share of a list of six wishes are answered when the first sends are given up, not after every send', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'fx-none', state)
  const { page } = u
  await page.goto(baseUrl)
  await skipSetup(page)
  const wishes = ['Lamp', 'Socks', 'Mug', 'Kite', 'Bell', 'Drum']
  for (const title of wishes) await addItem(page, baseUrl, { title })
  const make = async (name) => {
    await page.goto(baseUrl + '#/list/new')
    await page.getByRole('heading', { level: 1, name: 'New list' }).waitFor()
    await page.getByRole('textbox', { name: 'List name' }).fill(name)
    await page.getByRole('radio', { name: 'Chosen' }).check()
    for (const title of wishes) await page.getByRole('checkbox', { name: title }).check()
    await page.getByRole('button', { name: 'Create list' }).click()
    await page.waitForURL((url) => /^#\/list\/[0-9a-f]{32}$/.test(url.hash))
    return ownLinkButton(page)
  }
  const warning = page.locator('main [data-share-retry]')
  const box = page.getByRole('textbox', { name: 'Link on its own' })
  // The words of the button that is busy, as long as it is.
  const busyWords = () =>
    page.evaluate(() => {
      const seen = new Set()
      window.__busy = seen
      const look = () => {
        const b = document.querySelector('main button[aria-busy="true"]')
        if (b) seen.add((b.querySelector('.label-swap__label:not([aria-hidden])')?.textContent ?? '').trim())
        if (window.__busy === seen) requestAnimationFrame(look)
      }
      look()
    })
  const saidBusy = () => page.evaluate(() => [...window.__busy])

  // 1. A stop. The cut-off of six wishes is seven sends, four at a time: every send of the
  // first four is given up after 8.5 seconds, and the run ends there. (One send after the
  // other, each waited for, was a minute with the button busy.)
  await (await make('Boats')).click()
  await box.waitFor({ timeout: 20000 })
  // (What the share sent is with the servers before they fall silent.)
  await page.waitForTimeout(1500)
  relay.silence(true)
  try {
    await page.getByRole('button', { name: 'Stop sharing' }).click()
    const yes = page.getByRole('dialog').getByRole('button', { name: 'Stop sharing' })
    await yes.waitFor()
    await busyWords()
    await yes.click()
    const pressed = Date.now()
    await warning.waitFor({ timeout: 60000 })
    const after = Date.now() - pressed
    assert.ok(after >= 7000 && after <= 14000, `the stop is answered when its first sends are given up (${after} ms)`)
    assert.ok((await saidBusy()).includes('Still sending…'), `and after five seconds its button says that it is still sending (${(await saidBusy()).join(' | ')})`)
    await page.getByText('Sharing not stopped yet').first().waitFor({ timeout: 2000 })
  } finally {
    relay.speak()
  }
  // With the servers back, the stop goes out with no press.
  await warning.waitFor({ state: 'detached', timeout: 45000 })
  await page.locator('main [data-share-start]').waitFor()

  // 2. A first share: six wishes and the list itself, and the run ends at the first four.
  const share = await make('Rafts')
  await page.waitForTimeout(1500)
  relay.silence(true)
  try {
    await busyWords()
    await share.click()
    const pressed = Date.now()
    await warning.waitFor({ timeout: 60000 })
    const after = Date.now() - pressed
    assert.ok(after >= 7000 && after <= 14000, `the first share is answered when its first sends are given up (${after} ms)`)
    assert.ok((await saidBusy()).includes('Still sending…'), `and after five seconds its button says that it is still sending (${(await saidBusy()).join(' | ')})`)
    assert.equal(await box.count(), 0, 'no link shows: nobody could open it')
  } finally {
    relay.speak()
  }
  // With the servers back, the link comes with no press, and a friend who opens it sees all
  // six wishes.
  await box.waitFor({ timeout: 45000 })
  const link = await box.inputValue()
  const g = await newUser(browser, relay, 'fx-none-g', state)
  await g.page.goto(baseUrl)
  await skipSetup(g.page)
  await g.page.goto(link)
  await g.page.locator('.giver-items > article').first().waitFor({ timeout: 20000 })
  await g.page.waitForTimeout(800)
  assert.deepEqual((await g.page.locator('.giver-items > article h3').allTextContents()).sort(), [...wishes].sort())
  await g.context.close()
  assertNoProblems(u.problems)
  await u.context.close()
})
