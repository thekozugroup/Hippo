// @vitest-environment node
// A device on 0.2.2 signed in to the same account as this version (PROTOCOL.md section 12.3). The
// records this version writes go through a copy of 0.2.2's own parsing rules: every `list` record
// (the wishlist's included) must be accepted, byte shape and all, and the new `rule` record must be
// ignored the way 0.2.2 ignores any type it does not know. Also: the largest records still build.

import { describe, expect, it } from 'vitest'
import { verifyEvent } from 'nostr-tools/pure'
import { decryptJson } from '../crypto/aead.ts'
import { bytesToHex, randomBytes, randomId } from '../crypto/bytes.ts'
import { topicForSecret } from '../crypto/keys.ts'
import {
  SchemaError,
  isHex,
  isObject,
  readArray,
  readBoolean,
  readEnum,
  readHex,
  readId,
  readIdList,
  readObject,
  readOptionalDate,
  readOptionalString,
  readString,
  readTimestamp,
} from '../model/guards.ts'
import { LIMITS } from '../model/limits.ts'
import type { SharedList } from '../model/types.ts'
import { isSecretKeyHex, parseItem, readRelayList } from '../model/validate.ts'
import { expirationOf, isExpired } from '../protocol/build.ts'
import { sanitizeEvent } from '../protocol/receive.ts'
import { HIPPO_KIND } from '../protocol/slots.ts'
import { createSharedList, ensureMainList, publishList, removeWishFromList } from '../services/owner-lists.ts'
import { stableStringify } from '../services/util.ts'
import { createCategory, createItem } from '../services/wishlist.ts'
import { testClock, testDevice } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { deriveAccountKeys, recordSlotId, type AccountKeys } from './keys.ts'
import { buildRecordEvent, projectList, projectRule, type RecordPayload } from './records.ts'
import { ensureAccount } from './service.ts'
import { runAccountSync } from './sync.ts'

// =====================================================================================================
// COPIED FROM HIPPO 0.2.2 (commit 7e1067d): src/core/account/records.ts (RECORD_TYPES, RECORD_FIELDS,
// isStamp, clean, projectList, readIdFor, toList, the 'list' case of checkState, parseRecordPayload,
// acceptAccountEvent), src/core/account/sync.ts (newestPerSlot) and src/core/model/validate.ts
// (parseSharedList). Only renamed (v022*) and cut to the record types this test sends; the guards
// they call (src/core/model/guards.ts, readRelayList, parseItem) are unchanged since 0.2.2.
// Do not "fix" this code: it is what devices on 0.2.2 run.
// =====================================================================================================

type V022RecordType = 'wish' | 'category' | 'list' | 'retired' | 'guest' | 'profile' | 'site' | 'passkey'
const V022_RECORD_TYPES: readonly V022RecordType[] = ['profile', 'retired', 'list', 'category', 'wish', 'guest', 'site', 'passkey']
const V022_RECORD_FIELDS: Record<V022RecordType, readonly string[]> = {
  wish: ['title', 'url', 'imageUrl', 'price', 'quantity', 'importance', 'notes', 'categoryIds', 'allowContributions', 'createdAt', 'updatedAt', 'archivedAt'],
  category: ['name', 'emoji', 'order'],
  list: ['name', 'message', 'eventDate', 'itemIds', 'showPrices', 'showNotes', 'keys', 'relays', 'status', 'createdAt', 'updatedAt', 'publishedAt', 'prev'],
  retired: ['ownerPubkey', 'listId', 'reason', 'retiredAt', 'pending'],
  guest: ['ownerPubkey', 'listSecret', 'relays', 'identity', 'nickname', 'hiddenAt', 'claimTitles'],
  profile: ['ownerName', 'linkPreview', 'relays', 'setupDone', 'recoverySavedAt'],
  site: ['key', 'front', 'replaced'],
  passkey: ['label', 'createdAt', 'credentialId', 'lockerKey', 'boxPub'],
}
const V022_STAMP_FUTURE_MS = 24 * 60 * 60 * 1000
const V022_MAX_PREV = 200
type V022Stamp = [number, string]
interface V022State {
  data: Record<string, unknown>
  f: Record<string, V022Stamp>
  del?: V022Stamp
}
type V022Payload = V022State & { v: 1; type: V022RecordType; id: string }
interface V022Accepted {
  d: string
  id: string
  createdAt: number
  expiresAt?: number
  payload: V022Payload | { v: 1; type: 'account'; id: 'status'; retiredAt: number } | null
}

function v022IsStamp(v: unknown, maxMs: number): v is V022Stamp {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && Number.isSafeInteger(v[0]) && v[0] >= 0 && v[0] <= maxMs && isHex(v[1], 16)
}

function v022Clean(o: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(o)) as Record<string, unknown>
}

/** 0.2.2's projectList: what a 0.2.2 device itself writes for a list (it has no rule fields). */
function v022ProjectList(list: Record<string, unknown>, rotatedTopics: readonly string[]): Record<string, unknown> {
  const { id: _id, syncPending: _s, linkPending: _l, ownerSecretKey, listSecret, ...rest } = list
  const out: Record<string, unknown> = { ...rest, keys: { ownerSecretKey, listSecret } }
  if (rotatedTopics.length > 0) out.prev = [...rotatedTopics].sort().slice(0, V022_MAX_PREV)
  return v022Clean(out)
}

function v022ReadSecretKey(value: unknown, path: string): string {
  if (!isSecretKeyHex(value)) throw new SchemaError(path, 'expected a secp256k1 secret key (32 bytes hex)')
  return value
}

function v022ParseSharedList(value: unknown, path = 'sharedList'): Record<string, unknown> {
  const o = readObject(value, path)
  const out: Record<string, unknown> = {
    id: readId(o.id, `${path}.id`),
    name: readString(o.name, `${path}.name`, LIMITS.name, 1),
    itemIds: readIdList(o.itemIds, `${path}.itemIds`, LIMITS.itemIds),
    showPrices: readBoolean(o.showPrices, `${path}.showPrices`),
    showNotes: readBoolean(o.showNotes, `${path}.showNotes`),
    ownerSecretKey: v022ReadSecretKey(o.ownerSecretKey, `${path}.ownerSecretKey`),
    listSecret: readHex(o.listSecret, `${path}.listSecret`, 32),
    relays: readRelayList(o.relays, `${path}.relays`),
    status: readEnum(o.status, `${path}.status`, ['draft', 'published', 'unpublished'] as const),
    createdAt: readTimestamp(o.createdAt, `${path}.createdAt`),
    updatedAt: readTimestamp(o.updatedAt, `${path}.updatedAt`),
  }
  const message = readOptionalString(o.message, `${path}.message`, LIMITS.message)
  if (message !== undefined) out.message = message
  const eventDate = readOptionalDate(o.eventDate, `${path}.eventDate`)
  if (eventDate !== undefined) out.eventDate = eventDate
  if (o.publishedAt !== undefined) out.publishedAt = readTimestamp(o.publishedAt, `${path}.publishedAt`)
  if (o.syncPending !== undefined && readBoolean(o.syncPending, `${path}.syncPending`)) out.syncPending = true
  if (o.linkPending !== undefined && readBoolean(o.linkPending, `${path}.linkPending`)) out.linkPending = true
  return out
}

function v022ReadIdFor(type: V022RecordType, id: unknown): string {
  if (type === 'profile') {
    if (id !== 'profile') throw new SchemaError('id', 'expected profile')
    return id
  }
  if (type === 'site') {
    if (id !== 'site') throw new SchemaError('id', 'expected site')
    return id
  }
  return readHex(id, 'id', type === 'retired' || type === 'guest' ? 32 : 16)
}

function v022ToList(id: string, data: Record<string, unknown>): { list: Record<string, unknown>; prev: string[] } {
  const { keys, prev, ...rest } = data
  if (!isObject(keys)) throw new SchemaError('list.keys', 'expected keys')
  const list = v022ParseSharedList({ ...rest, id, ownerSecretKey: keys.ownerSecretKey, listSecret: keys.listSecret }, 'list')
  const topics = prev === undefined ? [] : readArray(prev, 'list.prev', V022_MAX_PREV).map((t, i) => readHex(t, `list.prev[${i}]`, 32))
  return { list, prev: topics }
}

function v022CheckState(type: V022RecordType, id: string, s: V022State): void {
  if (s.del) {
    if (Object.keys(s.data).length > 0 || Object.keys(s.f).length > 0) throw new SchemaError('record', 'a deleted record has no fields')
    return
  }
  switch (type) {
    case 'wish':
      parseItem({ ...s.data, id }, 'wish')
      return
    case 'list': {
      const { list, prev } = v022ToList(id, s.data)
      if (prev.includes(topicForSecret(list.listSecret as string))) throw new SchemaError('list.prev', 'holds the current topic')
      return
    }
    default:
      // Not sent in this test (category, profile, ...): their 0.2.2 checks are not copied.
      return
  }
}

function v022ParseRecordPayload(value: unknown, now: number): V022Accepted['payload'] {
  if (!isObject(value) || value.v !== 1) return null
  if (value.type === 'account') {
    const at = value.retiredAt
    if (value.id !== 'status' || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return null
    return { v: 1, type: 'account', id: 'status', retiredAt: at }
  }
  const type = value.type
  if (typeof type !== 'string' || !(V022_RECORD_TYPES as readonly string[]).includes(type)) return null
  const t = type as V022RecordType
  try {
    const id = v022ReadIdFor(t, value.id)
    const maxMs = now + V022_STAMP_FUTURE_MS
    if (!isObject(value.data) || !isObject(value.f)) return null
    const allowed = V022_RECORD_FIELDS[t]
    const f: Record<string, V022Stamp> = {}
    for (const [k, st] of Object.entries(value.f)) {
      if (!allowed.includes(k) || !v022IsStamp(st, maxMs)) return null
      f[k] = [st[0], st[1]]
    }
    for (const k of Object.keys(value.data)) if (!(k in f)) return null
    const state: V022State = { data: v022Clean(value.data), f }
    if (value.del !== undefined) {
      if (!v022IsStamp(value.del, maxMs)) return null
      state.del = [value.del[0], value.del[1]]
    }
    v022CheckState(t, id, state)
    return { v: 1, type: t, id, ...state }
  } catch (e) {
    if (e instanceof SchemaError) return null
    throw e
  }
}

function v022AccountSlot(keys: Pick<AccountKeys, 'topic' | 'slotKey'>, type: string, id: string): string {
  return `hippo-acct:${keys.topic}:${recordSlotId(keys.slotKey, type, id)}`
}

function v022AcceptAccountEvent(raw: unknown, keys: AccountKeys, now: number): V022Accepted | null {
  const event = sanitizeEvent(raw)
  if (!event || event.kind !== HIPPO_KIND || event.pubkey !== keys.pubkey) return null
  const t = event.tags.filter((x) => x[0] === 't')
  const ds = event.tags.filter((x) => x[0] === 'd')
  if (t.length !== 1 || t[0]?.[1] !== keys.topic || ds.length !== 1) return null
  const d = ds[0]?.[1] ?? ''
  if (!new RegExp(`^hippo-acct:${keys.topic}:[0-9a-f]{32}$`).test(d)) return null
  if (event.tags.filter((x) => x[0] === 'expiration').length > 1 || isExpired(event, now)) return null
  if (event.content.length > LIMITS.content) return null
  if (!verifyEvent(event)) return null
  const exp = expirationOf(event)
  const base = { d, id: event.id, createdAt: event.created_at, ...(exp !== undefined ? { expiresAt: exp } : {}) }
  if (event.content === '') return { ...base, payload: null }
  const payload = v022ParseRecordPayload(decryptJson(keys.contentKey, event.content, d), now)
  if (!payload || v022AccountSlot(keys, payload.type, payload.id) !== d) return null
  return { ...base, payload }
}

/** 0.2.2's sync.ts: the newest accepted event per slot. A slot whose events are all refused is not in `bySlot`. */
function v022NewestPerSlot(raw: readonly unknown[], keys: AccountKeys, now: number): Map<string, V022Accepted> {
  const bySlot = new Map<string, V022Accepted>()
  for (const r of raw) {
    const a = v022AcceptAccountEvent(r, keys, now)
    if (!a) continue
    if (a.payload?.type === 'account') continue
    const cur = bySlot.get(a.d)
    if (!cur || a.createdAt > cur.createdAt || (a.createdAt === cur.createdAt && a.id < cur.id)) bySlot.set(a.d, a)
  }
  return bySlot
}

// =====================================================================================================
// END OF THE 0.2.2 COPY
// =====================================================================================================

const FAST = { fetchTimeoutMs: 60 }

describe('a device on 0.2.2 on the same account', () => {
  it('takes every list record this version writes (the wishlist too) and ignores the rule records', async () => {
    const network = new MemoryNetwork()
    const a = testDevice(network, testClock(), 'a')
    const secret = await ensureAccount(a)
    const keys = deriveAccountKeys(secret)
    const books = await createCategory(a.db, 'Books')
    const novel = await createItem(a.db, { title: 'Novel', categoryIds: [books.id] }, a.now())
    await createItem(a.db, { title: 'Kite' }, a.now())
    const main = await ensureMainList(a)
    await removeWishFromList(a, main.id, novel.id)
    await publishList(a, main.id)
    const reading = await createSharedList(a, { name: 'Reading', scope: 'categories', includeCategoryIds: [books.id], inWishlist: true })
    const picked = await createSharedList(a, { name: 'Picked', itemIds: [novel.id] })
    expect((await runAccountSync(a, { ...FAST, fetch: 'full' })).pending).toBe(false)

    const events = network.store.query({ kinds: [HIPPO_KIND], authors: [keys.pubkey] })
    const bySlot = v022NewestPerSlot(events, keys, a.now())
    const lists = await a.db.sharedLists.toArray()
    expect(lists).toHaveLength(3)
    for (const l of lists) {
      // Accepted by 0.2.2, as an ordinary list with its resolved wishes, status and keys.
      const got = bySlot.get(v022AccountSlot(keys, 'list', l.id))
      expect(got?.payload).toMatchObject({ type: 'list', id: l.id })
      const record = (got!.payload as V022Payload).data
      const asV022 = v022ToList(l.id, record).list
      expect(asV022).toMatchObject({ itemIds: l.itemIds, status: l.status, ownerSecretKey: l.ownerSecretKey, listSecret: l.listSecret })
      // Byte for byte what 0.2.2 itself writes for the same list.
      const { main: _m, scope: _s, includeCategoryIds: _i, excludeCategoryIds: _e, addedItemIds: _a, leftOutItemIds: _o, inWishlist: _w, ...plain } = l
      expect(stableStringify(record)).toBe(stableStringify(v022ProjectList(plain, [])))
      expect(stableStringify(projectList(l, []))).toBe(stableStringify(v022ProjectList(plain, [])))
      // The rule record is on the relays, and 0.2.2 refuses it like any type it does not know: it
      // never holds that slot, so it never deletes it, sends it again or treats it as lost.
      const ruleSlot = v022AccountSlot(keys, 'rule', l.id)
      expect(events.some((e) => e.tags.some((t) => t[0] === 'd' && t[1] === ruleSlot))).toBe(true)
      expect(bySlot.has(ruleSlot)).toBe(false)
      const ruleEvent = events.find((e) => e.tags.some((t) => t[0] === 'd' && t[1] === ruleSlot))!
      expect(v022AcceptAccountEvent(ruleEvent, keys, a.now())).toBeNull()
    }
    // Nothing this version wrote is refused by 0.2.2 except the rule records.
    const refused = events.filter((e) => v022AcceptAccountEvent(e, keys, a.now()) === null)
    expect(refused).toHaveLength(lists.length)
    expect(new Set([reading.id, picked.id, main.id]).size).toBe(3)
  })
})

describe('the largest records still sync', () => {
  const keys = deriveAccountKeys(bytesToHex(randomBytes(16)))
  const ids = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i.toString(16).padStart(32 - tag.length, '0')}`)
  // A character JSON writes as six bytes (\u0001): the longest text a field can hold.
  const worst = (n: number) => '\u0001'.repeat(n)
  const device = 'f'.repeat(32)
  const stamp: [number, string] = [Number.MAX_SAFE_INTEGER, device]
  const payloadOf = (type: 'list' | 'rule', id: string, data: Record<string, unknown>): RecordPayload => ({
    v: 1,
    type,
    id,
    data,
    f: Object.fromEntries(Object.keys(data).map((k) => [k, stamp])),
  })

  it('a list record with every field at its limit builds an event', () => {
    const relays = Array.from({ length: LIMITS.relays }, (_, i) => {
      const base = `wss://relay${i}.example.com/`
      return base + 'p'.repeat(LIMITS.relayUrl - base.length)
    })
    const list: SharedList = {
      id: randomId(),
      name: worst(LIMITS.name),
      message: worst(LIMITS.message),
      eventDate: '2026-12-24',
      itemIds: ids(LIMITS.itemIds, 'a'),
      showPrices: true,
      showNotes: true,
      ownerSecretKey: '1'.repeat(64),
      listSecret: 'f'.repeat(64),
      relays,
      status: 'unpublished',
      createdAt: Number.MAX_SAFE_INTEGER,
      updatedAt: Number.MAX_SAFE_INTEGER,
      publishedAt: Number.MAX_SAFE_INTEGER,
      syncPending: true,
      linkPending: true,
    }
    // Every rotation this list ever had: a device writes the newest of them.
    const data = projectList(list, ids(500, 'b'))
    expect((data.prev as string[]).length).toBeLessThan(500)
    expect(buildRecordEvent(keys, payloadOf('list', list.id, data), 1_800_000_000)).not.toBeNull()
  })

  it('a rule record with every field at its limit builds an event', () => {
    const rule = projectRule({
      main: true,
      scope: 'categories',
      includeCategoryIds: ids(LIMITS.categories, 'c'),
      excludeCategoryIds: ids(LIMITS.categories, 'd'),
      addedItemIds: ids(LIMITS.ruleIds, 'e'),
      leftOutItemIds: ids(LIMITS.ruleIds, 'f'),
      inWishlist: true,
    } as SharedList)
    expect(buildRecordEvent(keys, payloadOf('rule', randomId(), rule), 1_800_000_000)).not.toBeNull()
  })
})
