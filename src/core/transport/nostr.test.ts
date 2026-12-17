// @vitest-environment node
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
// Renamed: the `use` prefix makes the React hooks lint rule treat it as a hook.
import { SimplePool, useWebSocketImplementation as setWebSocketImplementation } from 'nostr-tools/pool'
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
import { NostrTransport, createNostrTransportProvider, lastSendAnswerAt, openPublishes } from './nostr.ts'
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

  it('says once that a whole answer is here: when the first relay that holds something has sent it, before the others are done', async () => {
    const empty = await startMockRelay()
    const slow = await startMockRelay()
    try {
      // Only the first relay and the slow one hold the events.
      await transport([relay.url, slow.url]).publish(event('slot-1', 1000))
      slow.setLatency(600)
      const all = transport([empty.url, relay.url, slow.url])
      const order: string[] = []
      const unsub = all.subscribe(
        { kinds: [30078], '#t': ['topic-a'] },
        () => order.push('event'),
        () => order.push('eose'),
        () => order.push('stored'),
      )
      await waitFor(() => order.includes('stored'))
      // The relay with nothing answered too, and that was no answer of this kind; the slow one is still out.
      expect(order).toEqual(['event', 'stored'])
      await waitFor(() => order.includes('eose'), 3000)
      expect(order).toEqual(['event', 'stored', 'eose'])
      unsub()
    } finally {
      slow.setLatency(0)
      await empty.close()
      await slow.close()
    }
  })

  it('says nothing of a whole answer when no relay holds anything', async () => {
    const t = transport([relay.url])
    const order: string[] = []
    const unsub = t.subscribe({ '#d': ['nothing-here'] }, () => undefined, () => order.push('eose'), () => order.push('stored'))
    await waitFor(() => order.includes('eose'))
    expect(order).toEqual(['eose'])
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

  it('a relay whose answer comes after the wait for it is over is reported then, once, on the subscription that stayed open', async () => {
    const t = new NostrTransport([relay.url], { publishTimeoutMs: 2000, fetchTimeoutMs: 2000, eoseTimeoutMs: 300 })
    try {
      await t.publish(event('slow-1', 3000, 'hello', 'topic-slow'))
      relay.setLatency(700)
      const got: string[] = []
      let eose: { relaysReached: number; relaysAnswered: number } | undefined
      let late = 0
      let stored = 0
      const began = Date.now()
      let lateAt = 0
      t.subscribe(
        { kinds: [30078], '#t': ['topic-slow'] },
        (e) => got.push(e.id),
        (info) => (eose = info),
        () => stored++,
        () => {
          late++
          lateAt = Date.now() - began
        },
      )
      await waitFor(() => eose !== undefined, 2000)
      // Reached, and silent so far.
      expect(eose).toMatchObject({ relaysReached: 1, relaysAnswered: 0 })
      expect(late).toBe(0)
      await waitFor(() => late === 1, 3000)
      expect(lateAt).toBeGreaterThan(500)
      expect(got).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(late).toBe(1)
    } finally {
      relay.setLatency(0)
      t.close()
    }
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

  it('a question says whether any relay answered it: nothing from a relay that answers is an answer, nothing from a silent or a dead one is not', async () => {
    const filter = { '#d': ['nothing-here'] }
    // A relay that holds nothing says so: that is an answer.
    expect(await transport([relay.url]).fetchAnswered(filter)).toEqual({ events: [], answered: true })
    // No relay can be reached: nothing was heard.
    expect(await transport([DEAD]).fetchAnswered(filter, { timeoutMs: 400 })).toEqual({ events: [], answered: false })
    // One answers, one is dead: heard.
    const e = event('slot', 1000)
    const both = transport([DEAD, relay.url])
    await both.publish(e)
    expect(await both.fetchAnswered({ '#d': ['slot'] })).toMatchObject({ events: [{ id: e.id }], answered: true })
    // The relay takes the question and says nothing until the time is up: nothing was heard.
    const silent = transport([relay.url])
    relay.silence()
    try {
      expect(await silent.fetchAnswered({ '#d': ['slot'] }, { timeoutMs: 400 })).toEqual({ events: [], answered: false })
    } finally {
      relay.speak()
    }
  })

  it('ends a send when its connection is lost before the answer, and the next send opens a new one', async () => {
    const t = transport([relay.url])
    expect((await t.publish(event('warm', 1000))).ok).toBe(true)
    // The relay takes its time to answer, and the connection drops meanwhile.
    relay.setLatency(1500)
    const e = event('slot', 1001)
    const began = Date.now()
    const sending = t.publish(e)
    try {
      await new Promise((resolve) => setTimeout(resolve, 100))
      relay.pause()
      const r = await sending
      expect(r.ok).toBe(false)
      expect(r.relays[0]?.message).toBe('connection lost')
      // Not after the time a send may take (2 s here): the answer cannot come any more.
      expect(Date.now() - began).toBeLessThan(1000)
    } finally {
      relay.setLatency(0)
      relay.resume()
    }
    expect((await t.publish(e)).ok).toBe(true)
  })

  it('a send that ended with its connection does not end the retry of the same event', async () => {
    const pool = new SimplePool({ enableReconnect: true })
    // The relay's answer is listened for for 1.2 s here; the relay answers after 0.8 s.
    const t = new NostrTransport([relay.url], { pool, publishTimeoutMs: 700, lateAnswerMs: 1200 })
    try {
      expect((await t.publish(event('warm', 1000))).ok).toBe(true)
      const lib = await pool.ensureRelay(relay.url)
      // The library's record of open sends is not in its public types: this fails if it moves.
      expect(openPublishes(lib)).toBeInstanceOf(Map)
      relay.setLatency(800)
      const e = event('slot', 1001)
      const began = Date.now()
      const first = t.publish(e)
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(openPublishes(lib)?.has(e.id)).toBe(true)
      relay.pause()
      expect((await first).relays[0]?.message).toBe('connection lost')
      expect(openPublishes(lib)?.has(e.id)).toBe(false)
      relay.resume()
      // The retry: the same event, sent anew, and answered after the first send's time would
      // have run out (1.2 s from the start).
      relay.setLatency(1000)
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, 500 - (Date.now() - began))))
      const again = await t.publish(e)
      expect(Date.now() - began).toBeGreaterThan(1300)
      // (The relay may have stored the first one before the connection went: either way it has it.)
      expect(again.relays.map((r) => r.ok)).toEqual([true])
    } finally {
      relay.setLatency(0)
      relay.speak()
      relay.resume()
      t.close()
      pool.destroy()
    }
  })

  it('the retry of an event whose first send gave up at its time limit joins that send, and hears its answer', async () => {
    const pool = new SimplePool({ enableReconnect: true })
    const t = new NostrTransport([relay.url], { pool, publishTimeoutMs: 500, lateAnswerMs: 5000 })
    try {
      expect((await t.publish(event('warm', 1000))).ok).toBe(true)
      const lib = await pool.ensureRelay(relay.url)
      // The relay answers 1.6 s after it is asked; a send gives up after 1 s.
      relay.setLatency(1600)
      const e = event('slot', 1002)
      const began = Date.now()
      expect((await t.publish(e)).relays[0]?.message).toBe('publish timed out')
      expect(Date.now() - began).toBeLessThan(1400)
      // The event is still on its way, and the retry does not send it a second time: the
      // library has one record per event, and a second send would replace the first one's.
      const record = openPublishes(lib)?.get(e.id)
      expect(record).toBeDefined()
      const again = t.publish(e)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(openPublishes(lib)?.get(e.id)).toBe(record)
      expect((await again).relays.map((r) => r.ok)).toEqual([true])
      // Answered when the first send's answer came, not a whole latency after the retry began.
      expect(Date.now() - began).toBeLessThan(2100)
      expect(openPublishes(lib)?.has(e.id)).toBe(false)
    } finally {
      relay.setLatency(0)
      t.close()
      pool.destroy()
    }
  })

  it('an answer that comes after every send gave up is kept for the next send of that event, once', async () => {
    const pool = new SimplePool({ enableReconnect: true })
    const t = new NostrTransport([relay.url], { pool, publishTimeoutMs: 500, lateAnswerMs: 5000 })
    try {
      expect((await t.publish(event('warm', 1000))).ok).toBe(true)
      relay.setLatency(1500)
      const e = event('slot', 1003)
      const sent = Date.now()
      expect((await t.publish(e)).relays[0]?.message).toBe('publish timed out')
      // No relay has answered since that send began: for all it knows, they are silent.
      expect(lastSendAnswerAt()).toBeLessThan(sent)
      // The answer arrives while nothing waits for it. The relay then goes slower still.
      await waitFor(() => relay.events.some((x) => x.id === e.id), 3000)
      await new Promise((resolve) => setTimeout(resolve, 700))
      // A relay answered after the send began: the relays answer, only slowly.
      expect(lastSendAnswerAt()).toBeGreaterThanOrEqual(sent)
      relay.setLatency(3000)
      const began = Date.now()
      expect((await t.publish(e)).relays.map((r) => r.ok)).toEqual([true])
      expect(Date.now() - began).toBeLessThan(200)
      // Only that once: a send after it is sent to the relay like any other.
      relay.setLatency(300)
      const later = Date.now()
      expect((await t.publish(e)).ok).toBe(true)
      expect(Date.now() - later).toBeGreaterThan(250)
    } finally {
      relay.setLatency(0)
      t.close()
      pool.destroy()
    }
  })

  it('while the device says it is offline a send gives up at once, is still tried, and its late answer is taken', async () => {
    const pool = new SimplePool({ enableReconnect: true })
    let offline = false
    const t = new NostrTransport([relay.url], { pool, publishTimeoutMs: 4000, lateAnswerMs: 8000, offline: () => offline, offlineTimeoutMs: 300 })
    try {
      expect((await t.publish(event('warm', 1000))).ok).toBe(true)
      // The device says it is offline. It is wrong: the relay is there, and only slow.
      offline = true
      relay.setLatency(800)
      const e = event('slot', 1005)
      const began = Date.now()
      const first = await t.publish(e)
      expect(first.ok).toBe(false)
      expect(first.relays[0]?.message).toBe('offline')
      expect(Date.now() - began).toBeLessThan(700)
      // The event went out all the same, and the next send of it hears the answer.
      await waitFor(() => relay.events.some((x) => x.id === e.id), 3000)
      await new Promise((resolve) => setTimeout(resolve, 900))
      const again = Date.now()
      expect((await t.publish(e)).ok).toBe(true)
      expect(Date.now() - again).toBeLessThan(200)
      // Back online, a send has its full time again.
      offline = false
      relay.setLatency(600)
      expect((await t.publish(event('slot', 1006))).ok).toBe(true)
    } finally {
      relay.setLatency(0)
      t.close()
      pool.destroy()
    }
  })

  it('after one send has waited out the offline limit, the next ones give up at once for a while', async () => {
    const pool = new SimplePool({ enableReconnect: true })
    let offline = false
    const t = new NostrTransport([relay.url], { pool, publishTimeoutMs: 4000, lateAnswerMs: 8000, offline: () => offline, offlineTimeoutMs: 300, offlineKnownMs: 1000 })
    try {
      expect((await t.publish(event('warm', 2000))).ok).toBe(true)
      offline = true
      relay.setLatency(700)
      // An action that makes four sends in a row: one wait, not four.
      const began = Date.now()
      expect((await t.publish(event('a', 2001))).relays[0]?.message).toBe('offline')
      expect(Date.now() - began).toBeGreaterThan(250)
      const row = Date.now()
      for (const d of ['b', 'c', 'd']) expect((await t.publish(event(d, 2002))).relays[0]?.message).toBe('offline')
      expect(Date.now() - row).toBeLessThan(200)
      // They went out all the same.
      await waitFor(() => ['b', 'c', 'd'].every((d) => relay.events.some((x) => x.tags.some((tag) => tag[0] === 'd' && tag[1] === d))), 3000)
      // Later, a send is given its time again (the device's word may have become wrong), and the
      // ones after it are again answered at once.
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const later = Date.now()
      expect((await t.publish(event('e', 2003))).relays[0]?.message).toBe('offline')
      expect(Date.now() - later).toBeGreaterThan(250)
      const next = Date.now()
      expect((await t.publish(event('e2', 2003))).relays[0]?.message).toBe('offline')
      expect(Date.now() - next).toBeLessThan(150)
      // A relay that answers within the limit is heard, whatever the device says.
      relay.setLatency(0)
      await new Promise((resolve) => setTimeout(resolve, 1100))
      expect((await t.publish(event('f', 2004))).ok).toBe(true)
      relay.setLatency(150)
      expect((await t.publish(event('g', 2005))).ok).toBe(true)
    } finally {
      relay.setLatency(0)
      t.close()
      pool.destroy()
    }
  })

  it("gives a send its own time, not the library's shorter one", async () => {
    // The library ends a send after 4.4 s by itself; a relay that takes 5 s is still in time here.
    const t = new NostrTransport([relay.url], { publishTimeoutMs: 6000 })
    transports.push(t)
    try {
      expect((await t.publish(event('warm', 1000))).ok).toBe(true)
      relay.setLatency(5000)
      expect((await t.publish(event('slot', 1004))).ok).toBe(true)
    } finally {
      relay.setLatency(0)
    }
  }, 12_000)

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
