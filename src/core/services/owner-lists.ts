// Shared lists I own (PRD 4.3, PROTOCOL.md sections 4, 8, 9). All network
// access goes through OwnerChannel, which only ever asks for the owner's own
// events; owner code never derives the claims key.

import { DEFAULT_RELAYS } from '../config.ts'
import { decryptJson } from '../crypto/aead.ts'
import { randomId } from '../crypto/bytes.ts'
import {
  deriveContentKeys,
  generateListSecret,
  generateSigningKey,
  publicKeyOf,
  sharedItemIdWith,
  topicForSecret,
} from '../crypto/keys.ts'
import { shareLinkFor } from '../crypto/link.ts'
import { cacheIfNewer, deleteCachedTopic, getCachedEvents } from '../db/event-cache.ts'
import type { CachedEvent, HippoDb } from '../db/schema.ts'
import { getSettings } from '../db/settings.ts'
import { HippoError, isHippoError } from '../errors.ts'
import { SchemaError, isObject, readIdList, readOptionalDate, readOptionalString, readString } from '../model/guards.ts'
import { LIMITS } from '../model/limits.ts'
import type { Item, ItemPayload, ListMetaPayload, ListScope, RetiredList, SharedList } from '../model/types.ts'
import { parseListMetaPayload, tryParse } from '../model/validate.ts'
import {
  buildItemEvent,
  buildItemTombstone,
  buildMetaEvent,
  expiresSoon,
  isExpired,
  nextCreatedAt,
  type SignOptions,
} from '../protocol/build.ts'
import { receiveEvent } from '../protocol/receive.ts'
import { itemSlot, metaSlot, parseSlot } from '../protocol/slots.ts'
import { OFFLINE_MESSAGE, TIMED_OUT_MESSAGE, type NostrEvent, type PublishResult } from '../transport/types.ts'
import type { CoreDeps } from './deps.ts'
import { OwnerChannel } from './owner-channel.ts'
import { serialize, stableStringify } from './util.ts'
import {
  MAIN_LIST_NAME,
  isMainList,
  isRuleList,
  mainListOf,
  mainMetaPayload,
  metaPayloadFor,
  reconcileLists,
  resolveListItemIds,
} from './list-rules.ts'

export { metaPayloadFor }

export interface SharedListInput {
  name: string
  message?: string
  eventDate?: string
  /** Picks, for a list picked by hand (no `scope`). */
  itemIds?: string[]
  showPrices?: boolean
  showNotes?: boolean
  /** Absent: picked by hand (`itemIds`). */
  scope?: ListScope
  includeCategoryIds?: string[]
  excludeCategoryIds?: string[]
  addedItemIds?: string[]
  leftOutItemIds?: string[]
  inWishlist?: boolean
}

export type SharedListPatch = {
  name?: string
  message?: string | null
  eventDate?: string | null
  /** Picks; only for a list picked by hand. */
  itemIds?: string[]
  showPrices?: boolean
  showNotes?: boolean
  /**
   * Switches how wishes are chosen. From picked to a rule, the picks become `addedItemIds`; to
   * picked (`null`), the current wishes become the picks and the rule fields are cleared.
   */
  scope?: ListScope | null
  includeCategoryIds?: string[]
  excludeCategoryIds?: string[]
  addedItemIds?: string[]
  leftOutItemIds?: string[]
  inWishlist?: boolean
}

export interface PublishedEventReport {
  d: string
  kind: 'meta' | 'item' | 'tombstone' | 'republish'
  result: PublishResult
}

export interface SyncReport {
  listId: string
  /** False when any event was accepted by no relay; those are retried by the next sync or repair. */
  ok: boolean
  events: PublishedEventReport[]
}

// ---- Local CRUD ----

function invalidInput(e: unknown): never {
  if (e instanceof SchemaError) throw new HippoError('invalid-input', e.message)
  throw e
}

function idSet(ids: readonly string[], path: string, max: number): string[] {
  const out = [...new Set(ids)]
  if (out.length > max) throw new SchemaError(path, `more than ${max} entries`)
  return out
}

/** Fields the main list never takes: it is the whole wishlist, named after its owner. */
const MAIN_FIXED: readonly (keyof SharedListPatch)[] = ['name', 'eventDate', 'itemIds', 'scope', 'includeCategoryIds', 'excludeCategoryIds', 'addedItemIds', 'inWishlist']

/**
 * The wishes added by hand or left out stay within `LIMITS.ruleIds` each, so the list's `rule`
 * account record stays small enough to sync. Over it: `too-many-added` or `too-many-left-out`.
 */
function ruleIdSet(ids: readonly string[], field: 'addedItemIds' | 'leftOutItemIds'): string[] {
  const out = [...new Set(ids)]
  if (out.length > LIMITS.ruleIds) {
    throw field === 'addedItemIds'
      ? new HippoError('too-many-added', `at most ${LIMITS.ruleIds} wishes can be added by hand`)
      : new HippoError('too-many-left-out', `at most ${LIMITS.ruleIds} wishes can be left out`)
  }
  return readIdList(out, field, LIMITS.ruleIds)
}

/** The newest `LIMITS.ruleIds` of `ids` (by when the wish was made, then id), in their order. */
function newestRuleIds(ids: readonly string[], items: readonly Item[]): string[] {
  if (ids.length <= LIMITS.ruleIds) return [...ids]
  const made = new Map(items.map((i) => [i.id, i.createdAt]))
  const newest = [...ids].sort((a, b) => (made.get(b) ?? -1) - (made.get(a) ?? -1) || (a < b ? 1 : a > b ? -1 : 0))
  const keep = new Set(newest.slice(0, LIMITS.ruleIds))
  return ids.filter((id) => keep.has(id))
}

/** `items` (every wish) is needed only when a list picked by hand switches to `categories`. */
function applyListPatch(list: SharedList, patch: SharedListPatch, items: readonly Item[] = []): void {
  try {
    if (isMainList(list)) {
      const bad = MAIN_FIXED.find((k) => patch[k] !== undefined)
      if (bad) throw new SchemaError(bad, 'not used by the main list')
    }
    if (patch.scope !== undefined) {
      if (patch.scope === null) {
        if (isRuleList(list)) {
          // Back to picked: what the list holds now becomes the picks.
          delete list.scope
          delete list.includeCategoryIds
          delete list.excludeCategoryIds
          delete list.addedItemIds
          delete list.leftOutItemIds
        }
      } else {
        // From picked: the picks stay on the list as wishes added on top of the rule (for `all`
        // every wish is on it anyway), at most the newest `LIMITS.ruleIds` of them.
        if (!isRuleList(list) && patch.scope === 'categories') list.addedItemIds = newestRuleIds(list.itemIds, items)
        list.scope = patch.scope
      }
    }
    if (patch.itemIds !== undefined) {
      if (isRuleList(list)) throw new SchemaError('itemIds', 'a list with a rule takes addedItemIds and leftOutItemIds')
      list.itemIds = idSet(patch.itemIds, 'itemIds', LIMITS.itemIds)
    }
    if (patch.includeCategoryIds !== undefined) list.includeCategoryIds = idSet(patch.includeCategoryIds, 'includeCategoryIds', LIMITS.categories)
    if (patch.excludeCategoryIds !== undefined) list.excludeCategoryIds = idSet(patch.excludeCategoryIds, 'excludeCategoryIds', LIMITS.categories)
    if (patch.addedItemIds !== undefined) list.addedItemIds = ruleIdSet(patch.addedItemIds, 'addedItemIds')
    if (patch.leftOutItemIds !== undefined) list.leftOutItemIds = ruleIdSet(patch.leftOutItemIds, 'leftOutItemIds')
    // A list of every wish has nothing to add by hand.
    if (list.scope === 'all' && !isMainList(list)) delete list.addedItemIds
    if (patch.inWishlist !== undefined) list.inWishlist = patch.inWishlist
    if (patch.name !== undefined) list.name = readString(patch.name.trim(), 'name', LIMITS.name, 1)
    if (patch.message !== undefined) {
      const m = patch.message === null ? undefined : readOptionalString(patch.message.trim(), 'message', LIMITS.message)
      if (m) list.message = m
      else delete list.message
    }
    if (patch.eventDate !== undefined) {
      const d = patch.eventDate === null || patch.eventDate === '' ? undefined : readOptionalDate(patch.eventDate, 'eventDate')
      if (d) list.eventDate = d
      else delete list.eventDate
    }
    if (patch.showPrices !== undefined) list.showPrices = patch.showPrices
    if (patch.showNotes !== undefined) list.showNotes = patch.showNotes
  } catch (e) {
    invalidInput(e)
  }
}

/** Relays for new lists: the settings override, else the protocol defaults. */
export async function relaysForNewList(db: HippoDb): Promise<string[]> {
  const s = await getSettings(db)
  return s.relays ?? [...DEFAULT_RELAYS]
}

/**
 * Makes a list. Without `scope` it is picked by hand (`itemIds`); with one it follows the rule and
 * its `itemIds` are worked out at once.
 */
export async function createSharedList(deps: CoreDeps, input: SharedListInput): Promise<SharedList> {
  const now = deps.now()
  const list: SharedList = {
    id: randomId(),
    name: '',
    itemIds: [],
    showPrices: true,
    showNotes: true,
    ownerSecretKey: generateSigningKey(),
    listSecret: generateListSecret(),
    relays: await relaysForNewList(deps.db),
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  }
  const { scope, ...rest } = input
  if (scope !== undefined && input.itemIds !== undefined) throw new HippoError('invalid-input', 'a list with a rule takes addedItemIds')
  applyListPatch(list, rest)
  if (scope !== undefined) list.scope = scope
  if (scope === 'all') delete list.addedItemIds
  await deps.db.sharedLists.add(list)
  if (!isRuleList(list) && !list.inWishlist) return list
  await reconcileLists(deps.db, deps.now())
  return (await deps.db.sharedLists.get(list.id)) ?? list
}

/**
 * A wishlist as `ensureMainList` would make it, not stored: what the wishlist's page shows before
 * the owner does anything there. Passed to `ensureMainList`, the list made keeps its id and keys.
 */
export async function draftMainList(deps: Pick<CoreDeps, 'db' | 'now'>): Promise<SharedList> {
  const now = deps.now()
  const list: SharedList = {
    id: randomId(),
    name: MAIN_LIST_NAME,
    main: true,
    scope: 'all',
    itemIds: [],
    showPrices: true,
    showNotes: true,
    ownerSecretKey: generateSigningKey(),
    listSecret: generateListSecret(),
    relays: await relaysForNewList(deps.db),
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  }
  list.itemIds = resolveListItemIds(list, await deps.db.items.toArray())
  return list
}

/**
 * The wishlist (the list with `main`), made as a draft if there is none. Call it only when the owner
 * acts on the wishlist (shares it or a list on it, changes its settings, leaves a wish out), never
 * because a screen was opened. It has a random id like any list: two devices that each made one
 * before they synced are settled by `reconcileLists`. `template` (from `draftMainList`) gives the id
 * and keys of the list made.
 */
export async function ensureMainList(deps: Pick<CoreDeps, 'db' | 'now'>, template?: SharedList): Promise<SharedList> {
  const existing = await getMainList(deps.db)
  if (existing) return existing
  const made = template ?? (await draftMainList(deps))
  return deps.db.transaction('rw', deps.db.items, deps.db.sharedLists, async () => {
    const again = await getMainList(deps.db)
    if (again) return again
    const now = deps.now()
    const list: SharedList = {
      id: made.id,
      name: MAIN_LIST_NAME,
      main: true,
      scope: 'all',
      itemIds: [],
      showPrices: made.showPrices,
      showNotes: made.showNotes,
      ownerSecretKey: made.ownerSecretKey,
      listSecret: made.listSecret,
      relays: [...made.relays],
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    }
    list.itemIds = resolveListItemIds(list, await deps.db.items.toArray())
    await deps.db.sharedLists.add(list)
    return list
  })
}

/** The wishlist if it was made, else undefined (it is made when the owner first acts on it, `ensureMainList`). */
export async function getMainList(db: HippoDb): Promise<SharedList | undefined> {
  return mainListOf(await db.sharedLists.filter((l) => l.main === true).toArray())
}

async function requireList(db: HippoDb, id: string): Promise<SharedList> {
  const list = await db.sharedLists.get(id)
  if (!list) throw new HippoError('not-found', 'shared list not found')
  return list
}

/** Changes the list locally. Call `syncList` afterwards to republish a published list. */
export async function updateSharedList(deps: CoreDeps, id: string, patch: SharedListPatch): Promise<SharedList> {
  const updated = await deps.db.transaction('rw', deps.db.sharedLists, deps.db.items, async () => {
    const list = await requireList(deps.db, id)
    applyListPatch(list, patch, patch.scope === 'categories' && !isRuleList(list) ? await deps.db.items.toArray() : [])
    list.updatedAt = Math.max(deps.now(), list.updatedAt + 1)
    if (list.status === 'published') list.syncPending = true
    await deps.db.sharedLists.put(list)
    return list
  })
  // Rules may change what the list holds, and the shared wishlist shows the lists inside it.
  const changed = await reconcileLists(deps.db, deps.now())
  return changed.includes(id) ? ((await deps.db.sharedLists.get(id)) ?? updated) : updated
}

/**
 * Puts a wish on a list: a pick on a list picked by hand, else a wish added on top of the rule
 * (and no longer left out). The main list takes it by no longer leaving it out.
 */
export async function addWishToList(deps: CoreDeps, listId: string, itemId: string): Promise<SharedList> {
  const list = await requireList(deps.db, listId)
  if (!isRuleList(list)) return updateSharedList(deps, listId, { itemIds: [...list.itemIds.filter((x) => x !== itemId), itemId] })
  const patch: SharedListPatch = { leftOutItemIds: (list.leftOutItemIds ?? []).filter((x) => x !== itemId) }
  // A list of every wish takes it by no longer leaving it out.
  if (!isMainList(list) && list.scope !== 'all') patch.addedItemIds = [...(list.addedItemIds ?? []).filter((x) => x !== itemId), itemId]
  return updateSharedList(deps, listId, patch)
}

/** Takes a wish off a list: unpicked, or left out of a list with a rule (the main list included). */
export async function removeWishFromList(deps: CoreDeps, listId: string, itemId: string): Promise<SharedList> {
  const list = await requireList(deps.db, listId)
  if (!isRuleList(list)) return updateSharedList(deps, listId, { itemIds: list.itemIds.filter((x) => x !== itemId) })
  const patch: SharedListPatch = { leftOutItemIds: [...(list.leftOutItemIds ?? []).filter((x) => x !== itemId), itemId] }
  if (!isMainList(list) && list.addedItemIds?.includes(itemId)) patch.addedItemIds = list.addedItemIds.filter((x) => x !== itemId)
  return updateSharedList(deps, listId, patch)
}

export async function getSharedList(db: HippoDb, id: string): Promise<SharedList | undefined> {
  return db.sharedLists.get(id)
}

/** Every list I own, the main list included (newest first). */
export async function listSharedLists(db: HippoDb): Promise<SharedList[]> {
  const all = await db.sharedLists.toArray()
  return all.sort((a, b) => b.createdAt - a.createdAt)
}

/** Published lists that link the item; these need `syncList` after the item changes. */
export async function findListsContainingItem(db: HippoDb, itemId: string): Promise<SharedList[]> {
  const all = await db.sharedLists.toArray()
  return all.filter((l) => l.status === 'published' && l.itemIds.includes(itemId))
}

// ---- Shared item ids ----

/** The id a local wishlist item has inside this list's shared space (PROTOCOL.md section 2). */
export function sharedItemIdFor(list: Pick<SharedList, 'listSecret'>, localItemId: string): string {
  return sharedItemIdWith(deriveContentKeys(list.listSecret).slotKey, localItemId)
}

/** Maps a shared item id back to the local wishlist item id; `undefined` if the list does not link it. */
export function localItemIdFor(list: Pick<SharedList, 'listSecret' | 'itemIds'>, sharedId: string): string | undefined {
  const { slotKey } = deriveContentKeys(list.listSecret)
  return list.itemIds.find((id) => sharedItemIdWith(slotKey, id) === sharedId)
}

// ---- Payloads ----

/** `sharedId` is the item's id in this list (see `sharedItemIdFor`); the local id never leaves the device. */
export function itemPayloadFor(item: Item, list: Pick<SharedList, 'showPrices' | 'showNotes'>, sharedId: string): ItemPayload {
  const p: ItemPayload = {
    v: 1,
    id: sharedId,
    title: item.title,
    quantity: item.quantity,
    importance: item.importance,
    allowContributions: item.allowContributions,
    updatedAt: item.updatedAt,
  }
  if (item.url) p.url = item.url
  if (item.imageUrl) p.imageUrl = item.imageUrl
  if (item.price && list.showPrices) p.price = { ...item.price }
  if (item.notes && list.showNotes) p.notes = item.notes
  return p
}

// ---- Publishing ----

/** Everything needed to sign and publish under one topic, for a current or a retired list. */
interface OwnerContext {
  listId: string
  topic: string
  contentKey: Uint8Array
  slotKey: Uint8Array
  ownerPubkey: string
  secretKey: string
  channel: OwnerChannel
}

function contextFor(deps: CoreDeps, k: { listId: string; ownerSecretKey: string; listSecret: string; relays: readonly string[] }): OwnerContext {
  const { topic, contentKey, slotKey } = deriveContentKeys(k.listSecret)
  const ownerPubkey = publicKeyOf(k.ownerSecretKey)
  return {
    listId: k.listId,
    topic,
    contentKey,
    slotKey,
    ownerPubkey,
    secretKey: k.ownerSecretKey,
    channel: new OwnerChannel(deps.transports(k.relays), topic, ownerPubkey),
  }
}

function ownerContext(deps: CoreDeps, list: SharedList): OwnerContext {
  return contextFor(deps, { listId: list.id, ownerSecretKey: list.ownerSecretKey, listSecret: list.listSecret, relays: list.relays })
}

async function publishAndCache(
  deps: CoreDeps,
  ctx: OwnerContext,
  d: string,
  event: NostrEvent,
  kind: PublishedEventReport['kind'],
): Promise<PublishedEventReport> {
  const result = await ctx.channel.publish(event)
  await cacheIfNewer(deps.db, ctx.topic, d, event, { pending: !result.ok })
  return { d, kind, result }
}

function signOptions(deps: CoreDeps, ctx: OwnerContext, previous: CachedEvent | undefined): SignOptions {
  return { topic: ctx.topic, secretKey: ctx.secretKey, createdAt: nextCreatedAt(deps.now(), previous?.event.created_at) }
}

function report(listId: string, events: PublishedEventReport[]): SyncReport {
  return { listId, ok: events.every((e) => e.result.ok), events }
}

/** How many wishes (or the cut-offs of that many) are sent to the sync servers at the same time. */
const PUBLISH_BATCH = 4

/**
 * Whether no relay answered any send of a batch before it gave up, or the device was offline.
 * The relays are away or silent then, and the next sends would wait as long for nothing: a run
 * of sends ends there. What it has not sent stays marked as waiting, and the retry pass sends
 * it. (A press is then answered when its first sends are given up, and not when all of them
 * are: a stop of a list with six wishes is seven sends.) A send that a relay refused was
 * answered: the next one may well be taken, and the run goes on.
 */
function noneHeard(batch: readonly PublishedEventReport[]): boolean {
  return batch.length > 0 && batch.every(({ result }) => !result.ok && result.relays.length > 0 && result.relays.every((r) => !r.ok && (r.message === TIMED_OUT_MESSAGE || r.message === OFFLINE_MESSAGE)))
}

/**
 * Publishes the payloads that differ from what this device last published,
 * events close to expiry (re-signed so the list does not lapse), and any of
 * its events that no relay has accepted yet. Items go before the meta event
 * so a giver who sees the new item order can find every item. The run ends at the first batch
 * that no relay answered (`noneHeard`): the meta event is not sent after wishes that are not out.
 *
 * `beforeFirst`: run once, before the first event leaves (never when there is nothing to send).
 */
async function syncPublished(deps: CoreDeps, ctx: OwnerContext, list: SharedList, force: boolean, beforeFirst?: () => Promise<void>): Promise<PublishedEventReport[]> {
  const { topic, contentKey } = ctx
  const cached = new Map((await getCachedEvents(deps.db, topic)).map((r) => [r.d, r]))
  const items = (await deps.db.items.bulkGet(list.itemIds)).filter(
    (i): i is Item => i !== undefined && i.archivedAt === undefined,
  )
  const now = deps.now()
  const out: PublishedEventReport[] = []
  // (Wishes are sent several at a time: they share the one run.)
  let begun: Promise<void> | undefined
  const send = async (d: string, event: NostrEvent, kind: PublishedEventReport['kind']): Promise<PublishedEventReport> => {
    if (beforeFirst) await (begun ??= beforeFirst())
    return publishAndCache(deps, ctx, d, event, kind)
  }

  const publishIfChanged = async (d: string, payload: ItemPayload | ListMetaPayload, kind: 'meta' | 'item'): Promise<PublishedEventReport | undefined> => {
    const prev = cached.get(d)
    const prevPayload: unknown = prev === undefined ? undefined : decryptJson(contentKey, prev.event.content, d)
    // Another device signed in to the same account published a newer version: never replace it
    // with an older one; this device catches up through account sync (PROTOCOL.md section 12).
    if (isObject(prevPayload) && typeof prevPayload.updatedAt === 'number' && prevPayload.updatedAt > payload.updatedAt) return undefined
    const same = prev !== undefined && stableStringify(prevPayload) === stableStringify(payload)
    if (same && !force && !expiresSoon(prev.event, now)) {
      return prev.pending ? send(d, prev.event, 'republish') : undefined
    }
    const o = signOptions(deps, ctx, prev)
    const event = kind === 'meta' ? buildMetaEvent(payload as ListMetaPayload, contentKey, o) : buildItemEvent(payload as ItemPayload, contentKey, o)
    return send(d, event, kind)
  }

  // Wishes go out a few at a time (relays rate-limit bursts), so a long list does not wait on
  // one answer per wish in turn. The reports keep the order of the wishes.
  const sharedIds = items.map((item) => sharedItemIdWith(ctx.slotKey, item.id))
  for (let i = 0; i < items.length; i += PUBLISH_BATCH) {
    const batch = await Promise.all(
      items.slice(i, i + PUBLISH_BATCH).map((item, j) => {
        const sharedId = sharedIds[i + j]!
        return publishIfChanged(itemSlot(topic, sharedId), itemPayloadFor(item, list, sharedId), 'item')
      }),
    )
    const sent = batch.filter((r) => r !== undefined)
    out.push(...sent)
    if (noneHeard(sent)) return out
  }
  const { ownerName } = await getSettings(deps.db)
  const meta = isMainList(list)
    ? mainMetaPayload(list, items.map((i) => i.id), await deps.db.sharedLists.toArray(), ownerName)
    : metaPayloadFor(list, sharedIds, ownerName)
  // The meta event goes last, alone, once every wish it names has been sent.
  const sentMeta = await publishIfChanged(metaSlot(topic), meta, 'meta')
  if (sentMeta) out.push(sentMeta)
  return out
}

function lockKey(deps: CoreDeps, listId: string): string {
  return `${deps.db.name}:list:${listId}`
}

/**
 * Everything a list's published events are made from, as one string: the list (its `updatedAt`,
 * keys, status and wishes), the wishes on it, the owner's name and, for the wishlist, the lists
 * shown inside it. A sync notes it when it starts; if it differs when the sync ends, something
 * changed while the events were on their way, and the list stays pending.
 */
async function changeMark(db: HippoDb, list: SharedList): Promise<string> {
  const [items, settings] = await Promise.all([db.items.bulkGet(list.itemIds), getSettings(db)])
  const parts: unknown[] = [list.updatedAt, list.status, list.listSecret, list.itemIds, list.showPrices, list.showNotes, settings.ownerName ?? null]
  for (const i of items) parts.push(i ? [i.updatedAt, i.archivedAt ?? null] : null)
  if (isMainList(list)) {
    for (const l of await db.sharedLists.toArray()) {
      if (l.id !== list.id && l.inWishlist === true) parts.push([l.id, l.name, l.eventDate ?? null, l.message ?? null, l.createdAt, l.itemIds])
    }
  }
  return JSON.stringify(parts)
}

/**
 * Records whether the list's current topic still has events no relay has
 * accepted (`syncPending`), and clears `linkPending` once a relay has the
 * list's meta event under the current link. Leaves the record alone if the
 * list was rotated or deleted in the meantime. With `mark` (`changeMark` when
 * the sync started), the list also stays pending when it changed meanwhile;
 * returns false then.
 *
 * For a published list only what it shows now counts: its meta event and the wishes on it. A
 * wish taken off (or deleted) while its event waited is named by no meta event and no sync sends
 * it again, so its waiting event is not a change friends are missing. (The event keeps its
 * mark: the wish put back on the list is sent then.)
 */
async function recordSyncState(deps: CoreDeps, listId: string, topic: string, mark?: string): Promise<boolean> {
  const rows = await getCachedEvents(deps.db, topic)
  const meta = rows.find((r) => r.d === metaSlot(topic))
  const linkLive = meta !== undefined && !meta.pending
  return deps.db.transaction('rw', [deps.db.sharedLists, deps.db.items, deps.db.settings], async () => {
    const l = await deps.db.sharedLists.get(listId)
    if (!l || topicForSecret(l.listSecret) !== topic) return true
    const settled = mark === undefined || (await changeMark(deps.db, l)) === mark
    let waiting = rows.filter((r) => r.pending)
    if (l.status === 'published' && waiting.length > 0) {
      const { slotKey } = deriveContentKeys(l.listSecret)
      const shown = new Set([metaSlot(topic)])
      for (const i of await deps.db.items.bulkGet(l.itemIds)) {
        if (i !== undefined && i.archivedAt === undefined) shown.add(itemSlot(topic, sharedItemIdWith(slotKey, i.id)))
      }
      waiting = waiting.filter((r) => shown.has(r.d))
    }
    const pending = waiting.length > 0
    const before = `${l.syncPending === true}:${l.linkPending === true}`
    if (pending || !settled) l.syncPending = true
    else delete l.syncPending
    if (linkLive || l.status === 'draft') delete l.linkPending
    if (`${l.syncPending === true}:${l.linkPending === true}` !== before) await deps.db.sharedLists.put(l)
    return settled
  })
}

/** Sends a published list again this many times at most when it keeps changing while it is sent. */
const EXTRA_ROUNDS = 2

/**
 * Ends a sync of a published list: records its state and, when the list changed while its events
 * were being sent (`mark`), sends it again from the newer state. Still changing after
 * `EXTRA_ROUNDS`: it stays `syncPending`, and `retryPendingSync` sends it later.
 */
async function finishSync(deps: CoreDeps, listId: string, topic: string, mark: string, events: PublishedEventReport[]): Promise<SyncReport> {
  for (let round = 0; ; round++) {
    const settled = await recordSyncState(deps, listId, topic, mark)
    // (Nor after sends that nobody answered: the retry pass sends the newer state.)
    if (settled || round >= EXTRA_ROUNDS || noneHeard(events.slice(-1))) return report(listId, events)
    const list = await deps.db.sharedLists.get(listId)
    if (!list || list.status !== 'published' || topicForSecret(list.listSecret) !== topic) return report(listId, events)
    mark = await changeMark(deps.db, list)
    events.push(...(await syncPublished(deps, ownerContext(deps, list), list, false)))
  }
}

async function markSyncPending(deps: CoreDeps, listId: string): Promise<void> {
  await deps.db.sharedLists.update(listId, { syncPending: true })
}

/** Republishes a published list after local changes. No-op for drafts and unpublished lists. */
export function syncList(deps: CoreDeps, listId: string, options: { force?: boolean; pendingOnly?: boolean } = {}): Promise<SyncReport> {
  return serialize(lockKey(deps, listId), async () => {
    const list = await requireList(deps.db, listId)
    if (list.status !== 'published') return report(listId, [])
    // `pendingOnly` ("Try again"): another send of this list may have ended while this one waited
    // its turn. With nothing left to send there is nothing to do, and no relay is asked again.
    if (options.pendingOnly && !list.syncPending && !list.linkPending) return report(listId, [])
    const ctx = ownerContext(deps, list)
    const mark = await changeMark(deps.db, list)
    // The list is marked as waiting before its first event leaves, so a send that is cut short
    // (the app is closed) is taken up again. Not a send that finds nothing to send: a send of
    // the same change that had waited its turn behind another one would mark a list that is
    // with the servers as waiting for a moment, and the page would say for that moment that
    // changes have not reached friends.
    const events = await syncPublished(deps, ctx, list, options.force ?? false, list.syncPending ? undefined : () => markSyncPending(deps, listId))
    return finishSync(deps, listId, ctx.topic, mark, events)
  })
}

/**
 * Syncs every published list that links the item, and every other published list waiting to be
 * sent (a wish can join or leave lists with rules, and the lists inside the shared wishlist). Call
 * after creating, editing, archiving or deleting it.
 */
export async function syncListsForItem(deps: CoreDeps, itemId: string): Promise<SyncReport[]> {
  const lists = (await deps.db.sharedLists.toArray()).filter((l) => l.status === 'published' && (l.itemIds.includes(itemId) || l.syncPending === true))
  return Promise.all(lists.map((l) => syncList(deps, l.id)))
}

/** Marks the list published and publishes meta and every linked item. */
export function publishList(deps: CoreDeps, listId: string): Promise<SyncReport> {
  return serialize(lockKey(deps, listId), async () => {
    const list = await deps.db.transaction('rw', deps.db.sharedLists, async () => {
      const l = await requireList(deps.db, listId)
      if (l.status !== 'published') {
        // A draft's link has never worked; an unpublished list's link shows "no longer shared" until this reaches a relay.
        if (l.status === 'draft') l.linkPending = true
        l.status = 'published'
        l.publishedAt ??= deps.now()
        l.updatedAt = Math.max(deps.now(), l.updatedAt + 1)
      }
      l.syncPending = true
      await deps.db.sharedLists.put(l)
      return l
    })
    const ctx = ownerContext(deps, list)
    const mark = await changeMark(deps.db, list)
    const events = await syncPublished(deps, ctx, list, false)
    return finishSync(deps, listId, ctx.topic, mark, events)
  })
}

interface UnpublishContent {
  name: string
  showPrices: boolean
  showNotes: boolean
  updatedAt: number
  /** Shared ids to tombstone, in addition to every item slot in the cache. */
  sharedItemIds: readonly string[]
}

function isUnpublishedMeta(ctx: Pick<OwnerContext, 'contentKey'>, row: CachedEvent | undefined): boolean {
  if (!row) return false
  const meta = tryParse(parseListMetaPayload, decryptJson(ctx.contentKey, row.event.content, row.d))
  return meta !== null && meta.status === 'unpublished' && meta.itemIds.length === 0
}

/**
 * PROTOCOL.md section 9: an empty tombstone for every item slot (the given
 * ids plus every item slot in the cache) and meta with status 'unpublished'
 * and no items. Idempotent: what is already cut off is left alone, and what
 * no relay accepted yet is sent again. The tombstones go out a few at a time, as wishes do,
 * and the meta event last, alone. The run ends at the first batch that no relay answered
 * (`noneHeard`); the next run sends what is left.
 */
async function publishUnpublished(deps: CoreDeps, ctx: OwnerContext, content: UnpublishContent, each?: (ok: boolean) => void): Promise<PublishedEventReport[]> {
  const cached = await getCachedEvents(deps.db, ctx.topic)
  const byD = new Map(cached.map((r) => [r.d, r]))
  const itemIds = new Set(content.sharedItemIds)
  for (const r of cached) {
    const slot = parseSlot(r.d, ctx.topic)
    if (slot?.type === 'item') itemIds.add(slot.itemId)
  }
  const now = deps.now()
  const out: PublishedEventReport[] = []
  const settle = async (d: string, prev: CachedEvent | undefined, done: boolean, build: () => NostrEvent, kind: 'tombstone' | 'meta'): Promise<PublishedEventReport | undefined> => {
    const again = done && prev !== undefined && !isExpired(prev.event, now)
    if (again && !prev.pending) return undefined
    const sent = again ? await publishAndCache(deps, ctx, d, prev.event, 'republish') : await publishAndCache(deps, ctx, d, build(), kind)
    each?.(sent.result.ok)
    return sent
  }
  const d = metaSlot(ctx.topic)
  const prev = byD.get(d)
  // The stop is with a relay already: a wish put on the list since then was never sent (a list
  // that is not shared sends nothing), so no relay has anything of it to cut off.
  const stopTaken = prev !== undefined && !prev.pending && !isExpired(prev.event, now) && isUnpublishedMeta(ctx, prev)
  const slots = [...itemIds].map((itemId) => ({ itemId, d: itemSlot(ctx.topic, itemId) })).filter((slot) => byD.has(slot.d) || !stopTaken)
  for (let i = 0; i < slots.length; i += PUBLISH_BATCH) {
    const batch = await Promise.all(
      slots.slice(i, i + PUBLISH_BATCH).map(({ itemId, d }) => {
        const prev = byD.get(d)
        return settle(d, prev, prev?.event.content === '', () => buildItemTombstone(itemId, signOptions(deps, ctx, prev)), 'tombstone')
      }),
    )
    const sent = batch.filter((r) => r !== undefined)
    out.push(...sent)
    if (noneHeard(sent)) return out
  }
  const meta: ListMetaPayload = {
    v: 1,
    name: content.name,
    itemIds: [],
    showPrices: content.showPrices,
    showNotes: content.showNotes,
    status: 'unpublished',
    updatedAt: content.updatedAt,
  }
  const sentMeta = await settle(d, prev, isUnpublishedMeta(ctx, prev), () => buildMetaEvent(meta, ctx.contentKey, signOptions(deps, ctx, prev)), 'meta')
  if (sentMeta) out.push(sentMeta)
  return out
}

function unpublishContent(list: SharedList, slotKey: Uint8Array): UnpublishContent {
  return {
    name: list.name,
    showPrices: list.showPrices,
    showNotes: list.showNotes,
    updatedAt: list.updatedAt,
    sharedItemIds: list.itemIds.map((id) => sharedItemIdWith(slotKey, id)),
  }
}

export function unpublishList(deps: CoreDeps, listId: string): Promise<SyncReport> {
  return serialize(lockKey(deps, listId), async () => {
    const list = await deps.db.transaction('rw', deps.db.sharedLists, async () => {
      const l = await requireList(deps.db, listId)
      if (l.status === 'draft') throw new HippoError('not-published', 'list was never published')
      l.status = 'unpublished'
      l.updatedAt = Math.max(deps.now(), l.updatedAt + 1)
      l.syncPending = true
      delete l.linkPending
      await deps.db.sharedLists.put(l)
      return l
    })
    const ctx = ownerContext(deps, list)
    const events = await publishUnpublished(deps, ctx, unpublishContent(list, ctx.slotKey))
    await recordSyncState(deps, listId, ctx.topic)
    return report(listId, events)
  })
}

/**
 * Whether a stop of this list's link has not reached a relay: the list is saved as no longer
 * shared, and no relay has accepted the meta event that says so. Until one has, those who have
 * the link still open what the relays hold under it.
 */
export async function stopStaysUnsent(db: HippoDb, listId: string): Promise<boolean> {
  const list = await db.sharedLists.get(listId)
  if (!list || list.status !== 'unpublished') return false
  const { topic, contentKey } = deriveContentKeys(list.listSecret)
  const meta = (await getCachedEvents(db, topic)).find((row) => row.d === metaSlot(topic))
  return !meta || meta.pending === true || !isUnpublishedMeta({ contentKey }, meta)
}

/** Resends the cut-off of an unpublished list (idempotent; only what is missing is sent). */
export function resendUnpublished(deps: CoreDeps, listId: string): Promise<SyncReport> {
  return serialize(lockKey(deps, listId), async () => {
    const list = await requireList(deps.db, listId)
    if (list.status !== 'unpublished') return report(listId, [])
    const ctx = ownerContext(deps, list)
    const events = await publishUnpublished(deps, ctx, unpublishContent(list, ctx.slotKey))
    await recordSyncState(deps, listId, ctx.topic)
    return report(listId, events)
  })
}

// ---- Retired lists (rotation and deletion) ----

/** The retired record for a list's current keys, holding the secrets until the old link is cut off. */
export async function retiredRecordFor(deps: Pick<CoreDeps, 'db' | 'now'>, list: SharedList, reason: RetiredList['reason']): Promise<RetiredList> {
  const { topic, slotKey } = deriveContentKeys(list.listSecret)
  const record: RetiredList = {
    topic,
    ownerPubkey: publicKeyOf(list.ownerSecretKey),
    listId: list.id,
    reason,
    retiredAt: deps.now(),
  }
  if (list.status === 'draft') return record // never published: nothing to cut off
  const itemIds = new Set(list.itemIds.map((id) => sharedItemIdWith(slotKey, id)))
  for (const r of await getCachedEvents(deps.db, topic)) {
    const slot = parseSlot(r.d, topic)
    if (slot?.type === 'item') itemIds.add(slot.itemId)
  }
  record.pending = {
    ownerSecretKey: list.ownerSecretKey,
    listSecret: list.listSecret,
    relays: [...list.relays],
    name: list.name,
    itemIds: [...itemIds],
  }
  return record
}

function retiredLockKey(deps: CoreDeps, topic: string): string {
  return `${deps.db.name}:retired:${topic}`
}

/**
 * Cuts off a retired topic: publishes its unpublished meta and item
 * tombstones. Once every one of them has been accepted by at least one relay,
 * the old secrets are dropped from the record (topic and owner key stay, for
 * FR-25) and the old topic's cache is deleted. Safe to call repeatedly.
 */
function cutOffRetired(deps: CoreDeps, topic: string, each?: (ok: boolean) => void): Promise<SyncReport> {
  return serialize(retiredLockKey(deps, topic), async () => {
    const record = await deps.db.retiredLists.get(topic)
    if (!record?.pending) {
      if (record) await deleteCachedTopic(deps.db, topic)
      return report(record?.listId ?? '', [])
    }
    const p = record.pending
    const ctx = contextFor(deps, { listId: record.listId, ownerSecretKey: p.ownerSecretKey, listSecret: p.listSecret, relays: p.relays })
    const events = await publishUnpublished(
      deps,
      ctx,
      {
        name: p.name,
        showPrices: false,
        showNotes: false,
        updatedAt: record.retiredAt,
        sharedItemIds: p.itemIds,
      },
      each,
    )
    const stillPending = (await getCachedEvents(deps.db, topic)).some((r) => r.pending)
    if (events.every((e) => e.result.ok) && !stillPending) {
      await deps.db.transaction('rw', deps.db.retiredLists, deps.db.events, async () => {
        const current = await deps.db.retiredLists.get(topic)
        if (current) {
          delete current.pending
          await deps.db.retiredLists.put(current)
        }
        await deleteCachedTopic(deps.db, topic)
      })
    }
    return report(record.listId, events)
  })
}

/**
 * Whether the list's new link (after "Make a new link") has reached no relay yet. The link it
 * had before is cut off only once the new one is out: until then the old link stays on, so the
 * people the list is shared with are at no time left with no link that opens it. (Both go to
 * the same relays, so one usually follows the other at once.)
 */
async function newLinkWaits(deps: CoreDeps, listId: string): Promise<boolean> {
  const l = await deps.db.sharedLists.get(listId)
  return l !== undefined && l.status === 'published' && l.linkPending === true
}

/**
 * Retries cutting off every retired topic whose old link is not yet cut off (not the old link of
 * a list whose new link is not out yet: `newLinkWaits`). Call after the lists that wait have been
 * sent: at startup and when back online.
 */
export async function repairRetiredLists(deps: CoreDeps, options: { listId?: string } = {}): Promise<SyncReport[]> {
  const pending = (await deps.db.retiredLists.toArray()).filter(
    (r) => r.pending !== undefined && (options.listId === undefined || r.listId === options.listId),
  )
  const out: Array<SyncReport | undefined> = []
  for (const r of pending) {
    // After any send of the list that is under way (one may be, of a list deleted meanwhile):
    // the cut-off is then the newer event.
    out.push(
      await serialize(lockKey(deps, r.listId), async () => {
        if (r.reason === 'rotated' && (await newLinkWaits(deps, r.listId))) return undefined
        return cutOffRetired(deps, r.topic)
      }),
    )
  }
  return out.filter((r) => r !== undefined)
}

/** Retired records (no secrets) for a list, e.g. to show that an old link is still being cut off. */
export async function listRetiredLists(db: HippoDb): Promise<Array<Omit<RetiredList, 'pending'> & { cutOff: boolean }>> {
  return (await db.retiredLists.toArray()).map(({ pending, ...r }) => ({ ...r, cutOff: pending === undefined }))
}

/**
 * Whether a link this list had before "Make a new link" is still on: no relay has accepted the
 * event that cuts it off (the meta event that says the list is no longer shared), so those who
 * have that link still open what the relays hold under it.
 */
export async function oldLinkStaysOn(db: HippoDb, listId: string): Promise<boolean> {
  for (const r of await db.retiredLists.toArray()) {
    if (r.listId !== listId || r.reason !== 'rotated' || !r.pending) continue
    const { topic, contentKey } = deriveContentKeys(r.pending.listSecret)
    const meta = (await getCachedEvents(db, topic)).find((row) => row.d === metaSlot(topic))
    if (!meta || meta.pending || !isUnpublishedMeta({ contentKey }, meta)) return true
  }
  return false
}

/**
 * New list secret and owner key; publishes the list under the new topic,
 * then unpublishes the old topic so old link holders are cut off. Claims are
 * not migrated. The old keys are kept in a retired record (written in the
 * same transaction as the new keys, so a crash cannot lose them) until the
 * old link is cut off; `repairRetiredLists` retries. `unpublishedOld.ok` is
 * false while that is still pending. While no relay has the new link, the old
 * one is left on (`newLinkWaits`).
 */
export function rotateList(deps: CoreDeps, listId: string): Promise<{ list: SharedList; published: SyncReport; unpublishedOld: SyncReport }> {
  return serialize(lockKey(deps, listId), async () => {
    const before = await requireList(deps.db, listId)
    if (before.status === 'draft') throw new HippoError('not-published', 'list was never published')
    const retired = await retiredRecordFor(deps, before, 'rotated')
    const after: SharedList = {
      ...before,
      ownerSecretKey: generateSigningKey(),
      listSecret: generateListSecret(),
      updatedAt: Math.max(deps.now(), before.updatedAt + 1),
    }
    delete after.syncPending
    delete after.linkPending
    if (after.status === 'published') {
      after.publishedAt = deps.now()
      after.syncPending = true
      after.linkPending = true // the new link works once a relay has it
    }
    await deps.db.transaction('rw', deps.db.sharedLists, deps.db.retiredLists, async () => {
      // (Deleted meanwhile, in another tab: a deletion does not wait its turn.)
      await requireList(deps.db, listId)
      await deps.db.retiredLists.put(retired)
      await deps.db.sharedLists.put(after)
    })
    let published = report(listId, [])
    if (after.status === 'published') {
      const ctx = ownerContext(deps, after)
      const mark = await changeMark(deps.db, after)
      published = await finishSync(deps, listId, ctx.topic, mark, await syncPublished(deps, ctx, after, true))
    }
    // (`ok` false with no events: nothing was tried, and the old link is still on.)
    const unpublishedOld = (await newLinkWaits(deps, listId)) ? { listId, ok: false, events: [] } : await cutOffRetired(deps, retired.topic)
    return { list: after, published, unpublishedOld }
  })
}

export interface DeleteReport {
  /** The cut-off of the list's link; `null` for a draft (it never had a link). */
  cutOff: SyncReport | null
  /**
   * The shared wishlist showed the list and now has a change to send (`syncPending`): send it at
   * once (`syncList` with `wishlistId`, or a retry pass).
   */
  wishlistPending: boolean
  wishlistId?: string
}

/**
 * Deletes the list. Its topic and owner key are remembered (FR-25). The list goes from this
 * device at once: not behind a send of it that is under way (such a send writes nothing to a
 * list that is gone, `recordSyncState`). A list that was ever published is then cut off, after
 * any send of it that is under way; if no relay accepts that yet, `repairRetiredLists` keeps
 * trying. A list whose link no server has yet (`linkPending`) is not cut off here: nobody can
 * have opened it, so there is nothing to wait for. The report then says nothing was tried
 * (`ok` false, no events), and the retry pass cuts off what may have reached a server.
 * Returns the cut-off report (`null` for a draft) and whether the shared wishlist now needs
 * sending. `removed` is called once the list is off this device, before the cut-off is sent.
 * The cut-off is several sends, one after the other (a list with three wishes: four), and each
 * is answered or given up in its own time: `sent` is called after each with whether a relay
 * took it, so that a caller knows of a send that failed when it has, and not when all have
 * been tried.
 */
export async function deleteSharedList(deps: CoreDeps, listId: string, options: { removed?: () => void; sent?: (ok: boolean) => void } = {}): Promise<DeleteReport> {
  const { retired, linkOut } = await deps.db.transaction('rw', deps.db.sharedLists, deps.db.retiredLists, deps.db.events, async () => {
    const list = await requireList(deps.db, listId)
    if (isMainList(list)) throw new HippoError('invalid-input', 'the wishlist cannot be deleted; stop sharing it instead')
    const retired = await retiredRecordFor(deps, list, 'deleted')
    // Keep an older rotation record for the same topic if there is one.
    if (!(await deps.db.retiredLists.get(retired.topic))) await deps.db.retiredLists.put(retired)
    await deps.db.sharedLists.delete(listId)
    return { retired, linkOut: list.linkPending !== true }
  })
  // The list is off this device from here on, whatever the sync servers answer and however long
  // they take: a screen that shows the list leaves with this, not with the cut-off's answer.
  options.removed?.()
  // The shared wishlist may have shown it.
  await reconcileLists(deps.db, deps.now())
  const main = await getMainList(deps.db)
  const wishlist = main && main.status === 'published' && main.syncPending === true ? { wishlistPending: true, wishlistId: main.id } : { wishlistPending: false }
  if (!retired.pending) {
    await deleteCachedTopic(deps.db, retired.topic)
    return { cutOff: null, ...wishlist }
  }
  if (!linkOut) return { cutOff: { listId, ok: false, events: [] }, ...wishlist }
  return { cutOff: await serialize(lockKey(deps, listId), () => cutOffRetired(deps, retired.topic, options.sent)), ...wishlist }
}

/** `https://host/base/#/l/<payload>`; a v1 payload when the list uses the default relays. */
export function buildShareLink(list: Pick<SharedList, 'ownerSecretKey' | 'listSecret' | 'relays'>, appBaseUrl: string): string {
  return shareLinkFor({ ownerPubkey: publicKeyOf(list.ownerSecretKey), listSecret: list.listSecret, relays: list.relays }, appBaseUrl)
}

/** The topic of a list's current secret (to detect FR-25 and to inspect the cache). */
export function topicOfList(list: Pick<SharedList, 'listSecret'>): string {
  return topicForSecret(list.listSecret)
}

/**
 * PROTOCOL.md section 8 for the owner: fetch my own events for the list,
 * republish cached events the relays lack (unchanged, same signature), then
 * publish anything local changes or near expiry still need, and retry
 * cutting off this list's retired topics.
 */
export function repairOwnerList(deps: CoreDeps, listId: string, options: { timeoutMs?: number } = {}): Promise<SyncReport> {
  const asked = (async () => {
    const list = await requireList(deps.db, listId)
    if (list.status === 'draft') return null
    const ctx = ownerContext(deps, list)
    const had = new Map((await getCachedEvents(deps.db, ctx.topic)).map((row) => [row.d, { id: row.event.id, pending: row.pending === true }]))
    return { topic: ctx.topic, had, ...(await ctx.channel.askOwnEvents(options.timeoutMs)) }
  })()
  // The relays are asked before the list's turn is taken: with the relays away the answer
  // takes seconds, and a change's send would wait behind it for that long (a switch pressed on
  // a page that has just been opened). The answer can be a moment old by then. It says nothing
  // of an event that a relay took after the question was put, so such an event is not judged
  // by it, and is not sent a second time (`had`: what this device held then, and whether it
  // still waited for a relay: an event that is not waiting now, and is new since or waited
  // then, was taken in between).
  const run = asked.then((answer) =>
    serialize(lockKey(deps, listId), async () => {
      let list = await requireList(deps.db, listId)
      if (list.status === 'draft') return report(listId, [])
      const ctx = ownerContext(deps, list)
      // (A new link made meanwhile: the answer was about the old one.)
      const asked = answer !== null && answer.topic === ctx.topic ? answer : null
      const { events: remote, answered } = asked ?? (await ctx.channel.askOwnEvents(options.timeoutMs))
      await cacheVerifiedOwnEvents(deps, ctx, remote)
      if (isMainList(list)) {
        // What the relays hold may differ from what this device would publish (a device on 0.2.2
        // published the wishlist without the lists inside it): then it is marked to send again.
        await reconcileLists(deps.db, deps.now())
        list = await requireList(deps.db, listId)
      }
      const mark = await changeMark(deps.db, list)
      const newestRemote = new Map<string, NostrEvent>()
      for (const e of remote) {
        const d = e.tags.find((t) => t[0] === 'd')?.[1]
        if (d === undefined) continue
        const cur = newestRemote.get(d)
        if (!cur || e.created_at > cur.created_at) newestRemote.set(d, e)
      }
      const now = deps.now()
      const out: PublishedEventReport[] = []
      for (const row of await getCachedEvents(deps.db, ctx.topic)) {
        if (isExpired(row.event, now)) continue // relays refuse it; a live list re-signs below
        if (list.status === 'published' && expiresSoon(row.event, now)) continue // re-signed below
        const r = newestRemote.get(row.d)
        const present = r !== undefined && (r.id === row.event.id || r.created_at > row.event.created_at)
        const then = asked?.had.get(row.d)
        // Not what the answer could tell of: new, another event, or still waiting when it was asked for.
        const newSince = asked !== null && (then === undefined || then.id !== row.event.id || then.pending)
        // Where no relay answered, nothing is known to be missing: an event that a relay took
        // is not sent again for that (the send would fail too, and mark as waiting what does
        // not wait: a stop that was taken would read as "not stopped yet" on a device that is
        // offline). What waited already is tried.
        if ((answered && !present && !newSince) || row.pending) out.push(await publishAndCache(deps, ctx, row.d, row.event, 'republish'))
      }
      if (list.status !== 'published') {
        // A stop whose run ended before all of it was sent (`noneHeard`): what is left of it
        // is sent now. (Nothing, where the stop is out.)
        if (list.status === 'unpublished') out.push(...(await publishUnpublished(deps, ctx, unpublishContent(list, ctx.slotKey))))
        await recordSyncState(deps, listId, ctx.topic)
        return report(listId, out)
      }
      out.push(...(await syncPublished(deps, ctx, list, false)))
      return finishSync(deps, listId, ctx.topic, mark, out)
    }),
  )
  return run.then(async (r) => {
    await repairRetiredLists(deps, { listId })
    return r
  })
}

/**
 * Caches the newest verified meta and item events relays hold for my list (signed with its owner
 * key: another device signed in to the same account may have published them). Claims never pass:
 * owner code has no claims key, and the channel asks for the owner's own events only.
 */
async function cacheVerifiedOwnEvents(deps: CoreDeps, ctx: OwnerContext, events: readonly NostrEvent[]): Promise<number> {
  let n = 0
  for (const e of events) {
    const r = receiveEvent(e, { topic: ctx.topic, ownerPubkey: ctx.ownerPubkey, contentKey: ctx.contentKey, now: deps.now })
    if (!r.ok || r.accepted.type === 'claim') continue
    if (await cacheIfNewer(deps.db, ctx.topic, r.accepted.d, r.accepted.event)) n++
  }
  return n
}

/**
 * For a list this device just received through account sync: fetches what the list's owner key
 * already published and caches it, so this device's next sync of the list replaces those events
 * (a later `created_at`) instead of repeating or undercutting them. Publishes nothing.
 */
export async function primeOwnerCache(deps: CoreDeps, listId: string, options: { timeoutMs?: number } = {}): Promise<number> {
  const list = await deps.db.sharedLists.get(listId)
  if (!list || list.status === 'draft') return 0
  const ctx = ownerContext(deps, list)
  return cacheVerifiedOwnEvents(deps, ctx, await ctx.channel.fetchOwnEvents(options.timeoutMs))
}

/**
 * Once at start: learns what the relays hold for the shared wishlist (its owner key's own events,
 * never claims) and compares it with what this device would publish (`reconcileLists`), so a
 * wishlist that a device on 0.2.2 published again without the lists inside it is sent again by the
 * next retry pass. Returns true when the wishlist is now waiting to be sent. Publishes nothing.
 */
export async function refreshMainList(deps: CoreDeps, options: { timeoutMs?: number } = {}): Promise<boolean> {
  const main = await getMainList(deps.db)
  if (!main || main.status !== 'published') return false
  const ctx = ownerContext(deps, main)
  await cacheVerifiedOwnEvents(deps, ctx, await ctx.channel.fetchOwnEvents(options.timeoutMs))
  await reconcileLists(deps.db, deps.now())
  return (await deps.db.sharedLists.get(main.id))?.syncPending === true
}

export interface RetryReport {
  reports: SyncReport[]
  /** True while some list or retired link still has changes no relay has accepted. */
  pending: boolean
}

/** Whether any owned list (or the cut-off of a retired link) is still waiting for a relay. */
export async function hasPendingSync(db: HippoDb): Promise<boolean> {
  const lists = await db.sharedLists.toArray()
  if (lists.some((l) => l.syncPending === true && l.status !== 'draft')) return true
  return (await db.retiredLists.toArray()).some((r) => r.pending !== undefined)
}

/**
 * One retry pass for everything the owner side has not got onto a relay yet:
 * published lists with `syncPending` are synced (which resends their pending
 * events), unpublished lists resend their cut-off, and retired links are cut
 * off. Only lists that are pending are touched, so calling it often costs
 * nothing when all is sent. The app calls it at start, when the browser comes
 * online, when the page becomes visible, and on a backoff timer while
 * `pending` is true.
 */
export async function retryPendingSync(deps: CoreDeps): Promise<RetryReport> {
  const reports: SyncReport[] = []
  for (const l of await deps.db.sharedLists.toArray()) {
    if (!l.syncPending) continue
    // (A list deleted since the lists were read is passed over: a deletion does not wait for this pass.)
    const gone = (e: unknown): undefined => {
      if (!isHippoError(e, 'not-found')) throw e
    }
    if (l.status === 'published') reports.push(...[await syncList(deps, l.id).catch(gone)].filter((r) => r !== undefined))
    else if (l.status === 'unpublished') reports.push(...[await resendUnpublished(deps, l.id).catch(gone)].filter((r) => r !== undefined))
    else {
      await deps.db.transaction('rw', deps.db.sharedLists, async () => {
        const d = await deps.db.sharedLists.get(l.id)
        if (!d) return
        delete d.syncPending
        await deps.db.sharedLists.put(d)
      })
    }
  }
  reports.push(...(await repairRetiredLists(deps)))
  return { reports, pending: await hasPendingSync(deps.db) }
}
