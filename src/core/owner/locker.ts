// Passkey lockers, PROTOCOL.md section 13.3: how a passkey alone signs a new browser in as the
// site's owner, with no server.
//
// A passkey made for the site's host with the WebAuthn PRF extension returns, for Hippo's fixed
// salt, 32 bytes that only that passkey (after the person unlocks it) can produce. HKDF turns them
// into a Nostr signing key and an X25519 private key. The account keeps only the signing key and
// the X25519 PUBLIC key (`LockerPublic`): enough to write and re-sign the locker, never enough to
// open it. The PRF output and the X25519 private key exist only in memory during a sign-in or while
// the passkey is being added. A locker is sealed to the public key: an ephemeral X25519 key, HKDF
// with a versioned salt, XChaCha20-Poly1305 with padding and the slot as associated data.
//
// So whoever holds the account (an old recovery code, say) can overwrite a locker but cannot read
// one written after they lost the account. To tell the account's own lockers from overwrites, each
// locker carries an `auth` tag: an HMAC of its content under a key derived from the account secret
// that wrote it. A device signed in to the current account checks it and writes the locker again
// when the copy on the relays is not its account's.

import { hkdf } from '@noble/hashes/hkdf.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import type { Filter } from 'nostr-tools/filter'
import { padPlaintext } from '../crypto/aead.ts'
import { base64Decode, base64Encode, bytesToHex, concatBytes, hexToBytes, randomBytes, utf8Decode, utf8Encode } from '../crypto/bytes.ts'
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
const SALT = utf8Encode('hippo-locker/v2')
const SEAL_SALT = utf8Encode('hippo-locker-seal/v2')
const TOPIC_LABEL = utf8Encode('hippo-locker-topic/v2')
const AUTH_SALT = utf8Encode('hippo-locker-auth/v2')
export const LOCKER_SLOT_PREFIX = 'hippo-locker:'
const NONCE = 24
const TAG = 16

/** What the account keeps per passkey: enough to write and re-sign its locker, not to open it. */
export interface LockerPublic {
  /** secp256k1 secret key (hex) that signs the locker. */
  secretKey: string
  pubkey: string
  /** X25519 public key (hex) the locker is sealed to. */
  boxPub: string
  topic: string
  d: string
}

/** What only the passkey gives (memory only): the public part and the X25519 private key. */
export interface LockerSecret extends LockerPublic {
  boxPrivate: Uint8Array
}

function derive(ikm: Uint8Array, info: string): Uint8Array {
  return hkdf(sha256, ikm, SALT, utf8Encode(info), 32)
}

/** The public part from the signing key and the sealing public key (what a passkey record holds). */
export function lockerPublic(signKeyHex: string, boxPubHex: string): LockerPublic {
  if (!isSecretKeyHex(signKeyHex)) throw new Error('locker signing key must be a secret key')
  if (!isHex(boxPubHex, 32)) throw new Error('locker sealing key must be 32 bytes hex')
  const pubkey = getPublicKey(hexToBytes(signKeyHex))
  const topic = bytesToHex(sha256(concatBytes(TOPIC_LABEL, hexToBytes(pubkey))))
  return { secretKey: signKeyHex, pubkey, boxPub: boxPubHex, topic, d: `${LOCKER_SLOT_PREFIX}${topic}` }
}

/** Every locker key, from a passkey's PRF output (32 bytes hex). Keep the result in memory only. */
export function lockerFromPrf(prfHex: string): LockerSecret {
  if (!isHex(prfHex, 32)) throw new Error('PRF output must be 32 bytes hex')
  const ikm = hexToBytes(prfHex)
  let sk = derive(ikm, 'sign')
  for (let i = 1; !secp256k1.utils.isValidSecretKey(sk); i++) sk = derive(ikm, `sign/${i}`)
  const boxPrivate = derive(ikm, 'box')
  return { ...lockerPublic(bytesToHex(sk), bytesToHex(x25519.getPublicKey(boxPrivate))), boxPrivate }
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

function sealKey(shared: Uint8Array, ephemeralPub: Uint8Array, boxPub: Uint8Array): Uint8Array {
  return hkdf(sha256, shared, SEAL_SALT, concatBytes(ephemeralPub, boxPub), 32)
}

/** `base64(ephemeral public key(32) || nonce(24) || XChaCha20-Poly1305(padded JSON))`, AAD = the slot. */
export function sealJson(boxPubHex: string, value: unknown, aad: string): string {
  const boxPub = hexToBytes(boxPubHex)
  const ephemeral = randomBytes(32)
  const ephemeralPub = x25519.getPublicKey(ephemeral)
  const key = sealKey(x25519.getSharedSecret(ephemeral, boxPub), ephemeralPub, boxPub)
  const nonce = randomBytes(NONCE)
  const ct = xchacha20poly1305(key, nonce, utf8Encode(aad)).encrypt(padPlaintext(utf8Encode(JSON.stringify(value))))
  return base64Encode(concatBytes(ephemeralPub, nonce, ct))
}

/** Opens what `sealJson` made with the X25519 private key; null on any failure. Never throws. */
export function openSealedJson(boxPrivate: Uint8Array, content: string, aad: string): unknown {
  if (content.length > LIMITS.content) return null
  try {
    const raw = base64Decode(content)
    if (raw.length < 32 + NONCE + TAG) return null
    const ephemeralPub = raw.subarray(0, 32)
    const boxPub = x25519.getPublicKey(boxPrivate)
    const key = sealKey(x25519.getSharedSecret(boxPrivate, ephemeralPub), ephemeralPub, boxPub)
    const pt = xchacha20poly1305(key, raw.subarray(32, 32 + NONCE), utf8Encode(aad)).decrypt(raw.subarray(32 + NONCE))
    return JSON.parse(utf8Decode(pt)) as unknown
  } catch {
    return null
  }
}

/** The `auth` tag value: HMAC-SHA256 of the content under a key from the account secret that wrote it. */
export function lockerAuth(accountSecret: string, content: string): string {
  const key = hkdf(sha256, hexToBytes(accountSecret), AUTH_SALT, utf8Encode('auth'), 32)
  return bytesToHex(hmac(sha256, key, utf8Encode(content)))
}

function sign(keys: LockerPublic, content: string, createdAt: number, auth?: string): NostrEvent {
  return finalizeEvent(
    {
      kind: HIPPO_KIND,
      created_at: createdAt,
      tags: [['d', keys.d], ['t', keys.topic], ['expiration', String(expirationFor(createdAt))], ...(auth ? [['auth', auth]] : [])],
      content,
    },
    hexToBytes(keys.secretKey),
  )
}

/** The signed locker event, sealed to the passkey's public key and tagged by the account that wrote it. */
export function buildLockerEvent(keys: LockerPublic, payload: LockerPayload, createdAt: number): NostrEvent {
  const content = sealJson(keys.boxPub, payload, keys.d)
  return sign(keys, content, createdAt, lockerAuth(payload.account, content))
}

/** An empty locker (a removed passkey). Needs only the signing key. */
export function buildLockerTombstone(signKeyHex: string, createdAt: number): NostrEvent {
  const pubkey = getPublicKey(hexToBytes(signKeyHex))
  const topic = bytesToHex(sha256(concatBytes(TOPIC_LABEL, hexToBytes(pubkey))))
  return sign({ secretKey: signKeyHex, pubkey, boxPub: '', topic, d: `${LOCKER_SLOT_PREFIX}${topic}` }, '', createdAt)
}

export function lockerFilter(keys: Pick<LockerPublic, 'pubkey' | 'topic'>): Filter {
  return { kinds: [HIPPO_KIND], authors: [keys.pubkey], '#t': [keys.topic] }
}

export interface AcceptedLocker {
  id: string
  createdAt: number
  expiresAt?: number
  content: string
  auth?: string
}

/** Checks one received event's shape, author, tags, expiry and signature as a locker for `keys` (content unopened). */
export function acceptLockerEvent(raw: unknown, keys: Pick<LockerPublic, 'pubkey' | 'topic' | 'd'>, nowMs: number): AcceptedLocker | null {
  const event = sanitizeEvent(raw)
  if (!event || event.kind !== HIPPO_KIND || event.pubkey !== keys.pubkey) return null
  const one = (name: string) => event.tags.filter((x) => x[0] === name)
  const t = one('t')
  const d = one('d')
  const auth = one('auth')
  if (t.length !== 1 || t[0]?.[1] !== keys.topic || d.length !== 1 || d[0]?.[1] !== keys.d || auth.length > 1) return null
  if (one('expiration').length > 1 || isExpired(event, nowMs)) return null
  if (event.content.length > LIMITS.content || !verifyEvent(event)) return null
  const exp = expirationOf(event)
  const a = auth[0]?.[1]
  return { id: event.id, createdAt: event.created_at, content: event.content, ...(exp !== undefined ? { expiresAt: exp } : {}), ...(a ? { auth: a } : {}) }
}

/** The newest accepted locker event (higher created_at, then lower id). */
export function newestLocker(events: readonly unknown[], keys: Pick<LockerPublic, 'pubkey' | 'topic' | 'd'>, nowMs: number): AcceptedLocker | null {
  let best: AcceptedLocker | null = null
  for (const raw of events) {
    const a = acceptLockerEvent(raw, keys, nowMs)
    if (!a) continue
    if (!best || a.createdAt > best.createdAt || (a.createdAt === best.createdAt && a.id < best.id)) best = a
  }
  return best
}

/** True when a locker event was written by the account with this secret. */
export function isOwnLocker(a: AcceptedLocker, accountSecret: string): boolean {
  return a.content !== '' && a.auth === lockerAuth(accountSecret, a.content)
}

export type LockerFetch =
  | { kind: 'found'; payload: LockerPayload }
  /** Relays answered: there is no locker for this passkey (never made here, or removed). */
  | { kind: 'none' }
  /** No relay answered. */
  | { kind: 'offline' }

/** Fetches and opens the locker for a passkey (its keys from the PRF output). The newest valid version wins. */
export async function fetchLocker(transport: Transport, keys: LockerSecret, nowMs: () => number, timeoutMs = 8000): Promise<LockerFetch> {
  const got = await collectEvents(transport, lockerFilter(keys), timeoutMs, 100, 1024 * 1024)
  const best = newestLocker(got.events, keys, nowMs())
  if (best && best.content !== '') {
    const payload = parseLockerPayload(openSealedJson(keys.boxPrivate, best.content, keys.d))
    if (payload) return { kind: 'found', payload }
  }
  return got.answered || best ? { kind: 'none' } : { kind: 'offline' }
}

/** Fetches the newest locker event without opening it (what owner devices check). */
export async function fetchLockerEvent(transport: Transport, keys: LockerPublic, nowMs: () => number, timeoutMs = 8000): Promise<{ answered: boolean; best: AcceptedLocker | null }> {
  const got = await collectEvents(transport, lockerFilter(keys), timeoutMs, 100, 1024 * 1024)
  return { answered: got.answered, best: newestLocker(got.events, keys, nowMs()) }
}
