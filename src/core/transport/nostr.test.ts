// @vitest-environment node
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
// Renamed: the `use` prefix makes the React hooks lint rule treat it as a hook.
import { useWebSocketImplementation as setWebSocketImplementation } from 'nostr-tools/pool'
import WebSocket from 'ws'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomId } from '../crypto/bytes.ts'
import { publicKeyOf } from '../crypto/keys.ts'
import { openDb } from '../db/schema.ts'
import { addGuestListFromLink, openGuestList } from '../services/giver-lists.ts'
import { buildShareLink, createSharedList, publishList, repairOwnerList, sharedItemIdFor } from '../services/owner-lists.ts'
import type { CoreDeps } from '../services/deps.ts'
import { createItem } from '../services/wishlist.ts'
import { startMockRelay, type MockRelay } from '../testing/mock-relay.ts'
import { waitFor } from '../testing/fixtures.ts'
import { collectEvents } from './collect.ts'
import { NostrTransport, createNostrTransportProvider } from './nostr.ts'
import type { EoseInfo, NostrEvent } from './types.ts'

// Nothing listens on port 1; connections are refused immediately.
const DEAD = 'ws://127.0.0.1:1'

let relay: MockRelay
const transports: NostrTransport[] = []

// Node's built-in WebSocket re-fires `error` synchronously when nostr-tools
// calls close() from its onerror handler on a refused connection, which
// recurses until the stack overflows. Browsers do not do this; under Node we
// use the `ws` client instead.
setWebSocketImplementation(WebSocket)

beforeAll(async () => {
  relay = await startMockRelay()
})
afterAll(async () => {
  await relay.close()
})
afterEach(() => {
  for (const t of transports.splice(0)) t.close()
  relay.clear()
  relay.setMaxLimit(undefined)
  relay.setIgnoreUntil(false)
})

function transport(relays: string[]): NostrTransport {
  const t = new NostrTransport(relays, { publishTimeoutMs: 2000, fetchTimeoutMs: 2000, eoseTimeoutMs: 2000 })
  transports.push(t)
  return t
}

const sk = generateSecretKey()
function event(d: string, createdAt: number, content = 'hello', topic = 'topic-a'): NostrEvent {
  return finalizeEvent({ kind: 30078, created_at: createdAt, tags: [['d', d], ['t', topic]], content }, sk)
}

describe('NostrTransport against the mock relay', () => {
  it('publishes, fetches and reports per relay', async () => {
    const t = transport([relay.url])
    const e = event('slot-1', 1000)
    const r = await t.publish(e)
    expect(r).toEqual({ ok: true, relays: [{ relay: relay.url, ok: true, message: '' }] })
    const got = await t.fetch({ kinds: [30078], '#t': ['topic-a'] })
    expect(got.map((x) => x.id)).toEqual([e.id])
  })

  it('subscribes: stored events, EOSE, then live events', async () => {
    const t = transport([relay.url])
    const stored = event('slot-1', 1000)
    await t.publish(stored)
    const seen: string[] = []
    let eose: EoseInfo | undefined
    const unsub = t.subscribe({ kinds: [30078], '#t': ['topic-a'] }, (e) => seen.push(e.id), (info) => (eose = info))
    await waitFor(() => eose !== undefined)
    expect(eose).toMatchObject({ relaysReached: 1, relaysAnswered: 1, relaysTotal: 1 })
    expect(seen).toEqual([stored.id])
    const live = event('slot-2', 1001)
    await t.publish(live)
    await waitFor(() => seen.length === 2)
    expect(seen[1]).toBe(live.id)
    unsub()
    await t.publish(event('slot-3', 1002))
    await new Promise((r) => setTimeout(r, 100))
    expect(seen).toHaveLength(2)
  })

  it('replaces addressable events by created_at; older never replaces newer', async () => {
    const t = transport([relay.url])
    const v1 = event('slot', 1000, 'v1')
    const v2 = event('slot', 2000, 'v2')
    await t.publish(v1)
    await t.publish(v2)
    expect((await t.fetch({ '#d': ['slot'] })).map((e) => e.content)).toEqual(['v2'])
    const stale = await t.publish(event('slot', 1500, 'stale'))
    expect(stale.ok).toBe(true)
    expect((await t.fetch({ '#d': ['slot'] })).map((e) => e.content)).toEqual(['v2'])
    expect(relay.events).toHaveLength(1)
  })

  it('honours authors, since and limit filters', async () => {
    const t = transport([relay.url])
    await t.publish(event('a', 1000))
    await t.publish(event('b', 2000))
    await t.publish(event('c', 3000))
    const other = finalizeEvent({ kind: 30078, created_at: 4000, tags: [['d', 'x'], ['t', 'topic-a']], content: '' }, generateSecretKey())
    await t.publish(other)
    const me = publicKeyOf(Buffer.from(sk).toString('hex'))
    expect(await t.fetch({ authors: [me] })).toHaveLength(3)
    expect((await t.fetch({ authors: [me], since: 2000 })).map((e) => e.created_at).sort()).toEqual([2000, 3000])
    expect((await t.fetch({ '#t': ['topic-a'], limit: 2 })).map((e) => e.created_at).sort()).toEqual([3000, 4000])
  })

  it('rejects forged events', async () => {
    const t = transport([relay.url])
    const e = event('slot', 1000)
    const r = await t.publish({ ...e, content: 'tampered' })
    expect(r.ok).toBe(false)
    expect(r.relays[0]?.message).toMatch(/invalid/)
    expect(relay.events).toHaveLength(0)
  })

  it('says what each relay sent before its EOSE, and nothing after', async () => {
    const second = await startMockRelay()
    try {
      const both = transport([relay.url, second.url])
      const onlyFirst = transport([relay.url])
      const e1 = event('slot-1', 1000)
      const e2 = event('slot-2', 2000)
      await both.publish(e1)
      await onlyFirst.publish(e2)
      let eose: EoseInfo | undefined
      const unsub = both.subscribe({ kinds: [30078], '#t': ['topic-a'] }, () => undefined, (info) => (eose = info))
      await waitFor(() => eose !== undefined)
      const by = new Map((eose?.answers ?? []).map((a) => [a.relay, a]))
      expect([...(by.get(relay.url)?.ids ?? [])].sort()).toEqual([e1.id, e2.id].sort())
      expect(by.get(relay.url)?.oldest).toBe(1000)
      expect([...(by.get(second.url)?.ids ?? [])]).toEqual([e1.id])
      // A live event after EOSE is not added to an answer.
      await both.publish(event('slot-3', 3000))
      await new Promise((r) => setTimeout(r, 50))
      expect(by.get(second.url)?.ids.size).toBe(1)
      unsub()
    } finally {
      await second.close()
    }
  })

  /** The requests for topic-a the relay received since `from` (the count of filters before). */
  const topicRequests = (r: MockRelay, from: number) => r.filters.slice(from).filter((f) => f['#t']?.[0] === 'topic-a')

  /** `n` events in one topic, a few per second (fewer than a page shares one `created_at`), published to every given transport's relays. */
  async function publishMany(t: NostrTransport, n: number, start = 10_000): Promise<NostrEvent[]> {
    const out = Array.from({ length: n }, (_, i) => event(`slot-${i}`, start + Math.floor(i / 3)))
    for (let i = 0; i < out.length; i += 25) {
      const results = await Promise.all(out.slice(i, i + 25).map((e) => t.publish(e)))
      expect(results.every((r) => r.ok)).toBe(true)
    }
    return out
  }

  it('pages past a relay that caps its answers, until it has sent everything', async () => {
    const second = await startMockRelay(0, { maxLimit: 500 })
    try {
      relay.setMaxLimit(100)
      const t = transport([relay.url, second.url])
      const all = await publishMany(t, 260)
      const ids = all.map((e) => e.id).sort()
      const from = relay.filters.length
      const got = await collectEvents(t, { kinds: [30078], '#t': ['topic-a'] }, 2000)
      expect(got.events.map((e) => e.id).sort()).toEqual(ids)
      expect(got.truncated).toBe(false)
      const by = new Map(got.answers.map((a) => [a.relay, a]))
      for (const url of [relay.url, second.url]) {
        expect(by.get(url)).toMatchObject({ complete: true, oldest: 10_000 })
        expect([...(by.get(url)?.ids ?? [])].sort()).toEqual(ids)
      }
      // The capped relay was asked for older pages, each from the oldest event it had sent.
      const pages = topicRequests(relay, from)
      expect(pages.length).toBeGreaterThanOrEqual(3)
      expect(pages[0]?.until).toBeUndefined()
      expect(pages.slice(1).every((f) => typeof f.until === 'number')).toBe(true)
      // `fetch` reads the same way.
      expect((await t.fetch({ kinds: [30078], '#t': ['topic-a'] })).map((e) => e.id).sort()).toEqual(ids)
    } finally {
      await second.close()
    }
  })

  it('stops paging a relay that repeats the same page, and says its answer is incomplete', async () => {
    relay.setMaxLimit(100)
    relay.setIgnoreUntil(true)
    const t = transport([relay.url])
    const all = await publishMany(t, 250)
    const from = relay.filters.length
    const started = Date.now()
    const got = await collectEvents(t, { kinds: [30078], '#t': ['topic-a'] }, 2000)
    expect(Date.now() - started).toBeLessThan(1500)
    expect(got.events).toHaveLength(100)
    const newest = all.slice(-100).map((e) => e.id).sort()
    expect(got.events.map((e) => e.id).sort()).toEqual(newest)
    expect(got.answers).toHaveLength(1)
    expect(got.answers[0]).toMatchObject({ relay: relay.url, complete: false, oldest: all[150]?.created_at })
    expect(topicRequests(relay, from)).toHaveLength(2)
  })

  it('stops paging at the caller bound', async () => {
    relay.setMaxLimit(100)
    const t = transport([relay.url])
    await publishMany(t, 260)
    const from = relay.filters.length
    const got = await collectEvents(t, { kinds: [30078], '#t': ['topic-a'] }, 2000, 150)
    expect(got.events).toHaveLength(150)
    expect(got.truncated).toBe(true)
    expect(got.answers[0]?.complete).toBe(false)
    expect(topicRequests(relay, from)).toHaveLength(2)
  })

  it('does not page a live subscription', async () => {
    relay.setMaxLimit(100)
    const t = transport([relay.url])
    await publishMany(t, 150)
    const from = relay.filters.length
    const seen: string[] = []
    let eose: EoseInfo | undefined
    const unsub = t.subscribe({ kinds: [30078], '#t': ['topic-a'] }, (e) => seen.push(e.id), (info) => (eose = info))
    await waitFor(() => eose !== undefined)
    expect(seen).toHaveLength(100)
    expect(eose?.answers?.[0]?.complete).toBeUndefined()
    expect(topicRequests(relay, from)).toHaveLength(1)
    // Still live after its EOSE.
    await t.publish(event('slot-live', 20_000))
    await waitFor(() => seen.length === 101)
    unsub()
  })

  it('tolerates a dead relay in the list', async () => {
    const t = transport([DEAD, relay.url])
    const e = event('slot', 1000)
    const r = await t.publish(e)
    expect(r.ok).toBe(true)
    expect(r.relays.map((x) => [x.relay, x.ok])).toEqual([
      [DEAD, false],
      [relay.url, true],
    ])
    expect(r.relays[0]?.message).toBeTruthy()
    expect((await t.fetch({ '#d': ['slot'] })).map((x) => x.id)).toEqual([e.id])
    let eose: EoseInfo | undefined
    const unsub = t.subscribe({ '#d': ['slot'] }, () => undefined, (info) => (eose = info))
    await waitFor(() => eose !== undefined)
    expect(eose).toMatchObject({ relaysReached: 1, relaysAnswered: 1, relaysTotal: 2 })
    unsub()
  })

  it('does not count a relay that accepts the connection but never answers', async () => {
    const t = transport([relay.url])
    relay.silence()
    try {
      let eose: EoseInfo | undefined
      const unsub = t.subscribe({ '#d': ['slot'] }, () => undefined, (info) => (eose = info))
      await waitFor(() => eose !== undefined, 5000)
      expect(eose).toEqual({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1, answers: [] })
      unsub()
    } finally {
      relay.speak()
    }
  })

  it('reports failure without throwing when every relay is dead', async () => {
    const t = transport([DEAD])
    const r = await t.publish(event('slot', 1000))
    expect(r.ok).toBe(false)
    expect(await t.fetch({ '#d': ['slot'] }, { timeoutMs: 1000 })).toEqual([])
    let eose: EoseInfo | undefined
    t.subscribe({ '#d': ['slot'] }, () => undefined, (info) => (eose = info))
    await waitFor(() => eose !== undefined, 5000)
    expect(eose?.relaysReached).toBe(0)
  })

  it('runs the owner and giver flow over real sockets; owner REQs always carry authors', async () => {
    const { provider, close } = createNostrTransportProvider({ publishTimeoutMs: 2000, fetchTimeoutMs: 2000, eoseTimeoutMs: 2000 })
    try {
      const now = () => Date.now()
      // Loopback relays cannot appear in lists or links; route every relay set
      // to the mock relay the way the developer override does.
      const forced = () => provider([relay.url])
      const ownerDeps: CoreDeps = { db: openDb(`hippo-test-${randomId()}`), transports: forced, now }
      const item = await createItem(ownerDeps.db, { title: 'Hippo' })
      const list = await createSharedList(ownerDeps, { name: 'Zoo', itemIds: [item.id] })
      expect((await publishList(ownerDeps, list.id)).ok).toBe(true)
      const link = buildShareLink(list, 'http://localhost:5173/')

      const giverDeps: CoreDeps = { db: openDb(`hippo-test-${randomId()}`), transports: forced, now }
      const guest = await addGuestListFromLink(giverDeps, link)
      const session = await openGuestList(giverDeps, guest.topic, { eoseTimeoutMs: 3000 })
      await session.start()
      await waitFor(() => session.getSnapshot().status === 'live' && session.getSnapshot().items.length === 1)
      const { result } = await session.claim(sharedItemIdFor(list, item.id))
      expect(result.ok).toBe(true)
      await waitFor(() => session.getSnapshot().items[0]?.state.status === 'claimed')
      session.stop()

      const before = relay.filters.length
      await repairOwnerList(ownerDeps, list.id)
      const ownerFilters = relay.filters.slice(before)
      expect(ownerFilters.length).toBeGreaterThan(0)
      for (const f of ownerFilters) expect(f.authors).toEqual([publicKeyOf(list.ownerSecretKey)])
      expect((await ownerDeps.db.events.toArray()).every((r) => r.event.pubkey === publicKeyOf(list.ownerSecretKey))).toBe(true)
    } finally {
      close()
    }
  })
})
