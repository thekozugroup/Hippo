// The app side of the site owner: which owner id applies, roles, the test override, passkey places
// and hops, the owner's link lookup through the site function (against the real handler), the build's
// site config, and the Home checklist tasks.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../../core/crypto/bytes.ts'
import { openDb } from '../../core/db/schema.ts'
import { encodeOwnerId } from '../../core/owner/owner-id.ts'
import { ensureSiteKey } from '../../core/owner/site-key.ts'
import { createPreviewHandler, type PreviewNetwork } from '../../server/preview.ts'
import { setupChecklist } from '../core/onboarding.ts'
import { addPasskeyUrl, passkeyPlace, takeFromAppLink } from './handoff.ts'
import { parseSiteAnswer, lookupViaSite, setSiteLookupEnabled, siteHasPreview, resetSitePreviewProbe } from './site-lookup.ts'
import { applyOwnerOverrideFromUrl, OWNER_TEST_STORAGE_KEY, pickOwner, roleFor } from './site-owner.ts'
import { androidAppFor, readSiteConfig, siteInfoJson } from '../../../vite.config.ts'

const id = () => encodeOwnerId(getPublicKey(generateSecretKey()))

describe('which owner id applies', () => {
  const a = id()
  const b = id()
  const base = { loopback: false, test: null, native: false, site: 'https://gifts.example.org/', builtSite: 'https://gifts.example.org/', built: '', cache: undefined }

  it('the website: the built-in id, or none', () => {
    expect(pickOwner({ ...base, built: a })).toBe(a)
    expect(pickOwner(base)).toBeUndefined()
  })

  it('the loopback stand-in wins on a loopback page only', () => {
    expect(pickOwner({ ...base, built: a, loopback: true, test: b })).toBe(b)
    expect(pickOwner({ ...base, built: a, loopback: true, test: 'none' })).toBeUndefined()
    expect(pickOwner({ ...base, built: a, loopback: false, test: b })).toBe(a)
    expect(pickOwner({ ...base, built: a, loopback: true, test: 'hippo1garbage' })).toBeUndefined()
  })

  it('the app: its site hippo.json first, the built-in id only for the built-in site', () => {
    expect(pickOwner({ ...base, native: true, built: a })).toBe(a)
    expect(pickOwner({ ...base, native: true, built: a, cache: { site: base.site, owner: b, checkedAt: 1 } })).toBe(b)
    expect(pickOwner({ ...base, native: true, built: a, cache: { site: base.site, owner: '', checkedAt: 1 } })).toBeUndefined()
    expect(pickOwner({ ...base, native: true, built: a, site: 'https://other.example.org/' })).toBeUndefined()
    expect(pickOwner({ ...base, native: true, built: a, site: 'https://other.example.org/', cache: { site: 'https://other.example.org/', owner: b, checkedAt: 1 } })).toBe(b)
  })

  it('roles', () => {
    expect(roleFor(undefined, 'ab')).toBe('unowned')
    expect(roleFor('ab', 'ab')).toBe('owner')
    expect(roleFor('ab', 'cd')).toBe('visitor')
    expect(roleFor('ab', undefined)).toBe('visitor')
  })

  it('takes ?owner= into this tab on a loopback page only, and only a valid id', () => {
    const store = new Map<string, string>()
    const session = { setItem: (k: string, v: string) => store.set(k, v) }
    Object.defineProperty(globalThis, 'sessionStorage', { value: { ...session, getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => store.delete(k) }, configurable: true })
    const owner = id()
    applyOwnerOverrideFromUrl(`https://gifts.example.org/?owner=${owner}`)
    expect(store.get(OWNER_TEST_STORAGE_KEY)).toBeUndefined()
    applyOwnerOverrideFromUrl(`http://127.0.0.1:4173/hippo/?owner=nonsense`)
    expect(store.get(OWNER_TEST_STORAGE_KEY)).toBeUndefined()
    applyOwnerOverrideFromUrl(`http://127.0.0.1:4173/hippo/?owner=${owner}`)
    expect(store.get(OWNER_TEST_STORAGE_KEY)).toBe(owner)
    applyOwnerOverrideFromUrl(`http://localhost:4173/?owner=none`)
    expect(store.get(OWNER_TEST_STORAGE_KEY)).toBe('none')
  })
})

describe('passkeys and hops', () => {
  it('passkeys work at the site address; another address of the site sends the person there', () => {
    expect(passkeyPlace('https://gifts.example.org/#/owner', 'https://gifts.example.org/')).toEqual({ kind: 'here', rpId: 'gifts.example.org' })
    expect(passkeyPlace('https://hippo-abc.vercel.app/#/owner', 'https://gifts.example.org/')).toEqual({ kind: 'elsewhere', url: 'https://gifts.example.org/', host: 'gifts.example.org' })
    expect(passkeyPlace('http://localhost:4173/hippo/#/owner', '')).toEqual({ kind: 'here', rpId: 'localhost' })
  })

  it('takes a device link from the app out of the address before anything renders', () => {
    const payload = 'AbC_-123'
    expect(addPasskeyUrl(payload, 'https://gifts.example.org/')).toBe(`https://gifts.example.org/#/owner/from-app/${payload}`)
    const replaced: string[] = []
    const loc = { hash: `#/owner/from-app/${payload}`, href: `https://gifts.example.org/#/owner/from-app/${payload}` } as Location
    const hist = { state: null, replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) } as unknown as History
    expect(takeFromAppLink(loc, hist)).toBe(payload)
    expect(replaced).toEqual(['https://gifts.example.org/#/move/receive'])
    expect(takeFromAppLink({ hash: '#/owner', href: 'https://gifts.example.org/#/owner' } as Location, hist)).toBeUndefined()
  })
})

describe("the owner's link lookup through the site function", () => {
  it('checks every answer again', () => {
    expect(parseSiteAnswer({ kind: 'found', patch: { title: 'Kettle', imageUrl: 'https://img.example.com/a.jpg', price: { amount: 6450, currency: 'USD' } } })).toEqual({
      kind: 'found',
      patch: { title: 'Kettle', imageUrl: 'https://img.example.com/a.jpg', price: { amount: 6450, currency: 'USD' } },
    })
    expect(parseSiteAnswer({ kind: 'found', patch: { title: 'x', imageUrl: 'javascript:alert(1)', price: { amount: -1, currency: 'USD' } } })).toEqual({ kind: 'found', patch: { title: 'x' } })
    expect(parseSiteAnswer({ kind: 'found', patch: { imageUrl: 'http://img.example.com/a.jpg', price: { amount: 5, currency: 'XXZ' } } })).toEqual({ kind: 'nothing-found' })
    expect(parseSiteAnswer({ kind: 'failed', reason: 'surprise' })).toEqual({ kind: 'failed', reason: 'bad-response' })
    expect(parseSiteAnswer('nope')).toEqual({ kind: 'failed', reason: 'bad-response' })
  })

  it('signs the request with the site key; the real handler answers it', async () => {
    const db = openDb(`site-lookup-${bytesToHex(generateSecretKey())}`)
    const now = () => Date.UTC(2026, 10, 1)
    const site = await ensureSiteKey(db, now())
    const network: PreviewNetwork = {
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      request: async () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: new TextEncoder().encode('<meta property="og:title" content="Kettle">'), truncated: false }),
    }
    const handler = createPreviewHandler({ owner: site.pubkey, network, now })
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => handler(new Request(String(input), init))) as typeof fetch
    resetSitePreviewProbe()
    expect(await siteHasPreview(fetchFn)).toBe(true)
    expect(await lookupViaSite('https://shop.example.com/p?utm_source=x', { db, now, fetch: fetchFn })).toEqual({ kind: 'found', patch: { title: 'Kettle' } })
    await setSiteLookupEnabled(db, false)
    expect(await lookupViaSite('https://shop.example.com/p', { db, now, fetch: fetchFn })).toEqual({ kind: 'disabled' })
    // A site without the function (a static host) is never asked again in this page.
    resetSitePreviewProbe()
    expect(await siteHasPreview((async () => new Response('<!doctype html>', { status: 404 })) as typeof fetch)).toBe(false)
    db.close()
  })
})

describe('the build', () => {
  it('publishes the owner in hippo.json only when there is one', () => {
    const owner = id()
    expect(JSON.parse(siteInfoJson('0.2.0', 'https://gifts.example.org/', owner))).toMatchObject({ app: 'Hippo', owner })
    expect(JSON.parse(siteInfoJson('0.2.0'))).not.toHaveProperty('owner')
  })

  it('reads hippo.config.json, refuses a malformed one, and takes its Android app when the environment has none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hippo-config-'))
    const file = join(dir, 'hippo.config.json')
    expect(readSiteConfig(pathToFileURL(file))).toBeUndefined()
    writeFileSync(file, JSON.stringify({ owner: id(), android: { package: 'org.example.gifts', certSha256: 'ab'.repeat(32) } }))
    const config = readSiteConfig(pathToFileURL(file))
    expect(androidAppFor({}, config)?.packageName).toBe('org.example.gifts')
    expect(androidAppFor({ HIPPO_ANDROID_PACKAGE: 'io.other.app', HIPPO_ANDROID_CERT_SHA256: 'cd'.repeat(32) }, config)?.packageName).toBe('io.other.app')
    writeFileSync(file, '{ "owner": "hippo1typo" }')
    expect(() => readSiteConfig(pathToFileURL(file))).toThrow(/not a valid owner id/)
  })
})

describe('Home checklist for the owner', () => {
  const base = { stored: { status: 'completed' as const, step: 0, answers: {}, updatedAt: 1 }, hiddenAt: undefined, wishes: 3, sharedLists: 1, recoverySaved: true }
  it('asks to finish the claim, then for a passkey', () => {
    expect(setupChecklist({ ...base, owner: { claim: true } })?.map((t) => t.id)).toContain('claim')
    expect(setupChecklist({ ...base, owner: { passkey: false } })?.find((t) => t.id === 'passkey')?.done).toBe(false)
    expect(setupChecklist({ ...base, owner: { passkey: true } })).toBeNull()
    expect(setupChecklist(base)).toBeNull()
  })
})
