// The site key and the owner's passkeys as this device holds them (PROTOCOL.md section 13).
//
// The site key is 32 random bytes made when the owner claims the site ("Make this site mine"). Its
// x-only public key is the site's owner id. It is not derived from the recovery code, so changing
// the code does not change the owner id; "Replace owner id" makes a new one. It syncs as the
// account record `site` and travels in backup files, like the keys of shared lists.
//
// A passkey row holds what any signed-in device needs to rewrite that passkey's locker: its PRF
// output (from which the locker keys derive), a label and when it was made. It syncs as the account
// record `passkey`, never in backup files.
//
// Values are checked again on read, like every other setting.

import { getPublicKey } from 'nostr-tools/pure'
import { hexToBytes, randomBytes, bytesToHex, randomId } from '../crypto/bytes.ts'
import type { HippoDb, PasskeyRow } from '../db/schema.ts'
import { codePointLength, isHex, isObject, SchemaError } from '../model/guards.ts'
import { isSecretKeyHex } from '../model/validate.ts'

export const SITE_SETTING_KEY = 'site'
export const PASSKEYS_SETTING_KEY = 'passkeys'
/** Lists on the site's front page, at most this many. */
export const FRONT_MAX_LISTS = 20
export const PASSKEY_LABEL_MAX = 60
/** Passkeys an account may hold. */
export const PASSKEYS_MAX = 20

export interface SiteKey {
  /** secp256k1 secret key, hex. */
  secretKey: string
  /** Its x-only public key, hex: the owner id. */
  pubkey: string
  createdAt: number
  /** Ids of lists I own that the front page shows, in order. */
  front: string[]
}

export type { PasskeyRow }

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
  try {
    front = value.front === undefined ? [] : readFrontIds(value.front)
  } catch {
    front = []
  }
  return { secretKey: value.secretKey, pubkey: value.pubkey, createdAt: value.createdAt, front }
}

export function siteKeyFrom(secretKey: string, createdAt: number, front: readonly string[] = []): SiteKey {
  if (!isSecretKeyHex(secretKey)) throw new SchemaError('site.key', 'not a valid secret key')
  return { secretKey, pubkey: getPublicKey(hexToBytes(secretKey)), createdAt, front: readFrontIds([...front]) }
}

export async function getSiteKey(db: HippoDb): Promise<SiteKey | undefined> {
  return sanitizeSiteKey((await db.settings.get(SITE_SETTING_KEY))?.value)
}

export async function putSiteKey(db: HippoDb, site: SiteKey | undefined): Promise<void> {
  if (site) await db.settings.put({ key: SITE_SETTING_KEY, value: { ...site, front: [...site.front] } })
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
    const site = siteKeyFrom(newSecretKey(), now, old?.front ?? [])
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

// ------------------------------------------------------------------ passkeys

export function cleanPasskeyLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const label = value.replace(/\s+/g, ' ').trim()
  return label && codePointLength(label) <= PASSKEY_LABEL_MAX ? label : undefined
}

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{1,1400}$/

/** Throws SchemaError unless the row is a valid passkey row. */
export function parsePasskeyRow(value: unknown, path = 'passkey'): PasskeyRow {
  if (!isObject(value)) throw new SchemaError(path, 'expected an object')
  const { id, label, createdAt, credentialId, prf } = value
  if (!isHex(id, 16)) throw new SchemaError(`${path}.id`, 'expected an id')
  const l = cleanPasskeyLabel(label)
  if (!l || l !== label) throw new SchemaError(`${path}.label`, `expected 1 to ${PASSKEY_LABEL_MAX} characters`)
  if (!isTime(createdAt)) throw new SchemaError(`${path}.createdAt`, 'expected a time')
  if (typeof credentialId !== 'string' || !CREDENTIAL_ID.test(credentialId)) throw new SchemaError(`${path}.credentialId`, 'expected a credential id')
  if (!isHex(prf, 32)) throw new SchemaError(`${path}.prf`, 'expected 32 bytes hex')
  return { id, label: l, createdAt, credentialId, prf }
}

function readPasskeys(value: unknown): PasskeyRow[] {
  if (!Array.isArray(value)) return []
  const out: PasskeyRow[] = []
  for (const r of value.slice(0, PASSKEYS_MAX)) {
    try {
      const row = parsePasskeyRow(r)
      if (!out.some((p) => p.id === row.id)) out.push(row)
    } catch {
      // A damaged row is left out.
    }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt)
}

export async function listPasskeys(db: HippoDb): Promise<PasskeyRow[]> {
  return readPasskeys((await db.settings.get(PASSKEYS_SETTING_KEY))?.value)
}

async function writePasskeys(db: HippoDb, rows: readonly PasskeyRow[]): Promise<void> {
  if (rows.length === 0) await db.settings.delete(PASSKEYS_SETTING_KEY)
  else await db.settings.put({ key: PASSKEYS_SETTING_KEY, value: rows.map((r) => ({ ...r })) })
}

/** Adds or replaces one passkey row (by id). */
export async function putPasskeyRow(db: HippoDb, row: PasskeyRow): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const rows = (await listPasskeys(db)).filter((p) => p.id !== row.id)
    await writePasskeys(db, [...rows, parsePasskeyRow(row)])
  })
}

export async function deletePasskeyRow(db: HippoDb, id: string): Promise<PasskeyRow | undefined> {
  return db.transaction('rw', db.settings, async () => {
    const rows = await listPasskeys(db)
    const gone = rows.find((p) => p.id === id)
    if (gone) await writePasskeys(db, rows.filter((p) => p.id !== id))
    return gone
  })
}

export async function addPasskeyRow(db: HippoDb, input: { label: string; credentialId: string; prf: string; createdAt: number }): Promise<PasskeyRow> {
  const row = parsePasskeyRow({ id: randomId(), ...input, label: cleanPasskeyLabel(input.label) ?? 'Passkey' })
  await db.transaction('rw', db.settings, async () => {
    const rows = await listPasskeys(db)
    if (rows.length >= PASSKEYS_MAX) throw new SchemaError('passkeys', `at most ${PASSKEYS_MAX} passkeys`)
    if (rows.some((p) => p.credentialId === row.credentialId)) throw new SchemaError('passkeys', 'this passkey is already added')
    await writePasskeys(db, [...rows, row])
  })
  return row
}

export async function renamePasskey(db: HippoDb, id: string, label: string): Promise<void> {
  const clean = cleanPasskeyLabel(label)
  if (!clean) throw new SchemaError('passkey.label', `expected 1 to ${PASSKEY_LABEL_MAX} characters`)
  await db.transaction('rw', db.settings, async () => {
    const rows = await listPasskeys(db)
    await writePasskeys(db, rows.map((p) => (p.id === id ? { ...p, label: clean } : p)))
  })
}
