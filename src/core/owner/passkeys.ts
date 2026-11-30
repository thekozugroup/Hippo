// The owner's passkeys as this device holds them (PROTOCOL.md section 13.3). A row holds what any
// signed-in device needs to write and re-sign that passkey's locker (its signing key and the public
// key it is sealed to), a label and when it was made; never anything that opens a locker (no PRF
// output, no private sealing key: a row that carries `prf` is refused). Kept in the settings table
// (key `passkeys`, checked again on read); synced as the account record `passkey`; never in a
// backup file.

import { randomId } from '../crypto/bytes.ts'
import type { HippoDb, PasskeyRow } from '../db/schema.ts'
import { codePointLength, isHex, isObject, SchemaError } from '../model/guards.ts'
import { isSecretKeyHex } from '../model/validate.ts'

export type { PasskeyRow }

export const PASSKEYS_SETTING_KEY = 'passkeys'
export const PASSKEY_LABEL_MAX = 60
/** Passkeys an account may hold. */
export const PASSKEYS_MAX = 20

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

export function cleanPasskeyLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const label = value.replace(/\s+/g, ' ').trim()
  return label && codePointLength(label) <= PASSKEY_LABEL_MAX ? label : undefined
}

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{1,1400}$/

/** Throws SchemaError unless the row is a valid passkey row. */
export function parsePasskeyRow(value: unknown, path = 'passkey'): PasskeyRow {
  if (!isObject(value)) throw new SchemaError(path, 'expected an object')
  const { id, label, createdAt, credentialId, lockerKey, boxPub } = value
  if ('prf' in value) throw new SchemaError(`${path}.prf`, 'a passkey record never holds what opens a locker')
  if (!isHex(id, 16)) throw new SchemaError(`${path}.id`, 'expected an id')
  const l = cleanPasskeyLabel(label)
  if (!l || l !== label) throw new SchemaError(`${path}.label`, `expected 1 to ${PASSKEY_LABEL_MAX} characters`)
  if (!isTime(createdAt)) throw new SchemaError(`${path}.createdAt`, 'expected a time')
  if (typeof credentialId !== 'string' || !CREDENTIAL_ID.test(credentialId)) throw new SchemaError(`${path}.credentialId`, 'expected a credential id')
  if (!isSecretKeyHex(lockerKey)) throw new SchemaError(`${path}.lockerKey`, 'expected a secret key')
  if (!isHex(boxPub, 32)) throw new SchemaError(`${path}.boxPub`, 'expected 32 bytes hex')
  return { id, label: l, createdAt, credentialId, lockerKey, boxPub }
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

export async function addPasskeyRow(db: HippoDb, input: { label: string; credentialId: string; lockerKey: string; boxPub: string; createdAt: number }): Promise<PasskeyRow> {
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
