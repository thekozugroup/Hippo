// @vitest-environment node
// A claim is changed one version at a time, and each version is built from the one before it.
// Resends the app decides on (repair, retries, a new nickname) can take seconds, so they must
// never send a copy of a claim read before a change the person made in the meantime.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testClock, testDevice, waitFor, type TestDevice } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import type { NostrEvent, PublishResult } from '../transport/types.ts'
import { addGuestListFromLink, openGuestList, type GiverListSession } from './giver-lists.ts'
import { buildShareLink, createSharedList, publishList } from './owner-lists.ts'
import { createItem } from './wishlist.ts'

const BASE = 'https://hippo.example/app/'
const DOWN: PublishResult = { ok: false, relays: [{ relay: 'r', ok: false, message: 'down' }] }
/** Long enough that no retry runs by itself during a test. */
const NEVER = 600_000

const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
  vi.restoreAllMocks()
})

async function setup(wishes: number, retryMs = NEVER) {
  const network = new MemoryNetwork()
  const clock = testClock()
  const owner = testDevice(network, clock, 'owner')
  const ids: string[] = []
  for (let i = 0; i < wishes; i++) ids.push((await createItem(owner.db, { title: `Wish ${i + 1}` }, clock.now())).id)
  const list = await createSharedList(owner, { name: 'Birthday', itemIds: ids })
  expect((await publishList(owner, list.id)).ok).toBe(true)
  const device = testDevice(network, clock, 'giver')
  const guest = await addGuestListFromLink(device, buildShareLink(list, BASE))
  const open = async (on: TestDevice) => {
    const session = await openGuestList(on, guest.topic, { eoseTimeoutMs: 200, retryMs, firstRetryMs: retryMs })
    sessions.push(session)
    await session.start()
    await waitFor(() => session.getSnapshot().status === 'live' && session.getSnapshot().items.length === wishes)
    return session
  }
  const session = await open(device)
  return { network, clock, device, guest, open, session, itemIds: session.getSnapshot().items.map((v) => v.item.id) }
}

/** What the relays do with my claims: refuse them, hold the first one sent until `release()`, or take them. */
function relays(device: TestDevice, start: 'down' | 'hold' | 'up') {
  const original = device.transport.publish.bind(device.transport)
  let mode = start
  let release!: () => void
  let gate = Promise.resolve()
  let held: NostrEvent | undefined
  const hold = () => {
    held = undefined
    gate = new Promise<void>((resolve) => (release = resolve))
    mode = 'hold'
  }
  if (start === 'hold') hold()
  const publish = vi.spyOn(device.transport, 'publish').mockImplementation(async (event: NostrEvent) => {
    if (mode === 'down') return DOWN
    if (mode === 'hold' && !held) {
      held = event
      await gate
    }
    return original(event)
  })
  return { publish, hold, held: () => held, release: () => release(), up: () => (mode = 'up') }
}

const rows = (session: GiverListSession) => session.getSnapshot().items.flatMap((v) => v.state.rows)
const row = (session: GiverListSession, claimId: string) => rows(session).find((r) => r.claimId === claimId)
/** What the session still counts as waiting to be sent (its retries run for as long as `pending` is not empty). */
const waiting = (session: GiverListSession) => session as unknown as { pending: Set<string>; unsent: Set<string> }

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
