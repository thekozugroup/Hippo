// @vitest-environment node
// A claim is changed one version at a time, and each version is built from the one before it.
// Resends the app decides on (repair, retries, a new nickname) can take seconds, so they must
// never send a copy of a claim read before a change the person made in the meantime.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testClock, testDevice, waitFor, type TestDevice } from '../testing/fixtures.ts'
import { LIMITS } from '../model/limits.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import type { NostrEvent, PublishResult } from '../transport/types.ts'
import { addGuestListFromLink, openGuestList, type GiverListSession } from './giver-lists.ts'
import { buildShareLink, createSharedList, publishList } from './owner-lists.ts'
import { createItem } from './wishlist.ts'

const BASE = 'https://hippo.example/app/'
const DOWN: PublishResult = { ok: false, relays: [{ relay: 'r', ok: false, message: 'down' }] }
const LOST: PublishResult = { ok: false, relays: [{ relay: 'r', ok: false, message: 'publish timed out' }] }
/** Long enough that no retry runs by itself during a test. */
const NEVER = 600_000

const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
  vi.restoreAllMocks()
})

async function setup(wishes: number, retryMs = NEVER, quantity = 1) {
  const network = new MemoryNetwork()
  const clock = testClock()
  const owner = testDevice(network, clock, 'owner')
  const ids: string[] = []
  for (let i = 0; i < wishes; i++) ids.push((await createItem(owner.db, { title: `Wish ${i + 1}`, quantity }, clock.now())).id)
  const list = await createSharedList(owner, { name: 'Birthday', itemIds: ids })
  expect((await publishList(owner, list.id)).ok).toBe(true)
  const device = testDevice(network, clock, 'giver')
  const link = buildShareLink(list, BASE)
  const guest = await addGuestListFromLink(device, link)
  const open = async (on: TestDevice) => {
    const session = await openGuestList(on, guest.topic, { eoseTimeoutMs: 200, retryMs, firstRetryMs: retryMs })
    sessions.push(session)
    await session.start()
    await waitFor(() => session.getSnapshot().status === 'live' && session.getSnapshot().items.length === wishes)
    return session
  }
  const session = await open(device)
  return { network, clock, device, guest, link, open, session, itemIds: session.getSnapshot().items.map((v) => v.item.id) }
}

/**
 * What the relays do with my claims: refuse them, hold the first one sent until `release()`, take
 * them, or take them while the answer never arrives (`lost`). `fail()` refuses the one held.
 */
function relays(device: TestDevice, start: 'down' | 'hold' | 'up' | 'lost') {
  const original = device.transport.publish.bind(device.transport)
  let mode: 'down' | 'hold' | 'up' | 'lost' = start
  let release!: () => void
  let gate = Promise.resolve()
  let held: NostrEvent | undefined
  let failed = false
  const hold = () => {
    held = undefined
    gate = new Promise<void>((resolve) => (release = resolve))
    mode = 'hold'
  }
  if (start === 'hold') hold()
  const publish = vi.spyOn(device.transport, 'publish').mockImplementation(async (event: NostrEvent) => {
    if (mode === 'down') return DOWN
    if (mode === 'lost') {
      await original(event)
      return LOST
    }
    if (mode === 'hold' && !held) {
      held = event
      await gate
      if (failed) return DOWN
    }
    return original(event)
  })
  /** The send that is held fails, and so does every send after it until `up()`. */
  const fail = () => {
    failed = true
    mode = 'down'
    release()
  }
  return { publish, hold, held: () => held, release: () => release(), fail, up: () => (mode = 'up'), down: () => (mode = 'down') }
}

const rows = (session: GiverListSession) => session.getSnapshot().items.flatMap((v) => v.state.rows)
const row = (session: GiverListSession, claimId: string) => rows(session).find((r) => r.claimId === claimId)
/** What the session still counts as waiting to be sent (its retries run for as long as `pending` is not empty). */
const waiting = (session: GiverListSession) => session as unknown as { pending: Set<string>; unsent: Set<string> }
/** Stops what the relays show this session from reaching it (a screen that has not heard yet), until the returned function is called. */
function deaf(session: GiverListSession): () => void {
  const inner = session as unknown as { receive: (e: NostrEvent) => void }
  const receive = inner.receive
  inner.receive = () => undefined
  return () => (inner.receive = receive)
}

describe('GiverListSession: a claim that could not be sent and was then changed', () => {
  it('leaves nothing waiting once the change is sent, and no retry follows', async () => {
    const { device, session, itemIds } = await setup(1, 100)
    const net = relays(device, 'down')
    const fetch = vi.spyOn(device.transport, 'fetch')
    const claimed = await session.claim(itemIds[0]!, 1)
    expect(claimed.result.ok).toBe(false)
    expect(waiting(session).pending.size).toBe(1)

    net.up()
    const bought = await session.markPurchased(claimed.claim.id)
    expect(bought.result.ok).toBe(true)
    expect(session.getSnapshot().pendingClaimIds).toEqual([])
    expect(waiting(session).pending.size).toBe(0)
    expect(waiting(session).unsent.size).toBe(0)

    // A retry that was already scheduled finds nothing to do; none follows it (they come every 100 ms here).
    await new Promise((r) => setTimeout(r, 250))
    const fetched = fetch.mock.calls.length
    const sent = net.publish.mock.calls.length
    await new Promise((r) => setTimeout(r, 400))
    expect(fetch.mock.calls.length).toBe(fetched)
    expect(net.publish.mock.calls.length).toBe(sent)
    expect(row(session, claimed.claim.id)?.status).toBe('purchased')
  })

  it('stops waiting for a version that another device of mine has replaced', async () => {
    const { network, clock, device, guest, open, session, itemIds } = await setup(1)
    const claimed = await session.claim(itemIds[0]!, 1)
    expect(claimed.result.ok).toBe(true)

    // My other device has the same list and the same key.
    const other = testDevice(network, clock, 'giver-2')
    await other.db.guestLists.put(guest)
    const there = await open(other)
    await waitFor(() => row(there, claimed.claim.id) !== undefined)

    // Here the gift is marked as bought, but that cannot be sent.
    const net = relays(device, 'down')
    clock.advance(1000)
    expect((await session.markPurchased(claimed.claim.id)).result.ok).toBe(false)
    expect(waiting(session).pending.size).toBe(1)

    // There it is taken back a little later, and that reaches the relays and this device.
    clock.advance(5000)
    expect((await there.withdraw(claimed.claim.id)).result.ok).toBe(true)
    await waitFor(() => row(session, claimed.claim.id) === undefined)
    expect(waiting(session).pending.size).toBe(0)
    expect(net.publish).toHaveBeenCalledTimes(1)
  })
})

describe('GiverListSession: a repair that is under way', () => {
  it('does not undo a gift marked as bought in the meantime', async () => {
    const { clock, device, session, itemIds } = await setup(2)
    const net = relays(device, 'down')
    const a = await session.claim(itemIds[0]!, 1)
    const b = await session.claim(itemIds[1]!, 1)
    expect(a.result.ok || b.result.ok).toBe(false)

    // The relays are back. The repair sends the first claim, and that send takes a while.
    net.hold()
    clock.advance(60_000)
    const repair = session.repair()
    await waitFor(() => net.held() !== undefined)
    const sentFirst = rows(session).find((r) => r.eventId === net.held()!.id)!.claimId
    const later = [a, b].find((c) => c.claim.id !== sentFirst)!.claim.id

    // Meanwhile the other gift is marked as bought, and that is sent and accepted.
    const bought = await session.markPurchased(later)
    expect(bought.result.ok).toBe(true)
    expect(bought.outcome.kind).toBe('counted')

    net.release()
    await repair
    expect(row(session, later)?.status).toBe('purchased')
    expect(row(session, sentFirst)?.status).toBe('reserved')
    expect(session.getSnapshot().pendingClaimIds).toEqual([])
    expect(waiting(session).pending.size).toBe(0)
    // Nothing went out for the bought gift after the version that says bought.
    const lastForLater = net.publish.mock.calls.map((c) => c[0]).filter((e) => e.tags.some((t) => t[0] === 'd' && t[1]!.endsWith(later))).at(-1)!
    expect(lastForLater.id).toBe(row(session, later)!.eventId)
  })

  it('sends a claim close to its end again as it is then, with a gift marked as bought in the meantime', async () => {
    const { clock, device, session, itemIds } = await setup(2)
    const a = await session.claim(itemIds[0]!, 1)
    const b = await session.claim(itemIds[1]!, 1)
    expect(a.result.ok && b.result.ok).toBe(true)

    // Both claims are close to their end, so the repair signs each again. The first send takes a while.
    clock.advance(395 * 86_400_000)
    const net = relays(device, 'hold')
    const repair = session.repair()
    await waitFor(() => net.held() !== undefined)
    const sentFirst = rows(session).find((r) => r.eventId === net.held()!.id)!.claimId
    const later = [a, b].find((c) => c.claim.id !== sentFirst)!.claim.id
    expect((await session.markPurchased(later)).result.ok).toBe(true)

    net.release()
    await repair
    expect(row(session, later)?.status).toBe('purchased')
    expect(waiting(session).pending.size).toBe(0)
  })

  it('does not give a new date to a claim whose first send is still on its way', async () => {
    const { clock, device, session, itemIds } = await setup(1)
    const net = relays(device, 'hold')
    let claimId = ''
    const claiming = session.claim(itemIds[0]!, 1, ({ claim }) => (claimId = claim.id))
    await waitFor(() => net.held() !== undefined)
    const before = row(session, claimId)!

    // A repair starts a minute later, while the relays have not answered the first send.
    clock.advance(60_000)
    await session.repair()
    expect(row(session, claimId)).toMatchObject({ eventId: before.eventId, createdAt: before.createdAt })
    expect(net.publish).toHaveBeenCalledTimes(1)

    net.release()
    expect((await claiming).result.ok).toBe(true)
    expect(row(session, claimId)).toMatchObject({ eventId: before.eventId, createdAt: before.createdAt })
    expect(waiting(session).pending.size).toBe(0)
  })
})

describe('GiverListSession: a claim a relay took while its answer was lost', () => {
  it('keeps its place in line: a later repair does not date it again', async () => {
    const { network, clock, device, link, open, session, itemIds } = await setup(1)
    // Someone else has the list open; their screen does not hear of my claim in time.
    const theirs = testDevice(network, clock, 'rival')
    await addGuestListFromLink(theirs, link)
    const rival = await open(theirs)
    deaf(rival)

    const net = relays(device, 'lost')
    const hear = deaf(session)
    const mine = await session.claim(itemIds[0]!, 1)
    expect(mine.result.ok).toBe(false)
    const before = row(session, mine.claim.id)!
    expect(waiting(session).unsent.size).toBe(1)
    hear()
    net.up()

    // A minute later they press: too late, my claim is first.
    clock.advance(60_000)
    await rival.claim(itemIds[0]!, 1)
    await waitFor(() => rows(session).length === 2)
    expect(row(session, mine.claim.id)?.conflict).toBe(false)

    // Another minute later my device repairs (a retry, or reconnecting).
    clock.advance(60_000)
    await session.repair()
    expect(row(session, mine.claim.id)).toMatchObject({ eventId: before.eventId, createdAt: before.createdAt, conflict: false })
    expect(rows(session).find((r) => r.claimId !== mine.claim.id)?.conflict).toBe(true)
    expect(waiting(session).pending.size).toBe(0)
    expect(waiting(session).unsent.size).toBe(0)
    // Nothing was sent again: the relay had it.
    expect(net.publish).toHaveBeenCalledTimes(1)
  })

  it('stops waiting as soon as the relay shows the claim, without a repair', async () => {
    const { device, session, itemIds } = await setup(1)
    relays(device, 'lost')
    const mine = await session.claim(itemIds[0]!, 1)
    expect(mine.result.ok).toBe(false)
    await waitFor(() => waiting(session).pending.size === 0)
    expect(waiting(session).unsent.size).toBe(0)
    expect(session.getSnapshot().pendingClaimIds).toEqual([])
    // What is saved says so too: the list opened again has nothing to send.
    const kept = await device.db.events.toArray()
    expect(kept.filter((r) => r.pending || r.unsent)).toEqual([])
  })

  it('sends a change made before the relay showed it as a change, with the first date', async () => {
    const { clock, device, session, itemIds } = await setup(1)
    const net = relays(device, 'lost')
    const hear = deaf(session)
    const mine = await session.claim(itemIds[0]!, 1)
    const before = row(session, mine.claim.id)!

    // Still without an answer, the gift is marked as bought while the relays cannot be reached.
    net.down()
    clock.advance(30_000)
    expect((await session.markPurchased(mine.claim.id)).result.ok).toBe(false)
    expect(waiting(session).unsent.size).toBe(1)

    // The relay shows the first version. The slot has reached it, but the change has not: it
    // still waits to be sent, as a change.
    hear()
    ;(session as unknown as { receive: (e: NostrEvent) => void }).receive(net.publish.mock.calls[0]![0])
    expect(waiting(session).unsent.size).toBe(0)
    expect(waiting(session).pending.size).toBe(1)
    expect(session.getSnapshot().pendingClaimIds).toEqual([mine.claim.id])

    net.up()
    clock.advance(60_000)
    await session.repair()
    expect(row(session, mine.claim.id)).toMatchObject({ status: 'purchased', createdAt: before.createdAt })
    expect(waiting(session).pending.size).toBe(0)
    expect(waiting(session).unsent.size).toBe(0)
  })
})

describe('GiverListSession: a list closed and opened again while a claim is on its way', () => {
  it('does not give the claim a new date from the new session', async () => {
    const { clock, device, open, session, itemIds } = await setup(1)
    const net = relays(device, 'hold')
    let claimId = ''
    const claiming = session.claim(itemIds[0]!, 1, ({ claim }) => (claimId = claim.id))
    await waitFor(() => net.held() !== undefined)
    const before = row(session, claimId)!

    // The list is opened again; the first send has not been answered.
    clock.advance(60_000)
    const again = await open(device)
    await again.repair()
    expect(row(again, claimId)).toMatchObject({ eventId: before.eventId, createdAt: before.createdAt })
    expect(net.publish).toHaveBeenCalledTimes(1)

    net.release()
    expect((await claiming).result.ok).toBe(true)
    await waitFor(() => waiting(again).pending.size === 0)
    expect(waiting(again).unsent.size).toBe(0)
    expect(row(again, claimId)).toMatchObject({ eventId: before.eventId, createdAt: before.createdAt })
  })
})

describe('GiverListSession: a list opened again with a gift that still waits', () => {
  it('retries a gift another session was sending when that send then fails', async () => {
    const { device, open, session, itemIds } = await setup(1, 50)
    const net = relays(device, 'hold')
    let claimId = ''
    const claiming = session.claim(itemIds[0]!, 1, ({ claim }) => (claimId = claim.id))
    await waitFor(() => net.held() !== undefined)
    session.stop()
    const again = await open(device)
    expect(again.getSnapshot().pendingClaimIds).toEqual([claimId])

    // The first session's send fails. Nothing else is left to send the gift but the open list.
    net.fail()
    expect((await claiming).result.ok).toBe(false)
    net.up()
    await waitFor(() => again.getSnapshot().pendingClaimIds.length === 0)
    expect(row(again, claimId)).toMatchObject({ status: 'reserved' })
  })

  it('retries a change that could not be sent before the list was closed', async () => {
    const { device, open, session, itemIds } = await setup(1, 50)
    const net = relays(device, 'up')
    const claimed = await session.claim(itemIds[0]!, 1)
    expect(claimed.result.ok).toBe(true)
    net.down()
    expect((await session.markPurchased(claimed.claim.id)).result.ok).toBe(false)
    session.stop()

    // Opening the list tries once and fails too; the retries that follow are this session's own.
    const again = await open(device)
    expect(again.getSnapshot().pendingClaimIds).toEqual([claimed.claim.id])
    await new Promise((r) => setTimeout(r, 120))
    expect(again.getSnapshot().pendingClaimIds).toEqual([claimed.claim.id])
    net.up()
    await waitFor(() => again.getSnapshot().pendingClaimIds.length === 0)
    expect(row(again, claimed.claim.id)).toMatchObject({ status: 'purchased' })
  })
})

describe('GiverListSession: a gift made while the browser is offline', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is not sent then, and is dated when it is sent: someone who got the wish meanwhile keeps it', async () => {
    const { network, clock, device, link, session, itemIds } = await setup(1)
    const net = relays(device, 'up')
    vi.stubGlobal('navigator', { onLine: false })
    const mine = await session.claim(itemIds[0]!, 1)
    expect(mine.result.ok).toBe(false)
    expect(net.publish).not.toHaveBeenCalled()
    expect(waiting(session).unsent.size).toBe(1)

    // Two seconds later someone online gets the same wish, and is told it counts. (The test's
    // devices share one `navigator`; mine does nothing until `repair` below.)
    vi.stubGlobal('navigator', { onLine: true })
    clock.advance(2_000)
    const other = testDevice(network, clock, 'other')
    await addGuestListFromLink(other, link)
    const theirs = await openGuestList(other, session.getSnapshot().topic, { eoseTimeoutMs: 200, retryMs: NEVER, firstRetryMs: NEVER })
    sessions.push(theirs)
    await theirs.start()
    await waitFor(() => theirs.getSnapshot().status === 'live' && theirs.getSnapshot().items.length === 1)
    const got = await theirs.claim(itemIds[0]!, 1)
    expect(got.result.ok).toBe(true)
    expect(got.outcome.kind).toBe('counted')

    // Back online three seconds after that: my gift goes out dated now, after theirs.
    clock.advance(3_000)
    await session.repair()
    expect(waiting(session).pending.size).toBe(0)
    expect(row(session, mine.claim.id)).toMatchObject({ conflict: true })
    await waitFor(() => row(theirs, mine.claim.id) !== undefined)
    expect(row(theirs, got.claim.id)).toMatchObject({ conflict: false })
  })
})

describe('GiverListSession: a browser that says it is offline on a network that works', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends the gift with the first repair the relays answer, dated then', async () => {
    const { clock, device, session, itemIds } = await setup(1)
    const net = relays(device, 'up')
    vi.stubGlobal('navigator', { onLine: false })
    const mine = await session.claim(itemIds[0]!, 1)
    expect(mine.result.ok).toBe(false)
    expect(net.publish).not.toHaveBeenCalled()

    // The browser still says offline; the relays answer the repair's question, so it sends.
    clock.advance(2_000)
    await session.repair()
    expect(net.publish).toHaveBeenCalledTimes(1)
    expect(waiting(session).pending.size).toBe(0)
    expect(waiting(session).unsent.size).toBe(0)
    expect(row(session, mine.claim.id)).toMatchObject({ conflict: false })
    const sent = net.publish.mock.calls[0]![0]
    expect(sent.created_at).toBe(Math.floor(clock.now() / 1000))
  })

  it('does not send while the relays do not answer either', async () => {
    const { device, session, itemIds } = await setup(1)
    const net = relays(device, 'down')
    // No relay answers the repair's question: nothing came back.
    vi.spyOn(device.transport, 'fetch').mockResolvedValue([])
    vi.stubGlobal('navigator', { onLine: false })
    await session.claim(itemIds[0]!, 1)
    await session.repair()
    // (The repair offers the relays the list's other events, which they did not return. Not my gift.)
    expect(waiting(session).unsent.size).toBe(1)
    expect(net.publish.mock.calls.some(([e]) => waiting(session).unsent.has(e.id))).toBe(false)
  })
})

describe('GiverListSession: two changes to one claim made at the same moment', () => {
  it('keeps both: the second is built from the first', async () => {
    const { session, itemIds } = await setup(1, NEVER, 3)
    const claimed = await session.claim(itemIds[0]!, 1)
    const [bought, more] = await Promise.all([session.markPurchased(claimed.claim.id), session.updateClaim(claimed.claim.id, { quantity: 2 })])
    expect(bought.result.ok && more.result.ok).toBe(true)
    expect(row(session, claimed.claim.id)).toMatchObject({ status: 'purchased', quantity: 2 })
    expect(waiting(session).pending.size).toBe(0)
  })
})

describe('GiverListSession: a saved version the list does not accept', () => {
  it('does not count as waiting to be sent when the list is opened', async () => {
    const { device, guest, open, session, itemIds } = await setup(1)
    const claimed = await session.claim(itemIds[0]!, 1)
    expect(claimed.result.ok).toBe(true)
    session.stop()
    const kept = (await device.db.events.where('topic').equals(guest.topic).toArray()).find((r) => r.event.id === row(session, claimed.claim.id)!.eventId)!
    await device.db.events.put({ ...kept, pending: true, unsent: true, event: { ...kept.event, sig: '00'.repeat(64) } })

    const again = await open(device)
    expect(waiting(again).pending.size).toBe(0)
    expect(waiting(again).unsent.size).toBe(0)
  })
})

describe('GiverListSession: a gift the list has no room for', () => {
  it('keeps nothing of it, so it does not come back as a gift that waits', async () => {
    const { device, guest, open, session, itemIds } = await setup(2)
    const limits = LIMITS as { claimsPerList: number }
    const saved = limits.claimsPerList
    limits.claimsPerList = 1
    try {
      expect((await session.claim(itemIds[0]!, 1)).result.ok).toBe(true)
      const refused = await session.claim(itemIds[1]!, 1)
      expect(row(session, refused.claim.id)).toBeUndefined()
      expect(waiting(session).pending.size).toBe(0)
      const kept = await device.db.events.where('topic').equals(guest.topic).toArray()
      expect(kept.some((r) => r.pending === true || r.unsent === true)).toBe(false)
      session.stop()
      const again = await open(device)
      expect(waiting(again).pending.size).toBe(0)
      expect(again.getSnapshot().pendingClaimIds).toEqual([])
    } finally {
      limits.claimsPerList = saved
    }
  })
})

describe('GiverListSession: a new nickname sent with the gifts already marked', () => {
  it('keeps a gift marked as bought while the others were being sent', async () => {
    const { device, session, itemIds } = await setup(2)
    const a = await session.claim(itemIds[0]!, 1)
    const b = await session.claim(itemIds[1]!, 1)
    expect(a.result.ok && b.result.ok).toBe(true)

    const net = relays(device, 'hold')
    const naming = session.setNickname('Sam', { applyToExisting: true })
    await waitFor(() => net.held() !== undefined)
    // Both are marked as bought while the first one is still being sent with the new name.
    const marks = Promise.all([session.markPurchased(a.claim.id), session.markPurchased(b.claim.id)])
    await waitFor(() => rows(session).every((r) => r.status === 'purchased'))

    net.release()
    await naming
    await marks
    expect(rows(session).map((r) => r.status)).toEqual(['purchased', 'purchased'])
    expect(rows(session).map((r) => r.nickname)).toEqual(['Sam', 'Sam'])
    expect(session.getSnapshot().pendingClaimIds).toEqual([])
  })
})

describe('GiverListSession.refresh: the list read again, with nothing sent', () => {
  it('takes in a gift the relays hold that this session was never shown, and sends none of mine', async () => {
    const { device, session, network, clock, link, itemIds } = await setup(1)
    // My gift cannot be sent, so it waits.
    const net = relays(device, 'down')
    const mine = await session.claim(itemIds[0]!, 1)
    expect(mine.result.ok).toBe(false)

    // Someone else's gift for the same wish reaches the relays, but this session does not hear of it.
    const hear = deaf(session)
    const other = testDevice(network, clock, 'other')
    const theirs = await openGuestList(other, (await addGuestListFromLink(other, link)).topic, { eoseTimeoutMs: 200, retryMs: NEVER, firstRetryMs: NEVER })
    sessions.push(theirs)
    await theirs.start()
    await waitFor(() => theirs.getSnapshot().status === 'live')
    expect((await theirs.claim(itemIds[0]!, 1)).result.ok).toBe(true)
    expect(rows(session)).toHaveLength(1)

    hear()
    net.up()
    const sends = net.publish.mock.calls.length
    const remote = await session.refresh()
    expect(remote.length).toBeGreaterThan(0)
    // The other gift is known now; the read sent nothing, so mine still waits.
    expect(rows(session)).toHaveLength(2)
    expect(net.publish.mock.calls.length).toBe(sends)
    expect(session.getSnapshot().pendingClaimIds).toEqual([mine.claim.id])
  })

  it('takes nothing in once the list was closed while the read was under way', async () => {
    const { device, session, network, clock, link, itemIds } = await setup(1)
    relays(device, 'up')
    const hear = deaf(session)
    const other = testDevice(network, clock, 'other')
    const theirs = await openGuestList(other, (await addGuestListFromLink(other, link)).topic, { eoseTimeoutMs: 200, retryMs: NEVER, firstRetryMs: NEVER })
    sessions.push(theirs)
    await theirs.start()
    await waitFor(() => theirs.getSnapshot().status === 'live')
    expect((await theirs.claim(itemIds[0]!, 1)).result.ok).toBe(true)
    hear()

    const reading = session.refresh()
    session.stop()
    expect((await reading).length).toBeGreaterThan(0)
    expect(rows(session)).toHaveLength(0)
  })
})
