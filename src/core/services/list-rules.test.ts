// @vitest-environment node
// Lists by rule, the main list (the whole wishlist) and the lists shown inside it.

import { afterEach, describe, expect, it } from 'vitest'
import { decryptJson, encryptedLength, encryptJson } from '../crypto/aead.ts'
import { randomBytes, bytesToHex, randomId } from '../crypto/bytes.ts'
import { deriveContentKeys } from '../crypto/keys.ts'
import { getCachedEvent } from '../db/event-cache.ts'
import { setOwnerName } from '../db/settings.ts'
import { LIMITS } from '../model/limits.ts'
import type { Item, ListMetaPayload, SharedList } from '../model/types.ts'
import { parseListMetaPayload, parseSharedList } from '../model/validate.ts'
import { metaSlot } from '../protocol/slots.ts'
import { projectList, toList } from '../account/records.ts'
import { flush, testClock, testDevice, waitFor } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { exportData, importData } from './backup.ts'
import { addGuestListFromLink, highlightsOf, openGuestList, type GiverListSession } from './giver-lists.ts'
import {
  MAIN_LIST_ID,
  decodeBitmap,
  encodeBitmap,
  highlightIdFor,
  mainMetaPayload,
  reconcileLists,
  resolveListItemIds,
} from './list-rules.ts'
import {
  addWishToList,
  buildShareLink,
  createSharedList,
  deleteSharedList,
  ensureMainList,
  publishList,
  removeWishFromList,
  sharedItemIdFor,
  syncList,
  syncListsForItem,
  updateSharedList,
} from './owner-lists.ts'
import { archiveItem, createCategory, createItem, deleteCategory, deleteItem, updateItem } from './wishlist.ts'

const BASE = 'https://hippo.example/app/'
const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
})

const T = Date.UTC(2026, 10, 1)
const A = '0a'.repeat(16)
const B = '0b'.repeat(16)
const ids = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(32, '0'))

function item(id: string, createdAt: number, categoryIds: string[] = [], archived = false): Item {
  const i: Item = { id, title: id.slice(-4), quantity: 1, importance: 'want', categoryIds, allowContributions: false, createdAt, updatedAt: createdAt }
  if (archived) i.archivedAt = createdAt + 1
  return i
}

function list(fields: Partial<SharedList>): SharedList {
  return {
    id: randomId(),
    name: 'List',
    itemIds: [],
    showPrices: true,
    showNotes: true,
    ownerSecretKey: bytesToHex(randomBytes(31)).padStart(64, '1'),
    listSecret: bytesToHex(randomBytes(32)),
    relays: [],
    status: 'draft',
    createdAt: T,
    updatedAt: T,
    ...fields,
  }
}

describe('resolveListItemIds', () => {
  const [w1, w2, w3, w4, w5] = ids(5) as [string, string, string, string, string]
  const items = [item(w3, T + 3, [B]), item(w1, T + 1, [A]), item(w2, T + 2, [A, B]), item(w4, T + 4, [], true), item(w5, T + 3, [])]

  it('keeps the picks of a list picked by hand, as before', () => {
    expect(resolveListItemIds(list({ itemIds: [w4, w1] }), items)).toEqual([w4, w1])
  })

  it('scope all: every active wish, oldest first then by id; archived wishes never count', () => {
    expect(resolveListItemIds(list({ scope: 'all' }), items)).toEqual([w1, w2, w3, w5])
  })

  it('by category: at least one included category, then excluded categories drop a wish', () => {
    expect(resolveListItemIds(list({ scope: 'categories', includeCategoryIds: [A] }), items)).toEqual([w1, w2])
    expect(resolveListItemIds(list({ scope: 'categories', includeCategoryIds: [A], excludeCategoryIds: [B] }), items)).toEqual([w1])
    expect(resolveListItemIds(list({ scope: 'all', excludeCategoryIds: [A] }), items)).toEqual([w3, w5])
    expect(resolveListItemIds(list({ scope: 'categories' }), items)).toEqual([])
  })

  it('added wishes come in on top of the rule; left-out wishes win over everything', () => {
    const l = list({ scope: 'categories', includeCategoryIds: [A], excludeCategoryIds: [B], addedItemIds: [w3, w2, w4], leftOutItemIds: [w1] })
    // w2 is excluded by B but added; w3 added; w4 archived; w1 left out.
    expect(resolveListItemIds(l, items)).toEqual([w2, w3])
    expect(resolveListItemIds(list({ scope: 'all', addedItemIds: [w1], leftOutItemIds: [w1] }), items)).toEqual([w2, w3, w5])
  })

  it('ignores category and wish ids that no longer exist', () => {
    const gone = 'ff'.repeat(16)
    expect(resolveListItemIds(list({ scope: 'categories', includeCategoryIds: [gone, A], excludeCategoryIds: [gone], addedItemIds: [gone] }), items)).toEqual([w1, w2])
  })

  it('the main list takes every active wish and honours only the left-out set', () => {
    const main = list({ id: MAIN_LIST_ID, main: true, scope: 'all', excludeCategoryIds: [A], addedItemIds: [w4], leftOutItemIds: [w3] })
    expect(resolveListItemIds(main, items)).toEqual([w1, w2, w5])
  })

  it('caps a list at the item limit, keeping the newest wishes', () => {
    const many = ids(LIMITS.itemIds + 5).map((id, i) => item(id, T + i))
    const out = resolveListItemIds(list({ scope: 'all' }), many)
    expect(out).toHaveLength(LIMITS.itemIds)
    expect(out[0]).toBe(many[5]!.id)
  })
})

describe('highlight bitmaps', () => {
  for (const n of [0, 1, 8, 9, 1000]) {
    it(`round trips over ${n} items`, () => {
      const members = new Set(Array.from({ length: n }, (_, i) => i).filter((i) => i % 3 === 0 || i === n - 1))
      const map = encodeBitmap(n, (i) => members.has(i))
      expect(map).toHaveLength(2 * Math.ceil(n / 8))
      expect(map).toMatch(/^[0-9a-f]*$/)
      expect(decodeBitmap(map, n)).toEqual([...members].sort((a, b) => a - b))
    })
  }

  it('sets bit i in byte i >> 3 with mask 1 << (i & 7)', () => {
    expect(encodeBitmap(9, (i) => i === 0 || i === 8)).toBe('0101')
    expect(encodeBitmap(9, (i) => i === 7)).toBe('8000')
  })
})

describe('the highlights field of a meta payload', () => {
  const meta = (extra: Record<string, unknown>, n = 9): unknown => ({
    v: 1,
    name: 'Ann’s wishlist',
    itemIds: ids(n),
    showPrices: true,
    showNotes: true,
    status: 'published',
    updatedAt: T,
    ...extra,
  })
  const good = { id: A, name: 'Christmas 2026', eventDate: '2026-12-24', message: 'Thanks', items: encodeBitmap(9, (i) => i < 2) }

  it('keeps valid highlights and their optional fields', () => {
    expect(parseListMetaPayload(meta({ highlights: [good, { id: B, name: 'Books', items: '0000' }] })).highlights).toEqual([good, { id: B, name: 'Books', items: '0000' }])
  })

  it('drops a malformed field whole and still accepts the meta', () => {
    const bad: unknown[] = [
      'nope',
      [{ ...good, items: '01' }], // wrong length
      [{ ...good, items: '0G00' }], // not hex
      [{ ...good, items: '01FF'.toLowerCase() }], // bits past the last item
      [{ ...good, items: '0A00'.toUpperCase() }], // upper case
      [good, { ...good }], // duplicate id
      [{ ...good, id: 'xyz' }],
      [{ ...good, name: '' }],
      [{ ...good, name: 'n'.repeat(LIMITS.name + 1) }],
      [{ ...good, eventDate: '2026-13-01' }],
      [{ ...good, message: 'm'.repeat(LIMITS.message + 1) }],
      Array.from({ length: LIMITS.highlights + 1 }, (_, i) => ({ ...good, id: i.toString(16).padStart(32, '0') })),
    ]
    for (const highlights of bad) {
      const out = parseListMetaPayload(meta({ highlights }))
      expect(out.name).toBe('Ann’s wishlist')
      expect(out.highlights).toBeUndefined()
    }
  })

  it('a client that knows nothing of highlights would copy only known fields (as 0.2.x does)', () => {
    const parsed = parseListMetaPayload(meta({ highlights: [good], somethingElse: 1 }))
    expect(Object.keys(parsed)).not.toContain('somethingElse')
  })

  it('reads bitmaps into shared item ids for givers', () => {
    const m = parseListMetaPayload(meta({ highlights: [good] }))
    expect(highlightsOf(m)).toEqual([{ id: A, name: 'Christmas 2026', eventDate: '2026-12-24', message: 'Thanks', itemIds: ids(9).slice(0, 2) }])
  })

  it('builds highlights for lists on the wishlist with wishes in it, and leaves some out when too large', () => {
    const live = ids(1000)
    const main = list({ id: MAIN_LIST_ID, main: true, scope: 'all', itemIds: live })
    const shown = (n: number, f: Partial<SharedList> = {}) =>
      list({ name: `List ${n}`, inWishlist: true, createdAt: T + n, itemIds: live.filter((_, i) => i % (n + 2) === 0), message: 'm'.repeat(LIMITS.message), ...f })
    const lists = [main, ...Array.from({ length: 30 }, (_, n) => shown(n)), list({ name: 'Hidden', inWishlist: false, itemIds: live }), shown(99, { itemIds: ['ff'.repeat(16)] })]
    const p = mainMetaPayload(main, live, lists, 'Ann')
    expect(p.name).toBe('Ann’s wishlist')
    expect(encryptedLength(p)).toBeLessThanOrEqual(LIMITS.content)
    const hs = p.highlights ?? []
    // Too large for 24: highlights were left out from the end, in order, and the rest is valid.
    expect(hs.length).toBeGreaterThan(0)
    expect(hs.length).toBeLessThan(LIMITS.highlights)
    expect(hs.map((h) => h.name)).toEqual(Array.from({ length: hs.length }, (_, n) => `List ${n}`))
    expect(parseListMetaPayload(JSON.parse(JSON.stringify(p))).highlights).toEqual(hs)
    expect(hs[0]!.id).toBe(highlightIdFor(main, lists[1]!.id))
    // Small ones all fit, at most 24, without the hidden list or one with no wish in the wishlist.
    const small = mainMetaPayload(main, live.slice(0, 20), lists.map((l) => ({ ...l, message: undefined })) as SharedList[])
    expect(small.name).toBe('Wishlist')
    expect(small.highlights).toHaveLength(LIMITS.highlights)
    expect(small.highlights?.some((h) => h.name === 'Hidden' || h.name === 'List 99')).toBe(false)
    // The encrypted size really is what encryptedLength says.
    const key = randomBytes(32)
    expect(encryptJson(key, p, 'd').length).toBe(encryptedLength(p))
  })
})

describe('reconcileLists', () => {
  async function setup() {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const books = await createCategory(owner.db, 'Books')
    const games = await createCategory(owner.db, 'Games')
    const novel = await createItem(owner.db, { title: 'Novel', categoryIds: [books.id] }, clock.now())
    clock.advance(1000)
    const chess = await createItem(owner.db, { title: 'Chess', categoryIds: [games.id] }, clock.now())
    return { network, clock, owner, books, games, novel, chess }
  }

  it('is idempotent: nothing changes and nothing is written the second time', async () => {
    const { owner, clock, books } = await setup()
    const l = await createSharedList(owner, { name: 'Reading', scope: 'categories', includeCategoryIds: [books.id], inWishlist: true })
    expect(l.itemIds).toHaveLength(1)
    const before = await owner.db.sharedLists.toArray()
    clock.advance(1000)
    expect(await reconcileLists(owner.db, clock.now())).toEqual([])
    expect(await owner.db.sharedLists.toArray()).toEqual(before)
  })

  it('follows wishes and categories, marks published lists pending, and leaves picked lists alone', async () => {
    const { owner, clock, books, games, novel, chess } = await setup()
    const reading = await createSharedList(owner, { name: 'Reading', scope: 'categories', includeCategoryIds: [books.id] })
    const picked = await createSharedList(owner, { name: 'Picked', itemIds: [chess.id] })
    await publishList(owner, reading.id)
    await publishList(owner, picked.id)
    expect((await owner.db.sharedLists.get(reading.id))?.syncPending).toBeUndefined()

    clock.advance(1000)
    const poem = await createItem(owner.db, { title: 'Poems', categoryIds: [books.id] }, clock.now())
    let r = (await owner.db.sharedLists.get(reading.id))!
    expect(r.itemIds).toEqual([novel.id, poem.id])
    expect(r.syncPending).toBe(true)
    expect(r.updatedAt).toBe(clock.now())
    expect((await owner.db.sharedLists.get(picked.id))?.syncPending).toBeUndefined()
    await syncListsForItem(owner, poem.id)
    expect((await owner.db.sharedLists.get(reading.id))?.syncPending).toBeUndefined()

    await updateItem(owner.db, chess.id, { categoryIds: [games.id, books.id] }, clock.now())
    expect((await owner.db.sharedLists.get(reading.id))?.itemIds).toEqual([novel.id, chess.id, poem.id])
    await archiveItem(owner.db, novel.id, clock.now())
    expect((await owner.db.sharedLists.get(reading.id))?.itemIds).toEqual([chess.id, poem.id])
    await deleteItem(owner.db, poem.id, clock.now())
    expect((await owner.db.sharedLists.get(reading.id))?.itemIds).toEqual([chess.id])

    // Deleting a category takes it out of every rule.
    await updateSharedList(owner, reading.id, { excludeCategoryIds: [games.id] })
    expect((await owner.db.sharedLists.get(reading.id))?.itemIds).toEqual([])
    await deleteCategory(owner.db, games.id, clock.now())
    r = (await owner.db.sharedLists.get(reading.id))!
    expect(r.excludeCategoryIds).toEqual([])
    expect(r.itemIds).toEqual([chess.id])
    await deleteCategory(owner.db, books.id, clock.now())
    r = (await owner.db.sharedLists.get(reading.id))!
    expect(r.includeCategoryIds).toEqual([])
    expect(r.itemIds).toEqual([])
    expect((await owner.db.sharedLists.get(picked.id))?.itemIds).toEqual([chess.id])
  })

  it('the main list follows every wish, and two devices with the same data agree', async () => {
    const { owner, clock, novel, chess } = await setup()
    const main = await ensureMainList(owner)
    expect(main).toMatchObject({ id: MAIN_LIST_ID, main: true, scope: 'all', name: 'Wishlist', status: 'draft', itemIds: [novel.id, chess.id] })
    expect(await ensureMainList(owner)).toEqual(main)
    clock.advance(1000)
    const kite = await createItem(owner.db, { title: 'Kite' }, clock.now())
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))?.itemIds).toEqual([novel.id, chess.id, kite.id])
    await removeWishFromList(owner, MAIN_LIST_ID, chess.id)
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))).toMatchObject({ itemIds: [novel.id, kite.id], leftOutItemIds: [chess.id] })
    await addWishToList(owner, MAIN_LIST_ID, chess.id)
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))).toMatchObject({ itemIds: [novel.id, chess.id, kite.id], leftOutItemIds: [] })
    // The main list keeps its rules and its name, and cannot be deleted.
    await expect(updateSharedList(owner, MAIN_LIST_ID, { name: 'Other' })).rejects.toThrow()
    await expect(updateSharedList(owner, MAIN_LIST_ID, { scope: null })).rejects.toThrow()
    await expect(deleteSharedList(owner, MAIN_LIST_ID)).rejects.toThrow()

    // Another device with the same wishes computes the same membership.
    const other = testDevice(new MemoryNetwork(), testClock(), 'other')
    await other.db.items.bulkPut(await owner.db.items.toArray())
    await other.db.sharedLists.put({ ...(await owner.db.sharedLists.get(MAIN_LIST_ID))!, itemIds: [] })
    await reconcileLists(other.db, clock.now())
    expect((await other.db.sharedLists.get(MAIN_LIST_ID))?.itemIds).toEqual([novel.id, chess.id, kite.id])
  })

  it('marks the shared wishlist pending when a list inside it changes in a way givers see', async () => {
    const { owner, clock, books, novel } = await setup()
    const main = await ensureMainList(owner)
    await publishList(owner, MAIN_LIST_ID)
    const reading = await createSharedList(owner, { name: 'Reading', scope: 'categories', includeCategoryIds: [books.id], inWishlist: true })
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))?.syncPending).toBe(true)
    await syncList(owner, MAIN_LIST_ID)
    const sent = async () => {
      const { topic, contentKey } = deriveContentKeys(main.listSecret)
      const row = await getCachedEvent(owner.db, topic, metaSlot(topic))
      return parseListMetaPayload(decryptJson(contentKey, row!.event.content, metaSlot(topic))) as ListMetaPayload
    }
    expect((await sent()).highlights).toEqual([{ id: highlightIdFor(main, reading.id), name: 'Reading', items: encodeBitmap(2, (i) => i === 0) }])
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))?.syncPending).toBeUndefined()

    // Nothing givers see changed: no write.
    clock.advance(1000)
    expect(await reconcileLists(owner.db, clock.now())).toEqual([])

    for (const patch of [{ name: 'Books' }, { eventDate: '2026-12-24' }, { message: 'Hi' }, { inWishlist: false }, { inWishlist: true }]) {
      clock.advance(1000)
      await updateSharedList(owner, reading.id, patch)
      expect((await owner.db.sharedLists.get(MAIN_LIST_ID))?.syncPending).toBe(true)
      await syncList(owner, MAIN_LIST_ID)
    }
    // Showing prices changes nothing givers see in the wishlist.
    await updateSharedList(owner, reading.id, { showPrices: false })
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))?.syncPending).toBeUndefined()
    // A wish joining the list.
    clock.advance(1000)
    await createItem(owner.db, { title: 'Atlas', categoryIds: [books.id] }, clock.now())
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))?.syncPending).toBe(true)
    await syncList(owner, MAIN_LIST_ID)
    expect((await sent()).highlights?.[0]?.name).toBe('Books')
    // Deleting the list.
    await deleteSharedList(owner, reading.id)
    expect((await owner.db.sharedLists.get(MAIN_LIST_ID))?.syncPending).toBe(true)
    await syncList(owner, MAIN_LIST_ID)
    expect((await sent()).highlights).toBeUndefined()
    expect(novel.id).toBeDefined()
  })

  it('switching between picked and a rule keeps the wishes on the list', async () => {
    const { owner, books, novel, chess } = await setup()
    const l = await createSharedList(owner, { name: 'Mixed', itemIds: [chess.id] })
    const ruled = await updateSharedList(owner, l.id, { scope: 'categories', includeCategoryIds: [books.id] })
    expect(ruled).toMatchObject({ scope: 'categories', addedItemIds: [chess.id], itemIds: [novel.id, chess.id] })
    await expect(updateSharedList(owner, l.id, { itemIds: [] })).rejects.toThrow()
    const back = await updateSharedList(owner, l.id, { scope: null })
    expect(back.itemIds).toEqual([novel.id, chess.id])
    for (const k of ['scope', 'includeCategoryIds', 'excludeCategoryIds', 'addedItemIds', 'leftOutItemIds'] as const) expect(back[k]).toBeUndefined()
    // Adding to and taking off a list with a rule.
    await updateSharedList(owner, l.id, { scope: 'categories', includeCategoryIds: [books.id] })
    await removeWishFromList(owner, l.id, novel.id)
    expect(await owner.db.sharedLists.get(l.id)).toMatchObject({ itemIds: [chess.id], leftOutItemIds: [novel.id] })
    await addWishToList(owner, l.id, novel.id)
    expect(await owner.db.sharedLists.get(l.id)).toMatchObject({ itemIds: [novel.id, chess.id], leftOutItemIds: [] })
  })
})

describe('persistence of rules', () => {
  const rules: Partial<SharedList> = {
    scope: 'categories',
    includeCategoryIds: [A],
    excludeCategoryIds: [B],
    addedItemIds: [ids(2)[1]!],
    leftOutItemIds: [ids(3)[2]!],
    inWishlist: true,
  }

  it('a list record from 0.2.x (no rule fields) still parses, as a list picked by hand', () => {
    const old = { ...list({ itemIds: ids(2) }) }
    const parsed = parseSharedList(JSON.parse(JSON.stringify(old)))
    expect(parsed).toEqual(old)
    expect(parsed.scope).toBeUndefined()
    expect(parsed.inWishlist).toBeUndefined()
  })

  it('rules survive the account record and a backup', async () => {
    const l = list({ ...rules, status: 'draft' })
    const back = toList(l.id, projectList(l, []))
    expect(back.list).toEqual(l)
    const main = list({ id: MAIN_LIST_ID, main: true, scope: 'all', leftOutItemIds: [A] })
    expect(toList(MAIN_LIST_ID, projectList(main, [])).list).toEqual(main)
    // Only the main list id can be the main list; the main list takes every wish.
    expect(() => parseSharedList({ ...l, main: true })).toThrow()
    expect(() => parseSharedList({ ...main, scope: 'categories' })).toThrow()

    const network = new MemoryNetwork()
    const a = testDevice(network, testClock(), 'a')
    await a.db.sharedLists.bulkPut([l, main])
    const file = JSON.parse(JSON.stringify(await exportData(a.db)))
    const b = testDevice(network, testClock(), 'b')
    await importData(b.db, file, { mode: 'merge', now: T })
    expect(await b.db.sharedLists.get(l.id)).toEqual({ ...l })
    expect(await b.db.sharedLists.get(MAIN_LIST_ID)).toEqual(main)
  })

  it('replacing from a file without a wishlist keeps the device’s wishlist', async () => {
    const network = new MemoryNetwork()
    const a = testDevice(network, testClock(), 'a')
    await createItem(a.db, { title: 'Kite' }, T)
    const main = await ensureMainList(a)
    const empty = JSON.parse(JSON.stringify(await exportData(testDevice(network, testClock(), 'x').db)))
    await importData(a.db, empty, { mode: 'replace', now: T })
    expect((await a.db.sharedLists.get(MAIN_LIST_ID))?.listSecret).toBe(main.listSecret)
    // The wishes went with the replace, so the wishlist follows.
    expect((await a.db.sharedLists.get(MAIN_LIST_ID))?.itemIds).toEqual([])
  })
})

describe('givers and the lists inside a shared wishlist', () => {
  it('a giver sees the lists, their wishes, and claims shared with the whole wishlist', async () => {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    await setOwnerName(owner.db, 'Ann')
    const books = await createCategory(owner.db, 'Books')
    const novel = await createItem(owner.db, { title: 'Novel', categoryIds: [books.id] }, clock.now())
    clock.advance(1000)
    const chess = await createItem(owner.db, { title: 'Chess' }, clock.now())
    const main = await ensureMainList(owner)
    expect((await publishList(owner, MAIN_LIST_ID)).ok).toBe(true)
    const reading = await createSharedList(owner, { name: 'Christmas 2026', eventDate: '2026-12-24', scope: 'categories', includeCategoryIds: [books.id], inWishlist: true })
    await syncList(owner, MAIN_LIST_ID)

    const device = testDevice(network, testClock(), 'giver')
    const guest = await addGuestListFromLink(device, buildShareLink(main, BASE))
    const session = await openGuestList(device, guest.topic, { eoseTimeoutMs: 200, retryMs: 100 })
    sessions.push(session)
    await session.start()
    await waitFor(() => session.getSnapshot().status === 'live' && session.getSnapshot().highlights.length === 1)
    const view = session.getSnapshot()
    expect(view.meta?.name).toBe('Ann’s wishlist')
    const novelId = sharedItemIdFor(main, novel.id)
    const chessId = sharedItemIdFor(main, chess.id)
    expect(view.items.map((i) => i.item.id)).toEqual([novelId, chessId])
    expect(view.highlights).toEqual([{ id: highlightIdFor(main, reading.id), name: 'Christmas 2026', eventDate: '2026-12-24', itemIds: [novelId] }])

    // A claim made while looking at the list counts on the whole wishlist: same item, same claims.
    await session.claim(novelId)
    await waitFor(() => session.getSnapshot().items.find((i) => i.item.id === novelId)?.state.status === 'claimed')

    // A new wish in the category shows up in the list without the owner touching it.
    clock.advance(1000)
    const atlas = await createItem(owner.db, { title: 'Atlas', categoryIds: [books.id] }, clock.now())
    await syncListsForItem(owner, atlas.id)
    await flush()
    const atlasId = sharedItemIdFor(main, atlas.id)
    await waitFor(() => session.getSnapshot().highlights[0]?.itemIds.includes(atlasId) === true)
    expect(session.getSnapshot().highlights[0]?.itemIds).toEqual([novelId, atlasId])
  })
})
