// Lists inside the shared wishlist, end to end: a list shared from its own page when the wishlist
// was never shared by hand gives a working link; that link opens the list on its own, under its
// name, with a way to the whole wishlist, where each list is a chip; a wishlist shared with no lists
// has no chips; and on an owned site a list switched onto the front page opens on its own for a
// visitor. Accessibility: axe at three widths in both themes, chips with `aria-pressed` and 44px
// targets, the three-way choice of wishes a radio group.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { animationsDone, test, transitionDone } from './harness.mjs'
import { addItem, assertNoProblems, newUser, skipSetup } from './flows.test.mjs'

const { AxeBuilder } = createRequire(import.meta.url)('@axe-core/playwright')

const h1 = (page, name) => page.getByRole('heading', { level: 1, name })

/** No serious or critical WCAG 2.2 AA violations and no sideways scrolling, at 390, 1024 and 1440, light and dark. */
async function axe(page, label) {
  await transitionDone(page)
  for (const [w, h] of [
    [390, 844],
    [1024, 768],
    [1440, 900],
  ]) {
    for (const scheme of ['light', 'dark']) {
      await page.setViewportSize({ width: w, height: h })
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await animationsDone(page)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      assert.ok(overflow <= 0, `${label} at ${w} ${scheme}: ${overflow}px of sideways scrolling`)
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
      assert.deepEqual(bad.map((v) => `${label} at ${w} ${scheme}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), [])
    }
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
}

/** Every chip in the group is a toggle with `aria-pressed` and at least 44px tall. */
async function checkChips(group) {
  const chips = await group.getByRole('button').all()
  assert.ok(chips.length > 0)
  for (const chip of chips) {
    assert.match((await chip.getAttribute('aria-pressed')) ?? '', /^(true|false)$/)
    const box = await chip.boundingBox()
    assert.ok(box && box.height >= 44, `chip is ${box?.height}px tall`)
  }
}

const articles = (page) => page.getByRole('article')

async function waitUntil(check, timeoutMs = 20000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 100))
  }
}

/** Adds a wish in a category that already exists. */
async function addInCategory(page, baseUrl, title, category) {
  await page.goto(baseUrl + '#/item/new')
  await h1(page, 'Add a wish').waitFor()
  await page.getByRole('textbox', { name: 'Name' }).fill(title)
  await page.getByRole('button', { name: category, pressed: false }).click()
  await page.getByRole('button', { name: 'Add to wishlist' }).click()
  await page.waitForURL(/#\/wishlist$/)
}

test('lists: a list shared from its page gives a working link to only its wishes, and the whole wishlist has a chip for it', async ({ browser, relay, baseUrl, state }) => {
  const owner = await newUser(browser, relay, 'hl-owner', state)
  const { page } = owner
  await page.goto(baseUrl)
  await skipSetup(page)
  await addItem(page, baseUrl, { title: 'Kite', newCategory: 'Outdoors' })
  await addInCategory(page, baseUrl, 'Tent', 'Outdoors')
  await addItem(page, baseUrl, { title: 'Teapot' })

  // A list of wishes by category. The choice of wishes is one radio group.
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('textbox', { name: 'List name' }).fill('Camping')
  const which = page.getByRole('radiogroup', { name: 'Which wishes' })
  assert.equal(await which.getByRole('radio').count(), 3)
  assert.equal(await page.getByRole('radio', { name: 'All wishes' }).isChecked(), true)
  await page.getByRole('radio', { name: 'By category' }).check()
  await page.getByText('Choose a category to add its wishes.').waitFor()
  await page.getByRole('group', { name: 'Include' }).getByRole('button', { name: 'Outdoors' }).click()
  await page.getByRole('group', { name: 'Include' }).getByRole('button', { name: 'Outdoors', pressed: true }).waitFor()
  // With no category included, the form says what to do; new lists are on the wishlist, so the form has no switch for it.
  await page.getByText('Choose a category to add its wishes.').waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('switch', { name: /on your wishlist/i }).count(), 0)
  await page.getByRole('button', { name: 'Create list' }).click()
  await h1(page, 'Camping').waitFor()
  assert.equal(await page.getByRole('switch', { name: 'Show on your wishlist' }).isChecked(), true)
  await page.getByRole('group', { name: 'Leave out' }).waitFor({ state: 'detached' })
  for (const t of ['Kite', 'Tent']) await page.getByRole('button', { name: `Take ${t} off this list` }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Take Teapot off this list' }).count(), 0)
  await checkChips(page.getByRole('group', { name: 'Include' }))
  await axe(page, 'list editor')

  // The wishlist was never shared by hand: "Share this list" shares it, and gives this list's link.
  await page.getByRole('button', { name: 'Share this list' }).click()
  const box = page.getByTestId('wishlist-link')
  await box.waitFor({ timeout: 20000 })
  const link = await box.inputValue()
  assert.match(link, /#\/l\/[A-Za-z0-9_-]+\/[0-9a-f]{32}$/)
  await page.getByText('The link opens this list. People can also open your whole wishlist from it.').waitFor()
  // Both links on the page have their own names.
  await page.getByRole('button', { name: 'Copy link to this list' }).waitFor()
  assert.equal(await page.getByText(/share your wishlist first/i).count(), 0)
  // The wishlist is shared now, and not on any front page (this site has no owner).
  await page.goto(baseUrl + '#/lists')
  await page.getByRole('link', { name: /Your wishlist/ }).waitFor()
  assert.equal(await page.getByRole('link', { name: /Your wishlist/ }).getByText('Not shared yet').count(), 0)
  await page.getByRole('link', { name: /Camping/ }).getByText(/· On your wishlist$/).waitFor()
  await axe(page, 'lists')

  // A friend opens the list's link: only its wishes, under its name, and no chips.
  const giver = await newUser(browser, relay, 'hl-giver', state)
  const g = giver.page
  await g.goto(link)
  await h1(g, 'Camping').waitFor({ timeout: 20000 })
  await g.waitForURL(/#\/g\/[0-9a-f]+\/[0-9a-f]{32}$/)
  await g.getByRole('article', { name: 'Kite' }).waitFor()
  assert.equal(await articles(g).count(), 2)
  assert.equal(await g.getByRole('group', { name: 'Lists' }).count(), 0)
  await axe(g, 'one list inside the wishlist')

  // A gift made here, and the whole wishlist opened before the servers have answered (they take
  // over a second): the other view finds the gift on its way, and says nothing of a wait, as the
  // view it was made on would not. No "Not sent yet" on its card, no line, and no "Sent.".
  await g.evaluate(() => {
    window.__waits = []
    const look = () => {
      const said = [...document.querySelectorAll('.giver-line__pending, .giver-sending__line')].map((el) => el.textContent)
      if (said.length > 0 && window.__waits.length < 5) window.__waits.push(said.join(' / '))
      requestAnimationFrame(look)
    }
    look()
  })
  relay.setLatency(1200)
  await g.getByRole('article', { name: 'Kite' }).getByRole('button', { name: "I'll get this" }).click()

  // "See the whole wishlist": every wish, and a chip per list.
  await g.getByRole('link', { name: 'See the whole wishlist' }).click()
  await g.waitForURL(/#\/g\/[0-9a-f]+$/)
  await h1(g, 'Wishlist').waitFor()
  await g.getByRole('article', { name: 'Teapot' }).waitFor()
  assert.equal(await articles(g).count(), 3)
  // The gift is mine on this view too, and went out without a word about waiting.
  await g.getByRole('article', { name: 'Kite' }).getByText("You're getting this").waitFor()
  await g.waitForTimeout(3600)
  assert.deepEqual(await g.evaluate(() => window.__waits), [], 'a gift on its way is not said to wait by the view opened after it')
  relay.setLatency(0)
  await g.getByRole('article', { name: 'Kite' }).getByRole('button', { name: 'Take back' }).click()
  await g.getByRole('article', { name: 'Kite' }).getByRole('button', { name: "I'll get this" }).waitFor({ timeout: 20000 })
  const chips = g.getByRole('group', { name: 'Lists' })
  await chips.getByRole('button', { name: 'All wishes', pressed: true }).waitFor()
  await checkChips(chips)
  // Choosing a chip shows that list's wishes and does not change the address; a reload keeps it.
  const address = g.url()
  await chips.getByRole('button', { name: 'Camping' }).click()
  await chips.getByRole('button', { name: 'Camping', pressed: true }).waitFor()
  // The choice is said once to screen readers; the count beside the heading is not a live region
  // (it changes with every gift), and the words said do not stay on the page as a second copy.
  await g.locator('.sr-only[aria-live="polite"]', { hasText: 'Camping: 2 still open' }).waitFor({ state: 'attached' })
  await g.waitForFunction(() => document.querySelectorAll('article').length === 2)
  const count = g.locator('.app-note', { hasText: 'Camping: 2 still open' })
  await count.waitFor()
  assert.equal(await count.getAttribute('aria-live'), null)
  await g.locator('.sr-only[aria-live="polite"]', { hasText: 'still open' }).waitFor({ state: 'detached', timeout: 6000 })
  assert.equal(g.url(), address)
  await axe(g, 'the whole wishlist, one list chosen')
  await g.reload()
  await chips.getByRole('button', { name: 'Camping', pressed: true }).waitFor({ timeout: 20000 })

  // A new wish in the category joins the list for friends, without touching the list.
  await addInCategory(page, baseUrl, 'Lantern', 'Outdoors')
  await g.goto(link)
  // The whole wishlist is still on screen until the route changes: wait for the list's own view.
  await g.waitForURL(/#\/g\/[0-9a-f]+\/[0-9a-f]{32}$/)
  await h1(g, 'Camping').waitFor({ timeout: 20000 })
  await g.getByRole('article', { name: 'Lantern' }).waitFor({ timeout: 20000 })
  await g.waitForFunction(() => document.querySelectorAll('article').length === 3)

  // Taken off the wishlist: its link no longer shows the whole wishlist, only a short state with
  // the way to it.
  await page.goto(baseUrl + '#/lists')
  await page.getByRole('link', { name: /Camping/ }).click()
  await h1(page, 'Camping').waitFor()
  await page.getByRole('switch', { name: 'Show on your wishlist' }).click()
  // The toast comes once the change has been sent.
  await page.getByText(/^Off your wishlist\. Friends will see the update\.$/).waitFor({ timeout: 20000 })
  await g.goto(link)
  await g.getByText('This list is no longer shown.').waitFor({ timeout: 20000 })
  await h1(g, 'Wishlist').waitFor()
  assert.equal(await articles(g).count(), 0)
  assert.equal(await g.getByRole('group', { name: 'Lists' }).count(), 0)
  await axe(g, 'a list no longer on the wishlist')
  await g.getByRole('link', { name: 'See the whole wishlist' }).click()
  await g.waitForURL(/#\/g\/[0-9a-f]+$/)
  await g.getByRole('article', { name: 'Teapot' }).waitFor({ timeout: 20000 })
  assert.equal(await articles(g).count(), 4)

  assertNoProblems(owner.problems)
  assertNoProblems(giver.problems)
  await Promise.all([owner.context.close(), giver.context.close()])
})

test('lists: sharing only the wishlist, with no lists, shows no chips', async ({ browser, relay, baseUrl, state }) => {
  const owner = await newUser(browser, relay, 'hl-only', state)
  const { page } = owner
  await page.goto(baseUrl)
  await skipSetup(page)
  await addItem(page, baseUrl, { title: 'Book light' })
  await page.goto(baseUrl + '#/wishlist')
  await page.getByRole('link', { name: 'Share your wishlist' }).click()
  await h1(page, 'Your wishlist').waitFor()
  await page.getByRole('button', { name: 'Share your wishlist' }).click()
  const link = await page.getByTestId('share-link').inputValue()
  assert.match(link, /#\/l\/[A-Za-z0-9_-]+$/)
  await axe(page, 'the wishlist page')
  const giver = await newUser(browser, relay, 'hl-only-giver', state)
  await giver.page.goto(link)
  await giver.page.getByRole('article', { name: 'Book light' }).waitFor({ timeout: 20000 })
  assert.equal(await giver.page.getByRole('group', { name: 'Lists' }).count(), 0)
  assert.equal(await giver.page.getByText('See the whole wishlist').count(), 0)
  assertNoProblems(owner.problems)
  assertNoProblems(giver.problems)
  await Promise.all([owner.context.close(), giver.context.close()])
})

// ---- An owned site (as in owner.test.mjs: the loopback stand-ins for the address and owner id) ----

function onLocalhost(baseUrl) {
  const u = new URL(baseUrl)
  u.hostname = 'localhost'
  return u.href
}

function at(base, hash, owner) {
  const q = new URLSearchParams({ site: base })
  if (owner) q.set('owner', owner)
  return `${base}?${q}#${hash}`
}

/** Claims the site from Settings and reloads as a rebuilt site would. Returns the owner id. */
async function claimSite(page, context, L) {
  await page.goto(at(L, '/'))
  await page.getByRole('button', { name: 'Skip setup' }).click()
  await page.waitForURL(/#\/$/)
  await page.goto(L + '#/settings')
  await page.getByRole('link', { name: 'Make this site mine' }).click()
  await page.getByTestId('claim-site').click()
  await page.getByTestId('owner-id').waitFor()
  const ownerId = (await page.getByTestId('owner-id').textContent())?.trim() ?? ''
  await context.route('**/hippo.json', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), owner: ownerId } })
  })
  await context.addInitScript((id) => {
    try {
      sessionStorage.setItem('hippo:owner-test', id)
    } catch {
      // about:blank and downloads have no storage
    }
  }, ownerId)
  const reloaded = page.waitForEvent('load', { timeout: 30000 })
  await page.getByRole('button', { name: 'Check now' }).click()
  await reloaded
  await h1(page, 'This site is yours').waitFor({ timeout: 20000 })
  await context.unroute('**/hippo.json')
  return ownerId
}

test('lists: on an owned site, a list switched onto the front page opens on its own for a visitor', async ({ browser, relay, baseUrl, state }) => {
  const L = onLocalhost(baseUrl)
  const owner = await newUser(browser, relay, 'hl-site-owner', state)
  const { page } = owner
  const ownerId = await claimSite(page, owner.context, L)
  const ownerHex = await import(new URL('../src/core/owner/owner-id.ts', import.meta.url).href).then((m) => m.decodeOwnerId(ownerId))
  const frontEvents = () => relay.events.filter((e) => e.pubkey === ownerHex).map((e) => e.id).sort().join()

  await addItem(page, L, { title: 'Snow boots' })
  await addItem(page, L, { title: 'Sled' })
  await page.goto(L + '#/list/new')
  await page.getByRole('textbox', { name: 'List name' }).fill('Winter')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  await page.getByRole('checkbox', { name: 'Sled' }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await h1(page, 'Winter').waitFor()
  // The switch sits with the list's link; the wishlist is not shared yet, and turning it on shares it.
  const front = page.getByRole('switch', { name: "Show on this site's front page" })
  await page.getByText(/Turning this on shares your wishlist/).waitFor()
  const before = frontEvents()
  await front.click()
  await page.waitForFunction(() => document.querySelector('[data-testid="front-page-switch"]')?.checked === true)
  await page.getByTestId('wishlist-link').waitFor({ timeout: 20000 })
  await waitUntil(() => frontEvents() !== before)
  await axe(page, 'list editor on an owned site')

  // A visitor: the front page opens the list on its own, then the whole wishlist from there.
  const visitor = await newUser(browser, relay, 'hl-visitor', state)
  const v = visitor.page
  await v.goto(at(L, '/', ownerId))
  await h1(v, 'A gift list for you').waitFor({ timeout: 30000 })
  await v.getByRole('button', { name: 'See the list' }).click()
  await h1(v, 'Winter').waitFor({ timeout: 30000 })
  await v.getByRole('article', { name: 'Sled' }).waitFor()
  assert.equal(await articles(v).count(), 1)
  assert.equal(await v.getByRole('group', { name: 'Lists' }).count(), 0)
  await axe(v, 'front page, one list')
  await v.getByRole('button', { name: 'See the whole wishlist' }).click()
  await v.getByRole('article', { name: 'Snow boots' }).waitFor({ timeout: 20000 })
  assert.equal(await articles(v).count(), 2)
  await v.getByRole('group', { name: 'Lists' }).getByRole('button', { name: 'Winter', pressed: false }).waitFor()

  assertNoProblems(owner.problems)
  assertNoProblems(visitor.problems)
  await Promise.all([owner.context.close(), visitor.context.close()])
})

test('lists: sharing the wishlist leaves the front page off; stopping it shows on its lists with a way to share again', async ({ browser, relay, baseUrl, state }) => {
  const L = onLocalhost(baseUrl)
  const owner = await newUser(browser, relay, 'hl-front-off', state)
  const { page } = owner
  await claimSite(page, owner.context, L)
  await addItem(page, L, { title: 'Rain boots' })
  await page.goto(L + '#/list/new')
  await page.getByRole('textbox', { name: 'List name' }).fill('Garden')
  await page.getByRole('button', { name: 'Create list' }).click()
  await h1(page, 'Garden').waitFor()
  const listUrl = page.url()

  // Sharing from the wishlist's page does not put it on the front page; the switch says "your wishlist".
  await page.goto(L + '#/list/main')
  await h1(page, 'Your wishlist').waitFor()
  await page.getByRole('button', { name: 'Share your wishlist' }).click()
  await page.getByTestId('share-link').waitFor({ timeout: 20000 })
  const front = page.getByRole('switch', { name: "Show on this site's front page" })
  await front.waitFor()
  await page.waitForTimeout(500)
  assert.equal(await front.isChecked(), false)
  await page.getByText(/Anyone who opens localhost:\d+ can see your wishlist, without a link, and so can the sync servers\./).waitFor()

  // Stopping says what it affects.
  await page.getByRole('button', { name: 'Stop sharing' }).click()
  const sheet = page.getByRole('dialog')
  await sheet.getByText('Stops your wishlist and every list on it. You can share again with the same link.').waitFor()
  await sheet.getByRole('button', { name: 'Stop sharing' }).click()
  await page.getByRole('button', { name: 'Share again' }).waitFor({ timeout: 20000 })
  assert.equal(await front.isChecked(), false)

  // The list's page says why the list is not shared, and shares the wishlist again.
  await page.goto(listUrl)
  await h1(page, 'Garden').waitFor()
  await page.getByText('You stopped sharing your wishlist, so this list is not shared either.').waitFor()
  await axe(page, 'a list whose wishlist was stopped')
  await page.getByRole('button', { name: 'Share your wishlist again' }).click()
  await page.getByTestId('wishlist-link').waitFor({ timeout: 20000 })
  assert.equal(await page.getByText('You stopped sharing your wishlist', { exact: false }).count(), 0)

  assertNoProblems(owner.problems)
  await owner.context.close()
})
