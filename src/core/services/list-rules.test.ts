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
import { buildMetaEvent, nextCreatedAt } from '../protocol/build.ts'
import { isHippoError } from '../errors.ts'
import { frontPayloadFor } from '../owner/owner-sync.ts'
import { ensureSiteKey, getSiteKey, setOnFrontPage } from '../owner/site-key.ts'
import { projectList, projectRule, toList, toRule } from '../account/records.ts'
import { flush, testClock, testDevice, waitFor } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { exportData, importData } from './backup.ts'
import { addGuestListFromLink, highlightsOf, openGuestList, type GiverListSession } from './giver-lists.ts'
import {
  decodeBitmap,
  encodeBitmap,
  highlightIdFor,
  listPlaceInWishlist,
  mainListOf,
  mainMetaPayload,
  wishlistLayout,
  reconcileLists,
  resolveListItemIds,
} from './list-rules.ts'
import {
  addWishToList,
  buildShareLink,
  createSharedList,
  deleteSharedList,
  draftMainList,
  ensureMainList,
  getMainList,
  refreshMainList,
  retryPendingSync,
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
    const main = list({ main: true, scope: 'all', excludeCategoryIds: [A], addedItemIds: [w4], leftOutItemIds: [w3] })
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
    const main = list({ main: true, scope: 'all', itemIds: live })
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
    expect(main).toMatchObject({ main: true, scope: 'all', name: 'Wishlist', status: 'draft', itemIds: [novel.id, chess.id] })
    expect(await ensureMainList(owner)).toEqual(main)
    clock.advance(1000)
    const kite = await createItem(owner.db, { title: 'Kite' }, clock.now())
    expect((await owner.db.sharedLists.get(main.id))?.itemIds).toEqual([novel.id, chess.id, kite.id])
    await removeWishFromList(owner, main.id, chess.id)
    expect((await owner.db.sharedLists.get(main.id))).toMatchObject({ itemIds: [novel.id, kite.id], leftOutItemIds: [chess.id] })
    await addWishToList(owner, main.id, chess.id)
    expect((await owner.db.sharedLists.get(main.id))).toMatchObject({ itemIds: [novel.id, chess.id, kite.id], leftOutItemIds: [] })
    // The main list keeps its rules and its name, and cannot be deleted.
    await expect(updateSharedList(owner, main.id, { name: 'Other' })).rejects.toThrow()
    await expect(updateSharedList(owner, main.id, { scope: null })).rejects.toThrow()
    await expect(deleteSharedList(owner, main.id)).rejects.toThrow()

    // Another device with the same wishes computes the same membership.
    const other = testDevice(new MemoryNetwork(), testClock(), 'other')
    await other.db.items.bulkPut(await owner.db.items.toArray())
    await other.db.sharedLists.put({ ...(await owner.db.sharedLists.get(main.id))!, itemIds: [] })
    await reconcileLists(other.db, clock.now())
    expect((await other.db.sharedLists.get(main.id))?.itemIds).toEqual([novel.id, chess.id, kite.id])
  })

  it('marks the shared wishlist pending when a list inside it changes in a way givers see', async () => {
    const { owner, clock, books, novel } = await setup()
    const main = await ensureMainList(owner)
    await publishList(owner, main.id)
    const reading = await createSharedList(owner, { name: 'Reading', scope: 'categories', includeCategoryIds: [books.id], inWishlist: true })
    expect((await owner.db.sharedLists.get(main.id))?.syncPending).toBe(true)
    await syncList(owner, main.id)
    const sent = async () => {
      const { topic, contentKey } = deriveContentKeys(main.listSecret)
      const row = await getCachedEvent(owner.db, topic, metaSlot(topic))
      return parseListMetaPayload(decryptJson(contentKey, row!.event.content, metaSlot(topic))) as ListMetaPayload
    }
    expect((await sent()).highlights).toEqual([{ id: highlightIdFor(main, reading.id), name: 'Reading', items: encodeBitmap(2, (i) => i === 0) }])
    expect((await owner.db.sharedLists.get(main.id))?.syncPending).toBeUndefined()

    // Nothing givers see changed: no write.
    clock.advance(1000)
    expect(await reconcileLists(owner.db, clock.now())).toEqual([])

    for (const patch of [{ name: 'Books' }, { eventDate: '2026-12-24' }, { message: 'Hi' }, { inWishlist: false }, { inWishlist: true }]) {
      clock.advance(1000)
      await updateSharedList(owner, reading.id, patch)
      expect((await owner.db.sharedLists.get(main.id))?.syncPending).toBe(true)
      await syncList(owner, main.id)
    }
    // Showing prices changes nothing givers see in the wishlist.
    await updateSharedList(owner, reading.id, { showPrices: false })
    expect((await owner.db.sharedLists.get(main.id))?.syncPending).toBeUndefined()
    // A wish joining the list.
    clock.advance(1000)
    await createItem(owner.db, { title: 'Atlas', categoryIds: [books.id] }, clock.now())
    expect((await owner.db.sharedLists.get(main.id))?.syncPending).toBe(true)
    await syncList(owner, main.id)
    expect((await sent()).highlights?.[0]?.name).toBe('Books')
    // Deleting the list.
    await deleteSharedList(owner, reading.id)
    expect((await owner.db.sharedLists.get(main.id))?.syncPending).toBe(true)
    await syncList(owner, main.id)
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
    // The list record carries no rule (0.2.2 rejects fields it does not know); the rule record does.
    const back = toList(l.id, projectList(l, []))
    expect(Object.keys(projectList(l, [])).filter((k) => k in rules)).toEqual([])
    expect({ ...back.list, ...toRule(projectRule(l)) }).toEqual(l)
    const main = list({ name: 'Wishlist', main: true, scope: 'all', leftOutItemIds: [A] })
    expect({ ...toList(main.id, projectList(main, [])).list, ...toRule(projectRule(main)) }).toEqual(main)
    // Any list may carry main, and any combination parses: reconcileLists settles them.
    expect(parseSharedList({ ...l, main: true }).main).toBe(true)
    expect(parseSharedList({ ...main, scope: 'categories' }).scope).toBe('categories')

    const network = new MemoryNetwork()
    const a = testDevice(network, testClock(), 'a')
    // The wishes the rules name exist (wishes that no longer exist are dropped from a rule).
    await a.db.items.bulkPut([item(ids(3)[1]!, T), item(ids(3)[2]!, T), item(A, T)])
    await a.db.sharedLists.bulkPut([l, main])
    await reconcileLists(a.db, T)
    const onA = await a.db.sharedLists.toArray()
    expect(onA.find((x) => x.id === l.id)).toMatchObject(rules)
    expect(onA.find((x) => x.id === main.id)).toMatchObject({ main: true, scope: 'all', leftOutItemIds: [A] })
    const file = JSON.parse(JSON.stringify(await exportData(a.db)))
    const b = testDevice(network, testClock(), 'b')
    await importData(b.db, file, { mode: 'merge', now: T })
    expect(await b.db.sharedLists.get(l.id)).toEqual(onA.find((x) => x.id === l.id))
    expect(await b.db.sharedLists.get(main.id)).toEqual(onA.find((x) => x.id === main.id))
  })

  it('replacing from a file without a wishlist keeps the device’s wishlist', async () => {
    const network = new MemoryNetwork()
    const a = testDevice(network, testClock(), 'a')
    await createItem(a.db, { title: 'Kite' }, T)
    const main = await ensureMainList(a)
    const empty = JSON.parse(JSON.stringify(await exportData(testDevice(network, testClock(), 'x').db)))
    await importData(a.db, empty, { mode: 'replace', now: T })
    expect((await a.db.sharedLists.get(main.id))?.listSecret).toBe(main.listSecret)
    // The wishes went with the replace, so the wishlist follows.
    expect((await a.db.sharedLists.get(main.id))?.itemIds).toEqual([])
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
    expect((await publishList(owner, main.id)).ok).toBe(true)
    const reading = await createSharedList(owner, { name: 'Christmas 2026', eventDate: '2026-12-24', scope: 'categories', includeCategoryIds: [books.id], inWishlist: true })
    await syncList(owner, main.id)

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

describe('one wishlist, by its flag', () => {
  async function owner() {
    const network = new MemoryNetwork()
    const clock = testClock()
    const d = testDevice(network, clock, 'owner')
    const books = await createCategory(d.db, 'Books')
    const novel = await createItem(d.db, { title: 'Novel', categoryIds: [books.id] }, clock.now())
    clock.advance(1000)
    const chess = await createItem(d.db, { title: 'Chess' }, clock.now())
    return { network, clock, d, books, novel, chess }
  }

  it('has a random id, and is not made until the owner acts', async () => {
    const { d } = await owner()
    const draft = await draftMainList(d)
    expect(await d.db.sharedLists.count()).toBe(0)
    expect(await getMainList(d.db)).toBeUndefined()
    const made = await ensureMainList(d, draft)
    expect(made).toMatchObject({ id: draft.id, listSecret: draft.listSecret, main: true })
    expect(made.id).not.toBe('00000000000000000000000000000001')
    expect(await ensureMainList(d)).toEqual(made)
  })

  it('settles several lists with main the same way on every device', async () => {
    const { d, clock } = await owner()
    const draftA = { ...(await draftMainList(d)), createdAt: clock.now() + 5 }
    const draftB = { ...(await draftMainList(d)), createdAt: clock.now() + 9 }
    const sharedOld = { ...(await draftMainList(d)), status: 'published' as const, publishedAt: clock.now() + 20, createdAt: clock.now() + 30 }
    const sharedNew = { ...(await draftMainList(d)), status: 'published' as const, publishedAt: clock.now() + 40, createdAt: clock.now() + 1 }
    const stopped = { ...(await draftMainList(d)), status: 'unpublished' as const, publishedAt: clock.now() + 2 }
    const all = [draftA, draftB, sharedOld, sharedNew, stopped]
    // Every order gives the same winner: the published one shared first.
    for (const order of [all, [...all].reverse(), [all[2]!, all[0]!, all[4]!, all[1]!, all[3]!]]) expect(mainListOf(order)?.id).toBe(sharedOld.id)
    expect(mainListOf([draftA, draftB])?.id).toBe(draftA.id)
    // Stopped sharing counts as not shared for the winner (it was made first here).
    expect(mainListOf([stopped, draftA])?.id).toBe(stopped.id)
    expect(mainListOf([{ ...draftA, createdAt: 1 }, { ...draftB, createdAt: 1 }])?.id).toBe(draftA.id < draftB.id ? draftA.id : draftB.id)

    await d.db.sharedLists.bulkPut(all.map((l) => ({ ...l, inWishlist: true, scope: 'categories' as const, addedItemIds: [] })))
    await reconcileLists(d.db, clock.now())
    const after = await d.db.sharedLists.toArray()
    // Drafts never shared are gone (their topics remembered); shared losers are ordinary lists.
    expect(after.map((l) => l.id).sort()).toEqual([sharedOld.id, sharedNew.id, stopped.id].sort())
    expect(await d.db.retiredLists.count()).toBe(2)
    expect(after.filter((l) => l.main === true).map((l) => l.id)).toEqual([sharedOld.id])
    // The wishlist is normalised: every wish, no rule of its own.
    const items = (await d.db.items.toArray()).sort((a, b) => a.createdAt - b.createdAt)
    expect(after.find((l) => l.id === sharedOld.id)).toMatchObject({ scope: 'all', itemIds: items.map((i) => i.id) })
    expect(after.find((l) => l.id === sharedOld.id)?.inWishlist).toBeUndefined()
    for (const id of [sharedNew.id, stopped.id]) {
      const l = after.find((x) => x.id === id)!
      expect(l.main).toBeUndefined()
      expect(l.inWishlist).toBeUndefined()
      expect(l.scope).toBe('all')
      expect(l.listSecret).toBe(all.find((x) => x.id === id)!.listSecret)
    }
    expect(after.find((l) => l.id === sharedNew.id)?.syncPending).toBe(true)
    // Idempotent.
    expect(await reconcileLists(d.db, clock.now())).toEqual([])
  })

  it('keeps added and left-out wishes within the limit, with errors the screens can tell apart', async () => {
    const { d, clock, books } = await owner()
    const many: Item[] = Array.from({ length: LIMITS.ruleIds + 110 }, (_, i) => item(randomId(), clock.now() + 10 + i))
    await d.db.items.bulkPut(many)
    const picked = await createSharedList(d, { name: 'Many', itemIds: many.map((i) => i.id).slice(0, 600) })
    // To categories: the newest picks stay, as wishes added by hand.
    const byCat = await updateSharedList(d, picked.id, { scope: 'categories', includeCategoryIds: [books.id] })
    expect(byCat.addedItemIds).toEqual(many.slice(100, 600).map((i) => i.id))
    // One more by hand is one too many.
    const err = await addWishToList(d, picked.id, many[0]!.id).catch((e: unknown) => e)
    expect(isHippoError(err, 'too-many-added')).toBe(true)
    // To every wish: nothing is added by hand any more.
    expect((await updateSharedList(d, picked.id, { scope: 'all' })).addedItemIds).toBeUndefined()
    await addWishToList(d, picked.id, many[0]!.id)
    expect((await d.db.sharedLists.get(picked.id))?.addedItemIds).toBeUndefined()
    // Leaving out.
    const everything = await createSharedList(d, { name: 'All', scope: 'all', leftOutItemIds: many.slice(0, LIMITS.ruleIds).map((i) => i.id) })
    const err2 = await removeWishFromList(d, everything.id, many[LIMITS.ruleIds]!.id).catch((e: unknown) => e)
    expect(isHippoError(err2, 'too-many-left-out')).toBe(true)
    await expect(createSharedList(d, { name: 'X', scope: 'categories', addedItemIds: many.map((i) => i.id) })).rejects.toMatchObject({ code: 'too-many-added' })
    // Backups and records hold no more either.
    expect(() => parseSharedList({ ...everything, leftOutItemIds: many.map((i) => i.id) })).toThrow()
  })

  it('drops wishes that no longer exist from added and left-out wishes', async () => {
    const { d, clock, novel, chess } = await owner()
    const l = await createSharedList(d, { name: 'L', scope: 'categories', addedItemIds: [chess.id] })
    const gone = randomId()
    await d.db.sharedLists.update(l.id, { addedItemIds: [chess.id, gone], leftOutItemIds: [gone, novel.id] })
    await reconcileLists(d.db, clock.now())
    expect(await d.db.sharedLists.get(l.id)).toMatchObject({ addedItemIds: [chess.id], leftOutItemIds: [novel.id] })
    // Signed in to an account: a wish the account does not know yet may still be on its way.
    await d.db.accountRecords.put({ d: 'x', type: 'wish', id: chess.id, data: {}, f: {} })
    await d.db.sharedLists.update(l.id, { addedItemIds: [chess.id, gone] })
    await reconcileLists(d.db, clock.now())
    expect((await d.db.sharedLists.get(l.id))?.addedItemIds).toEqual([chess.id, gone])
    await d.db.accountRecords.put({ d: 'y', type: 'wish', id: gone, data: {}, f: {}, del: [1, 'f'.repeat(32)] })
    await reconcileLists(d.db, clock.now())
    expect((await d.db.sharedLists.get(l.id))?.addedItemIds).toEqual([chess.id])
  })

  it('one answer to which lists the wishlist carries: its meta, the front page and the editor agree', async () => {
    const { d, clock, books, novel } = await owner()
    await setOwnerName(d.db, 'Ann')
    const main = await ensureMainList(d)
    await removeWishFromList(d, main.id, novel.id)
    const make = (input: Parameters<typeof createSharedList>[1]) => {
      clock.advance(1)
      return createSharedList(d, input)
    }
    const onList = await make({ name: 'On', scope: 'all', inWishlist: true })
    const empty = await make({ name: 'Empty', scope: 'categories', includeCategoryIds: [books.id], inWishlist: true })
    const off = await make({ name: 'Off', scope: 'all' })
    const many: SharedList[] = []
    for (let i = 0; i < LIMITS.highlights; i++) many.push(await make({ name: `L${i}`, scope: 'all', inWishlist: true }))
    expect(await listPlaceInWishlist(d.db, onList.id)).toEqual({ carried: true })
    expect(await listPlaceInWishlist(d.db, empty.id)).toEqual({ carried: false, reason: 'empty' })
    expect(await listPlaceInWishlist(d.db, off.id)).toEqual({ carried: false, reason: 'off' })
    expect(await listPlaceInWishlist(d.db, many.at(-1)!.id)).toEqual({ carried: false, reason: 'limit' })
    expect(await listPlaceInWishlist(d.db, main.id)).toBeNull()
    const all = await d.db.sharedLists.toArray()
    const current = (await getMainList(d.db))!
    const layout = wishlistLayout(current, current.itemIds, all, 'Ann')
    expect(layout.meta.highlights?.map((h) => h.id)).toEqual(layout.carried.map((l) => highlightIdFor(main, l.id)))
    expect(layout.carried.map((l) => l.id)).toEqual([onList.id, ...many.slice(0, -1).map((l) => l.id)])

    // The front page offers a list inside the wishlist only when the wishlist carries it.
    await ensureSiteKey(d.db, clock.now())
    for (const l of [main, onList, empty, off, many.at(-1)!]) await setOnFrontPage(d.db, l.id, true)
    await publishList(d, main.id)
    const front = await frontPayloadFor(d.db, (await getSiteKey(d.db))!, clock.now())
    expect(front.lists.map((l) => l.name)).toEqual(['Ann’s wishlist', 'On'])
    expect(front.lists[1]?.highlight).toBe(highlightIdFor(main, onList.id))
  })

  it('sends the wishlist again when a list inside it changes while it is being sent', async () => {
    const { d, clock, novel } = await owner()
    const main = await ensureMainList(d)
    await publishList(d, main.id)
    const inside = await createSharedList(d, { name: 'Inside', itemIds: [novel.id], inWishlist: true })
    // A transport whose publish resolves late: the next publish waits until released.
    const publish = d.transport.publish.bind(d.transport)
    let release: () => void = () => undefined
    let reached: () => void = () => undefined
    const held = new Promise<void>((r) => (reached = r))
    let hold = true
    d.transport.publish = async (e) => {
      if (hold) {
        hold = false
        reached()
        await new Promise<void>((r) => (release = r))
      }
      return publish(e)
    }
    const sending = syncList(d, main.id)
    await held
    // The list is deleted while the wishlist (still showing it) is on its way.
    clock.advance(1000)
    const deleted = await deleteSharedList(d, inside.id)
    expect(deleted).toMatchObject({ cutOff: null, wishlistPending: true, wishlistId: main.id })
    release()
    expect((await sending).ok).toBe(true)
    const { topic, contentKey } = deriveContentKeys(main.listSecret)
    const row = await getCachedEvent(d.db, topic, metaSlot(topic))
    expect(parseListMetaPayload(decryptJson(contentKey, row!.event.content, metaSlot(topic))).highlights).toBeUndefined()
    expect((await d.db.sharedLists.get(main.id))?.syncPending).toBeUndefined()
  })

  it('a list deleted from inside a sent wishlist reports that the wishlist needs sending', async () => {
    const { d, novel } = await owner()
    const main = await ensureMainList(d)
    await publishList(d, main.id)
    const inside = await createSharedList(d, { name: 'Inside', itemIds: [novel.id], inWishlist: true })
    await syncList(d, main.id)
    expect((await d.db.sharedLists.get(main.id))?.syncPending).toBeUndefined()
    expect(await deleteSharedList(d, inside.id)).toEqual({ cutOff: null, wishlistPending: true, wishlistId: main.id })
    await syncList(d, main.id)
    const notInside = await createSharedList(d, { name: 'Plain', itemIds: [novel.id] })
    expect(await deleteSharedList(d, notInside.id)).toEqual({ cutOff: null, wishlistPending: false })
  })

  it('repairs a wishlist that a device on 0.2.2 published again without the lists inside it', async () => {
    const { d, clock, network, novel } = await owner()
    await setOwnerName(d.db, 'Ann')
    const main = await ensureMainList(d)
    await publishList(d, main.id)
    await createSharedList(d, { name: 'Inside', itemIds: [novel.id], inWishlist: true })
    await syncList(d, main.id)
    const { topic, contentKey } = deriveContentKeys(main.listSecret)
    const d0 = metaSlot(topic)
    const newest = () => {
      const e = network.store.query({ kinds: [30078], '#t': [topic] }).find((x) => x.tags.some((t) => t[0] === 'd' && t[1] === d0))!
      return parseListMetaPayload(decryptJson(contentKey, e.content, d0))
    }
    expect(newest().highlights).toHaveLength(1)
    // What 0.2.2 sends for the list it sees as "Wishlist": its own name, no highlights, a later edit.
    const current = (await d.db.sharedLists.get(main.id))!
    const old = newest()
    const { highlights: _h, ...without } = old
    const row = await getCachedEvent(d.db, topic, d0)
    clock.advance(60_000)
    const stale = buildMetaEvent({ ...without, name: 'Wishlist', updatedAt: current.updatedAt + 5 }, contentKey, {
      topic,
      secretKey: main.ownerSecretKey,
      createdAt: nextCreatedAt(clock.now(), row!.event.created_at),
    })
    expect((await d.transport.publish(stale)).ok).toBe(true)
    expect(newest().highlights).toBeUndefined()
    // Next start: the device notices and sends its own again.
    clock.advance(60_000)
    expect(await refreshMainList(d)).toBe(true)
    await retryPendingSync(d)
    expect(newest()).toMatchObject({ name: 'Ann’s wishlist', highlights: old.highlights })
    expect((await d.db.sharedLists.get(main.id))?.syncPending).toBeUndefined()
    // Nothing differs any more: nothing to send.
    expect(await refreshMainList(d)).toBe(false)
  })
})
