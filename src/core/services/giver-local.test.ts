// @vitest-environment node
// The local callbacks of a giver session: `onLocal` on claim actions and `onSaved` on setNickname
// fire as soon as the action is saved and judged on this device, before the transport answers.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testClock, testDevice, waitFor, type TestDevice } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import type { NostrEvent, PublishResult } from '../transport/types.ts'
import { addGuestListFromLink, openGuestList, type GiverListSession, type OnLocalClaim } from './giver-lists.ts'
import { buildShareLink, createSharedList, publishList } from './owner-lists.ts'
import { createItem } from './wishlist.ts'

const BASE = 'https://hippo.example/app/'
const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
})

async function setup() {
  const network = new MemoryNetwork()
  const clock = testClock()
  const owner = testDevice(network, clock, 'owner')
  const lamp = await createItem(owner.db, { title: 'Lamp' }, clock.now())
  const list = await createSharedList(owner, { name: 'Birthday', itemIds: [lamp.id] })
  expect((await publishList(owner, list.id)).ok).toBe(true)
  const device = testDevice(network, clock, 'giver')
  const guest = await addGuestListFromLink(device, buildShareLink(list, BASE))
  const session = await openGuestList(device, guest.topic, { eoseTimeoutMs: 200, retryMs: 100 })
  sessions.push(session)
  await session.start()
  await waitFor(() => session.getSnapshot().status === 'live' && session.getSnapshot().items.length === 1)
  const itemId = session.getSnapshot().items[0]!.item.id
  return { device, session, itemId }
}

/** Makes the device's publish wait until `release()`, then send normally (or answer `override`). */
function gatePublish(device: TestDevice, override?: PublishResult) {
  const original = device.transport.publish.bind(device.transport)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const publish = vi.spyOn(device.transport, 'publish').mockImplementation(async (event: NostrEvent) => {
    await gate
    return override ?? original(event)
  })
  return { release, publish }
}

const pending = (p: Promise<unknown>) => {
  let settled = false
  void p.then(
    () => (settled = true),
    () => (settled = true),
  )
  return () => settled
}

const tick = () => new Promise((r) => setTimeout(r, 20))

/** My claim on the only wish of the list, as the screen sees it. */
const mine = (session: GiverListSession, claimId: string) =>
  session.getSnapshot().items[0]!.state.rows.find((r) => r.claimId === claimId)

describe('GiverListSession claim onLocal', () => {
  it('fires once with the local outcome before the transport publish resolves', async () => {
    const { device, session, itemId } = await setup()
    const { release } = gatePublish(device)
    const onLocal = vi.fn<OnLocalClaim>()
    const promise = session.claim(itemId, 1, onLocal)
    const settled = pending(promise)
    await waitFor(() => onLocal.mock.calls.length > 0)
    await tick()
    expect(settled()).toBe(false)
    expect(onLocal).toHaveBeenCalledOnce()
    expect(onLocal.mock.calls[0]![0].outcome.kind).toBe('counted')
    expect(onLocal.mock.calls[0]![0].claim.itemId).toBe(itemId)

    release()
    const result = await promise
    expect(result.result.ok).toBe(true)
    expect(result.outcome).toEqual(onLocal.mock.calls[0]![0].outcome)
    expect(onLocal).toHaveBeenCalledOnce()
  })

  it('still fires first when the publish fails, and the result is not ok', async () => {
    const { device, session, itemId } = await setup()
    const { release } = gatePublish(device, { ok: false, relays: [{ relay: 'r', ok: false, message: 'down' }] })
    const onLocal = vi.fn<OnLocalClaim>()
    const promise = session.claim(itemId, 1, onLocal)
    const settled = pending(promise)
    await waitFor(() => onLocal.mock.calls.length > 0)
    await tick()
    expect(settled()).toBe(false)
    expect(onLocal.mock.calls[0]![0].outcome.kind).toBe('counted')
    release()
    const result = await promise
    expect(result.result.ok).toBe(false)
    expect(result.outcome.kind).toBe('counted')
    expect(onLocal).toHaveBeenCalledOnce()
  })

  it('is not stopped by a throwing callback: the claim is published and the promise resolves', async () => {
    const { device, session, itemId } = await setup()
    const publish = vi.spyOn(device.transport, 'publish')
    const onLocal = vi.fn<OnLocalClaim>(() => {
      throw new Error('listener failed')
    })
    const result = await session.claim(itemId, 1, onLocal)
    expect(onLocal).toHaveBeenCalledOnce()
    expect(publish).toHaveBeenCalledOnce()
    expect(result.result.ok).toBe(true)
    expect(result.outcome.kind).toBe('counted')
  })

  it('rejects a validation error without calling onLocal', async () => {
    const { device, session } = await setup()
    const publish = vi.spyOn(device.transport, 'publish')
    const onLocal = vi.fn<OnLocalClaim>()
    await expect(session.claim('f'.repeat(32), 1, onLocal)).rejects.toThrow()
    expect(onLocal).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  it('markPurchased and withdraw pass the callback through', async () => {
    const { session, itemId } = await setup()
    const first = await session.claim(itemId, 1)
    const onPurchased = vi.fn<OnLocalClaim>()
    await session.markPurchased(first.claim.id, true, onPurchased)
    expect(onPurchased).toHaveBeenCalledOnce()
    expect(onPurchased.mock.calls[0]![0].claim).toMatchObject({ id: first.claim.id, status: 'purchased' })

    const onWithdrawn = vi.fn<OnLocalClaim>()
    await session.withdraw(first.claim.id, onWithdrawn)
    expect(onWithdrawn).toHaveBeenCalledOnce()
    expect(onWithdrawn.mock.calls[0]![0]).toMatchObject({ claim: { id: first.claim.id, status: 'withdrawn' }, outcome: { kind: 'counted' } })
  })
})

describe('GiverListSession: a second change while the first is being sent', () => {
  it('is saved and answered at once, and the first answer still says the gift was counted', async () => {
    const { device, session, itemId } = await setup()
    const { release, publish } = gatePublish(device)
    const onClaimed = vi.fn<OnLocalClaim>()
    const first = session.claim(itemId, 1, onClaimed)
    const firstSettled = pending(first)
    await waitFor(() => onClaimed.mock.calls.length > 0)
    const claimId = onClaimed.mock.calls[0]![0].claim.id

    // The first send is still held. Marking the gift as bought does not wait for it.
    const onBought = vi.fn<OnLocalClaim>()
    const second = session.markPurchased(claimId, true, onBought)
    await waitFor(() => onBought.mock.calls.length > 0)
    expect(firstSettled()).toBe(false)
    expect(onBought.mock.calls[0]![0]).toMatchObject({ claim: { id: claimId, status: 'purchased' }, outcome: { kind: 'counted' } })
    expect(mine(session, claimId)?.status).toBe('purchased')

    release()
    const [a, b] = await Promise.all([first, second])
    expect(publish).toHaveBeenCalledTimes(2)
    // The first version was replaced while on its way: that is not a rejection.
    expect(a.outcome.kind).toBe('counted')
    expect(b.outcome.kind).toBe('counted')
    expect(a.result.ok).toBe(true)
    expect(b.result.ok).toBe(true)
    // The later version is the one that stands, and nothing is left waiting.
    expect(mine(session, claimId)?.status).toBe('purchased')
    expect(session.getSnapshot().pendingClaimIds).toEqual([])
    const [sentFirst, sentSecond] = publish.mock.calls.map((c) => c[0])
    expect(sentSecond!.created_at).toBeGreaterThan(sentFirst!.created_at)
  })
})

describe('GiverListSession: the first version fails to send while a later one goes out', () => {
  /** What the session still counts as waiting to be sent (its retries run for as long as this is not empty). */
  const waiting = (session: GiverListSession) => (session as unknown as { pending: Set<string>; unsent: Set<string> })

  it('leaves nothing waiting and nothing to retry once the later version is sent', async () => {
    const { device, session, itemId } = await setup()
    const original = device.transport.publish.bind(device.transport)
    let releaseFirst!: () => void
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let calls = 0
    const publish = vi.spyOn(device.transport, 'publish').mockImplementation(async (event: NostrEvent) => {
      calls += 1
      if (calls > 1) return original(event)
      await firstHeld
      return { ok: false, relays: [{ relay: 'r', ok: false, message: 'down' }] }
    })
    const onClaimed = vi.fn<OnLocalClaim>()
    const first = session.claim(itemId, 1, onClaimed)
    await waitFor(() => onClaimed.mock.calls.length > 0)
    const claimId = onClaimed.mock.calls[0]![0].claim.id
    const second = await session.markPurchased(claimId, true)
    expect(second.result.ok).toBe(true)
    releaseFirst()
    const a = await first
    // The first send failed, but its claim went out as the later version: it was counted, and nothing waits.
    expect(a.result.ok).toBe(false)
    expect(a.outcome.kind).toBe('counted')
    expect(session.getSnapshot().pendingClaimIds).toEqual([])
    expect(waiting(session).pending.size).toBe(0)
    expect(waiting(session).unsent.size).toBe(0)
    // No retry follows (retries here come every 100 ms).
    const sent = publish.mock.calls.length
    await new Promise((r) => setTimeout(r, 350))
    expect(publish.mock.calls.length).toBe(sent)
    expect(mine(session, claimId)?.status).toBe('purchased')
  })

  it('a later version that fails after the first was accepted is sent again as it is, with its first date', async () => {
    const { device, session, itemId } = await setup()
    const original = device.transport.publish.bind(device.transport)
    let releaseFirst!: () => void
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let calls = 0
    const publish = vi.spyOn(device.transport, 'publish').mockImplementation(async (event: NostrEvent) => {
      calls += 1
      if (calls === 1) {
        await firstHeld
        return original(event)
      }
      // The later version cannot be sent the first time; retries go through.
      if (calls === 2) return { ok: false, relays: [{ relay: 'r', ok: false, message: 'down' }] }
      return original(event)
    })
    const onClaimed = vi.fn<OnLocalClaim>()
    const first = session.claim(itemId, 1, onClaimed)
    await waitFor(() => onClaimed.mock.calls.length > 0)
    const made = onClaimed.mock.calls[0]![0].claim
    const second = await session.markPurchased(made.id, true)
    expect(second.result.ok).toBe(false)
    releaseFirst()
    expect((await first).result.ok).toBe(true)
    // The claim's slot has reached a relay: the later version is an edit, not a first send.
    expect(waiting(session).unsent.size).toBe(0)
    await waitFor(() => session.getSnapshot().pendingClaimIds.length === 0)
    const resent = publish.mock.calls.at(-1)![0]
    expect(resent.id).toBe(publish.mock.calls[1]![0].id)
    expect(mine(session, made.id)?.status).toBe('purchased')
    expect(waiting(session).pending.size).toBe(0)
  })
})

describe('GiverListSession setNickname onSaved', () => {
  it('fires once after the name is saved and before the existing claims are republished', async () => {
    const { device, session, itemId } = await setup()
    await session.claim(itemId, 1)
    const { release, publish } = gatePublish(device)
    const onSaved = vi.fn<() => void>()
    const promise = session.setNickname('Sam', { applyToExisting: true, onSaved })
    const settled = pending(promise)
    await waitFor(() => publish.mock.calls.length > 0)
    await tick()
    expect(onSaved).toHaveBeenCalledOnce()
    expect((await device.db.guestLists.get(session.getSnapshot().topic))?.nickname).toBe('Sam')
    expect(settled()).toBe(false)

    release()
    const results = await promise
    expect(results).toHaveLength(1)
    expect(results[0]!.claim.nickname).toBe('Sam')
    expect(onSaved).toHaveBeenCalledOnce()
  })

  it('is not stopped by a throwing onSaved', async () => {
    const { session, itemId } = await setup()
    await session.claim(itemId, 1)
    const results = await session.setNickname('Sam', {
      applyToExisting: true,
      onSaved: () => {
        throw new Error('listener failed')
      },
    })
    expect(results).toHaveLength(1)
  })
})
