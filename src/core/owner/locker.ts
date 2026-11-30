// Passkey lockers, PROTOCOL.md section 13.3: how a passkey alone signs a new browser in as the
// site's owner, with no server.
//
// A passkey made for the site's host with the WebAuthn PRF extension returns, for Hippo's fixed
// salt, 32 bytes that only that passkey (after the person unlocks it) can produce. HKDF turns them
// into a wrapping key, a Nostr signing key and a topic. The owner's devices publish one "locker"
// event per passkey, signed by that signing key, holding the account secret and the site key,
// encrypted with the wrapping key. A browser that gets the same PRF output fetches the locker,
// opens it and signs in.
//
// Nothing about a locker links it to the account or the site for an observer: its author key and
// topic are derived from the passkey's PRF output alone, and its content is padded ciphertext.

import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import type { Filter } from 'nostr-tools/filter'
import { decryptJson, encryptJson } from '../crypto/aead.ts'
import { bytesToHex, hexToBytes, utf8Encode } from '../crypto/bytes.ts'
import { isHex, isObject } from '../model/guards.ts'
import { LIMITS } from '../model/limits.ts'
import { isSecretKeyHex } from '../model/validate.ts'
import { expirationFor, expirationOf, isExpired } from '../protocol/build.ts'
import { sanitizeEvent } from '../protocol/receive.ts'
import { HIPPO_KIND } from '../protocol/slots.ts'
import { isAccountSecret } from '../account/keys.ts'
import { collectEvents } from '../transport/collect.ts'
import type { NostrEvent, Transport } from '../transport/types.ts'

/** The PRF salt Hippo asks every passkey for: SHA-256 of a fixed, versioned label. */
export const PRF_SALT: Uint8Array = sha256(utf8Encode('hippo-passkey-prf/v1'))
const SALT = utf8Encode('hippo-locker/v1')
export const LOCKER_SLOT_PREFIX = 'hippo-locker:'

export interface LockerKeys {
  /** XChaCha20-Poly1305 key for the locker's content. */
  wrapKey: Uint8Array
  /** secp256k1 secret key (hex) that signs the locker. */
  secretKey: string
  pubkey: string
  topic: string
  d: string
}

function derive(ikm: Uint8Array, info: string): Uint8Array {
  return hkdf(sha256, ikm, SALT, utf8Encode(info), 32)
}

/** Every locker key, from a passkey's PRF output (32 bytes hex). */
export function lockerKeys(prfHex: string): LockerKeys {
  if (!isHex(prfHex, 32)) throw new Error('PRF output must be 32 bytes hex')
  const ikm = hexToBytes(prfHex)
  let sk = derive(ikm, 'sign')
  for (let i = 1; !secp256k1.utils.isValidSecretKey(sk); i++) sk = derive(ikm, `sign/${i}`)
  const topic = bytesToHex(derive(ikm, 'topic'))
  return { wrapKey: derive(ikm, 'wrap'), secretKey: bytesToHex(sk), pubkey: getPublicKey(sk), topic, d: `${LOCKER_SLOT_PREFIX}${topic}` }
}

export interface LockerPayload {
  v: 1
  /** The account secret (the recovery code's 16 bytes, hex). */
  account: string
  /** The site key (32 bytes hex). */
  site: string
  /** When this locker was written (ms). */
  at: number
}

export function parseLockerPayload(value: unknown): LockerPayload | null {
  if (!isObject(value) || value.v !== 1) return null
  const { account, site, at } = value
  if (!isAccountSecret(account) || !isSecretKeyHex(site)) return null
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return null
  return { v: 1, account, site, at }
}

function sign(keys: LockerKeys, content: string, createdAt: number): NostrEvent {
  return finalizeEvent(
    {
      kind: HIPPO_KIND,
      created_at: createdAt,
      tags: [
        ['d', keys.d],
        ['t', keys.topic],
        ['expiration', String(expirationFor(createdAt))],
      ],
      content,
    },
    hexToBytes(keys.secretKey),
  )
}

/** The signed locker event for a passkey's PRF output. */
export function buildLockerEvent(prfHex: string, payload: LockerPayload, createdAt: number): NostrEvent {
  const keys = lockerKeys(prfHex)
  return sign(keys, encryptJson(keys.wrapKey, payload, keys.d), createdAt)
}

/** An empty locker: what a removed passkey's locker is replaced with. */
export function buildLockerTombstone(prfHex: string, createdAt: number): NostrEvent {
  return sign(lockerKeys(prfHex), '', createdAt)
}

export function lockerFilter(keys: Pick<LockerKeys, 'pubkey' | 'topic'>): Filter {
  return { kinds: [HIPPO_KIND], authors: [keys.pubkey], '#t': [keys.topic] }
}

export interface AcceptedLocker {
  id: string
  createdAt: number
  expiresAt?: number
  /** null: emptied (the passkey was removed). */
  payload: LockerPayload | null
}

/** Checks one received event as a locker for `keys`; null when it fails any check. */
export function acceptLockerEvent(raw: unknown, keys: LockerKeys, nowMs: number): AcceptedLocker | null {
  const event = sanitizeEvent(raw)
  if (!event || event.kind !== HIPPO_KIND || event.pubkey !== keys.pubkey) return null
  const t = event.tags.filter((x) => x[0] === 't')
  const d = event.tags.filter((x) => x[0] === 'd')
  if (t.length !== 1 || t[0]?.[1] !== keys.topic || d.length !== 1 || d[0]?.[1] !== keys.d) return null
  if (event.tags.filter((x) => x[0] === 'expiration').length > 1 || isExpired(event, nowMs)) return null
  if (event.content.length > LIMITS.content || !verifyEvent(event)) return null
  const exp = expirationOf(event)
  const base = { id: event.id, createdAt: event.created_at, ...(exp !== undefined ? { expiresAt: exp } : {}) }
  if (event.content === '') return { ...base, payload: null }
  const payload = parseLockerPayload(decryptJson(keys.wrapKey, event.content, keys.d))
  return payload ? { ...base, payload } : null
}

export type LockerFetch =
  | { kind: 'found'; payload: LockerPayload }
  /** Relays answered: there is no locker for this passkey (never made here, or removed). */
  | { kind: 'none' }
  /** No relay answered. */
  | { kind: 'offline' }

/** Fetches and opens the locker for a passkey's PRF output. The newest valid version wins. */
export async function fetchLocker(transport: Transport, prfHex: string, nowMs: () => number, timeoutMs = 8000): Promise<LockerFetch> {
  const keys = lockerKeys(prfHex)
  const got = await collectEvents(transport, lockerFilter(keys), timeoutMs, 100, 1024 * 1024)
  let best: AcceptedLocker | null = null
  for (const raw of got.events) {
    const a = acceptLockerEvent(raw, keys, nowMs())
    if (!a) continue
    if (!best || a.createdAt > best.createdAt || (a.createdAt === best.createdAt && a.id < best.id)) best = a
  }
  if (best?.payload) return { kind: 'found', payload: best.payload }
  return got.answered || best ? { kind: 'none' } : { kind: 'offline' }
}
