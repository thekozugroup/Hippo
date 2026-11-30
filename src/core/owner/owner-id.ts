// The owner id of a Hippo site, PROTOCOL.md section 13.1: the x-only public key of the site key,
// written for people as bech32m (BIP-350) with the prefix "hippo". Bech32m is copy-paste safe (one
// case, no look-alike characters, no punctuation a chat app could change) and its checksum rejects
// any typo of up to four characters, a swapped pair and a wrong length. Pure: no network, no DOM.

import { isValidPubkey } from '../crypto/keys.ts'
import { isHex } from '../model/guards.ts'

export const OWNER_ID_PREFIX = 'hippo'
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const BECH32M_CONST = 0x2bc830a3
/** "hippo1" + 52 data characters + 6 checksum characters. */
export const OWNER_ID_LENGTH = OWNER_ID_PREFIX.length + 1 + 52 + 6

function polymod(values: readonly number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
  let chk = 1
  for (const v of values) {
    const top = chk >>> 25
    chk = ((chk & 0x1ffffff) << 5) ^ v
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= gen[i] ?? 0
  }
  return chk >>> 0
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = []
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5)
  out.push(0)
  for (const c of hrp) out.push(c.charCodeAt(0) & 31)
  return out
}

function checksum(hrp: string, data: readonly number[]): number[] {
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ BECH32M_CONST
  return [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31)
}

/** Regroups bits; with `pad` false, leftover bits must be zero padding (strict, as BIP-173 asks). */
function convertBits(data: readonly number[], from: number, to: number, pad: boolean): number[] | null {
  let acc = 0
  let bits = 0
  const out: number[] = []
  const maxv = (1 << to) - 1
  for (const value of data) {
    if (value < 0 || value >> from !== 0) return null
    acc = (acc << from) | value
    bits += from
    while (bits >= to) {
      bits -= to
      out.push((acc >> bits) & maxv)
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & maxv)
  } else if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) return null
  return out
}

/** The owner id for an x-only public key (64 hex characters). Throws on anything else. */
export function encodeOwnerId(pubkeyHex: string): string {
  if (!isValidPubkey(pubkeyHex)) throw new Error('owner id: not a public key')
  const bytes: number[] = []
  for (let i = 0; i < 64; i += 2) bytes.push(parseInt(pubkeyHex.slice(i, i + 2), 16))
  const data = convertBits(bytes, 8, 5, true) ?? []
  return `${OWNER_ID_PREFIX}1${[...data, ...checksum(OWNER_ID_PREFIX, data)].map((d) => CHARSET[d]).join('')}`
}

/**
 * The public key (hex) in an owner id, or undefined when the text is not a valid owner id: wrong
 * prefix, mixed case, a character outside the bech32 alphabet, a failed checksum, the wrong length,
 * or a key that is not a curve point. Surrounding spaces are ignored; nothing else is.
 */
export function decodeOwnerId(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined
  const raw = text.trim()
  if (raw.length !== OWNER_ID_LENGTH) return undefined
  const lower = raw.toLowerCase()
  if (raw !== lower && raw !== raw.toUpperCase()) return undefined
  if (!lower.startsWith(`${OWNER_ID_PREFIX}1`)) return undefined
  const values: number[] = []
  for (const c of lower.slice(OWNER_ID_PREFIX.length + 1)) {
    const v = CHARSET.indexOf(c)
    if (v < 0) return undefined
    values.push(v)
  }
  if (polymod([...hrpExpand(OWNER_ID_PREFIX), ...values]) !== BECH32M_CONST) return undefined
  const bytes = convertBits(values.slice(0, -6), 5, 8, false)
  if (!bytes || bytes.length !== 32) return undefined
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('')
  return isHex(hex, 32) && isValidPubkey(hex) ? hex : undefined
}

/** True when the text is a valid owner id. */
export function isOwnerId(text: unknown): text is string {
  return decodeOwnerId(text) !== undefined
}

/** The owner id in its one written form (lower case), or undefined. */
export function normalizeOwnerId(text: unknown): string | undefined {
  const hex = decodeOwnerId(text)
  return hex ? encodeOwnerId(hex) : undefined
}
