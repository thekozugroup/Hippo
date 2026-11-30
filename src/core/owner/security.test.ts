// @vitest-environment node
// Regression tests for the 0.2.0 security review (PROTOCOL.md 12.7 and 13): what someone who once
// held the account can and cannot do after the owner changes the recovery code or locks everyone
// out, passkey removal that converges on every device, no silent merge at owner sign-in, no owner id
// coming back from an old backup, concurrent claims, and a code change made on a 0.1.6 device.

import { describe, expect, it } from 'vitest'
import { bytesToHex } from '../crypto/bytes.ts'
import { testClock, testDevice, type TestDevice } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { accountSecret, changeRecoveryCode, isAccountError, signOutOfAccount } from '../account/service.ts'
import { runAccountSync } from '../account/sync.ts'
import { createItem } from '../services/wishlist.ts'
import { exportData, importData, parseExportFile } from '../services/backup.ts'
import { buildLockerEvent, lockerFromPrf, lockerPublic, openSealedJson } from './locker.ts'
import { FRONT_CLEANUP_KEY, LOCKER_CLEANUP_KEY, SITE_KEY_LOST_KEY } from './owner-state.ts'
import { LOCKER_CHECK_EVERY_MS, ownerRelays, queueCleanup, runOwnerSync } from './owner-sync.ts'
import { listPasskeys } from './passkeys.ts'
import { addPasskey, claimSite, lockEveryoneOut, openLocker, removePasskey, replaceOwnerId, signInAsOwner } from './service.ts'
import { getSiteKey } from './site-key.ts'

const FAST = { fetchTimeoutMs: 60 }
const PRF = 'a1'.repeat(32)

/** Every 32-byte hex value anywhere in a device's database (what someone holding it could try). */
async function hexValuesOn(d: TestDevice): Promise<string[]> {
  const dump = JSON.stringify([await d.db.settings.toArray(), await d.db.accountRecords.toArray()])
  return [...new Set(dump.match(/[0-9a-f]{64}/g) ?? [])]
}

async function ownerWithPasskey() {
  const net = new MemoryNetwork()
  const clock = testClock()
  const owner = testDevice(net, clock, 'owner')
  const site = await claimSite(owner)
  await addPasskey(owner, { label: 'Phone', credentialId: 'cred-1', prf: PRF })
  await runAccountSync(owner, FAST)
  const oldSecret = (await accountSecret(owner.db)) as string
  // Someone had the old code: signs in on a clean device and syncs everything the account holds.
  const exHolder = testDevice(net, clock, 'ex-holder')
  await signInAsOwner(exHolder, oldSecret, undefined)
  await runAccountSync(exHolder, FAST)
  return { net, clock, owner, site, oldSecret, exHolder }
}

describe('H1: the account holds nothing that opens a locker', () => {
  it('after a recovery code change, an ex-holder of the old code cannot read the new code from a locker', async () => {
    const { clock, owner, site, exHolder } = await ownerWithPasskey()
    const [record] = await listPasskeys(exHolder.db)
    expect(record).toBeDefined()
    expect(record).not.toHaveProperty('prf')
    const keys = lockerFromPrf(PRF)
    const held = await hexValuesOn(exHolder)
    expect(held).not.toContain(PRF)
    expect(held).not.toContain(bytesToHex(keys.boxPrivate))

    clock.advance(5000)
    const newSecret = await changeRecoveryCode(owner)
    await runAccountSync(owner, FAST)
    clock.advance(5000)
    await runOwnerSync(owner)
    expect((await runAccountSync(exHolder, FAST)).state).toBe('replaced')

    // The passkey itself opens the new locker.
    const browser = testDevice(owner.transport.network, clock, 'browser')
    const opened = await openLocker(browser, PRF, site.pubkey)
    expect(opened.kind === 'ok' && opened.account).toBe(newSecret)

    // Nothing the ex-holder stored opens it: try every 32-byte value they hold as the private key.
    const events = await owner.transports(await ownerRelays(owner.db)).fetch({ kinds: [30078], authors: [keys.pubkey] })
    const content = events.find((e) => e.content !== '')?.content ?? ''
    expect(content).not.toBe('')
    for (const hex of await hexValuesOn(exHolder)) {
      expect(openSealedJson(Uint8Array.from(Buffer.from(hex, 'hex')), content, keys.d)).toBeNull()
    }
  })

  it('a locker an ex-holder overwrites is repaired by the owner, and sign-in never takes the old account', async () => {
    const { clock, owner, site, oldSecret, exHolder } = await ownerWithPasskey()
    clock.advance(5000)
    const newSecret = await changeRecoveryCode(owner)
    await runAccountSync(owner, FAST)
    clock.advance(5000)
    await runOwnerSync(owner)
    // The ex-holder still has the locker's signing key and public key from the old account.
    const [record] = await listPasskeys(exHolder.db)
    const keys = lockerPublic(record!.lockerKey, record!.boxPub)
    const oldSite = (await getSiteKey(exHolder.db))!
    clock.advance(5000)
    await exHolder.transport.publish(buildLockerEvent(keys, { v: 1, account: oldSecret, site: oldSite.secretKey, at: clock.now() }, Math.floor(clock.now() / 1000) + 60))
    const browser = testDevice(owner.transport.network, clock, 'browser')
    // Until the owner's devices check again, the overwrite is what a browser finds.
    const before = await openLocker(browser, PRF, site.pubkey)
    expect(before.kind === 'ok' && before.account).toBe(oldSecret)
    clock.advance(LOCKER_CHECK_EVERY_MS + 120_000)
    await runOwnerSync(owner)
    const after = await openLocker(browser, PRF, site.pubkey)
    expect(after.kind === 'ok' && after.account).toBe(newSecret)
  })

  it('"Lock everyone else out" changes both; an overwrite with the old site key is refused at sign-in', async () => {
    const { clock, owner, oldSecret, exHolder } = await ownerWithPasskey()
    clock.advance(5000)
    const { secret, site } = await lockEveryoneOut(owner)
    await runAccountSync(owner, FAST)
    clock.advance(5000)
    await runOwnerSync(owner)
    const browser = testDevice(owner.transport.network, clock, 'browser')
    const good = await openLocker(browser, PRF, site.pubkey)
    expect(good.kind === 'ok' && good.account).toBe(secret)
    const [record] = await listPasskeys(exHolder.db)
    const keys = lockerPublic(record!.lockerKey, record!.boxPub)
    const oldSite = (await getSiteKey(exHolder.db))!
    expect(oldSite.pubkey).not.toBe(site.pubkey)
    await exHolder.transport.publish(buildLockerEvent(keys, { v: 1, account: oldSecret, site: oldSite.secretKey, at: clock.now() }, Math.floor(clock.now() / 1000) + 60))
    expect((await openLocker(browser, PRF, site.pubkey)).kind).toBe('other-site')
  })
})

describe('M1: removing a passkey converges on every device', () => {
  it('a device that re-published the locker before hearing of the removal empties it again', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    const site = await claimSite(a)
    const { passkey } = await addPasskey(a, { label: 'Phone', credentialId: 'cred-1', prf: PRF })
    await runAccountSync(a, FAST)
    const b = testDevice(net, clock, 'b')
    await signInAsOwner(b, (await accountSecret(a.db)) as string, undefined)
    await runAccountSync(b, FAST)
    await runOwnerSync(b)
    clock.advance(5000)
    await removePasskey(a, passkey.id)
    await runOwnerSync(a)
    const browser = testDevice(net, clock, 'browser')
    expect((await openLocker(browser, PRF, site.pubkey)).kind).toBe('not-found')
    // B has not synced yet; its hourly check finds the emptied locker and writes it again.
    clock.advance(LOCKER_CHECK_EVERY_MS + 120_000)
    await runOwnerSync(b)
    expect((await openLocker(browser, PRF, site.pubkey)).kind).toBe('ok')
    // Once B hears of the removal, it empties the locker itself.
    clock.advance(5000)
    await runAccountSync(a, FAST)
    await runAccountSync(b, FAST)
    await runOwnerSync(b)
    expect((await openLocker(browser, PRF, site.pubkey)).kind).toBe('not-found')
  })

  it('a clean-up waiting to land survives signing out and is sent by the signed-out device', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    const site = await claimSite(a)
    await addPasskey(a, { label: 'Phone', credentialId: 'cred-1', prf: PRF })
    const browser = testDevice(net, clock, 'browser')
    expect((await openLocker(browser, PRF, site.pubkey)).kind).toBe('ok')
    await queueCleanup(a.db, LOCKER_CLEANUP_KEY, lockerFromPrf(PRF).secretKey)
    await queueCleanup(a.db, FRONT_CLEANUP_KEY, site.secretKey)
    await signOutOfAccount(a.db, { removeData: false })
    expect((await a.db.settings.get(LOCKER_CLEANUP_KEY))?.value).toHaveLength(1)
    clock.advance(5000)
    expect((await runOwnerSync(a)).pending).toBe(false)
    expect((await a.db.settings.get(LOCKER_CLEANUP_KEY))?.value).toEqual([])
    expect((await openLocker(browser, PRF, site.pubkey)).kind).toBe('not-found')
  })
})

describe('M2 and M4: owner data never stays behind, visitor data never merges silently', () => {
  it('signing out of the owner account removes its data, whatever was asked', async () => {
    const net = new MemoryNetwork()
    const a = testDevice(net, testClock(), 'a')
    await claimSite(a)
    await createItem(a.db, { title: 'Owner wish' }, a.now())
    await signOutOfAccount(a.db, { removeData: false })
    expect(await a.db.items.count()).toBe(0)
    expect(await getSiteKey(a.db)).toBeUndefined()
  })

  it('owner sign-in on a browser with its own wishes stops and asks; nothing merges by default', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(net, clock, 'owner')
    const site = await claimSite(owner)
    await addPasskey(owner, { label: 'Phone', credentialId: 'cred-1', prf: PRF })
    await runAccountSync(owner, FAST)
    const shared = testDevice(net, clock, 'shared')
    await createItem(shared.db, { title: 'Someone else secret wish' }, clock.now())
    const opened = await openLocker(shared, PRF, site.pubkey)
    if (opened.kind !== 'ok') throw new Error(opened.kind)
    await expect(signInAsOwner(shared, opened.account, opened.site)).rejects.toSatisfy((e: unknown) => isAccountError(e, 'local-data'))
    expect(await accountSecret(shared.db)).toBeUndefined()
    // "Save a backup and remove them": the wishes go, then the sign-in.
    await signInAsOwner(shared, opened.account, opened.site, { localData: 'remove' })
    await runAccountSync(shared, FAST)
    await runAccountSync(owner, { ...FAST, fetch: 'full' })
    const titles = (await owner.db.items.toArray()).map((i) => i.title)
    expect(titles).not.toContain('Someone else secret wish')
  })
})

describe('M5: an owner id that was replaced never comes back', () => {
  it('restoring an old backup keeps the current site key, here and on every device', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    const old = await claimSite(a)
    await runAccountSync(a, FAST)
    const backup = parseExportFile(JSON.parse(JSON.stringify(await exportData(a.db, clock.now()))))
    clock.advance(5000)
    const next = await replaceOwnerId(a)
    await runAccountSync(a, FAST)
    const b = testDevice(net, clock, 'b')
    await signInAsOwner(b, (await accountSecret(a.db)) as string, undefined)
    await runAccountSync(b, FAST)
    expect((await getSiteKey(b.db))?.pubkey).toBe(next.pubkey)
    clock.advance(5000)
    const r = await importData(a.db, backup, { mode: 'replace' })
    expect(r.siteKey).toBe('kept')
    await runAccountSync(a, FAST)
    clock.advance(5000)
    await runAccountSync(b, { ...FAST, fetch: 'full' })
    expect((await getSiteKey(a.db))?.pubkey).toBe(next.pubkey)
    expect((await getSiteKey(b.db))?.pubkey).toBe(next.pubkey)
    expect(old.pubkey).not.toBe(next.pubkey)
  })

  it('a late record carrying a replaced key loses on merge', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    const old = await claimSite(a)
    await runAccountSync(a, FAST)
    const b = testDevice(net, clock, 'b')
    await signInAsOwner(b, (await accountSecret(a.db)) as string, undefined)
    await runAccountSync(b, FAST)
    clock.advance(5000)
    const next = await replaceOwnerId(a)
    // B, offline, writes the old key again with a newer stamp (for example a stale import).
    clock.advance(5000)
    await b.db.settings.put({ key: 'site', value: { ...old, createdAt: old.createdAt, front: [], replaced: [] } })
    await runAccountSync(b, { ...FAST, fetch: 'none' })
    await runAccountSync(a, FAST)
    await runAccountSync(b, FAST)
    await runAccountSync(a, FAST)
    expect((await getSiteKey(a.db))?.pubkey).toBe(next.pubkey)
    expect((await getSiteKey(b.db))?.pubkey).toBe(next.pubkey)
  })
})

describe('L4: two devices claim before they sync', () => {
  it('the earlier claim wins on both, and the other device is told', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    await claimSite(a)
    await runAccountSync(a, FAST)
    const b = testDevice(net, clock, 'b')
    await signInAsOwner(b, (await accountSecret(a.db)) as string, undefined)
    // Neither has synced the other's claim yet: B claims, A's claim came first.
    await b.db.settings.delete('site')
    clock.advance(5000)
    const bSite = await claimSite(b)
    await runAccountSync(b, FAST)
    await runAccountSync(a, FAST)
    await runAccountSync(b, FAST)
    const aKey = (await getSiteKey(a.db))?.pubkey
    expect(aKey).toBeDefined()
    expect((await getSiteKey(b.db))?.pubkey).toBe(aKey)
    expect(aKey).not.toBe(bSite.pubkey)
    expect((await b.db.settings.get(SITE_KEY_LOST_KEY))?.value).toMatchObject({ pubkey: bSite.pubkey, kept: aKey })
  })
})

describe('L5: a recovery code change made on a 0.1.6 device', () => {
  it('drops the site and passkey records; a 0.2.0 device that signs in again restores them', async () => {
    const net = new MemoryNetwork()
    const clock = testClock()
    const a = testDevice(net, clock, 'a')
    const site = await claimSite(a)
    await addPasskey(a, { label: 'Phone', credentialId: 'cred-1', prf: PRF })
    await runAccountSync(a, FAST)
    // A 0.1.6 device never held records of types it does not know; its code change leaves them out.
    const old = testDevice(net, clock, 'old')
    await signInAsOwner(old, (await accountSecret(a.db)) as string, undefined)
    await runAccountSync(old, FAST)
    await old.db.accountRecords.where('type').anyOf(['site', 'passkey']).delete()
    await old.db.settings.bulkDelete(['site', 'passkeys'])
    clock.advance(5000)
    const newSecret = await changeRecoveryCode(old)
    await runAccountSync(old, FAST)
    expect((await runAccountSync(a, FAST)).state).toBe('replaced')
    // The 0.2.0 device kept its site key and passkeys; signing in with the new code sends them again.
    await signInAsOwner(a, newSecret, undefined)
    await runAccountSync(a, FAST)
    const c = testDevice(net, clock, 'c')
    await signInAsOwner(c, newSecret, undefined)
    await runAccountSync(c, FAST)
    expect((await getSiteKey(c.db))?.pubkey).toBe(site.pubkey)
    expect((await listPasskeys(c.db)).map((p) => p.label)).toEqual(['Phone'])
  })
})
