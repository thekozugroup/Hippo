// The site's front page, PROTOCOL.md section 13.2: one addressable event, signed by the site key,
// that tells visitors who the owner is and which of the owner's shared lists the site shows.
//
// Its keys derive from the owner id, which is public (it is in hippo.json), so the encryption only
// keeps relays from indexing the list names in plain text. It is not secrecy: anyone who knows the
// site's address can read the front page, as intended. The share links inside it are the same ones
// the owner would send; a list that is not chosen for the front page is not in it.
//
// Everything received is hostile until it passes the same checks as every other event (section 5):
// NIP-01 shape on a fresh copy, kind, author, exactly one `t` and `d` of the expected values, at most
// one unexpired expiration, content size, signature, decryption with the slot as associated data,
// and a payload that validates strictly.

import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure'
import type { Filter } from 'nostr-tools/filter'
import { decryptJson, encryptJson } from '../crypto/aead.ts'
import { bytesToHex, hexToBytes, utf8Encode } from '../crypto/bytes.ts'
import { decodeSharePayload } from '../crypto/link.ts'
import { codePointLength, isHex, isObject } from '../model/guards.ts'
import { LIMITS } from '../model/limits.ts'
import { expirationFor, expirationOf, isExpired } from '../protocol/build.ts'
import { sanitizeEvent } from '../protocol/receive.ts'
import { HIPPO_KIND } from '../protocol/slots.ts'
import { collectEvents } from '../transport/collect.ts'
import type { NostrEvent, Transport } from '../transport/types.ts'
import { FRONT_MAX_LISTS } from './site-key.ts'

const SALT = utf8Encode('hippo-front/v1')
export const FRONT_SLOT_PREFIX = 'hippo-front:'
const MAX_LINK_CHARS = 4096

export interface FrontKeys {
  contentKey: Uint8Array
  topic: string
  d: string
}

/** Keys for the front page of the site whose owner id is `ownerPubkey` (hex). Anyone can compute them. */
export function frontKeys(ownerPubkey: string): FrontKeys {
  if (!isHex(ownerPubkey, 32)) throw new Error('owner pubkey must be 32 bytes hex')
  const ikm = hexToBytes(ownerPubkey)
  const topic = bytesToHex(hkdf(sha256, ikm, SALT, utf8Encode('topic'), 32))
  return { contentKey: hkdf(sha256, ikm, SALT, utf8Encode('content'), 32), topic, d: `${FRONT_SLOT_PREFIX}${topic}` }
}

export interface FrontList {
  /** The list's name as the owner set it (shown on the chooser; the list itself shows its own). */
  name: string
  /** The share link's payload (PROTOCOL.md section 3), validated as strictly as a link. */
  link: string
  /**
   * One list inside the shared wishlist that `link` opens (16 bytes hex, its id in the wishlist's
   * `highlights`): the entry opens that list on its own. Older clients ignore it and open the wishlist.
   */
  highlight?: string
}

export interface FrontPayload {
  v: 1
  /** The owner's first name or nickname, if they set one. */
  ownerName?: string
  lists: FrontList[]
  updatedAt: number
}

/** Validates a decrypted payload; null when anything is wrong. Unknown fields are dropped. */
export function parseFrontPayload(value: unknown): FrontPayload | null {
  if (!isObject(value) || value.v !== 1) return null
  const { ownerName, lists, updatedAt } = value
  if (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0) return null
  if (!Array.isArray(lists) || lists.length > FRONT_MAX_LISTS) return null
  const out: FrontPayload = { v: 1, lists: [], updatedAt }
  if (ownerName !== undefined) {
    if (typeof ownerName !== 'string' || ownerName.trim() === '' || codePointLength(ownerName) > LIMITS.ownerName) return null
    out.ownerName = ownerName
  }
  const seen = new Set<string>()
  for (const l of lists) {
    if (!isObject(l) || typeof l.name !== 'string' || typeof l.link !== 'string') return null
    if (l.name.trim() === '' || codePointLength(l.name) > LIMITS.name || l.link.length > MAX_LINK_CHARS) return null
    try {
      decodeSharePayload(l.link)
    } catch {
      return null
    }
    if (l.highlight !== undefined && !isHex(l.highlight, 16)) return null
    const key = l.highlight === undefined ? l.link : `${l.link}/${l.highlight}`
    if (seen.has(key)) continue
    seen.add(key)
    out.lists.push({ name: l.name, link: l.link, ...(l.highlight !== undefined ? { highlight: l.highlight } : {}) })
  }
  return out
}

/** The signed front page event. The site key signs it; `createdAt` in unix seconds. */
export function buildFrontEvent(siteSecretKey: string, ownerPubkey: string, payload: FrontPayload, createdAt: number): NostrEvent | null {
  const keys = frontKeys(ownerPubkey)
  const content = encryptJson(keys.contentKey, payload, keys.d)
  if (content.length > LIMITS.content) return null
  return sign(siteSecretKey, keys, content, createdAt)
}

/** An empty event over the front page slot: the front page of a replaced owner id. */
export function buildFrontTombstone(siteSecretKey: string, ownerPubkey: string, createdAt: number): NostrEvent {
  return sign(siteSecretKey, frontKeys(ownerPubkey), '', createdAt)
}

function sign(siteSecretKey: string, keys: FrontKeys, content: string, createdAt: number): NostrEvent {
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
    hexToBytes(siteSecretKey),
  )
}

export function frontFilter(ownerPubkey: string): Filter {
  return { kinds: [HIPPO_KIND], authors: [ownerPubkey], '#t': [frontKeys(ownerPubkey).topic] }
}

export interface AcceptedFront {
  id: string
  createdAt: number
  expiresAt?: number
  /** null: the slot was emptied (the owner id was replaced). */
  payload: FrontPayload | null
}

/** Checks one received event against everything section 13.2 requires; null when it fails. */
export function acceptFrontEvent(raw: unknown, ownerPubkey: string, nowMs: number): AcceptedFront | null {
  const event = sanitizeEvent(raw)
  if (!event || event.kind !== HIPPO_KIND || event.pubkey !== ownerPubkey) return null
  const keys = frontKeys(ownerPubkey)
  const t = event.tags.filter((x) => x[0] === 't')
  const d = event.tags.filter((x) => x[0] === 'd')
  if (t.length !== 1 || t[0]?.[1] !== keys.topic || d.length !== 1 || d[0]?.[1] !== keys.d) return null
  if (event.tags.filter((x) => x[0] === 'expiration').length > 1 || isExpired(event, nowMs)) return null
  if (event.content.length > LIMITS.content || !verifyEvent(event)) return null
  const exp = expirationOf(event)
  const base = { id: event.id, createdAt: event.created_at, ...(exp !== undefined ? { expiresAt: exp } : {}) }
  if (event.content === '') return { ...base, payload: null }
  const payload = parseFrontPayload(decryptJson(keys.contentKey, event.content, keys.d))
  return payload ? { ...base, payload } : null
}

/** The newest valid one among received events (higher created_at, then lower id). */
export function newestFront(raw: readonly unknown[], ownerPubkey: string, nowMs: number): AcceptedFront | null {
  let best: AcceptedFront | null = null
  for (const r of raw) {
    const a = acceptFrontEvent(r, ownerPubkey, nowMs)
    if (!a) continue
    if (!best || a.createdAt > best.createdAt || (a.createdAt === best.createdAt && a.id < best.id)) best = a
  }
  return best
}

export type FrontResult =
  /** The owner published a front page (possibly with no lists on it). */
  | { kind: 'found'; payload: FrontPayload }
  /** Relays answered and hold no front page (or an emptied one). */
  | { kind: 'none' }
  /** No relay answered. */
  | { kind: 'offline' }

/** Fetches the front page of the site owned by `ownerPubkey`. Never throws for network trouble. */
export async function fetchFrontPage(transport: Transport, ownerPubkey: string, nowMs: () => number, timeoutMs = 8000): Promise<FrontResult> {
  const got = await collectEvents(transport, frontFilter(ownerPubkey), timeoutMs, 200, 2 * 1024 * 1024)
  const best = newestFront(got.events, ownerPubkey, nowMs())
  if (best?.payload) return { kind: 'found', payload: best.payload }
  return got.answered || best ? { kind: 'none' } : { kind: 'offline' }
}
