// @vitest-environment node
// The site owner (PROTOCOL.md section 13): owner ids, the build's site config, the site key and
// passkey records, the front page and the passkey lockers, over the in-memory transport.

import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex, randomId } from '../crypto/bytes.ts'
import { encryptJson } from '../crypto/aead.ts'
import { openDb } from '../db/schema.ts'
import { setOwnerName } from '../db/settings.ts'
import { HIPPO_KIND } from '../protocol/slots.ts'
import { exportData, importData, parseExportFile } from '../services/backup.ts'
import { createSharedList, ensureMainList, publishList } from '../services/owner-lists.ts'
import { highlightIdFor } from '../services/list-rules.ts'
import { createItem } from '../services/wishlist.ts'
import { testClock, testDevice } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { accountSecret, ensureAccount, signOutOfAccount } from '../account/service.ts'
import { runAccountSync } from '../account/sync.ts'
import { decodeOwnerId, encodeOwnerId, isOwnerId, normalizeOwnerId, OWNER_ID_LENGTH } from './owner-id.ts'
import { parseSiteConfig, resolveOwner, SiteConfigError } from './site-config.ts'
import { acceptFrontEvent, buildFrontEvent, fetchFrontPage, frontKeys, parseFrontPayload } from './front-page.ts'
import { acceptLockerEvent, buildLockerEvent, fetchLocker, lockerFromPrf, lockerPublic, openSealedJson, PRF_SALT, sealJson } from './locker.ts'
import { FRONT_STATE_KEY, LOCKER_STATE_KEY } from './owner-state.ts'
import { frontPayloadFor, runOwnerSync } from './owner-sync.ts'
import { addPasskey, claimSite, openLocker, peekAccountSite, removePasskey, replaceOwnerId, signInAsOwner } from './service.ts'
import { getSiteKey, sanitizeSiteKey, setOnFrontPage } from './site-key.ts'
import { listPasskeys, renamePasskey } from './passkeys.ts'

const FAST = { fetchTimeoutMs: 60 }
const PRF_A = 'a1'.repeat(32)
const PRF_B = 'b2'.repeat(32)

afterEach(() => undefined)

describe('owner id', () => {
  const pub = getPublicKey(generateSecretKey())

  it('round-trips a public key as hippo1 bech32m', () => {
    const id = encodeOwnerId(pub)
    expect(id).toMatch(/^hippo1[02-9ac-hj-np-z]{58}$/)
    expect(id.length).toBe(OWNER_ID_LENGTH)
    expect(decodeOwnerId(id)).toBe(pub)
    expect(decodeOwnerId(`  ${id}\n`)).toBe(pub)
    expect(decodeOwnerId(id.toUpperCase())).toBe(pub)
    expect(normalizeOwnerId(id.toUpperCase())).toBe(id)
  })

  it('rejects typos, swaps, mixed case, wrong prefix, wrong length and non-points', () => {
    const id = encodeOwnerId(pub)
    const chars = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
    for (let i = 6; i < id.length; i += 7) {
      const c = id[i] as string
      const other = chars[(chars.indexOf(c) + 1) % 32] as string
      expect(isOwnerId(id.slice(0, i) + other + id.slice(i + 1))).toBe(false)
    }
    const swapped = id.slice(0, 10) + id[11] + id[10] + id.slice(12)
    if (swapped !== id) expect(isOwnerId(swapped)).toBe(false)
    expect(isOwnerId(id.slice(0, 20) + id.slice(20).toUpperCase())).toBe(false)
    expect(isOwnerId(`npub1${id.slice(6)}`)).toBe(false)
    expect(isOwnerId(id.slice(0, -1))).toBe(false)
    expect(isOwnerId(`${id}q`)).toBe(false)
    expect(isOwnerId(id.replace(/.$/, 'b'))).toBe(false) // 'b' is not in the alphabet
    expect(isOwnerId(undefined)).toBe(false)
    expect(() => encodeOwnerId('00'.repeat(32))).toThrow()
  })
})

describe('site config (hippo.config.json and HIPPO_OWNER)', () => {
  const id = encodeOwnerId(getPublicKey(generateSecretKey()))

  it('reads a valid file', () => {
    expect(parseSiteConfig(JSON.stringify({ owner: id.toUpperCase() }))).toEqual({ owner: id })
    expect(parseSiteConfig(JSON.stringify({ owner: id, android: { package: 'io.example.hippo', certSha256: 'AB:'.repeat(31) + 'AB' } }))).toEqual({
      owner: id,
      android: { package: 'io.example.hippo', certSha256: 'AB:'.repeat(31) + 'AB' },
    })
    expect(parseSiteConfig('{}')).toEqual({})
  })

  it('fails with a plain sentence on anything malformed', () => {
    const bad = ['{', '[]', '"x"', JSON.stringify({ owner: 'hippo1nope' }), JSON.stringify({ ownr: id }), JSON.stringify({ android: { package: 'x' } }), JSON.stringify({ android: { package: 'hippo', certSha256: 'ab'.repeat(32) } }), JSON.stringify({ android: { package: 'a.b', certSha256: 'ab' } }), 'x'.repeat(5000)]
    for (const text of bad) {
      expect(() => parseSiteConfig(text)).toThrow(SiteConfigError)
      try {
        parseSiteConfig(text)
      } catch (e) {
        expect((e as Error).message).toMatch(/hippo\.config\.json/)
      }
    }
  })

  it('takes HIPPO_OWNER first, then the file, and refuses an invalid variable', () => {
    const other = encodeOwnerId(getPublicKey(generateSecretKey()))
    expect(resolveOwner({ HIPPO_OWNER: other }, { owner: id })).toBe(other)
    expect(resolveOwner({ HIPPO_OWNER: '  ' }, { owner: id })).toBe(id)
    expect(resolveOwner({}, undefined)).toBeUndefined()
    expect(() => resolveOwner({ HIPPO_OWNER: 'hippo1typo' }, { owner: id })).toThrow(/HIPPO_OWNER/)
  })
})

describe('a 0.1.6 database', () => {
  it('opens unchanged (schema version 3) and takes the owner data as settings', async () => {
    const name = `migrate-${randomId()}`
    const old = new Dexie(name)
    old.version(1).stores({ items: 'id, updatedAt, archivedAt, *categoryIds', categories: 'id, order', sharedLists: 'id, status', guestLists: 'topic, lastOpenedAt', events: '[topic+d], topic', settings: 'key' })
    old.version(2).stores({ retiredLists: 'topic, ownerPubkey, listId' })
    old.version(3).stores({ accountRecords: 'd, type' })
    await old.open()
    const itemId = randomId()
    await old.table('items').put({ id: itemId, title: 'Kept', quantity: 1, importance: 'want', categoryIds: [], allowContributions: false, createdAt: 1, updatedAt: 1 })
    await old.table('settings').put({ key: 'ownerName', value: 'Ann' })
    await old.table('accountRecords').put({ d: 'x', type: 'wish', id: itemId, data: {}, f: {} })
    old.close()

    const db = openDb(name)
    await db.open()
    expect(db.verno).toBe(3)
    expect((await db.items.get(itemId))?.title).toBe('Kept')
    expect((await db.settings.get('ownerName'))?.value).toBe('Ann')
    expect(await db.accountRecords.count()).toBe(1)
    const deps = { db, now: () => Date.UTC(2026, 10, 1) }
    const site = await claimSite(deps)
    expect((await getSiteKey(db))?.pubkey).toBe(site.pubkey)
    const k = lockerFromPrf(PRF_A)
    await db.settings.put({
      key: 'passkeys',
      value: [
        { id: randomId(), label: 'Phone', createdAt: 1, credentialId: 'abc', lockerKey: k.secretKey, boxPub: k.boxPub },
        { broken: true },
        // A 0.2.0 development row that kept the PRF output is refused.
        { id: randomId(), label: 'Old', createdAt: 2, credentialId: 'def', lockerKey: k.secretKey, boxPub: k.boxPub, prf: PRF_A },
      ],
    })
    expect((await listPasskeys(db)).map((p) => p.label)).toEqual(['Phone'])
    db.close()
    await Dexie.delete(name)
  })
})

describe('site key', () => {
  it('is made once, replaced on demand, and checked on read', async () => {
    const net = new MemoryNetwork()
    const d = testDevice(net, testClock(), 'a')
    const site = await claimSite(d)
    expect(await accountSecret(d.db)).toBeDefined()
    expect(site.pubkey).toBe(getPublicKey(Buffer.from(site.secretKey, 'hex')))
    expect((await claimSite(d)).pubkey).toBe(site.pubkey)
    const next = await replaceOwnerId(d)
    expect(next.pubkey).not.toBe(site.pubkey)
    expect(sanitizeSiteKey({ ...next, pubkey: 'zz' })).toBeUndefined()
    expect(sanitizeSiteKey({ ...next, secretKey: '00'.repeat(32) })).toBeUndefined()
  })

  it('syncs to the account, survives a recovery code change in the owner id, and leaves on sign-out', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    const site = await claimSite(a)
    const list = await createSharedList(a, { name: 'Birthday' })
    await setOnFrontPage(a.db, list.id, true)
    await runAccountSync(a, FAST)
    const secret = (await accountSecret(a.db)) as string

    const b = testDevice(net, clock, 'b')
    await signInAsOwner(b, secret, undefined)
    await runAccountSync(b, FAST)
    const onB = await getSiteKey(b.db)
    expect(onB?.pubkey).toBe(site.pubkey)
    expect(onB?.front).toEqual([list.id])

    // Peeking at the account reads its site record and writes nothing.
    const c = testDevice(net, clock, 'c')
    const peek = await peekAccountSite(c, secret, 60)
    expect(peek.kind === 'site' && peek.site.pubkey).toBe(site.pubkey)
    expect(await getSiteKey(c.db)).toBeUndefined()

    await signOutOfAccount(b.db, { removeData: false })
    expect(await getSiteKey(b.db)).toBeUndefined()
    expect(await listPasskeys(b.db)).toEqual([])
  })

  it('travels in a backup file; a device with its own key keeps it on a merge', async () => {
    const net = new MemoryNetwork()
    const a = testDevice(net, testClock(), 'a')
    const site = await claimSite(a)
    const file = await exportData(a.db, a.now())
    expect(file.site?.secretKey).toBe(site.secretKey)
    expect(parseExportFile(JSON.parse(JSON.stringify(file))).site?.secretKey).toBe(site.secretKey)
    expect(() => parseExportFile({ ...file, site: { ...file.site, secretKey: '00'.repeat(32) } })).toThrow()

    const b = testDevice(net, testClock(), 'b')
    await importData(b.db, file)
    expect((await getSiteKey(b.db))?.pubkey).toBe(site.pubkey)

    const c = testDevice(net, testClock(), 'c')
    const own = await claimSite(c)
    await importData(c.db, file)
    expect((await getSiteKey(c.db))?.pubkey).toBe(own.pubkey)
  })
})

describe('front page', () => {
  it('publishes the chosen shared lists and the owner name, and visitors read it', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(net, clock, 'owner')
    await setOwnerName(owner.db, 'Michael')
    const site = await claimSite(owner)
    const item = await createItem(owner.db, { title: 'Hippo' }, owner.now())
    const shown = await createSharedList(owner, { name: 'Christmas', itemIds: [item.id] })
    const hidden = await createSharedList(owner, { name: 'Private', itemIds: [item.id] })
    await publishList(owner, shown.id)
    await publishList(owner, hidden.id)
    await setOnFrontPage(owner.db, shown.id, true)
    expect((await runOwnerSync(owner)).pending).toBe(false)

    const visitor = testDevice(net, clock, 'visitor')
    const got = await fetchFrontPage(visitor.transports([]), site.pubkey, visitor.now, 60)
    expect(got.kind).toBe('found')
    if (got.kind !== 'found') return
    expect(got.payload.ownerName).toBe('Michael')
    expect(got.payload.lists.map((l) => l.name)).toEqual(['Christmas'])

    // Unchanged: nothing is sent again. Changed: rewritten.
    const before = (await owner.db.settings.get(FRONT_STATE_KEY))?.value
    expect((await runOwnerSync(owner)).published).toBe(0)
    await setOnFrontPage(owner.db, shown.id, false)
    clock.advance(2000)
    expect((await runOwnerSync(owner)).published).toBe(1)
    expect((await owner.db.settings.get(FRONT_STATE_KEY))?.value).not.toEqual(before)
    const after = await fetchFrontPage(visitor.transports([]), site.pubkey, visitor.now, 60)
    expect(after.kind === 'found' && after.payload.lists).toEqual([])
  })

  it('resolves each chosen list: the wishlist, a list with its own link, a list inside the wishlist', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(net, clock, 'owner')
    await setOwnerName(owner.db, 'Michael')
    const site = await claimSite(owner)
    const item = await createItem(owner.db, { title: 'Hippo' }, owner.now())
    const inside = await createSharedList(owner, { name: 'Birthday', scope: 'all', inWishlist: true })
    const own = await createSharedList(owner, { name: 'Christmas', itemIds: [item.id] })
    await publishList(owner, own.id)
    await setOnFrontPage(owner.db, inside.id, true)
    await setOnFrontPage(owner.db, own.id, true)
    // The wishlist is not shared yet: the list inside it waits.
    await runOwnerSync(owner)
    let got = await fetchFrontPage(owner.transports([]), site.pubkey, owner.now, 60)
    expect(got.kind === 'found' && got.payload.lists.map((l) => l.name)).toEqual(['Christmas'])

    const main = await ensureMainList(owner)
    await publishList(owner, main.id)
    await setOnFrontPage(owner.db, main.id, true)
    clock.advance(2000)
    await runOwnerSync(owner)
    got = await fetchFrontPage(owner.transports([]), site.pubkey, owner.now, 60)
    expect(got.kind).toBe('found')
    if (got.kind !== 'found') return
    const [birthday, christmas, wishlist] = got.payload.lists
    expect(birthday?.name).toBe('Birthday')
    expect(birthday?.highlight).toBe(highlightIdFor(main, inside.id))
    expect(wishlist).toEqual({ name: 'Michael’s wishlist', link: birthday?.link })
    expect(christmas?.highlight).toBeUndefined()
    expect(christmas?.link).not.toBe(birthday?.link)
  })

  it('validates the highlight of a front page entry', async () => {
    const net = new MemoryNetwork()
    const owner = testDevice(net, testClock(), 'owner')
    const list = await createSharedList(owner, { name: 'A' })
    await publishList(owner, list.id)
    await claimSite(owner)
    await setOnFrontPage(owner.db, list.id, true)
    await runOwnerSync(owner)
    const link = (await frontPayloadFor(owner.db, (await getSiteKey(owner.db))!, 1)).lists[0]?.link ?? ''
    const h = 'ab'.repeat(16)
    expect(parseFrontPayload({ v: 1, lists: [{ name: 'a', link, highlight: h }], updatedAt: 1 })?.lists).toEqual([{ name: 'a', link, highlight: h }])
    expect(parseFrontPayload({ v: 1, lists: [{ name: 'a', link }, { name: 'b', link, highlight: h }, { name: 'c', link, highlight: h }], updatedAt: 1 })?.lists).toHaveLength(2)
    for (const bad of ['ab', 'AB'.repeat(16), 'zz'.repeat(16), 7, null]) {
      expect(parseFrontPayload({ v: 1, lists: [{ name: 'a', link, highlight: bad }], updatedAt: 1 })).toBeNull()
    }
  })

  it('a draft list or one whose link no relay accepted is never on it', async () => {
    const net = new MemoryNetwork()
    const owner = testDevice(net, testClock(), 'owner')
    const site = await claimSite(owner)
    const draft = await createSharedList(owner, { name: 'Draft' })
    await setOnFrontPage(owner.db, draft.id, true)
    await runOwnerSync(owner)
    const got = await fetchFrontPage(owner.transports([]), site.pubkey, owner.now, 60)
    expect(got.kind === 'found' && got.payload.lists).toEqual([])
  })

  it('says offline when no relay answers and none when relays hold nothing', async () => {
    const net = new MemoryNetwork()
    const d = testDevice(net, testClock(), 'd')
    const pub = getPublicKey(generateSecretKey())
    expect((await fetchFrontPage(d.transports([]), pub, d.now, 60)).kind).toBe('none')
    const silent = { publish: async () => ({ ok: false, relays: [] }), subscribe: () => () => undefined, fetch: async () => [], close: () => undefined }
    expect((await fetchFrontPage(silent as never, pub, d.now, 30)).kind).toBe('offline')
  })

  it('refuses hostile events: wrong author, slot, topic, payload, expiry, a forged signature', () => {
    const sk = bytesToHex(generateSecretKey())
    const pub = getPublicKey(Buffer.from(sk, 'hex'))
    const now = Date.UTC(2026, 10, 1)
    const created = Math.floor(now / 1000)
    const good = buildFrontEvent(sk, pub, { v: 1, lists: [], updatedAt: now }, created)
    expect(good && acceptFrontEvent(good, pub, now)?.payload?.lists).toEqual([])
    expect(acceptFrontEvent({ ...good, sig: 'ab'.repeat(64) }, pub, now)).toBeNull()
    const other = bytesToHex(generateSecretKey())
    const foreign = buildFrontEvent(other, pub, { v: 1, lists: [], updatedAt: now }, created)
    expect(acceptFrontEvent(foreign, pub, now)).toBeNull()
    const keys = frontKeys(pub)
    const sign = (tags: string[][], content: string) => finalizeEvent({ kind: HIPPO_KIND, created_at: created, tags, content }, Buffer.from(sk, 'hex'))
    expect(acceptFrontEvent(sign([['d', 'hippo-front:x'], ['t', keys.topic]], encryptJson(keys.contentKey, { v: 1, lists: [], updatedAt: 1 }, 'hippo-front:x')), pub, now)).toBeNull()
    expect(acceptFrontEvent(sign([['d', keys.d], ['t', keys.topic], ['expiration', String(created - 1)]], encryptJson(keys.contentKey, { v: 1, lists: [], updatedAt: 1 }, keys.d)), pub, now)).toBeNull()
    expect(acceptFrontEvent(sign([['d', keys.d], ['t', keys.topic]], encryptJson(keys.contentKey, { v: 1, lists: [{ name: 'x', link: 'not-a-link' }], updatedAt: 1 }, keys.d)), pub, now)).toBeNull()
    expect(acceptFrontEvent(sign([['d', keys.d], ['t', keys.topic]], encryptJson(keys.contentKey, { v: 1, lists: [], updatedAt: 1 }, 'other-aad')), pub, now)).toBeNull()
    expect(parseFrontPayload({ v: 1, lists: new Array(21).fill({ name: 'a', link: 'b' }), updatedAt: 1 })).toBeNull()
    expect(parseFrontPayload({ v: 1, ownerName: 'x'.repeat(41), lists: [], updatedAt: 1 })).toBeNull()
    expect(parseFrontPayload({ v: 2, lists: [], updatedAt: 1 })).toBeNull()
  })
})

describe('passkey lockers', () => {
  it('derives unlinkable keys from the PRF output and a fixed salt', () => {
    expect(PRF_SALT.length).toBe(32)
    const a = lockerFromPrf(PRF_A)
    const b = lockerFromPrf(PRF_B)
    expect(a.pubkey).not.toBe(b.pubkey)
    expect(a.topic).not.toBe(b.topic)
    expect(a.d).toBe(`hippo-locker:${a.topic}`)
    expect(lockerFromPrf(PRF_A)).toEqual(a)
    // The public part a passkey record keeps gives the same signing key and topic, and no private key.
    const pub = lockerPublic(a.secretKey, a.boxPub)
    expect(pub).toEqual({ secretKey: a.secretKey, pubkey: a.pubkey, boxPub: a.boxPub, topic: a.topic, d: a.d })
    expect(pub).not.toHaveProperty('boxPrivate')
  })

  it('a passkey added on one device signs a new device in, with the site key, after checks', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(net, clock, 'owner')
    const site = await claimSite(owner)
    const added = await addPasskey(owner, { label: 'Phone', credentialId: 'cred-1', prf: PRF_A })
    expect(added.kind).toBe('ready')
    expect((await owner.db.settings.get(LOCKER_STATE_KEY))?.value).toHaveProperty(added.passkey.id)

    const fresh = testDevice(net, clock, 'fresh')
    const opened = await openLocker(fresh, PRF_A, site.pubkey)
    expect(opened.kind).toBe('ok')
    if (opened.kind !== 'ok') return
    expect(opened.account).toBe(await accountSecret(owner.db))
    // Nothing is written until signing in.
    expect(await getSiteKey(fresh.db)).toBeUndefined()
    await signInAsOwner(fresh, opened.account, opened.site)
    expect((await getSiteKey(fresh.db))?.pubkey).toBe(site.pubkey)

    // Another site's owner, a passkey with no locker, and no relay at all.
    expect((await openLocker(fresh, PRF_A, getPublicKey(generateSecretKey()))).kind).toBe('other-site')
    expect((await openLocker(fresh, PRF_B, site.pubkey)).kind).toBe('not-found')
  })

  it('rewrites lockers when the recovery code or owner id changes, and empties a removed one', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(net, clock, 'owner')
    await claimSite(owner)
    await ensureAccount(owner)
    const { passkey } = await addPasskey(owner, { label: 'Laptop', credentialId: 'cred-2', prf: PRF_B })
    const next = await replaceOwnerId(owner)
    clock.advance(2000)
    await runOwnerSync(owner)
    const reader = testDevice(net, clock, 'reader')
    const opened = await openLocker(reader, PRF_B, next.pubkey)
    expect(opened.kind).toBe('ok')

    await renamePasskey(owner.db, passkey.id, '  Work   laptop ')
    expect((await listPasskeys(owner.db))[0]?.label).toBe('Work laptop')
    clock.advance(2000)
    await removePasskey(owner, passkey.id)
    await runOwnerSync(owner)
    expect((await openLocker(reader, PRF_B, next.pubkey)).kind).toBe('not-found')
  })

  it('seals to the public key: only the private key opens it, with the right slot', async () => {
    const keys = lockerFromPrf(PRF_A)
    const other = lockerFromPrf(PRF_B)
    const now = Date.UTC(2026, 10, 1)
    const created = Math.floor(now / 1000)
    const payload = { v: 1 as const, account: 'ab'.repeat(16), site: 'cd'.repeat(32), at: 1 }
    const sealed = sealJson(keys.boxPub, payload, keys.d)
    expect(openSealedJson(keys.boxPrivate, sealed, keys.d)).toEqual(payload)
    expect(openSealedJson(other.boxPrivate, sealed, keys.d)).toBeNull()
    expect(openSealedJson(keys.boxPrivate, sealed, 'another-slot')).toBeNull()
    expect(openSealedJson(keys.boxPrivate, 'AAAA', keys.d)).toBeNull()
    const ok = buildLockerEvent(keys, payload, created)
    expect(acceptLockerEvent(ok, keys, now)?.auth).toMatch(/^[0-9a-f]{64}$/)
    expect(acceptLockerEvent({ ...ok, pubkey: getPublicKey(generateSecretKey()) }, keys, now)).toBeNull()
    const sign = (tags: string[][]) => finalizeEvent({ kind: HIPPO_KIND, created_at: created, tags, content: sealed }, Buffer.from(keys.secretKey, 'hex'))
    expect(acceptLockerEvent(sign([['d', 'hippo-locker:x'], ['t', keys.topic]]), keys, now)).toBeNull()
    expect(acceptLockerEvent(sign([['d', keys.d], ['t', keys.topic], ['expiration', String(created - 1)]]), keys, now)).toBeNull()
    const net = new MemoryNetwork()
    const d = testDevice(net, testClock(now), 'd')
    expect((await fetchLocker(d.transports([]), keys, d.now, 60)).kind).toBe('none')
  })

  it('syncs passkey records between the owner devices; the site key and passkeys never need a code change', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    await claimSite(a)
    await addPasskey(a, { label: 'Phone', credentialId: 'cred-3', prf: PRF_A })
    await runAccountSync(a, FAST)
    const b = testDevice(net, clock, 'b')
    await signInAsOwner(b, (await accountSecret(a.db)) as string, undefined)
    await runAccountSync(b, FAST)
    expect((await listPasskeys(b.db)).map((p) => p.label)).toEqual(['Phone'])
  })
})
