// Which wishes a list holds (PRD 4.3, PROTOCOL.md sections 1 and 4). A list is picked by hand, or
// follows a rule (every wish, or wishes by category, plus wishes added and minus wishes left out).
// The main list is the whole wishlist. Every list keeps its resolved membership in `itemIds`, so
// everything that reads a list (publishing, retiring, older devices on the same account) works
// unchanged; `reconcileLists` keeps it current after wishes, categories or rules change.

import { decryptJson, encryptedLength } from '../crypto/aead.ts'
import { deriveContentKeys, publicKeyOf, sharedItemIdWith, topicForSecret } from '../crypto/keys.ts'
import { getCachedEvent } from '../db/event-cache.ts'
import type { HippoDb } from '../db/schema.ts'
import { getSettings } from '../db/settings.ts'
import { LIMITS } from '../model/limits.ts'
import type { Item, ListHighlight, ListMetaPayload, SharedList } from '../model/types.ts'
import { parseListMetaPayload, tryParse } from '../model/validate.ts'
import { decodeBitmap, encodeBitmap } from '../model/bitmap.ts'
import { metaSlot } from '../protocol/slots.ts'
import { getSiteKey, putSiteKey } from '../owner/site-key.ts'
import { stableStringify } from './util.ts'
import { compareMainLists, everShared, mainListOf } from '../model/main-list.ts'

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

const cmpId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export { compareMainLists, mainListOf }
export { decodeBitmap, encodeBitmap }

function byCreated(a: Item, b: Item): number {
  return a.createdAt - b.createdAt || cmpId(a, b)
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

/** The id a list has inside the main list's meta: derived like a shared item id, from the main list's secret. */
export function highlightIdFor(main: Pick<SharedList, 'listSecret'>, listId: string): string {
  return sharedItemIdWith(deriveContentKeys(main.listSecret).slotKey, listId)
}

/** Lists the owner chose to show inside the wishlist, in a fixed order (oldest first, then id). */
export function highlightLists(lists: readonly SharedList[]): SharedList[] {
  return lists.filter((l) => !isMainList(l) && l.inWishlist === true).sort((a, b) => a.createdAt - b.createdAt || cmpId(a, b))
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
 * Why a list is not carried inside the wishlist's meta: `off`, not shown on the wishlist
 * (`inWishlist` off); `empty`, none of its wishes is on the wishlist; `limit`, past the
 * `LIMITS.highlights` lists the meta carries, or dropped so the meta fits the content limit.
 */
export type WishlistLeftReason = 'off' | 'empty' | 'limit'

export interface WishlistLayout {
  /** The wishlist's meta exactly as it is published. */
  meta: ListMetaPayload
  /** The lists the meta carries (its `highlights`), in order. */
  carried: SharedList[]
  /** Every other list but the wishlist, and why it is not carried. */
  left: Map<string, WishlistLeftReason>
}

/**
 * The one answer to "which lists does the wishlist carry?" (PROTOCOL.md section 4): the main list's
 * meta for `liveIds` (its live wishes, local ids, in order) and the lists inside it. Every other list
 * with `inWishlist` and at least one of those wishes becomes a highlight, at most
 * `LIMITS.highlights`; when the encrypted payload would be larger than relays take, highlights are
 * left out from the end until it fits. Publishing, the front page and the editor all use this. Pure.
 */
export function wishlistLayout(main: SharedList, liveIds: readonly string[], lists: readonly SharedList[], ownerName?: string): WishlistLayout {
  const { slotKey } = deriveContentKeys(main.listSecret)
  const payload = metaPayloadFor(main, liveIds.map((id) => sharedItemIdWith(slotKey, id)), ownerName)
  const left = new Map<string, WishlistLeftReason>()
  for (const l of lists) if (l.id !== main.id && !(l.inWishlist === true && !isMainList(l))) left.set(l.id, 'off')
  const highlights: ListHighlight[] = []
  const carried: SharedList[] = []
  for (const l of highlightLists(lists)) {
    const members = new Set(l.itemIds)
    if (!liveIds.some((id) => members.has(id))) {
      left.set(l.id, 'empty')
      continue
    }
    if (highlights.length >= LIMITS.highlights) {
      left.set(l.id, 'limit')
      continue
    }
    const h: ListHighlight = {
      id: sharedItemIdWith(slotKey, l.id),
      name: l.name,
      items: encodeBitmap(liveIds.length, (i) => members.has(liveIds[i]!)),
    }
    if (l.eventDate) h.eventDate = l.eventDate
    if (l.message) h.message = l.message
    highlights.push(h)
    carried.push(l)
  }
  while (highlights.length > 0) {
    const withThem = { ...payload, highlights }
    if (encryptedLength(withThem) <= LIMITS.content) return { meta: withThem, carried, left }
    highlights.pop()
    left.set(carried.pop()!.id, 'limit')
  }
  return { meta: payload, carried, left }
}

/** The main list's meta (see `wishlistLayout`). */
export function mainMetaPayload(main: SharedList, liveIds: readonly string[], lists: readonly SharedList[], ownerName?: string): ListMetaPayload {
  return wishlistLayout(main, liveIds, lists, ownerName).meta
}

/** The main list's live wishes: its `itemIds` that exist and are not archived. */
function liveIdsOf(list: SharedList, byId: ReadonlyMap<string, Item>): string[] {
  return list.itemIds.filter((id) => {
    const i = byId.get(id)
    return i !== undefined && i.archivedAt === undefined
  })
}

/** The main list's live wishes in published order, for building its meta (`syncPublished`). */
export function mainLiveIds(main: SharedList, items: readonly Item[]): string[] {
  return liveIdsOf(main, new Map(items.map((i) => [i.id, i])))
}

/** Where a list stands inside the wishlist: carried by its meta, or not and why. */
export type ListPlace = { carried: true } | { carried: false; reason: WishlistLeftReason }

/**
 * For the screens: whether the wishlist's meta carries this list now (so a link to it inside the
 * wishlist opens this list), else why not. Before the wishlist exists, the answer is what it would
 * be once it is made. `null` for the wishlist itself or a list that does not exist. Reads only.
 */
export async function listPlaceInWishlist(db: HippoDb, listId: string): Promise<ListPlace | null> {
  const [lists, items, settings] = await Promise.all([db.sharedLists.toArray(), db.items.toArray(), getSettings(db)])
  const list = lists.find((l) => l.id === listId)
  const main = mainListOf(lists)
  if (!list || list.id === main?.id) return null
  // Not made yet: what it would carry. Sizes do not depend on the keys, so any secret will do.
  const wishlist: SharedList = main ?? {
    id: '',
    name: MAIN_LIST_NAME,
    main: true,
    scope: 'all',
    itemIds: [],
    showPrices: true,
    showNotes: true,
    ownerSecretKey: '',
    listSecret: '00'.repeat(32),
    relays: [],
    status: 'draft',
    createdAt: 0,
    updatedAt: 0,
  }
  if (!main) wishlist.itemIds = resolveListItemIds(wishlist, items)
  const layout = wishlistLayout(wishlist, mainLiveIds(wishlist, items), lists, settings.ownerName)
  const reason = layout.left.get(list.id)
  return reason === undefined ? { carried: true } : { carried: false, reason }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/** A meta payload without its `updatedAt`, to compare what givers see. */
function metaKey(meta: ListMetaPayload | null | undefined): string {
  if (!meta) return ''
  const { updatedAt: _u, ...rest } = meta
  return stableStringify(rest)
}

const bump = (l: SharedList, now: number): void => {
  l.updatedAt = Math.max(now, l.updatedAt + 1)
  if (l.status === 'published') l.syncPending = true
}

/**
 * The wishlist never has a name, date or rule of its own: its scope is `'all'` and only
 * `leftOutItemIds` apply. A backup file, a `rule` record merged field by field or a device on 0.2.2
 * (which sees it as an ordinary list) can bring anything else; it is put back here.
 */
function normaliseMain(l: SharedList, now: number): boolean {
  let changed = false
  let visible = false
  if (l.scope !== 'all') {
    l.scope = 'all'
    changed = true
  }
  for (const k of ['includeCategoryIds', 'excludeCategoryIds', 'addedItemIds', 'inWishlist'] as const) {
    if (l[k] !== undefined) {
      delete l[k]
      changed = true
    }
  }
  if (l.name !== MAIN_LIST_NAME) {
    l.name = MAIN_LIST_NAME
    changed = true
  }
  if (l.eventDate !== undefined) {
    delete l.eventDate
    changed = visible = true
  }
  if (visible) bump(l, now)
  return changed
}

/**
 * Drops from `addedItemIds` and `leftOutItemIds` the wishes that no longer exist. On a device
 * signed in to an account, only wishes the account deleted: a wish another device just made may
 * not have arrived yet, and dropping it here would lose it for every device.
 */
async function pruneRuleIds(db: HippoDb, lists: SharedList[], items: readonly Item[]): Promise<Set<SharedList>> {
  const have = new Set(items.map((i) => i.id))
  const named = lists.flatMap((l) => [...(l.addedItemIds ?? []), ...(l.leftOutItemIds ?? [])]).filter((id) => !have.has(id))
  const changed = new Set<SharedList>()
  if (named.length === 0) return changed
  const rows = await db.accountRecords.where('type').equals('wish').toArray()
  const deleted = new Set(rows.filter((r) => r.del !== undefined).map((r) => r.id))
  const gone = (id: string) => !have.has(id) && (rows.length === 0 || deleted.has(id))
  for (const l of lists) {
    for (const k of ['addedItemIds', 'leftOutItemIds'] as const) {
      const ids = l[k]
      if (!ids?.some(gone)) continue
      l[k] = ids.filter((id) => !gone(id))
      changed.add(l)
    }
  }
  return changed
}

/**
 * Recomputes every rule list's `itemIds` (and the main list's) from the wishes, categories and
 * rules, in one transaction. First it settles the wishlist: if this device holds more than one list
 * with `main` (two devices each made one), the one `compareMainLists` puts first stays the wishlist;
 * a loser never shared is deleted, a shared one becomes an ordinary list (no `main`, every wish, not
 * on the wishlist) that keeps its own link. The wishlist's own fields are normalised
 * (`normaliseMain`), and wishes that no longer exist are dropped from added and left-out sets.
 *
 * A list whose membership changed gets a new `updatedAt`, and `syncPending` when it is published.
 * The published wishlist is also marked pending when its meta as it would be published now differs
 * from the copy this device holds of what is on the relays (lists inside it changed, or a device on
 * 0.2.2 published it without them). Idempotent: nothing is written when nothing changed, and two
 * devices with the same data compute the same result. Returns the ids of the lists it changed
 * (deleted ones included).
 */
export async function reconcileLists(db: HippoDb, now: number): Promise<string[]> {
  return db.transaction('rw', [db.items, db.categories, db.sharedLists, db.retiredLists, db.events, db.settings, db.accountRecords], async () => {
    const items = await db.items.toArray()
    let lists = await db.sharedLists.toArray()
    const changed = new Set<SharedList>()
    const deleted: string[] = []

    // One wishlist.
    const mains = lists.filter(isMainList).sort(compareMainLists)
    const main = mains[0]
    const losers = mains.slice(1)
    if (main && losers.length > 0) {
      const site = await getSiteKey(db)
      let front = site ? [...site.front] : []
      for (const l of losers) {
        if (front.includes(l.id)) front = front.includes(main.id) ? front.filter((id) => id !== l.id) : front.map((id) => (id === l.id ? main.id : id))
        if (!everShared(l)) {
          const topic = topicForSecret(l.listSecret)
          if (!(await db.retiredLists.get(topic))) {
            await db.retiredLists.put({ topic, ownerPubkey: publicKeyOf(l.ownerSecretKey), listId: l.id, reason: 'deleted', retiredAt: now })
          }
          await db.sharedLists.delete(l.id)
          deleted.push(l.id)
          continue
        }
        delete l.main
        delete l.inWishlist
        delete l.includeCategoryIds
        delete l.excludeCategoryIds
        delete l.addedItemIds
        l.scope = 'all'
        bump(l, now)
        changed.add(l)
      }
      if (site && stableStringify(front) !== stableStringify(site.front)) await putSiteKey(db, { ...site, front })
      lists = lists.filter((l) => !deleted.includes(l.id))
    }
    if (main && normaliseMain(main, now)) changed.add(main)
    for (const l of await pruneRuleIds(db, lists, items)) changed.add(l)

    for (const l of lists) {
      if (!isRuleList(l)) continue
      const next = resolveListItemIds(l, items)
      if (sameIds(next, l.itemIds)) continue
      l.itemIds = next
      bump(l, now)
      changed.add(l)
    }
    if (main && main.status === 'published' && !main.syncPending) {
      const byId = new Map(items.map((i) => [i.id, i]))
      const { ownerName } = await getSettings(db)
      const want = mainMetaPayload(main, liveIdsOf(main, byId), lists, ownerName)
      const { topic, contentKey } = deriveContentKeys(main.listSecret)
      const d = metaSlot(topic)
      const row = await getCachedEvent(db, topic, d)
      const sent = row && row.event.content !== '' ? tryParse(parseListMetaPayload, decryptJson(contentKey, row.event.content, d)) : null
      if (metaKey(want) !== metaKey(sent)) {
        bump(main, now)
        changed.add(main)
      }
    }
    if (changed.size > 0) await db.sharedLists.bulkPut([...changed])
    return [...deleted, ...[...changed].map((l) => l.id)]
  })
}
