// The site key and the owner's passkeys as this device holds them (PROTOCOL.md section 13).
//
// The site key is 32 random bytes made when the owner claims the site ("Make this site mine"). Its
// x-only public key is the site's owner id. It is not derived from the recovery code, so changing
// the code does not change the owner id; "Replace owner id" makes a new one. It syncs as the
// account record `site` and travels in backup files, like the keys of shared lists.
//
// The passkey rows are in passkeys.ts. Values are checked again on read, like every other setting.

import { getPublicKey } from 'nostr-tools/pure'
import { hexToBytes, randomBytes, bytesToHex } from '../crypto/bytes.ts'
import type { HippoDb } from '../db/schema.ts'
import { isHex, isObject, SchemaError } from '../model/guards.ts'
import { isSecretKeyHex } from '../model/validate.ts'

export const SITE_SETTING_KEY = 'site'
/** Lists on the site's front page, at most this many. */
export const FRONT_MAX_LISTS = 20

export interface SiteKey {
  /** secp256k1 secret key, hex. */
  secretKey: string
  /** Its x-only public key, hex: the owner id. */
  pubkey: string
  createdAt: number
  /** Ids of lists I own that the front page shows, in order. */
  front: string[]
  /** Public keys of site keys this account replaced ("Replace owner id"); never used again. */
  replaced: string[]
}

/** Replaced site keys kept, at most this many (the newest). */
export const REPLACED_MAX = 50

export function readReplaced(value: unknown, path = 'site.replaced'): string[] {
  if (!Array.isArray(value) || value.length > REPLACED_MAX) throw new SchemaError(path, `expected at most ${REPLACED_MAX} keys`)
  const out: string[] = []
  for (const [i, v] of value.entries()) {
    if (!isHex(v, 32)) throw new SchemaError(`${path}[${i}]`, 'expected a public key')
    if (!out.includes(v)) out.push(v)
  }
  return out
}

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

export function readFrontIds(value: unknown, path = 'site.front'): string[] {
  if (!Array.isArray(value) || value.length > FRONT_MAX_LISTS) throw new SchemaError(path, `expected at most ${FRONT_MAX_LISTS} list ids`)
  const out: string[] = []
  for (const [i, v] of value.entries()) {
    if (!isHex(v, 16)) throw new SchemaError(`${path}[${i}]`, 'expected a list id')
    if (!out.includes(v)) out.push(v)
  }
  return out
}

/** The stored site key, or undefined when absent or not valid. */
export function sanitizeSiteKey(value: unknown): SiteKey | undefined {
  if (!isObject(value) || !isSecretKeyHex(value.secretKey) || !isHex(value.pubkey, 32) || !isTime(value.createdAt)) return undefined
  let front: string[] = []
  let replaced: string[] = []
  try {
    front = value.front === undefined ? [] : readFrontIds(value.front)
  } catch {
    front = []
  }
  try {
    replaced = value.replaced === undefined ? [] : readReplaced(value.replaced)
  } catch {
    replaced = []
  }
  return { secretKey: value.secretKey, pubkey: value.pubkey, createdAt: value.createdAt, front, replaced }
}

export function siteKeyFrom(secretKey: string, createdAt: number, front: readonly string[] = [], replaced: readonly string[] = []): SiteKey {
  if (!isSecretKeyHex(secretKey)) throw new SchemaError('site.key', 'not a valid secret key')
  return { secretKey, pubkey: getPublicKey(hexToBytes(secretKey)), createdAt, front: readFrontIds([...front]), replaced: readReplaced([...replaced]) }
}

export async function getSiteKey(db: HippoDb): Promise<SiteKey | undefined> {
  return sanitizeSiteKey((await db.settings.get(SITE_SETTING_KEY))?.value)
}

export async function putSiteKey(db: HippoDb, site: SiteKey | undefined): Promise<void> {
  if (site) await db.settings.put({ key: SITE_SETTING_KEY, value: { ...site, front: [...site.front], replaced: [...site.replaced] } })
  else await db.settings.delete(SITE_SETTING_KEY)
}

function newSecretKey(): string {
  for (;;) {
    const sk = bytesToHex(randomBytes(32))
    if (isSecretKeyHex(sk)) return sk
  }
}

/** The site key, made the first time the owner claims the site. Returns the existing one if there is one. */
export async function ensureSiteKey(db: HippoDb, now: number): Promise<SiteKey> {
  return db.transaction('rw', db.settings, async () => {
    const cur = await getSiteKey(db)
    if (cur) return cur
    const site = siteKeyFrom(newSecretKey(), now)
    await putSiteKey(db, site)
    return site
  })
}

/** A new site key (a new owner id), keeping the front page choice. Returns the old and the new key. */
export async function replaceSiteKey(db: HippoDb, now: number): Promise<{ old: SiteKey | undefined; site: SiteKey }> {
  return db.transaction('rw', db.settings, async () => {
    const old = await getSiteKey(db)
    const replaced = old ? [...old.replaced.filter((k) => k !== old.pubkey), old.pubkey].slice(-REPLACED_MAX) : []
    const site = siteKeyFrom(newSecretKey(), now, old?.front ?? [], replaced)
    await putSiteKey(db, site)
    return { old, site }
  })
}

/** Shows or hides a list I own on the site's front page. */
export async function setOnFrontPage(db: HippoDb, listId: string, on: boolean): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const cur = await getSiteKey(db)
    if (!cur) throw new SchemaError('site', 'this device has no site key')
    const front = cur.front.filter((id) => id !== listId)
    if (on) {
      if (front.length >= FRONT_MAX_LISTS) throw new SchemaError('site.front', `at most ${FRONT_MAX_LISTS} lists`)
      front.push(listId)
    }
    await putSiteKey(db, { ...cur, front })
  })
}

