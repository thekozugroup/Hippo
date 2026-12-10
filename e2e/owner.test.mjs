// The site's owner (0.2.0), end to end, with Chromium's virtual WebAuthn authenticator (PRF on):
// claiming the site, adding a passkey, signing out and back in with it, the front page for
// visitors (claims and chip-ins, no way to add), refusing a wrong passkey and another Hippo's
// passkey, link auto-fill through a local stand-in for the site's function, and a site without
// an owner left exactly as it was. Passkeys need a domain name, so this runs on localhost; the
// loopback-only `?site=` and `?owner=` stand in for the address and owner id a build would carry.
// Screenshots go to HIPPO_SHOTS when set.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { animationsDone, need, ownLinkButton, ROOT, test, transitionDone } from './harness.mjs'
import { addItem, assertNoProblems, card, newUser } from './flows.test.mjs'
import { createRequire } from 'node:module'

const { AxeBuilder } = createRequire(import.meta.url)('@axe-core/playwright')

/**
 * At 390, 1024 and 1440 wide, light and dark: no serious or critical WCAG 2.2 AA violations (axe)
 * and no sideways scrolling. Ends at 390 wide, light.
 */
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

const SHOTS = process.env.HIPPO_SHOTS
const h1 = (page, name) => page.getByRole('heading', { level: 1, name })

/** The same build at localhost (passkeys need a domain, not an IP address). */
function onLocalhost(baseUrl) {
  const u = new URL(baseUrl)
  u.hostname = 'localhost'
  return u.href
}

/** The page address with the loopback stand-ins for the site and (optionally) its owner. */
function at(base, hash, owner) {
  const q = new URLSearchParams({ site: base })
  if (owner) q.set('owner', owner)
  return `${base}?${q}#${hash}`
}

async function authenticator(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  })
  return { cdp, authenticatorId }
}

async function shots(page, name, scrollTo, sizes = [[390, 844], [1024, 768], [1440, 900]]) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  // A toast from the step before would cover the screen: close it.
  for (const b of await page.locator('.toast button').all()) await b.click().catch(() => undefined)
  await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => undefined)
  for (const [w, h] of sizes) {
    for (const scheme of ['light', 'dark']) {
      await page.setViewportSize({ width: w, height: h })
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await animationsDone(page)
      if (scrollTo) await scrollTo.evaluate((el) => el.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: `${SHOTS}/${name}-${w}-${scheme}.png` })
    }
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
}

async function skipSetup(page) {
  await page.getByRole('button', { name: 'Skip setup' }).click()
  await page.waitForURL(/#\/$/)
}

const { createPreviewHandler } = await import(new URL('../api/preview.js', import.meta.url).href)

const SHOP_PAGE = `<!doctype html><html><head><title>Ignored</title>
<meta property="og:title" content="Copper kettle">
<meta property="og:image" content="https://img.shop.example.com/kettle.jpg">
<meta property="product:price:amount" content="64.50"><meta property="product:price:currency" content="USD">
</head><body></body></html>`

/** Serves /api/preview on the page's own origin with the real function (api/preview.js) and a stand-in network. */
async function standInFunction(page, ownerHex, { delayMs = 0 } = {}) {
  const calls = []
  const network = {
    resolve: async (host) => (host === 'shop.example.com' ? [{ address: '93.184.216.34', family: 4 }] : []),
    request: async ({ url }) => {
      await new Promise((r) => setTimeout(r, delayMs))
      return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: new TextEncoder().encode(url.hostname === 'shop.example.com' ? SHOP_PAGE : ''), truncated: false }
    },
  }
  const handler = createPreviewHandler({ owner: ownerHex, network })
  await page.context().route('**/api/preview', async (route) => {
    const req = route.request()
    calls.push({ method: req.method(), auth: req.headers().authorization ?? null })
    const res = await handler(new Request(req.url(), { method: req.method(), headers: req.headers(), ...(req.method() === 'POST' ? { body: req.postData() ?? '' } : {}) }))
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.text() })
  })
  return calls
}

async function waitUntil(check, timeoutMs = 20000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 100))
  }
}

function ownerHexOf(id) {
  // The owner id's public key is what the function checks; read it the way the app does.
  return import(new URL('../src/core/owner/owner-id.ts', import.meta.url).href).then((m) => m.decodeOwnerId(id))
}

test('owner: the initial JavaScript stays under 200 kB gzip', async () => {
  const html = readFileSync(ROOT + 'dist/index.html', 'utf8')
  const files = [...html.matchAll(/assets\/[^"]+\.js/g)].map((m) => m[0])
  const total = files.reduce((n, f) => n + gzipSync(readFileSync(ROOT + 'dist/' + f), { level: 9 }).length, 0)
  assert.ok(total < 200_000, `initial JavaScript is ${total} bytes gzip`)
})

test('owner: a site without an owner behaves as before 0.2.0', async ({ browser, relay, baseUrl, state }) => {
  const u = await newUser(browser, relay, 'unowned', state)
  const calls = []
  await u.context.route('**/api/preview', (route) => {
    calls.push(route.request().url())
    return route.fulfill({ status: 404, body: '' })
  })
  // Whatever the build says, no owner applies here (the suite's default, `?owner=none`).
  await u.page.goto(baseUrl)
  // A first visit gets setup, as always, and its own wishlist.
  await u.page.getByRole('button', { name: 'Get started' }).waitFor()
  await skipSetup(u.page)
  await addItem(u.page, baseUrl, { title: 'Garden chair' })
  await u.page.goto(baseUrl + '#/wishlist')
  await u.page.getByText('Garden chair').waitFor()
  await u.page.goto(baseUrl + '#/settings')
  await u.page.getByRole('link', { name: 'Make this site mine' }).waitFor()
  // The opt-in Microlink lookup is offered as before, off.
  assert.equal(await u.page.getByRole('switch', { name: 'Look up link titles and pictures' }).isChecked(), false)
  assert.equal(await u.page.getByRole('link', { name: 'Owner sign in' }).count(), 0)
  assert.deepEqual(calls, [], 'nothing asks for the preview function')
  assertNoProblems(u.problems)
  await u.context.close()
})

test('owner: claim the site, add a passkey, sign out, sign back in with the passkey, add a wish', async ({ browser, relay, baseUrl, state }) => {
  const L = onLocalhost(baseUrl)
  const a = await newUser(browser, relay, 'site-owner', state)
  await authenticator(a.page)
  await a.page.goto(at(L, '/'))
  await skipSetup(a.page)

  // Make this site mine: the owner id, the two ways to set it, then the site reports it.
  await a.page.goto(L + '#/settings')
  await a.page.getByRole('link', { name: 'Make this site mine' }).click()
  await h1(a.page, 'Make this site mine').waitFor()
  await a.page.getByTestId('claim-site').click()
  // Focus moves to the new owner id's heading, not to the page.
  await a.page.waitForFunction(() => document.activeElement?.id === 'claim-id')
  const ownerId = (await a.page.getByTestId('owner-id').textContent())?.trim() ?? ''
  assert.match(ownerId, /^hippo1[02-9ac-hj-np-z]{58}$/)
  await a.page.getByText('HIPPO_OWNER', { exact: true }).waitFor()
  await a.page.getByText('hippo.config.json', { exact: true }).first().waitFor()
  // The file's contents wrap inside their block and have their own copy button.
  assert.equal((await a.page.getByTestId('owner-config').textContent())?.trim(), `{ "owner": "${ownerId}" }`)
  await a.page.getByRole('button', { name: 'Copy file contents' }).waitFor()
  assert.ok(await a.page.getByTestId('owner-config').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the file contents fit their block at 390')
  await shots(a.page, 'owner-claim')
  await axe(a.page, 'make this site mine')
  // The redeploy: the site's hippo.json names this owner, and the new build carries it (here the
  // loopback stand-in, applied on the next load as a rebuilt page would carry it).
  await a.context.route('**/hippo.json', async (route) => {
    const res = await route.fetch()
    const info = await res.json()
    await route.fulfill({ response: res, json: { ...info, owner: ownerId } })
  })
  await a.context.addInitScript((id) => {
    try {
      sessionStorage.setItem('hippo:owner-test', id)
    } catch {
      // about:blank and downloads have no storage
    }
  }, ownerId)
  const reloaded = a.page.waitForEvent('load', { timeout: 30000 })
  await a.page.getByRole('button', { name: 'Check now' }).click()
  // This page is the older build: it loads the new one by itself.
  await reloaded
  await h1(a.page, 'This site is yours').waitFor({ timeout: 20000 })
  await a.page.getByTestId('claim-status').getByText(/Visitors now see your front page/).waitFor()
  // Every surface agrees after the reload: Home asks for a passkey, Settings says you are the owner.
  await a.page.goto(L + '#/')
  await a.page.getByRole('link', { name: /Add a passkey/ }).waitFor()
  assert.equal(await a.page.getByText(/Set your owner id/).count(), 0)
  await a.page.goto(L + '#/settings')
  await a.page.getByText('You are the owner. Visitors see', { exact: false }).waitFor()
  await a.context.unroute('**/hippo.json')
  state.siteOwner = { ...a, ownerId, L }

  // From now on the page carries the owner id (as a rebuilt site would).
  await a.page.goto(at(L, '/owner/passkeys', ownerId))
  await h1(a.page, 'Passkeys').waitFor()
  await a.page.getByRole('textbox', { name: 'Passkey name' }).fill('Test key')
  const before = relay.events.length
  await a.page.getByTestId('add-passkey').click()
  await a.page.getByTestId('passkey-list').getByText('Test key').waitFor({ timeout: 20000 })
  await waitUntil(() => relay.events.length > before)
  await a.page.getByText(/^Passkey added/).waitFor({ timeout: 20000 })
  // Nothing on a relay reads as the account or the site: no plain owner id, no secret, no label.
  assert.ok(!relay.events.some((e) => JSON.stringify(e).includes('Test key')))
  await shots(a.page, 'owner-passkeys')
  await axe(a.page, 'passkeys')

  // On a computer, the page that hands the account to the Android app says the step is done on the phone.
  await a.page.goto(at(L, '/owner/app', ownerId))
  await h1(a.page, 'Open the Hippo app').waitFor()
  await a.page.getByText(/Do this on your Android phone/).waitFor()
  await shots(a.page, 'owner-app-computer')
  await axe(a.page, 'owner app page')

  // Settings names the relays "Sync servers" in plain words.
  await a.page.goto(at(L, '/settings', ownerId))
  // (Under a closed disclosure near the bottom, for whoever runs this copy.)
  const servers = a.page.locator('summary', { hasText: 'Sync servers' })
  await servers.click()
  await a.page.getByText(/^Your wishes travel encrypted through these public servers\./).waitFor()
  await shots(a.page, 'owner-settings-sync-servers', servers)

  // Home leads there: the passkey task is done now.
  await a.page.goto(L + '#/')
  await h1(a.page, /wishlist/i).waitFor()
  assert.equal(await a.page.getByRole('link', { name: /Add a passkey/ }).count(), 0)

  // Sign out on this device (and remove its copy): now a visitor here.
  await a.page.goto(L + '#/settings')
  await a.page.getByRole('button', { name: 'Sign out' }).click()
  await a.page.getByRole('button', { name: 'Sign out and remove' }).click()
  await a.page.waitForURL(/#\/$/)
  await a.page.goto(L + '#/item/new')
  await h1(a.page, 'Owner sign in').waitFor()
  await shots(a.page, 'owner-sign-in')
  await axe(a.page, 'owner sign in')
  // "Use my recovery code" puts focus in the field.
  await a.page.getByRole('button', { name: 'Use recovery code' }).click()
  await a.page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA')

  // Someone else's wish is in this browser: owner sign-in stops and asks; nothing merges by default.
  await a.page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const q = indexedDB.open('hippo')
        q.onsuccess = () => {
          const t = q.result.transaction('items', 'readwrite')
          t.objectStore('items').put({ id: 'ab'.repeat(16), title: 'Someone else wish', quantity: 1, importance: 'want', categoryIds: [], allowContributions: false, createdAt: 1, updatedAt: 1 })
          t.oncomplete = () => resolve(undefined)
          t.onerror = () => reject(t.error)
        }
      }),
  )

  // Back in with the passkey alone.
  await a.page.getByTestId('owner-passkey').click()
  await a.page.getByRole('heading', { name: 'This browser has its own wishes' }).waitFor({ timeout: 20000 })
  const download = a.page.waitForEvent('download')
  await a.page.getByTestId('owner-local-remove').click()
  await download
  await a.page.waitForURL((url) => url.hash === '#/item/new', { timeout: 20000 })
  await h1(a.page, 'Add a wish').waitFor()
  await addItem(a.page, L, { title: 'Copper pan', price: '80' })
  await a.page.goto(L + '#/wishlist')
  await a.page.getByText('Copper pan').waitFor()
  assert.equal(await a.page.getByText('Someone else wish').count(), 0, 'the other wish was saved to a file and removed, not merged')
  // The passkey is still there after signing in (it came back with the account).
  await a.page.goto(L + '#/owner/passkeys')
  await a.page.getByTestId('passkey-list').getByText('Test key').waitFor({ timeout: 20000 })
  assertNoProblems(a.problems)
})

test('owner: the front page shows chosen lists; visitors claim and chip in but cannot add or edit', async ({ browser, relay, state }) => {
  const a = need(state, 'siteOwner', 'owner: claim the site, add a passkey')
  const { page, L, ownerId } = a
  await addItem(page, L, { title: 'Tea set', price: '40' })
  await addItem(page, L, { title: 'Wool blanket', price: '120', contrib: true })
  await page.goto(L + '#/list/new')
  await page.getByRole('textbox', { name: 'List name' }).fill('Winter wishes')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  for (const t of ['Tea set', 'Wool blanket']) await page.getByRole('checkbox', { name: t }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await (await ownLinkButton(page)).click()
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 20000 })
  const listUrl = page.url()
  // Off by default, with what it means said plainly.
  const front = page.getByRole('switch', { name: "Show on this site's front page" })
  assert.equal(await front.isChecked(), false)
  await page.getByText(/Anyone who opens localhost:\d+ can see this list/).waitFor()
  const hex = await ownerHexOf(ownerId)
  const frontEvents = () => relay.events.filter((e) => e.pubkey === hex).map((e) => e.id).sort().join()
  const published = frontEvents()
  await front.click()
  await page.waitForFunction(() => document.querySelector('[data-testid="front-page-switch"]')?.checked === true)
  // The owner's device publishes the front page a moment later (changes are coalesced).
  await waitUntil(() => frontEvents() !== published)

  // A visitor who made a wishlist in this browser before the site had an owner.
  const v = await newUser(browser, relay, 'visitor', state)
  await v.page.goto(at(L, '/', 'none'))
  await skipSetup(v.page)
  await addItem(v.page, L, { title: 'My own old wish' })
  // Now the site has an owner: no setup, no wishlist of their own. First a welcome, with nothing
  // about claims fetched yet.
  const giverFilters = () => relay.filters.filter((f) => !f.authors && f['#t']).length
  const giverBefore = giverFilters()
  await v.page.goto(at(L, '/', ownerId))
  await h1(v.page, 'A gift list for you').waitFor({ timeout: 30000 })
  await shots(v.page, 'owner-welcome')
  await axe(v.page, 'welcome')
  assert.equal(giverFilters(), giverBefore, 'the welcome fetches no claims')
  assert.equal(await v.page.evaluate(() => new Promise((r) => { const q = indexedDB.open('hippo'); q.onsuccess = () => { const t = q.result.transaction('guestLists').objectStore('guestLists').count(); t.onsuccess = () => r(t.result) } })), 0)
  await v.page.getByRole('button', { name: 'See the list' }).click()
  await h1(v.page, 'Winter wishes').waitFor({ timeout: 30000 })
  assert.equal(await v.page.getByRole('button', { name: 'Get started' }).count(), 0)
  // Their old wishlist is kept, with a way to save it.
  await v.page.getByText(/This browser has a wishlist from before this site had an owner/).waitFor()
  await v.page.getByRole('button', { name: 'Save a backup' }).waitFor()
  await v.page.getByRole('link', { name: 'Owner sign in' }).waitFor()
  await shots(v.page, 'owner-front-page')
  await axe(v.page, 'front page')
  await card(v.page, 'Tea set').getByRole('button', { name: "I'll get this" }).click()
  await v.page.getByRole('dialog', { name: 'Get this gift' }).getByRole('button', { name: "I'll get this" }).click()
  await card(v.page, 'Tea set').getByText("You're getting this").waitFor()
  await card(v.page, 'Wool blanket').getByRole('button', { name: 'Chip in' }).click()
  const pledge = v.page.getByRole('dialog', { name: 'Chip in' })
  await pledge.getByRole('textbox', { name: 'Your amount' }).fill('30')
  await pledge.getByRole('button', { name: 'Chip in' }).click()
  await card(v.page, 'Wool blanket').getByText('You chipped in $30.00').waitFor()
  // Bought, as on a share link.
  await card(v.page, 'Tea set').getByRole('button', { name: /Mark bought/ }).click()
  await card(v.page, 'Tea set').getByRole('button', { name: /Not bought yet/ }).waitFor()

  // Every owner screen is the owner sign-in for a visitor, never a broken screen.
  for (const route of ['/item/new', '/wishlist', '/lists', '/list/new', '/settings', '/welcome/start']) {
    await v.page.goto(at(L, route, ownerId))
    await h1(v.page, 'Owner sign in').waitFor()
    await transitionDone(v.page)
  }
  assert.equal(await v.page.getByRole('navigation', { name: 'Main' }).count(), 0, 'no owner navigation for a visitor')

  // The owner sees nothing of it.
  await page.goto(listUrl)
  await h1(page, 'Winter wishes').waitFor()
  await page.waitForTimeout(1500)
  assert.equal(await page.getByText(/getting this|chipped in \$|bought/i).count(), 0)

  // A second list on the front page: visitors choose.
  await page.goto(L + '#/list/new')
  // The list page being left also has a "List name" field: wait for the new form first.
  await h1(page, 'New list').waitFor()
  await transitionDone(page)
  await page.getByRole('textbox', { name: 'List name' }).fill('Birthday ideas')
  await page.getByRole('radio', { name: 'Chosen' }).check()
  await page.getByRole('checkbox', { name: 'Tea set' }).check()
  await page.getByRole('button', { name: 'Create list' }).click()
  await (await ownLinkButton(page)).click()
  await page.getByRole('textbox', { name: 'Link on its own' }).waitFor({ timeout: 20000 })
  const secondUrl = page.url()
  let before = frontEvents()
  await front.click()
  await page.waitForFunction(() => document.querySelector('[data-testid="front-page-switch"]')?.checked === true)
  await waitUntil(() => frontEvents() !== before)
  await v.page.goto(at(L, '/', ownerId))
  await v.page.getByRole('heading', { name: 'Choose a list' }).waitFor({ timeout: 30000 })
  await shots(v.page, 'owner-front-chooser')
  await axe(v.page, 'front page chooser')
  await v.page.getByRole('button', { name: /Birthday ideas/ }).click()
  await h1(v.page, 'Birthday ideas').waitFor({ timeout: 30000 })
  await v.page.getByRole('link', { name: 'Lists on this site' }).waitFor()

  // Both off again: the visitor is told plainly, with a way to try again and the owner sign-in.
  for (const url of [secondUrl, listUrl]) {
    await page.goto(url)
    await page.getByTestId('front-page-switch').waitFor()
    before = frontEvents()
    await page.getByTestId('front-page-switch').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="front-page-switch"]')?.checked === false)
    await waitUntil(() => frontEvents() !== before)
  }
  await v.page.goto(at(L, '/', ownerId))
  await h1(v.page, 'Gift lists').waitFor({ timeout: 30000 })
  await v.page.getByText('Check back later.', { exact: true }).waitFor()
  await v.page.getByRole('link', { name: 'Owner sign in' }).waitFor()
  assertNoProblems(v.problems)
  assertNoProblems(a.problems)
  await v.context.close()
})

test('owner: a passkey with no locker and another Hippo’s passkey are refused, and nothing is written', async ({ browser, relay, state }) => {
  const { L, ownerId } = need(state, 'siteOwner', 'owner: claim the site, add a passkey')

  // A passkey for this host that was never added to a Hippo.
  const z = await newUser(browser, relay, 'stray-passkey', state)
  await authenticator(z.page)
  await z.page.goto(at(L, '/owner', ownerId))
  await h1(z.page, 'Owner sign in').waitFor()
  await z.page.evaluate(async () => {
    const salt = new Uint8Array(32).fill(1)
    await navigator.credentials.create({ publicKey: { rp: { id: 'localhost', name: 'x' }, user: { id: new Uint8Array(16), name: 'x', displayName: 'x' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, extensions: { prf: { eval: { first: salt } } } } })
  })
  await z.page.getByTestId('owner-passkey').click()
  await z.page.getByTestId('owner-error').getByText('This passkey is not set up for this Hippo.', { exact: false }).waitFor({ timeout: 20000 })
  await z.page.goto(at(L, '/wishlist', ownerId))
  await h1(z.page, 'Owner sign in').waitFor()
  await z.context.close()

  // Another person's Hippo: their own site key and passkey, tried on this site.
  const y = await newUser(browser, relay, 'other-hippo', state)
  await authenticator(y.page)
  await y.page.goto(at(L, '/', 'none'))
  await skipSetup(y.page)
  await y.page.goto(L + '#/owner/claim')
  await y.page.getByTestId('claim-site').click()
  await y.page.getByTestId('owner-id').waitFor()
  await y.page.goto(L + '#/owner/passkeys')
  await y.page.getByRole('textbox', { name: 'Passkey name' }).fill('Other key')
  await y.page.getByTestId('add-passkey').click()
  await y.page.getByTestId('passkey-list').getByText('Other key').waitFor({ timeout: 20000 })
  await y.page.goto(L + '#/settings')
  await y.page.getByRole('button', { name: 'Sign out' }).click()
  await y.page.getByRole('button', { name: 'Sign out and remove' }).click()
  await y.page.waitForURL(/#\/$/)
  await y.page.goto(at(L, '/owner', ownerId))
  await y.page.getByTestId('owner-passkey').click()
  await y.page.getByTestId('owner-error').getByText(/belongs to another Hippo/).waitFor({ timeout: 20000 })
  // Still a visitor, with no account here.
  assert.equal(await y.page.evaluate(() => new Promise((r) => { const q = indexedDB.open('hippo'); q.onsuccess = () => { const db = q.result; const t = db.transaction('settings').objectStore('settings').get('account'); t.onsuccess = () => r(t.result === undefined) } })), true)
  await y.page.goto(at(L, '/settings', ownerId))
  await h1(y.page, 'Owner sign in').waitFor()
  assertNoProblems(y.problems)
  await y.context.close()
})

test('owner: a pasted or typed link fills the wish form through the site function stand-in', async ({ state }) => {
  const a = need(state, 'siteOwner', 'owner: claim the site, add a passkey')
  const { page, L, ownerId } = a
  const hex = await ownerHexOf(ownerId)
  const calls = await standInFunction(page, hex, { delayMs: 1500 })
  // A new page load, so the function probe runs against the stand-in.
  await page.goto(at(L, '/settings', ownerId))
  await page.getByRole('switch', { name: 'Fill in the name, picture and price' }).waitFor({ timeout: 20000 })
  await page.getByText(/reads the shop page through its function on Vercel/).waitFor()

  await page.goto(L + '#/item/new')
  await h1(page, 'Add a wish').waitFor()
  await page.getByRole('textbox', { name: 'Shop link' }).fill('https://shop.example.com/kettle?utm_source=x')
  await page.locator('form[data-lookup="pending"]').waitFor({ timeout: 10000 })
  await page.getByText('Looking up the name, picture and price…').first().waitFor()
  await shots(page, 'owner-wish-lookup')
  await page.locator('form[data-lookup="filled"]').waitFor({ timeout: 20000 })
  await axe(page, 'wish form after a lookup')
  assert.equal(await page.getByRole('textbox', { name: 'Name' }).inputValue(), 'Copper kettle')
  assert.equal(await page.getByRole('textbox', { name: 'Price' }).inputValue(), '64.50')
  const signed = calls.filter((c) => c.method === 'POST')
  assert.equal(signed.length, 1)
  assert.match(signed[0].auth ?? '', /^Nostr /)
  await page.getByRole('button', { name: 'Add to wishlist' }).click()
  await page.waitForURL(/#\/wishlist$/)
  await page.getByText('Copper kettle').waitFor()

  // A name the person typed stays; a bare link pasted into the name field goes to the link field.
  await page.goto(L + '#/item/new')
  await h1(page, 'Add a wish').waitFor()
  const name = page.getByRole('textbox', { name: 'Name' })
  await name.focus()
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.setData('text/plain', 'https://shop.example.com/kettle-2')
    document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.locator('form[data-lookup="filled"]').waitFor({ timeout: 20000 })
  assert.equal(await page.getByRole('textbox', { name: 'Shop link' }).inputValue(), 'https://shop.example.com/kettle-2')
  assert.equal(await name.inputValue(), 'Copper kettle')
  await page.getByRole('button', { name: 'Add to wishlist' }).click()
  await page.waitForURL(/#\/wishlist$/)
  await page.goto(L + '#/item/new')
  await h1(page, 'Add a wish').waitFor()
  await name.fill('My own name')
  await page.getByRole('textbox', { name: 'Shop link' }).fill('https://shop.example.com/kettle-3')
  await page.locator('form[data-lookup="filled"]').waitFor({ timeout: 20000 })
  assert.equal(await name.inputValue(), 'My own name', 'a name the person typed is never replaced')
  assert.equal(await page.getByRole('textbox', { name: 'Price' }).inputValue(), '64.50')
  await page.context().unroute('**/api/preview')
  assertNoProblems(a.problems)
})

test('owner: from the welcome, "Owner sign in" downloads nothing about claims', async ({ browser, relay, state }) => {
  const { L, ownerId } = need(state, 'siteOwner', 'owner: claim the site, add a passkey')
  const w = await newUser(browser, relay, 'owner-new-browser', state)
  const giverFilters = () => relay.filters.filter((f) => !f.authors && f['#t']).length
  const before = giverFilters()
  await w.page.goto(at(L, '/', ownerId))
  await w.page.getByRole('button', { name: 'Owner sign in' }).click()
  await h1(w.page, 'Owner sign in').waitFor()
  await w.page.waitForFunction(() => document.activeElement?.tagName === 'H1')
  await w.page.waitForTimeout(1000)
  assert.equal(giverFilters(), before)
  // Not remembered: the welcome comes back for the next visit.
  await w.page.goto(at(L, '/', ownerId))
  await w.page.getByRole('button', { name: 'See the list' }).waitFor()
  assertNoProblems(w.problems)
  await w.context.close()
})

test('owner: "Lock everyone else out" makes a new recovery code and owner id, and says what is left to do', async ({ state }) => {
  const a = need(state, 'siteOwner', 'owner: claim the site, add a passkey')
  const { page, L, ownerId } = a
  await page.goto(L + '#/owner/claim')
  await h1(page, 'This site is yours').waitFor()
  await page.getByTestId('lock-out').click()
  await page.getByRole('dialog', { name: 'Lock everyone else out?' }).waitFor()
  await page.getByTestId('lock-out-confirm').click()
  await page.getByText('Two things to do now').waitFor({ timeout: 20000 })
  const newId = (await page.getByTestId('owner-id').textContent())?.trim()
  assert.notEqual(newId, ownerId)
  await page.getByTestId('claim-status').getByText(/reports a different owner id/).waitFor()
  await shots(page, 'owner-lockout')
  await axe(page, 'lock everyone else out')
  // Still the owner's screens on this device, with what is left to do on Home.
  await page.goto(L + '#/')
  await page.getByText('This site does not report your owner id yet.', { exact: false }).waitFor()
  await page.goto(L + '#/account/code')
  await h1(page, 'Your recovery code').waitFor()
  assertNoProblems(a.problems)
})

test('owner: close the owner contexts', async ({ state }) => {
  await state.siteOwner?.context.close()
})
