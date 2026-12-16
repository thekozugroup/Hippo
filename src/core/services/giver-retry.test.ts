// @vitest-environment node
// Retrying my unsent claims: soon after a failed send, and at once when the browser is back online.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testClock, testDevice, waitFor, type TestDevice } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import type { NostrEvent } from '../transport/types.ts'
import { addGuestListFromLink, claimRetryDelay, openGuestList, reconnectDelay, type GiverListSession, type GiverSessionOptions } from './giver-lists.ts'
import { buildShareLink, createSharedList, publishList } from './owner-lists.ts'
import { createItem } from './wishlist.ts'

const BASE = 'https://hippo.example/app/'
const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function setup(options: GiverSessionOptions) {
  const network = new MemoryNetwork()
  const clock = testClock()
  const owner = testDevice(network, clock, 'owner')
  const lamp = await createItem(owner.db, { title: 'Lamp' }, clock.now())
  const list = await createSharedList(owner, { name: 'Birthday', itemIds: [lamp.id] })
  expect((await publishList(owner, list.id)).ok).toBe(true)
  const device = testDevice(network, clock, 'giver')
  const guest = await addGuestListFromLink(device, buildShareLink(list, BASE))
  const session = await openGuestList(device, guest.topic, { eoseTimeoutMs: 200, ...options })
  sessions.push(session)
  await session.start()
  await waitFor(() => session.getSnapshot().status === 'live' && session.getSnapshot().items.length === 1)
  return { device, session, itemId: session.getSnapshot().items[0]!.item.id }
}

/** The relays refuse my claims until `back()` is called (the session stays live); each refusal takes `slowMs`. */
function relaysDown(device: TestDevice, slowMs = 0) {
  const original = device.transport.publish.bind(device.transport)
  let down = true
  const publish = vi.spyOn(device.transport, 'publish').mockImplementation(async (event: NostrEvent) => {
    if (down) {
      if (slowMs > 0) await new Promise((r) => setTimeout(r, slowMs))
      return { ok: false, relays: [{ relay: 'r', ok: false, message: 'down' }] }
    }
    return original(event)
  })
  return {
    publish,
    back: () => {
      down = false
    },
  }
}

describe('GiverListSession: retrying unsent claims', () => {
  it('retries soon after a failed send, long before retryMs', async () => {
    const { device, session, itemId } = await setup({ retryMs: 60_000, firstRetryMs: 50 })
    const { back } = relaysDown(device)
    const r = await session.claim(itemId, 1)
    expect(r.result.ok).toBe(false)
    expect(session.getSnapshot().pendingClaimIds).toEqual([r.claim.id])
    back()
    await waitFor(() => session.getSnapshot().pendingClaimIds.length === 0, 2000)
  })

  it('backs off between retries while the relays stay down', async () => {
    const { device, session, itemId } = await setup({ retryMs: 60_000, firstRetryMs: 40 })
    const { publish } = relaysDown(device)
    await session.claim(itemId, 1)
    // The first send, then retries after about 40, 80 and 160 ms: a handful, not a flood.
    await new Promise((r) => setTimeout(r, 400))
    const sends = publish.mock.calls.length
    expect(sends).toBeGreaterThanOrEqual(3)
    expect(sends).toBeLessThanOrEqual(6)
  })

  it('waits 2 and 4 seconds, then 5 seconds every time: a gift that says "Not sent yet" is never left for long', () => {
    // The app's settings: the first retry after 2 s, reconnecting every 15 s.
    expect([0, 1, 2, 3, 10, 40].map((n) => claimRetryDelay(n, 2000, 15_000))).toEqual([2000, 4000, 5000, 5000, 5000, 5000])
    // A shorter limit from the caller is kept.
    expect([0, 1, 2].map((n) => claimRetryDelay(n, 2000, 3000))).toEqual([2000, 3000, 3000])
  })

  it('keeps retrying at a steady pace once the wait has reached its limit', async () => {
    const { device, session, itemId } = await setup({ retryMs: 60, firstRetryMs: 30 })
    const { publish } = relaysDown(device)
    await session.claim(itemId, 1)
    // Retries after 30 ms, then every 60 ms: about ten in 600 ms. Doubling without a limit would give four.
    await new Promise((r) => setTimeout(r, 600))
    expect(publish.mock.calls.length).toBeGreaterThanOrEqual(7)
  })

  it('counts the wait from when the attempt before began: slow failures do not stretch the pace', async () => {
    // Every send takes 250 ms to fail, and the wait is 250 ms.
    const { device, session, itemId } = await setup({ retryMs: 250, firstRetryMs: 250 })
    const { publish } = relaysDown(device, 250)
    await session.claim(itemId, 1)
    // An attempt begins every 250 ms, the first retry included (the gift's own send counts as
    // the attempt before it): six sends in 1350 ms. Waiting 250 ms after each failure gives three.
    await new Promise((r) => setTimeout(r, 1350))
    expect(publish.mock.calls.length).toBeGreaterThanOrEqual(5)
  })

  it('follows a first send that took as long as the wait with the first retry at once', async () => {
    const { device, session, itemId } = await setup({ retryMs: 5000, firstRetryMs: 300 })
    const { publish } = relaysDown(device, 300)
    await session.claim(itemId, 1)
    // The send took 300 ms to fail and the first wait is 300 ms: the retry is due now, not in 300 ms.
    await new Promise((r) => setTimeout(r, 150))
    expect(publish.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('sends what waits at once when the browser is back online', async () => {
    const events = new EventTarget()
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
    vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events))
    const { device, session, itemId } = await setup({ retryMs: 60_000, firstRetryMs: 60_000 })
    const { back } = relaysDown(device)
    const r = await session.claim(itemId, 1)
    expect(session.getSnapshot().pendingClaimIds).toEqual([r.claim.id])
    back()
    events.dispatchEvent(new Event('online'))
    await waitFor(() => session.getSnapshot().pendingClaimIds.length === 0, 1000)
  })

  it('stops listening for the browser coming online when the session stops', async () => {
    const events = new EventTarget()
    const remove = vi.fn(events.removeEventListener.bind(events))
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
    vi.stubGlobal('removeEventListener', remove)
    const { session } = await setup({ retryMs: 60_000 })
    session.stop()
    expect(remove).toHaveBeenCalledWith('online', expect.any(Function))
  })
})

describe('GiverListSession: a list opened while the relays are away', () => {
  /** A gift that could not be sent, the list closed, the relays gone, and the list opened again. */
  async function reopened(options: GiverSessionOptions) {
    const { device, session, itemId } = await setup({ retryMs: 60_000, firstRetryMs: 60_000 })
    relaysDown(device)
    const r = await session.claim(itemId, 1)
    expect(r.result.ok).toBe(false)
    session.stop()
    vi.restoreAllMocks()
    device.transport.offline = true
    const again = await openGuestList(device, session.topic, options)
    sessions.push(again)
    const statuses: string[] = []
    again.subscribe(() => {
      const now = again.getSnapshot().status
      if (statuses.at(-1) !== now) statuses.push(now)
    })
    await again.start()
    expect(again.getSnapshot().pendingClaimIds).toEqual([r.claim.id])
    return { device, session: again, statuses }
  }

  it('waits 2, 4 and 8 seconds, then `retryMs`; with a gift waiting, at the gift\'s pace', () => {
    expect([0, 1, 2, 3, 4].map((n) => reconnectDelay(n, 2000, 15_000, false))).toEqual([2000, 4000, 8000, 15_000, 15_000])
    expect([0, 1, 2, 3].map((n) => reconnectDelay(n, 2000, 15_000, true))).toEqual([0, 1, 2, 3].map((n) => claimRetryDelay(n, 2000, 15_000)))
  })

  it('sends the gift that waits soon after the relays are back, long before retryMs', async () => {
    const { device, session } = await reopened({ eoseTimeoutMs: 100, retryMs: 60_000, firstRetryMs: 50 })
    await waitFor(() => session.getSnapshot().status === 'offline', 1000)
    device.transport.offline = false
    await waitFor(() => session.getSnapshot().pendingClaimIds.length === 0, 1500)
    expect(session.getSnapshot().status).toBe('live')
  })

  it('follows an attempt that failed late at once, and does not call the list unreachable when that one answers', async () => {
    const { device, session, statuses } = await reopened({ eoseTimeoutMs: 150, retryMs: 60_000, firstRetryMs: 100 })
    // The relays come back while the first attempt is still waiting for an answer that will not come.
    await new Promise((r) => setTimeout(r, 60))
    device.transport.offline = false
    await waitFor(() => session.getSnapshot().pendingClaimIds.length === 0, 1500)
    expect(statuses).not.toContain('offline')
    expect(session.getSnapshot().status).toBe('live')
  })

  it('says so when that attempt has no answer either, a moment later', async () => {
    const { session, statuses } = await reopened({ eoseTimeoutMs: 150, retryMs: 60_000, firstRetryMs: 60 })
    await new Promise((r) => setTimeout(r, 120))
    expect(statuses).not.toContain('offline')
    await waitFor(() => session.getSnapshot().status === 'offline', 400)
  })

  it('says a failure that comes quickly at once, and tries again after the first wait', async () => {
    const { device, session } = await setup({ retryMs: 60_000, firstRetryMs: 60_000 })
    session.stop()
    const subscribe = vi.spyOn(device.transport, 'subscribe').mockImplementation((_filter, _onEvent, onEose) => {
      queueMicrotask(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1, answers: [] }))
      return () => undefined
    })
    const again = await openGuestList(device, session.topic, { eoseTimeoutMs: 5000, retryMs: 60_000, firstRetryMs: 80 })
    sessions.push(again)
    await again.start()
    await waitFor(() => again.getSnapshot().status === 'offline', 50)
    expect(subscribe).toHaveBeenCalledTimes(1)
    await waitFor(() => subscribe.mock.calls.length === 2, 400)
    expect(again.getSnapshot().status).toBe('offline')
  })
})
