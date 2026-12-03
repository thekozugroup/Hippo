// Which wishes a list holds (PRD 4.3, PROTOCOL.md sections 1 and 4). A list is picked by hand, or
// follows a rule (every wish, or wishes by category, plus wishes added and minus wishes left out).
// The main list is the whole wishlist. Every list keeps its resolved membership in `itemIds`, so
// everything that reads a list (publishing, retiring, older devices on the same account) works
// unchanged; `reconcileLists` keeps it current after wishes, categories or rules change.

import { decryptJson, encryptedLength } from '../crypto/aead.ts'
import { deriveContentKeys, sharedItemIdWith } from '../crypto/keys.ts'
import { getCachedEvent } from '../db/event-cache.ts'
import type { HippoDb } from '../db/schema.ts'
import { getSettings } from '../db/settings.ts'
import { LIMITS } from '../model/limits.ts'
import type { Item, ListHighlight, ListMetaPayload, SharedList } from '../model/types.ts'
import { MAIN_LIST_ID, bitmapLength, parseListMetaPayload, tryParse } from '../model/validate.ts'
import { metaSlot } from '../protocol/slots.ts'
import { stableStringify } from './util.ts'

export { MAIN_LIST_ID }

/** The name the main list is stored under; givers see "<owner name>'s wishlist" (see `mainListName`). */
export const MAIN_LIST_NAME = 'Wishlist'

export function isMainList(list: Pick<SharedList, 'main'>): boolean {
  return list.main === true
}

/** A list whose `itemIds` follow a rule (the main list included) rather than picks. */
export function isRuleList(list: Pick<SharedList, 'main' | 'scope'>): boolean {
  return list.main === true || list.scope !== undefined
}

/** What givers see as the main list's name. */
export function mainListName(ownerName: string | undefined): string {
  return ownerName ? `${ownerName}’s wishlist` : MAIN_LIST_NAME
}

function byCreated(a: Item, b: Item): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/**
 * The wishes on a list, in order. Picked lists: their picks. Rule lists: every active wish
 * (`scope 'all'`) or the active wishes with at least one included category, minus wishes with an
 * excluded category, plus `addedItemIds`, minus `leftOutItemIds`; archived or missing wishes never
 * count, unknown category ids are ignored. The main list honours only `leftOutItemIds`. Ordered by
 * when the wish was added (then id), and capped at `LIMITS.itemIds`, keeping the newest. Pure.
 */
export function resolveListItemIds(
  list: Pick<SharedList, 'itemIds' | 'main' | 'scope' | 'includeCategoryIds' | 'excludeCategoryIds' | 'addedItemIds' | 'leftOutItemIds'>,
  items: readonly Item[],
): string[] {
  if (!isRuleList(list)) return [...list.itemIds]
  const active = items.filter((i) => i.archivedAt === undefined)
  const leftOut = new Set(list.leftOutItemIds ?? [])
  let chosen: Item[]
  if (list.main === true) {
    chosen = active
  } else {
    const include = new Set(list.includeCategoryIds ?? [])
    const exclude = new Set(list.excludeCategoryIds ?? [])
    const added = new Set(list.addedItemIds ?? [])
    chosen = active.filter((i) => {
      if (added.has(i.id)) return true
      const inRule = list.scope === 'all' || i.categoryIds.some((c) => include.has(c))
      return inRule && !i.categoryIds.some((c) => exclude.has(c))
    })
  }
  const out = chosen.filter((i) => !leftOut.has(i.id)).sort(byCreated)
  return out.slice(Math.max(0, out.length - LIMITS.itemIds)).map((i) => i.id)
}

// ---- Highlights: lists inside the shared wishlist ----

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

/** The id a list has inside the main list's meta: derived like a shared item id, from the main list's secret. */
export function highlightIdFor(main: Pick<SharedList, 'listSecret'>, listId: string): string {
  return sharedItemIdWith(deriveContentKeys(main.listSecret).slotKey, listId)
}

/** Lists shown inside the wishlist, in a fixed order (oldest first, then id). */
export function highlightLists(lists: readonly SharedList[]): SharedList[] {
  return lists
    .filter((l) => !isMainList(l) && l.inWishlist === true)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** A list's meta payload (without highlights); `sharedItemIds` are the live items' shared ids, in order. */
export function metaPayloadFor(list: SharedList, sharedItemIds: string[], ownerName?: string): ListMetaPayload {
  const p: ListMetaPayload = {
    v: 1,
    name: isMainList(list) ? mainListName(ownerName) : list.name,
    itemIds: sharedItemIds,
    showPrices: list.showPrices,
    showNotes: list.showNotes,
    status: 'published',
    updatedAt: list.updatedAt,
  }
  if (list.message) p.message = list.message
  if (list.eventDate) p.eventDate = list.eventDate
  if (ownerName) p.ownerName = ownerName
  return p
}

/**
 * The main list's meta: `liveIds` are its live wishes (local ids, in order). Every other list with
 * `inWishlist` and at least one of those wishes becomes a highlight (at most `LIMITS.highlights`);
 * when the encrypted payload would be larger than relays take, highlights are left out from the end
 * until it fits.
 */
export function mainMetaPayload(
  main: SharedList,
  liveIds: readonly string[],
  lists: readonly SharedList[],
  ownerName?: string,
): ListMetaPayload {
  const { slotKey } = deriveContentKeys(main.listSecret)
  const payload = metaPayloadFor(main, liveIds.map((id) => sharedItemIdWith(slotKey, id)), ownerName)
  const highlights: ListHighlight[] = []
  for (const l of highlightLists(lists)) {
    if (highlights.length >= LIMITS.highlights) break
    const members = new Set(l.itemIds)
    if (!liveIds.some((id) => members.has(id))) continue
    const h: ListHighlight = {
      id: sharedItemIdWith(slotKey, l.id),
      name: l.name,
      items: encodeBitmap(liveIds.length, (i) => members.has(liveIds[i]!)),
    }
    if (l.eventDate) h.eventDate = l.eventDate
    if (l.message) h.message = l.message
    highlights.push(h)
  }
  while (highlights.length > 0) {
    const withThem = { ...payload, highlights }
    if (encryptedLength(withThem) <= LIMITS.content) return withThem
    highlights.pop()
  }
  return payload
}

/** The main list's live wishes: its `itemIds` that exist and are not archived. */
function liveIdsOf(list: SharedList, byId: ReadonlyMap<string, Item>): string[] {
  return list.itemIds.filter((id) => {
    const i = byId.get(id)
    return i !== undefined && i.archivedAt === undefined
  })
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * Recomputes every rule list's `itemIds` (and the main list's) from the wishes, categories and
 * rules, in one transaction. A list whose membership changed gets a new `updatedAt`, and
 * `syncPending` when it is published. The published main list is also marked pending when the
 * lists shown inside it changed in a way givers can see (compared with what it last published).
 * Idempotent: nothing is written when nothing changed, and two devices with the same data compute
 * the same result. Returns the ids of the lists it changed.
 */
export async function reconcileLists(db: HippoDb, now: number): Promise<string[]> {
  return db.transaction('rw', [db.items, db.categories, db.sharedLists, db.events, db.settings], async () => {
    const [items, lists] = await Promise.all([db.items.toArray(), db.sharedLists.toArray()])
    const changed: SharedList[] = []
    for (const l of lists) {
      if (!isRuleList(l)) continue
      const next = resolveListItemIds(l, items)
      if (sameIds(next, l.itemIds)) continue
      l.itemIds = next
      l.updatedAt = Math.max(now, l.updatedAt + 1)
      if (l.status === 'published') l.syncPending = true
      changed.push(l)
    }
    const main = lists.find(isMainList)
    if (main && main.status === 'published' && !main.syncPending) {
      const byId = new Map(items.map((i) => [i.id, i]))
      const { ownerName } = await getSettings(db)
      const want = mainMetaPayload(main, liveIdsOf(main, byId), lists, ownerName).highlights ?? []
      const { topic, contentKey } = deriveContentKeys(main.listSecret)
      const d = metaSlot(topic)
      const row = await getCachedEvent(db, topic, d)
      const sent = row ? tryParse(parseListMetaPayload, decryptJson(contentKey, row.event.content, d)) : null
      if (stableStringify(want) !== stableStringify(sent?.highlights ?? [])) {
        main.syncPending = true
        main.updatedAt = Math.max(now, main.updatedAt + 1)
        if (!changed.includes(main)) changed.push(main)
      }
    }
    if (changed.length > 0) await db.sharedLists.bulkPut(changed)
    return changed.map((l) => l.id)
  })
}

/** The main list's live wishes in published order, for building its meta (`syncPublished`). */
export function mainLiveIds(main: SharedList, items: readonly Item[]): string[] {
  return liveIdsOf(main, new Map(items.map((i) => [i.id, i])))
}
