// The signature on a link preview request to the site's own function (PROTOCOL.md section 13.4).
//
// The function on the owner's Vercel deployment fetches shop pages, so it must answer only the
// site's owner. Each request carries a Nostr event (in the shape of NIP-98 HTTP Auth, kind 27235)
// signed by the site key and bound to the request: the function's path, the method, the body (which
// holds the shop link asked for) by its SHA-256, and a time within a minute of the function's clock. The function verifies it
// against the configured owner id. A captured request can only be replayed for the same link within
// that minute, which fetches the same page again and returns it to whoever replays it.

import { sha256 } from '@noble/hashes/sha2.js'
import { finalizeEvent, verifyEvent } from 'nostr-tools/pure'
import type { NostrEvent } from 'nostr-tools/core'
import { base64Decode, base64Encode, bytesToHex, hexToBytes, utf8Decode, utf8Encode } from '../crypto/bytes.ts'
import { sanitizeEvent } from '../protocol/receive.ts'

export const PREVIEW_AUTH_KIND = 27235
/** How far the signed time may be from the function's clock, either way. */
export const PREVIEW_AUTH_WINDOW_S = 60
const MAX_HEADER_CHARS = 4096

export interface PreviewRequestBinding {
  /** The function's address: origin and path, no query or fragment. */
  url: string
  method: 'POST'
  /** The request body exactly as sent (JSON with the shop link); its SHA-256 is signed. */
  body: string
}

/** NIP-98's `payload` tag: the SHA-256 of the request body, hex. */
export function bodyHash(body: string): string {
  return bytesToHex(sha256(utf8Encode(body)))
}

function endpointOf(url: string): string | undefined {
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`
  } catch {
    return undefined
  }
}

function pathOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.pathname : undefined
  } catch {
    return undefined
  }
}

/** The Authorization header value for a request, signed with the site key. */
export function previewAuthHeader(siteSecretKey: string, binding: PreviewRequestBinding, nowMs: number): string {
  const event = finalizeEvent(
    {
      kind: PREVIEW_AUTH_KIND,
      created_at: Math.floor(nowMs / 1000),
      tags: [
        ['u', endpointOf(binding.url) ?? binding.url],
        ['method', binding.method],
        ['payload', bodyHash(binding.body)],
      ],
      content: '',
    },
    hexToBytes(siteSecretKey),
  )
  return `Nostr ${base64Encode(utf8Encode(JSON.stringify(event)))}`
}

export type AuthFailure = 'missing' | 'malformed' | 'signature' | 'not-owner' | 'expired' | 'wrong-request'

/**
 * Checks a request's Authorization header. Every part is hostile until it passes: the header's size
 * and form, the event's NIP-01 shape on a fresh copy, kind, author (the owner), signature, the time
 * window, and that `u`, `method` and `payload` are exactly this request's.
 */
export function verifyPreviewAuth(header: string | null, expect: PreviewRequestBinding & { ownerPubkey: string; nowMs: number }): { ok: true } | { ok: false; reason: AuthFailure } {
  if (!header) return { ok: false, reason: 'missing' }
  if (header.length > MAX_HEADER_CHARS) return { ok: false, reason: 'malformed' }
  const m = /^Nostr ([A-Za-z0-9+/]+={0,2})$/.exec(header.trim())
  if (!m?.[1]) return { ok: false, reason: 'malformed' }
  let raw: unknown
  try {
    raw = JSON.parse(utf8Decode(base64Decode(m[1])))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  const event: NostrEvent | null = sanitizeEvent(raw)
  if (!event || event.kind !== PREVIEW_AUTH_KIND || event.content !== '') return { ok: false, reason: 'malformed' }
  if (event.pubkey !== expect.ownerPubkey) return { ok: false, reason: 'not-owner' }
  if (!verifyEvent(event)) return { ok: false, reason: 'signature' }
  if (Math.abs(event.created_at - Math.floor(expect.nowMs / 1000)) > PREVIEW_AUTH_WINDOW_S) return { ok: false, reason: 'expired' }
  const one = (name: string): string | undefined => {
    const found = event.tags.filter((t) => t[0] === name)
    return found.length === 1 ? found[0]?.[1] : undefined
  }
  // The function's path must match. Its host is not compared: behind Vercel the address a function
  // sees for itself can differ from the one the browser used (a custom domain, the vercel.app one),
  // and every host of one deployment has the same owner.
  if (pathOf(one('u')) === undefined || pathOf(one('u')) !== pathOf(expect.url) || one('method') !== expect.method || one('payload') !== bodyHash(expect.body)) {
    return { ok: false, reason: 'wrong-request' }
  }
  return { ok: true }
}
