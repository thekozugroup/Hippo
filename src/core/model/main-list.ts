// Which list is the wishlist (PROTOCOL.md section 1). Kept apart from the list rules so the first
// screen can find the wishlist without loading the code that publishes it.

import type { SharedList } from './types.ts'

const cmpId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** A wishlist that was ever shared (it has, or had, a link someone may hold). */
export const everShared = (l: Pick<SharedList, 'status'>): boolean => l.status !== 'draft'

/**
 * The order in which two lists with `main` are kept, the first winning (PROTOCOL.md section 1): a
 * shared one (`published`) before any other; between shared ones the earliest `publishedAt`; then
 * the earliest `createdAt`, then the smaller id. The same on every device.
 */
export function compareMainLists(a: SharedList, b: SharedList): number {
  const sa = a.status === 'published'
  const sb = b.status === 'published'
  if (sa !== sb) return sa ? -1 : 1
  if (sa) {
    const pa = a.publishedAt ?? Number.MAX_SAFE_INTEGER
    const pb = b.publishedAt ?? Number.MAX_SAFE_INTEGER
    if (pa !== pb) return pa - pb
  }
  return a.createdAt - b.createdAt || cmpId(a, b)
}

/** The wishlist: the list with `main` (the winner by `compareMainLists`, if a device holds more than one). */
export function mainListOf(lists: readonly SharedList[]): SharedList | undefined {
  let best: SharedList | undefined
  for (const l of lists) if (l.main === true && (!best || compareMainLists(l, best) < 0)) best = l
  return best
}
