// Flows from the review fixes: link hygiene, keyboard focus, conflicts,
// price and contribution changes, owner retries while a relay is down,
// forgetting a list, and link rotation. Run after flows.test.mjs, with
// their own owner, list and givers.
import assert from 'node:assert/strict'
import { ownLinkButton, test } from './harness.mjs'
import { addItem, assertNoProblems, card, newUser, skipSetup } from './flows.test.mjs'

/** Console noise expected while the relay is deliberately down. */
const relayNoise = (p) => !/WebSocket|ERR_CONNECTION|connection/i.test(p)

async function openGiver(page, link) {
  await page.goto(link)
  await page.waitForURL(/#\/g\/[0-9a-f]{64}$/)
  await page.getByRole('heading', { level: 2, name: 'Wishes' }).waitFor()
}

test('review setup: an owner publishes a list with three wishes', async ({ browser, relay, baseUrl, state }) => {
  const owner = await newUser(browser, relay, 'r-owner', state)
  state.r = { owner }
  const { page } = owner
  await addItem(page, baseUrl, { title: 'Kite', price: '30' })
  await addItem(page, baseUrl, { title: 'Reading lamp', price: '100', contrib: true })
  await addItem(page, baseUrl, { title: 'Mug', price: '12' })
  await page.goto(baseUrl + '#/list/new')
  await page.getByRole('textbox', { name: 'List name' }).fill('Holiday')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of ['Kite', 'Reading lamp', 'Mug']) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await (await ownLinkButton(page)).click()
  state.r.link = await page.getByRole('textbox', { name: 'Link on its own' }).inputValue()
  state.r.listUrl = page.url()
  assert.equal(await page.title(), 'Your list - Hippo')
  assertNoProblems(owner.problems)
})

test('opening a share link takes its secret out of the address bar and history', async ({ browser, relay, baseUrl, state }) => {
  const a = await newUser(browser, relay, 'r-ann', state)
  state.r.ann = a
  const { page } = a
  await page.goto(baseUrl + '#/')
  await skipSetup(page)
  await openGiver(page, state.r.link)
  const payload = state.r.link.split('#/l/')[1]
  assert.ok(!page.url().includes(payload), 'payload still in the address bar')
  assert.equal(await page.title(), 'Shared list - Hippo')
  assert.ok(!(await page.title()).includes('Holiday'))
  // Reload and back/forward still work, and never bring the payload back.
  await page.reload()
  await page.getByRole('heading', { level: 1, name: 'Holiday' }).waitFor()
  await page.goBack()
  await page.waitForURL(/#\/$/)
  await page.goForward()
  await page.waitForURL(/#\/g\/[0-9a-f]{64}$/)
  await page.getByRole('heading', { level: 1, name: 'Holiday' }).waitFor()
  // Others can be invited from the giver view; the copied link opens the same list.
  await a.context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Copy link' }).click()
  await page.getByText('Link copied.', { exact: false }).waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(copied.split('#/l/')[1], payload)
  assertNoProblems(a.problems)
})

test('keyboard-only: claim a wish and land on its card', async ({ state }) => {
  const { page, problems } = state.r.ann
  await page.getByRole('heading', { level: 1, name: 'Holiday' }).focus()
  const target = card(page, 'Kite').getByRole('button', { name: "I'll get this" })
  for (let i = 0; i < 60 && !(await target.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  assert.ok(await target.evaluate((el) => el === document.activeElement), 'Tab never reached the button')
  // Wanted once: Enter is the claim. The card says whose it is, focus is on its name, and the
  // result is said once (the card shows it, so no message covers the page).
  await page.keyboard.press('Enter')
  await card(page, 'Kite').getByText("You're getting this").waitFor()
  await page.waitForFunction(() => document.activeElement?.textContent === 'Kite' && document.activeElement.tagName === 'H3')
  // (Words that are only said and come within half a second of others are said with them: the
  // copy in the test before this one may still be in the region, ahead of these.)
  await page.waitForFunction(() => document.querySelector('[data-notify-quiet]')?.textContent?.includes('You are getting Kite.'))
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert.equal(await page.locator('.toast').filter({ hasText: 'You are getting Kite.' }).count(), 0)
  assertNoProblems(problems)
})

test('two givers claim the same wish at once; the later one sees the conflict', async ({ browser, relay, state }) => {
  const b = await newUser(browser, relay, 'r-ben', state)
  const c = await newUser(browser, relay, 'r-cat', state)
  state.r.ben = b
  state.r.cat = c
  await Promise.all([openGiver(b.page, state.r.link), openGiver(c.page, state.r.link)])
  // Neither can see the other's claim before making their own: both claim while the relay is unreachable,
  // and both claims go out when it is back (each giver's view retries unsent claims).
  // Every word the waiting line ever shows is kept, however briefly it shows it.
  // And every moment at which a giver is told both that their gift lost and that it still waits.
  for (const u of [b, c]) {
    await u.page.evaluate(() => {
      window.__line = []
      window.__both = []
      new MutationObserver(() => {
        const lines = [...document.querySelectorAll('.giver-sending__line:not(.is-leaving)')]
        for (const el of lines) {
          if (!window.__line.includes(el.textContent)) window.__line.push(el.textContent)
        }
        const lost = document.body.textContent.includes('yours does not count')
        const waits = lines.some((el) => !el.classList.contains('giver-sending__line--sent')) || [...document.querySelectorAll('.giver-line__pending')].some((el) => el.textContent.includes('Not sent yet'))
        if (lost && waits && window.__both.length < 5) window.__both.push(`${lines.map((el) => el.textContent).join(' / ')} | label ${document.querySelectorAll('.giver-line__pending').length}`)
      }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
    })
  }
  relay.pause()
  try {
    for (const u of [b, c]) {
      await card(u.page, 'Mug').getByRole('button', { name: "I'll get this" }).click()
      await card(u.page, 'Mug').getByText('Not sent yet').waitFor()
    }
  } finally {
    relay.resume()
  }
  const conflictText = 'Someone else got this first, so yours does not count.'
  const seen = () => Promise.all([b, c].map((u) => card(u.page, 'Mug').getByText(conflictText).count()))
  // What each giver is told meanwhile: toasts, and the waiting line (which also says "Sent.").
  const told = new Map([b, c].map((u) => [u, new Set()]))
  const listen = async () => {
    for (const [u, heard] of told) {
      for (const t of await u.page.locator('.toast-region:not(.toast-region--inline) .toast').allTextContents()) heard.add(t)
      for (const line of await u.page.evaluate(() => window.__line)) heard.add(line)
    }
  }
  let counts = [0, 0]
  for (let i = 0; i < 180 && counts[0] + counts[1] === 0; i++) {
    await b.page.waitForTimeout(250)
    await listen()
    counts = await seen()
  }
  assert.deepEqual(counts.toSorted(), [0, 1], 'exactly one giver should see the conflict notice')
  const loser = counts[0] === 1 ? b : c
  const winner = loser === b ? c : b
  for (let i = 0; i < 12; i++) {
    await b.page.waitForTimeout(250)
    await listen()
  }
  // The giver whose gift does not count is told so by name, once, and is never told "Sent.".
  assert.ok(told.get(loser).has('Someone else got Mug first, so yours does not count.'), [...told.get(loser)].join(' | '))
  assert.ok(![...told.get(loser)].some((t) => t.includes('Sent.')), [...told.get(loser)].join(' | '))
  // From the moment the loss is on the screen, nothing there says the gift is still being sent:
  // not the line ("Hippo keeps trying"), and not "Not sent yet" on the card.
  assert.deepEqual(await loser.page.evaluate(() => window.__both), [], 'the loser is not told "does not count" and "not sent yet" together')
  // The other giver's wait ends with "Sent." where the wait was said, and no word of the gift that lost.
  assert.ok(told.get(winner).has('Sent.'), [...told.get(winner)].join(' | '))
  assert.ok(![...told.get(winner)].some((t) => t.includes('does not count')))
  assert.equal(await card(winner.page, 'Mug').getByText(/not counted/i).count(), 0)
  await card(loser.page, 'Mug').getByText('Not counted', { exact: true }).waitFor()
  await card(loser.page, 'Mug').getByRole('button', { name: 'Take back' }).waitFor()
  // Said once on the card, and the one thing left to do is to take it back.
  assert.equal(await card(loser.page, 'Mug').getByText(conflictText).count(), 1)
  assert.deepEqual(await card(loser.page, 'Mug').getByRole('button').allTextContents(), ['Take back'])
  // Taking back a gift that does not count is one press: nothing is asked.
  await card(loser.page, 'Mug').getByRole('button', { name: 'Take back' }).click()
  await card(loser.page, 'Mug').getByText('Someone is getting this').waitFor()
  assert.equal(await loser.page.locator('dialog[open]').count(), 0)
  assert.equal(await card(loser.page, 'Mug').getByRole('button').count(), 0)
  assertNoProblems(b.problems.filter(relayNoise))
  assertNoProblems(c.problems.filter(relayNoise))
})

test('a price change after pledges recomputes the progress', async ({ baseUrl, state }) => {
  const { page } = state.r.ann
  await card(page, 'Reading lamp').getByRole('button', { name: 'Chip in' }).click()
  const pledge = page.getByRole('dialog', { name: 'Chip in' })
  await pledge.getByRole('textbox', { name: 'Your amount' }).fill('25')
  await pledge.getByRole('button', { name: 'Chip in' }).click()
  await card(page, 'Reading lamp').getByText('You chipped in $25.00').waitFor()

  const owner = state.r.owner.page
  await owner.goto(baseUrl + '#/wishlist')
  await owner.getByRole('link', { name: /Reading lamp/ }).click()
  await owner.getByRole('textbox', { name: 'Price' }).fill('50')
  await owner.getByRole('button', { name: 'Save changes' }).click()
  await owner.waitForURL(/#\/wishlist$/)
  await page.waitForFunction(
    () => document.querySelector('[aria-valuetext="50% covered, $25.00 left"]') !== null,
    undefined,
    { timeout: 15_000 },
  )
})

test('contributions switched off after a pledge: no new pledges, mine can only go down', async ({ baseUrl, state }) => {
  const owner = state.r.owner.page
  await owner.goto(baseUrl + '#/wishlist')
  await owner.getByRole('link', { name: /Reading lamp/ }).click()
  await owner.getByRole('switch', { name: 'Let friends chip in' }).uncheck()
  await owner.getByRole('button', { name: 'Save changes' }).click()
  await owner.waitForURL(/#\/wishlist$/)

  const { page, problems } = state.r.ann
  const lamp = card(page, 'Reading lamp')
  await lamp.getByText(/Closed to new contributions/).waitFor({ timeout: 15_000 })
  assert.equal(await lamp.getByRole('button', { name: 'Chip in' }).count(), 0)
  assert.equal(await lamp.getByRole('button', { name: 'Cover the rest' }).count(), 0)
  await lamp.getByRole('button', { name: 'Change' }).click()
  const sheet = page.getByRole('dialog', { name: 'Change your amount' })
  await sheet.getByRole('textbox', { name: 'Your amount' }).fill('40')
  await sheet.getByRole('button', { name: 'Save' }).click()
  await sheet.getByText('you can only lower yours', { exact: false }).waitFor()
  await sheet.getByRole('textbox', { name: 'Your amount' }).fill('10')
  await sheet.getByRole('button', { name: 'Save' }).click()
  await lamp.getByText('You chipped in $10.00').waitFor()
  assertNoProblems(problems)
})

test('an owner edit made while the relay is down reaches givers once it is back, without opening the list', async ({ relay, baseUrl, state }) => {
  const owner = state.r.owner
  relay.pause()
  try {
    await owner.page.goto(baseUrl + '#/wishlist')
    await owner.page.getByRole('link', { name: /Kite/ }).click()
    await owner.page.getByRole('textbox', { name: 'Name' }).fill('Stunt kite')
    await owner.page.getByRole('button', { name: 'Save changes' }).click()
    await owner.page.waitForURL(/#\/wishlist$/)
    await owner.page.getByText('Saved here. Not sent to friends yet. Hippo keeps trying.').waitFor({ timeout: 20_000 })
  } finally {
    relay.resume()
  }
  // The owner stays on the wishlist; the background retry sends the change.
  const { page } = state.r.ben
  let seen = false
  for (let i = 0; i < 12 && !seen; i++) {
    await page.reload()
    await page.getByRole('heading', { level: 2, name: 'Wishes' }).waitFor()
    seen = await card(page, 'Stunt kite')
      .waitFor({ timeout: 5_000 })
      .then(() => true)
      .catch(() => false)
  }
  assert.ok(seen, 'the edit never reached the giver')
  assert.match(owner.page.url(), /#\/wishlist$/)
  assertNoProblems(owner.problems.filter(relayNoise))
})

test('removing a list from this device and opening the link again keeps my gifts mine', async ({ state }) => {
  const { page, problems } = state.r.ann
  await openGiver(page, state.r.link)
  await card(page, 'Stunt kite').getByText("You're getting this").waitFor()
  await page.getByRole('button', { name: 'Remove from this device' }).click()
  const sheet = page.getByRole('dialog', { name: 'Remove this list from this device?' })
  await sheet.getByText(/You have 2 gifts here/).waitFor()
  await sheet.getByRole('button', { name: 'Remove from this device' }).click()
  await page.waitForURL(/#\/lists$/)
  assert.equal(await page.getByRole('link', { name: /Holiday/ }).count(), 0)

  await openGiver(page, state.r.link)
  const kite = card(page, 'Stunt kite')
  await kite.getByText("You're getting this").waitFor()
  await kite.getByRole('button', { name: 'Take back' }).waitFor()
  await card(page, 'Reading lamp').getByText('You chipped in $10.00').waitFor()
  assertNoProblems(problems.filter(relayNoise))
})

test('a new link cuts off the old one and starts clean', async ({ state }) => {
  const owner = state.r.owner.page
  await owner.goto(state.r.listUrl)
  await owner.getByRole('button', { name: 'Make a new link' }).click()
  await owner.getByRole('dialog').getByRole('button', { name: 'Make a new link' }).click()
  const box = owner.getByRole('textbox', { name: 'Link on its own' })
  await owner.waitForFunction((old) => document.querySelector('[data-testid="share-link"]')?.value !== old, state.r.link)
  const fresh = await box.inputValue()
  assert.notEqual(fresh, state.r.link)

  const { page, problems } = state.r.ann
  await page.goto(state.r.link)
  await page.waitForURL(/#\/g\/[0-9a-f]{64}$/)
  await page.getByText('This list is no longer shared.').waitFor({ timeout: 15_000 })
  await page.getByRole('heading', { name: 'Your gifts from this list' }).waitFor()
  await card(page, 'Stunt kite').getByText('You are getting this').waitFor()
  assert.equal(await page.getByText(/Removed by the owner|A removed wish/).count(), 0)

  await openGiver(page, fresh)
  for (const t of ['Stunt kite', 'Reading lamp', 'Mug']) {
    await card(page, t).getByRole('button', { name: "I'll get this" }).waitFor()
    assert.equal(await card(page, t).locator('.status-pill, .giver-line').count(), 0, `${t} should start clean`)
  }
  assert.equal(await page.getByText(/You are getting this|You're getting this/).count(), 0)
  assertNoProblems(problems.filter(relayNoise))
})

test('review cleanup', async ({ state }) => {
  for (const u of [state.r?.owner, state.r?.ann, state.r?.ben, state.r?.cat]) await u?.context.close()
})
