// The highlight bitmaps in the wishlist's meta (PROTOCOL.md section 4). Kept apart from the list
// rules so a giver's view (on the first screen) reads them without loading the rules' code.

import { bitmapLength } from './validate.ts'

/** Lowercase hex bitmap: bit `i` (byte `i >> 3`, mask `1 << (i & 7)`) is set when `member(i)`. */
export function encodeBitmap(count: number, member: (index: number) => boolean): string {
  const bytes = new Uint8Array(bitmapLength(count) / 2)
  for (let i = 0; i < count; i++) if (member(i)) bytes[i >> 3]! |= 1 << (i & 7)
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

/** Indexes set in a bitmap made by `encodeBitmap` (bits past `count` are ignored). */
export function decodeBitmap(bitmap: string, count: number): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const byte = parseInt(bitmap.slice((i >> 3) * 2, (i >> 3) * 2 + 2), 16)
    if (Number.isFinite(byte) && byte & (1 << (i & 7))) out.push(i)
  }
  return out
}
