// @vitest-environment node
// Regression tests for the security review of src/core (rotation durability,
// FR-25, claim ordering, metadata, expiry, relay URLs, hostile imports).
import { afterEach, describe, expect, it } from 'vitest'
import { randomId } from '../crypto/bytes.ts'
import { deriveListKeys, generateListSecret, generateSigningKey, publicKeyOf } from '../crypto/keys.ts'
import { encodeSharePayload, buildShareUrl, parseShareLink } from '../crypto/link.ts'
import { openDb } from '../db/schema.ts'
import { isHippoError } from '../errors.ts'
import { LIMITS } from '../model/limits.ts'
import type { ClaimPayload } from '../model/types.ts'
import { isLoopbackRelayUrl, isRelayUrl, parseListMetaPayload } from '../model/validate.ts'
import { DAY, buildClaimEvent, buildMetaEvent, expirationFor, expirationOf } from '../protocol/build.ts'
import { ListState } from '../protocol/list-state.ts'
import { receiveEvent } from '../protocol/receive.ts'
import { claimSlot, metaSlot } from '../protocol/slots.ts'
import { testClock, testDevice, waitFor, type TestClock } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { TIMED_OUT_MESSAGE, type PublishResult } from '../transport/types.ts'
import { RelayStore } from '../transport/relay-store.ts'
import { exportData, importData } from './backup.ts'
import { addGuestListFromLink, buildGuestShareLink, openGuestList, type GiverListSession } from './giver-lists.ts'
import {
  addWishToList,
  buildShareLink,
  createSharedList,
  deleteSharedList,
  localItemIdFor,
  publishList,
  repairOwnerList,
  repairRetiredLists,
  resendUnpublished,
  retryPendingSync,
  rotateList,
  sharedItemIdFor,
  stopStaysUnsent,
  syncList,
  topicOfList,
  unpublishList,
  updateSharedList,
} from './owner-lists.ts'
import { createItem } from './wishlist.ts'

const BASE = 'https://hippo.example/'
const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
})

/** A network whose relay clock follows the test clock, so NIP-40 expiry can be exercised. */
function network(clock: TestClock): MemoryNetwork {
  return new MemoryNetwork({ nowSeconds: () => Math.floor(clock.now() / 1000) })
}

async function ownerWithList(net: MemoryNetwork, clock: TestClock, name = 'owner') {
  const owner = testDevice(net, clock, name)
  const scarf = await createItem(owner.db, { title: 'Scarf' }, clock.now())
  const list = await createSharedList(owner, { name: 'Birthday', itemIds: [scarf.id], eventDate: '2027-03-14' })
  expect((await publishList(owner, list.id)).ok).toBe(true)
  return { owner, scarf, list, link: buildShareLink(list, BASE) }
}

async function openAsGiver(net: MemoryNetwork, link: string, name: string, clock: TestClock = testClock()) {
  const device = testDevice(net, clock, name)
  const guest = await addGuestListFromLink(device, link)
  const session = await openGuestList(device, guest.topic, { eoseTimeoutMs: 200, retryMs: 50 })
  sessions.push(session)
  await session.start()
  await waitFor(() => session.getSnapshot().status !== 'loading')
  return { device, session, guest }
}

describe('rotation is durable (finding 1)', () => {
  it('keeps the old keys while offline, cuts the old link off once back online, then drops the secrets', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, scarf, list, link } = await ownerWithList(net, clock)
    const oldTopic = topicOfList(list)

    owner.transport.offline = true
    const r = await rotateList(owner, list.id)
    expect(r.unpublishedOld.ok).toBe(false)
    const pending = await owner.db.retiredLists.get(oldTopic)
    expect(pending?.pending?.listSecret).toBe(list.listSecret)
    expect(pending?.pending?.itemIds).toEqual([sharedItemIdFor(list, scarf.id)])
    expect(await owner.db.events.where('topic').equals(oldTopic).count()).toBeGreaterThan(0)

    // Old link still live for now.
    const before = await openAsGiver(net, link, 'g1')
    expect(before.session.getSnapshot().status).toBe('live')
    expect(before.session.getSnapshot().items).toHaveLength(1)
    before.session.stop()

    // Back online: repair (here through the list's own repair) finishes the cut-off.
    owner.transport.offline = false
    await repairOwnerList(owner, list.id)
    const done = await owner.db.retiredLists.get(oldTopic)
    expect(done).toMatchObject({ topic: oldTopic, ownerPubkey: publicKeyOf(list.ownerSecretKey), reason: 'rotated' })
    expect(done?.pending).toBeUndefined()
    expect(await owner.db.events.where('topic').equals(oldTopic).count()).toBe(0)

    const after = await openAsGiver(net, link, 'g2')
    await waitFor(() => after.session.getSnapshot().status === 'unpublished')
    expect(after.session.getSnapshot().items).toEqual([])
  })

  it('recovers from a crash after the new keys were saved (nothing published yet)', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list, link } = await ownerWithList(net, clock)
    // Simulate a crash right after the rotation transaction: every publish fails.
    owner.transport.offline = true
    const { list: rotated } = await rotateList(owner, list.id)
    owner.transport.offline = false
    // On restart the app syncs the list and repairs retired lists (the old link is cut off once
    // the new one is out, and not before).
    expect(await repairRetiredLists(owner)).toEqual([])
    expect((await syncList(owner, rotated.id)).ok).toBe(true)
    const cut = await repairRetiredLists(owner)
    expect(cut.length).toBe(1)
    expect(cut.every((r) => r.ok)).toBe(true)
    const old = await openAsGiver(net, link, 'old')
    await waitFor(() => old.session.getSnapshot().status === 'unpublished')
    const fresh = await openAsGiver(net, buildShareLink(rotated, BASE), 'new')
    await waitFor(() => fresh.session.getSnapshot().items.length === 1)
  })

  it('deleting a published list while offline still cuts it off later', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list, link } = await ownerWithList(net, clock)
    owner.transport.offline = true
    const r = await deleteSharedList(owner, list.id)
    expect(r.cutOff?.ok).toBe(false)
    expect(await owner.db.sharedLists.count()).toBe(0)
    owner.transport.offline = false
    await repairRetiredLists(owner)
    const g = await openAsGiver(net, link, 'g')
    await waitFor(() => g.session.getSnapshot().status === 'unpublished')
    expect((await owner.db.retiredLists.get(topicOfList(list)))?.pending).toBeUndefined()
  })
})

describe('the sends of a deleted list\'s cut-off', () => {
  it('are told one by one as each is answered, so a caller knows of a send that failed before the rest are tried', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list } = await ownerWithList(net, clock)
    // (One wish: the cut-off is its tombstone and then the list's own event.) The first is
    // refused by the server.
    const real = owner.transport.publish.bind(owner.transport)
    let nth = 0
    const told: string[] = []
    owner.transport.publish = async (...args) => {
      nth += 1
      told.push(`send ${nth}`)
      return nth === 1 ? { ok: false, relays: [{ relay: 'memory', ok: false, message: 'blocked: too many events' }] } : real(...args)
    }
    const r = await deleteSharedList(owner, list.id, { sent: (ok) => told.push(ok ? 'taken' : 'not taken') })
    expect(told).toEqual(['send 1', 'not taken', 'send 2', 'taken'])
    expect(r.cutOff?.ok).toBe(false)
    owner.transport.publish = real
  })

  it('end with the first that no server answers: the rest is not tried then, and is sent by the next pass', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list, link } = await ownerWithList(net, clock)
    const real = owner.transport.publish.bind(owner.transport)
    const told: string[] = []
    owner.transport.publish = async () => {
      told.push('send')
      return { ok: false, relays: [{ relay: 'memory', ok: false, message: TIMED_OUT_MESSAGE }] }
    }
    const r = await deleteSharedList(owner, list.id, { sent: (ok) => told.push(ok ? 'taken' : 'not taken') })
    // (The wish's tombstone. The list's own event would wait as long for nothing.)
    expect(told).toEqual(['send', 'not taken'])
    expect(r.cutOff?.ok).toBe(false)
    expect((await owner.db.retiredLists.get(topicOfList(list)))?.pending).toBeDefined()
    owner.transport.publish = real
    await repairRetiredLists(owner)
    const g = await openAsGiver(net, link, 'g')
    await waitFor(() => g.session.getSnapshot().status === 'unpublished')
    expect((await owner.db.retiredLists.get(topicOfList(list)))?.pending).toBeUndefined()
  })
})

describe('a run of sends ends at the first that no server answers', () => {
  const gaveUp: PublishResult = { ok: false, relays: [{ relay: 'memory', ok: false, message: TIMED_OUT_MESSAGE }] }
  const refused: PublishResult = { ok: false, relays: [{ relay: 'memory', ok: false, message: 'blocked: too many events' }] }
  /** A device with a list of six wishes, not shared yet, and its sends counted. */
  async function six() {
    const clock = testClock()
    const net = network(clock)
    const owner = testDevice(net, clock, 'owner')
    const wishes = []
    for (const title of ['Scarf', 'Hat', 'Reel', 'Kite', 'Mug', 'Lamp']) wishes.push(await createItem(owner.db, { title }, clock.now()))
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: wishes.map((w) => w.id) })
    const real = owner.transport.publish.bind(owner.transport)
    const sends = { count: 0, flying: 0, most: 0, answer: undefined as PublishResult | ((nth: number) => PublishResult | undefined) | undefined }
    owner.transport.publish = async (...args) => {
      sends.count += 1
      const nth = sends.count
      sends.flying += 1
      sends.most = Math.max(sends.most, sends.flying)
      // (A send takes a moment: those that go out together are in flight together.)
      await new Promise((resolve) => setTimeout(resolve, 5))
      sends.flying -= 1
      return (typeof sends.answer === 'function' ? sends.answer(nth) : sends.answer) ?? real(...args)
    }
    return { clock, net, owner, list, sends, link: buildShareLink(list, BASE) }
  }

  it('a stop: the cut-offs of the wishes go out four at a time and the list\'s own event last, alone', async () => {
    const { owner, list, sends, net, link } = await six()
    expect((await publishList(owner, list.id)).ok).toBe(true)
    sends.count = 0
    sends.most = 0
    const kinds: number[] = []
    sends.answer = () => (kinds.push(sends.flying + 1), undefined)
    const r = await unpublishList(owner, list.id)
    expect(r.ok).toBe(true)
    expect(r.events.map((e) => e.kind)).toEqual(['tombstone', 'tombstone', 'tombstone', 'tombstone', 'tombstone', 'tombstone', 'meta'])
    expect(sends.count).toBe(7)
    expect(sends.most).toBe(4)
    // (How many were in flight as each was answered: four, then two, then one.)
    expect(kinds.slice(4).every((n) => n <= 2)).toBe(true)
    expect(kinds.at(-1)).toBe(1)
    const g = await openAsGiver(net, link, 'g')
    await waitFor(() => g.session.getSnapshot().status === 'unpublished')
  })

  it('a stop that no server answers is given up after its first four sends, and stays a stop that waits; the next run sends all of it', async () => {
    const { owner, list, sends, net, link } = await six()
    expect((await publishList(owner, list.id)).ok).toBe(true)
    sends.count = 0
    sends.answer = gaveUp
    const r = await unpublishList(owner, list.id)
    expect(r.ok).toBe(false)
    expect(sends.count).toBe(4)
    expect(r.events.map((e) => e.kind)).toEqual(['tombstone', 'tombstone', 'tombstone', 'tombstone'])
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(true)
    expect((await owner.db.sharedLists.get(list.id))?.syncPending).toBe(true)
    // The same for "Try again", and for the pass in the background.
    sends.count = 0
    expect((await resendUnpublished(owner, list.id)).ok).toBe(false)
    expect(sends.count).toBe(4)
    sends.count = 0
    sends.answer = undefined
    const again = await retryPendingSync(owner)
    expect(again.pending).toBe(false)
    expect(again.reports.flatMap((x) => x.events.map((e) => e.kind))).toEqual(['republish', 'republish', 'republish', 'republish', 'tombstone', 'tombstone', 'meta'])
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
    const g = await openAsGiver(net, link, 'g')
    await waitFor(() => g.session.getSnapshot().status === 'unpublished')
  })

  it('a stop that the servers refused is no stop taken: a wish put on the list since is cut off with the rest (another device may have sent it to the list that is still open)', async () => {
    const { clock, owner, list, sends } = await six()
    expect((await publishList(owner, list.id)).ok).toBe(true)
    sends.answer = refused
    const r = await unpublishList(owner, list.id)
    expect(r.ok).toBe(false)
    // (A refusal is an answer: the run goes on to the list's own event, which waits now.)
    expect(r.events.map((e) => e.kind)).toEqual(['tombstone', 'tombstone', 'tombstone', 'tombstone', 'tombstone', 'tombstone', 'meta'])
    const late = await createItem(owner.db, { title: 'Bell' }, clock.now())
    await addWishToList(owner, list.id, late.id)
    sends.answer = undefined
    const again = await retryPendingSync(owner)
    expect(again.pending).toBe(false)
    const kinds = again.reports.flatMap((x) => x.events.map((e) => e.kind))
    expect(kinds.filter((k) => k === 'tombstone')).toHaveLength(1)
    expect(kinds.filter((k) => k === 'republish')).toHaveLength(7)
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
  })

  it('a stop that was taken while one cut-off was not: that cut-off is sent again, and nothing else', async () => {
    const { owner, list, sends } = await six()
    expect((await publishList(owner, list.id)).ok).toBe(true)
    sends.count = 0
    sends.answer = (nth) => (nth === 2 ? refused : undefined)
    const r = await unpublishList(owner, list.id)
    expect(r.ok).toBe(false)
    expect(r.events.filter((e) => !e.result.ok)).toHaveLength(1)
    sends.answer = undefined
    sends.count = 0
    const again = await retryPendingSync(owner)
    expect(again.reports.flatMap((x) => x.events.map((e) => e.kind))).toEqual(['republish'])
    expect(sends.count).toBe(1)
    expect((await owner.db.events.toArray()).filter((row) => row.pending)).toEqual([])
  })

  it('a sync that no server answers is not sent again at once for a change made while it was under way', async () => {
    const { owner, list, sends } = await six()
    expect((await publishList(owner, list.id)).ok).toBe(true)
    await updateSharedList(owner, list.id, { name: 'Birthday 2027' })
    sends.count = 0
    const counted = owner.transport.publish
    owner.transport.publish = async (...args) => {
      // (The list is changed again while its event is on its way.)
      if (sends.count === 0) await updateSharedList(owner, list.id, { name: 'Birthday 2028' })
      return counted(...args)
    }
    sends.answer = gaveUp
    const r = await syncList(owner, list.id)
    expect(r.ok).toBe(false)
    // One send: the pass in the background sends the newer state, when a server answers.
    expect(sends.count).toBe(1)
    expect((await owner.db.sharedLists.get(list.id))?.syncPending).toBe(true)
    // (A refusal is an answer: the newer state is sent at once, as ever.)
    await updateSharedList(owner, list.id, { name: 'Birthday 2029' })
    sends.count = 0
    owner.transport.publish = async (...args) => {
      if (sends.count === 0) await updateSharedList(owner, list.id, { name: 'Birthday 2030' })
      return counted(...args)
    }
    sends.answer = refused
    await syncList(owner, list.id)
    expect(sends.count).toBeGreaterThan(1)
  })

  it('a first share that no server answers is given up after its first four wishes: the list\'s own event is not sent after wishes that are not out', async () => {
    const { owner, list, sends, net, link } = await six()
    sends.answer = gaveUp
    const r = await publishList(owner, list.id)
    expect(r.ok).toBe(false)
    expect(sends.count).toBe(4)
    expect(r.events.map((e) => e.kind)).toEqual(['item', 'item', 'item', 'item'])
    const waits = await owner.db.sharedLists.get(list.id)
    expect([waits?.linkPending, waits?.syncPending]).toEqual([true, true])
    // "Try again" with the servers back: everything goes out, the list's own event last.
    sends.count = 0
    sends.answer = undefined
    const again = await syncList(owner, list.id, { pendingOnly: true })
    expect(again.ok).toBe(true)
    expect(again.events.map((e) => e.kind)).toEqual(['republish', 'republish', 'republish', 'republish', 'item', 'item', 'meta'])
    const g = await openAsGiver(net, link, 'g')
    await waitFor(() => g.session.getSnapshot().items.length === 6)
  })

  it('a send that a server refused was answered: the run goes on, also where the others of its batch got no answer', async () => {
    const { owner, list, sends } = await six()
    expect((await publishList(owner, list.id)).ok).toBe(true)
    // Of the first four, one is refused and three get no answer; the rest is taken.
    sends.count = 0
    sends.answer = (nth) => (nth === 2 ? refused : nth <= 4 ? gaveUp : undefined)
    const r = await unpublishList(owner, list.id)
    expect(r.ok).toBe(false)
    expect(sends.count).toBe(7)
    // The list's own event is with the server: the link says "no longer shared".
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
    // And a batch in which one send is taken is no reason to stop either.
    const other = await six()
    other.sends.answer = (nth) => (nth === 1 ? undefined : nth <= 4 ? gaveUp : undefined)
    expect((await publishList(other.owner, other.list.id)).ok).toBe(false)
    expect(other.sends.count).toBe(7)
  })

  it('offline is the same: one batch is tried, and not every send in turn', async () => {
    const { owner, list, sends } = await six()
    expect((await publishList(owner, list.id)).ok).toBe(true)
    sends.count = 0
    owner.transport.offline = true
    sends.answer = undefined
    expect((await unpublishList(owner, list.id)).ok).toBe(false)
    expect(sends.count).toBe(4)
  })
})

describe('the cut-off of a deleted list whose sharing was stopped', () => {
  async function counted() {
    const clock = testClock()
    const net = network(clock)
    const made = await ownerWithList(net, clock)
    const real = made.owner.transport.publish.bind(made.owner.transport)
    const sends: boolean[] = []
    made.owner.transport.publish = async (...args) => {
      const r = await real(...args)
      sends.push(r.ok)
      return r
    }
    return { ...made, clock, sends }
  }

  it('tells of each send also where an event that no server took is sent again as it is', async () => {
    const { owner, list, sends } = await counted()
    owner.transport.offline = true
    expect((await unpublishList(owner, list.id)).ok).toBe(false)
    owner.transport.offline = false
    sends.length = 0
    const told: boolean[] = []
    const r = await deleteSharedList(owner, list.id, { sent: (ok) => told.push(ok) })
    // (The wish's tombstone, as it was signed for the stop, and the list's own event.)
    expect(sends).toEqual([true, true])
    expect(told).toEqual([true, true])
    // (The stop was given up at its first send: the list's own event is signed now.)
    expect(r.cutOff?.events.map((e) => e.kind)).toEqual(['republish', 'meta'])
  })

  it('sends nothing for a wish that was put on the list after its stop was taken: no server has anything of it', async () => {
    const { owner, list, clock, sends } = await counted()
    expect((await unpublishList(owner, list.id)).ok).toBe(true)
    const hat = await createItem(owner.db, { title: 'Hat' }, clock.now())
    await addWishToList(owner, list.id, hat.id)
    sends.length = 0
    const told: boolean[] = []
    owner.transport.offline = true
    const r = await deleteSharedList(owner, list.id, { sent: (ok) => told.push(ok) })
    expect(sends).toEqual([])
    expect(told).toEqual([])
    expect(r.cutOff?.ok).toBe(true)
  })

  it('still cuts off a wish that was put on the list while its stop waited: the stop is not with a server', async () => {
    const { owner, list, clock, sends } = await counted()
    owner.transport.offline = true
    expect((await unpublishList(owner, list.id)).ok).toBe(false)
    const hat = await createItem(owner.db, { title: 'Hat' }, clock.now())
    await addWishToList(owner, list.id, hat.id)
    owner.transport.offline = false
    sends.length = 0
    await deleteSharedList(owner, list.id)
    // (The first wish's tombstone again, the new wish's, and the list's own event.)
    expect(sends).toEqual([true, true, true])
  })

  it('cuts off every wish of a list that is shared, also one that this device has no event of: a send of it that was under way may have reached a server', async () => {
    const { owner, list, clock, sends } = await counted()
    // (Put on the list, and the list deleted before the send of it has written anything.)
    const hat = await createItem(owner.db, { title: 'Hat' }, clock.now())
    await addWishToList(owner, list.id, hat.id)
    sends.length = 0
    const told: boolean[] = []
    const r = await deleteSharedList(owner, list.id, { sent: (ok) => told.push(ok) })
    expect(sends).toEqual([true, true, true])
    expect(told).toEqual([true, true, true])
    expect(r.cutOff?.events.map((e) => e.kind)).toEqual(['tombstone', 'tombstone', 'meta'])
  })
})

describe('deleting a list whose link no server has yet', () => {
  it('does not wait for a cut-off; the retry pass cuts off what may have gone out', async () => {
    const clock = testClock()
    const net = network(clock)
    const owner = testDevice(net, clock, 'owner')
    const item = await createItem(owner.db, { title: 'Kite' }, clock.now())
    const draft = await createSharedList(owner, { name: 'Kites', itemIds: [item.id] })
    owner.transport.offline = true
    await publishList(owner, draft.id)
    const list = (await owner.db.sharedLists.get(draft.id))!
    expect(list.linkPending).toBe(true)
    let sends = 0
    const publish = owner.transport.publish.bind(owner.transport)
    owner.transport.publish = (...args) => {
      sends += 1
      return publish(...args)
    }
    expect((await deleteSharedList(owner, list.id)).cutOff).toEqual({ listId: list.id, ok: false, events: [] })
    expect(sends).toBe(0)
    expect((await owner.db.retiredLists.get(topicOfList(list)))?.pending).toBeDefined()
    owner.transport.offline = false
    await repairRetiredLists(owner)
    expect(sends).toBeGreaterThan(0)
    expect((await owner.db.retiredLists.get(topicOfList(list)))?.pending).toBeUndefined()
  })
})

describe('the check a list\'s page makes when it opens (repairOwnerList)', () => {
  /**
   * A shared list whose relays answer a question at once, while the answer reaches the device
   * only after `open()`: by then it is an old answer.
   */
  async function oldAnswer() {
    const clock = testClock()
    const net = network(clock)
    const owner = testDevice(net, clock, 'owner')
    const item = await createItem(owner.db, { title: 'Kite' }, clock.now())
    const list = await createSharedList(owner, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(owner, list.id)).ok).toBe(true)
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (open = resolve))
    const asked = { count: 0 }
    const fetch = owner.transport.fetch.bind(owner.transport)
    const hold = () => {
      owner.transport.fetch = async (...args) => {
        asked.count += 1
        const answer = await fetch(...args)
        await gate
        return answer
      }
    }
    // What is sent from `count()` on.
    const sent = { count: 0 }
    const publish = owner.transport.publish.bind(owner.transport)
    const count = () => {
      owner.transport.publish = async (...args) => {
        sent.count += 1
        return publish(...args)
      }
    }
    return { clock, net, owner, list, open, asked, hold, sent, count }
  }

  it('does not hold a change\'s send up while the relays\' answer is on its way, and does not send again what a relay took meanwhile', async () => {
    const { clock, net, owner, list, open, asked, hold, sent, count } = await oldAnswer()
    hold()
    const check = repairOwnerList(owner, list.id)
    await waitFor(() => asked.count > 0)
    await updateSharedList(owner, list.id, { name: 'Kites and more' })
    const change = await Promise.race([syncList(owner, list.id), new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 300))])
    expect(change).not.toBe('held')
    expect(change).toMatchObject({ ok: true })
    // The check then goes on with an answer that is older than that send: the changed list is
    // not in it. It takes nothing back, and does not send the change a second time.
    count()
    open()
    expect((await check).ok).toBe(true)
    expect(sent.count).toBe(0)
    expect(asked.count).toBe(1)
    expect(await owner.db.sharedLists.get(list.id)).toMatchObject({ name: 'Kites and more' })
    expect((await owner.db.sharedLists.get(list.id))?.syncPending).toBeUndefined()
    const g = await openAsGiver(net, buildShareLink(list, BASE), 'g', clock)
    await waitFor(() => g.session.getSnapshot().meta?.name === 'Kites and more')
  })

  it('does not send again a change that waited when the relays were asked and went out before the answer came', async () => {
    const { owner, list, open, asked, hold, sent, count } = await oldAnswer()
    // A change made offline waits, signed, on the device.
    owner.transport.offline = true
    await updateSharedList(owner, list.id, { name: 'Kites and more' })
    expect((await syncList(owner, list.id)).ok).toBe(false)
    owner.transport.offline = false
    hold()
    const check = repairOwnerList(owner, list.id)
    await waitFor(() => asked.count > 0)
    // The retry sends that same event, and a relay takes it.
    expect((await syncList(owner, list.id, { pendingOnly: true })).ok).toBe(true)
    count()
    open()
    expect((await check).ok).toBe(true)
    expect(sent.count).toBe(0)
    expect((await owner.db.sharedLists.get(list.id))?.syncPending).toBeUndefined()
  })

  it('still sends what no relay has: an event that waits when the answer comes', async () => {
    const { owner, list, open, asked, hold, sent, count } = await oldAnswer()
    owner.transport.offline = true
    await updateSharedList(owner, list.id, { name: 'Kites and more' })
    expect((await syncList(owner, list.id)).ok).toBe(false)
    owner.transport.offline = false
    hold()
    const check = repairOwnerList(owner, list.id)
    await waitFor(() => asked.count > 0)
    count()
    open()
    expect((await check).ok).toBe(true)
    expect(sent.count).toBeGreaterThan(0)
    expect((await owner.db.sharedLists.get(list.id))?.syncPending).toBeUndefined()
  })

  it('does not send again a wish that was put on the list, and taken by a relay, after the relays were asked', async () => {
    const { clock, net, owner, list, open, asked, hold, sent, count } = await oldAnswer()
    hold()
    const check = repairOwnerList(owner, list.id)
    await waitFor(() => asked.count > 0)
    // A wish this device did not hold for the list when the question was put: the answer says
    // nothing of it, and it is not judged by the answer.
    const reel = await createItem(owner.db, { title: 'Reel' }, clock.now())
    await addWishToList(owner, list.id, reel.id)
    expect((await syncList(owner, list.id)).ok).toBe(true)
    count()
    open()
    expect((await check).ok).toBe(true)
    expect(sent.count).toBe(0)
    const g = await openAsGiver(net, buildShareLink(list, BASE), 'g', clock)
    await waitFor(() => g.session.getSnapshot().items.length === 2)
  })

  it('sends a stop that waits: a list that is no longer shared has nothing else that would send it', async () => {
    const { clock, net, owner, list, sent, count } = await oldAnswer()
    owner.transport.offline = true
    expect((await unpublishList(owner, list.id)).ok).toBe(false)
    owner.transport.offline = false
    count()
    expect((await repairOwnerList(owner, list.id)).ok).toBe(true)
    expect(sent.count).toBeGreaterThan(0)
    const g = await openAsGiver(net, buildShareLink(list, BASE), 'g', clock)
    await waitFor(() => g.session.getSnapshot().status === 'unpublished')
  })

  it('judges nothing missing where no relay answers: what a relay took is not sent again, and a stop that was taken does not come to wait', async () => {
    const { net, owner, list, sent, count } = await oldAnswer()
    expect((await unpublishList(owner, list.id)).ok).toBe(true)
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
    owner.transport.offline = true
    count()
    const before = sent.count
    await repairOwnerList(owner, list.id)
    expect(sent.count).toBe(before)
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
    expect((await owner.db.events.toArray()).filter((row) => row.pending)).toEqual([])
    // With an answer that lacks them, they are sent again.
    owner.transport.offline = false
    net.store.clear()
    await repairOwnerList(owner, list.id)
    expect(sent.count).toBeGreaterThan(before)
  })

  it('drops an answer about a link that was replaced meanwhile, and asks about the new one', async () => {
    const { clock, net, owner, list, open, asked, hold } = await oldAnswer()
    hold()
    const check = repairOwnerList(owner, list.id)
    await waitFor(() => asked.count > 0)
    const before = asked.count
    owner.transport.fetch = Object.getPrototypeOf(owner.transport).fetch.bind(owner.transport)
    expect((await rotateList(owner, list.id)).published.ok).toBe(true)
    let again = 0
    const fetch = owner.transport.fetch.bind(owner.transport)
    owner.transport.fetch = async (...args) => {
      again += 1
      return fetch(...args)
    }
    open()
    expect((await check).ok).toBe(true)
    expect(before).toBe(1)
    // (The old answer was about the old link's events: the new link's are asked for.)
    expect(again).toBe(1)
    const fresh = await owner.db.sharedLists.get(list.id)
    const g = await openAsGiver(net, buildShareLink(fresh!, BASE), 'g', clock)
    await waitFor(() => g.session.getSnapshot().meta?.name === 'Kites')
  })
})

describe('deleting a list while a send of it is under way', () => {
  /** A list whose sends wait at the transport until `open()`. */
  async function heldSends(shared: boolean) {
    const clock = testClock()
    const net = network(clock)
    const owner = testDevice(net, clock, 'owner')
    const item = await createItem(owner.db, { title: 'Kite' }, clock.now())
    const list = await createSharedList(owner, { name: 'Kites', itemIds: [item.id] })
    if (shared) expect((await publishList(owner, list.id)).ok).toBe(true)
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (open = resolve))
    const held = { count: 0 }
    // What was sent, in the order it was handed to the servers: each event's slot and time.
    const sent: { d: string; at: number }[] = []
    const publish = owner.transport.publish.bind(owner.transport)
    owner.transport.publish = async (...args) => {
      held.count += 1
      await gate
      const event = args[0]
      sent.push({ d: event.tags.find((t) => t[0] === 'd')?.[1] ?? '', at: event.created_at })
      return publish(...args)
    }
    return { clock, net, owner, list, open, held, sent }
  }

  it('a list no server has yet goes at once; the cut-off follows the send, and is the newer event', async () => {
    const { clock, net, owner, list, open, held, sent } = await heldSends(false)
    const send = publishList(owner, list.id)
    await waitFor(() => held.count > 0)
    expect((await deleteSharedList(owner, list.id)).cutOff).toEqual({ listId: list.id, ok: false, events: [] })
    expect(await owner.db.sharedLists.get(list.id)).toBeUndefined()
    // The retry pass waits its turn behind the send, which reaches the servers after all.
    const repaired = repairRetiredLists(owner)
    // (Time for the pass to build its events, were it not waiting: the clock has not moved.)
    await new Promise((resolve) => setTimeout(resolve, 30))
    const before = held.count
    open()
    expect((await send).ok).toBe(true)
    expect((await repaired).every((r) => r.ok)).toBe(true)
    // Nothing of the cut-off was made while the send was held: each of its events is later
    // than the send's event in the same slot. Made at the same moment, the two would carry the
    // same time, and a server keeps whichever has the lower id.
    expect(held.count).toBeGreaterThan(before)
    const slots = new Map<string, number[]>()
    for (const e of sent) slots.set(e.d, [...(slots.get(e.d) ?? []), e.at])
    const twice = [...slots.values()].filter((times) => times.length > 1)
    expect(twice.length).toBeGreaterThan(0)
    for (const times of twice) expect(times.at(-1)).toBeGreaterThan(times[0]!)
    expect(await owner.db.sharedLists.get(list.id)).toBeUndefined()
    expect((await owner.db.retiredLists.get(topicOfList(list)))?.pending).toBeUndefined()
    const g = await openAsGiver(net, buildShareLink(list, BASE), 'g', clock)
    await waitFor(() => g.session.getSnapshot().status === 'unpublished')
  })

  it('a new link that is being made for a list deleted meanwhile does not bring the list back', async () => {
    const clock = testClock()
    const net = network(clock)
    const owner = testDevice(net, clock, 'owner')
    const item = await createItem(owner.db, { title: 'Kite' }, clock.now())
    const list = await createSharedList(owner, { name: 'Kites', itemIds: [item.id] })
    owner.transport.offline = true
    await publishList(owner, list.id)
    // The list is deleted (in another tab, say) just after "Make a new link" has read it.
    const get = owner.db.sharedLists.get.bind(owner.db.sharedLists)
    let read = 0
    owner.db.sharedLists.get = (async (id: string) => {
      const l = await get(id)
      if (id === list.id && read++ === 0) await deleteSharedList(owner, list.id)
      return l
    }) as typeof owner.db.sharedLists.get
    const rotated = await rotateList(owner, list.id).then(
      () => 'made',
      (e: unknown) => (isHippoError(e, 'not-found') ? 'not-found' : 'failed'),
    )
    owner.db.sharedLists.get = get
    expect(read).toBeGreaterThan(0)
    expect(rotated).toBe('not-found')
    expect(await owner.db.sharedLists.get(list.id)).toBeUndefined()
    // One retired record, the deletion's: none for a new link that was never made.
    expect((await owner.db.retiredLists.toArray()).map((r) => r.reason)).toEqual(['deleted'])
  })

  it('a retry pass that had read the list before it was deleted passes over it, and still cuts it off', async () => {
    const clock = testClock()
    const net = network(clock)
    const owner = testDevice(net, clock, 'owner')
    const item = await createItem(owner.db, { title: 'Kite' }, clock.now())
    const first = await createSharedList(owner, { name: 'Books', itemIds: [item.id] })
    const second = await createSharedList(owner, { name: 'Kites', itemIds: [item.id] })
    owner.transport.offline = true
    await publishList(owner, first.id)
    await publishList(owner, second.id)
    owner.transport.offline = false
    // The pass is held at its first send; the other list is deleted meanwhile.
    let open: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (open = resolve))
    const held = { count: 0 }
    const publish = owner.transport.publish.bind(owner.transport)
    owner.transport.publish = async (...args) => {
      held.count += 1
      await gate
      return publish(...args)
    }
    const pass = retryPendingSync(owner)
    await waitFor(() => held.count > 0)
    const order = (await owner.db.sharedLists.toArray()).filter((l) => l.syncPending).map((l) => l.id)
    const later = order[1]!
    await deleteSharedList(owner, later)
    open()
    const done = await pass
    expect(done.reports.every((r) => r.ok)).toBe(true)
    expect(done.pending).toBe(false)
    expect((await owner.db.retiredLists.toArray()).every((r) => r.pending === undefined)).toBe(true)
  })

  it('a shared list goes from this device at once, and its link is cut off after the send', async () => {
    const { clock, net, owner, list, open, held } = await heldSends(true)
    await updateSharedList(owner, list.id, { name: 'Kites and more' })
    const send = syncList(owner, list.id)
    await waitFor(() => held.count > 0)
    let deleted = false
    let gone = false
    // (`removed` is the word that the list is off the device: it comes before the cut-off's answer.)
    let removed: 'before the answer' | 'after the answer' | null = null
    const deletion = deleteSharedList(owner, list.id, { removed: () => (removed = deleted ? 'after the answer' : 'before the answer') }).then((r) => {
      deleted = true
      return r
    })
    void (async () => {
      while ((await owner.db.sharedLists.get(list.id)) !== undefined) await new Promise((resolve) => setTimeout(resolve, 5))
      gone = true
    })()
    await waitFor(() => gone)
    await waitFor(() => removed !== null)
    expect(removed).toBe('before the answer')
    expect(deleted).toBe(false)
    open()
    await send
    expect((await deletion).cutOff?.ok).toBe(true)
    expect(await owner.db.sharedLists.get(list.id)).toBeUndefined()
    const g = await openAsGiver(net, buildShareLink(list, BASE), 'g', clock)
    await waitFor(() => g.session.getSnapshot().status === 'unpublished')
  })
})

describe('FR-25 after rotation and deletion (finding 2)', () => {
  it('refuses the old link on the owner device after a rotation, even when the cut-off failed', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list, link } = await ownerWithList(net, clock)
    owner.transport.offline = true
    await rotateList(owner, list.id)
    owner.transport.offline = false
    await expect(addGuestListFromLink(owner, link)).rejects.toSatisfy((e: unknown) => isHippoError(e, 'own-list'))
    expect(await owner.db.guestLists.count()).toBe(0)
  })

  it('refuses the link of a deleted list, and a guest record added before is refused at open', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list, link } = await ownerWithList(net, clock)
    await deleteSharedList(owner, list.id)
    await expect(addGuestListFromLink(owner, link)).rejects.toSatisfy((e: unknown) => isHippoError(e, 'own-list'))
    // A guest record that slipped in (for example from an old backup) cannot be opened either.
    const keys = deriveListKeys(list.listSecret)
    await owner.db.guestLists.put({
      topic: keys.topic,
      ownerPubkey: publicKeyOf(list.ownerSecretKey),
      listSecret: list.listSecret,
      relays: list.relays,
      guestSecretKey: generateSigningKey(),
      addedAt: 1,
      lastOpenedAt: 1,
    })
    await expect(openGuestList(owner, keys.topic)).rejects.toSatisfy((e: unknown) => isHippoError(e, 'own-list'))
  })

  it('refuses a link that reuses an owned owner key with a different secret', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list } = await ownerWithList(net, clock)
    const payload = encodeSharePayload({ ownerPubkey: publicKeyOf(list.ownerSecretKey), listSecret: generateListSecret() })
    await expect(addGuestListFromLink(owner, buildShareUrl(BASE, payload))).rejects.toSatisfy((e: unknown) => isHippoError(e, 'own-list'))
  })
})

describe('claim ordering (finding 3)', () => {
  function setup() {
    const listSecret = generateListSecret()
    const keys = deriveListKeys(listSecret)
    const now = Date.UTC(2026, 10, 1)
    const ctx = { topic: keys.topic, ownerPubkey: publicKeyOf(generateSigningKey()), contentKey: keys.contentKey, claimsKey: keys.claimsKey, now: () => now }
    const claim = (extra: Partial<ClaimPayload> = {}): ClaimPayload => ({
      v: 1, id: randomId(), itemId: randomId(), kind: 'full', status: 'reserved', createdAt: now, updatedAt: now, ...extra,
    })
    const sign = (p: ClaimPayload, createdAtSec = Math.floor(now / 1000)) =>
      buildClaimEvent(p, keys.claimsKey, { topic: keys.topic, secretKey: generateSigningKey(), createdAt: createdAtSec })
    return { now, ctx, claim, sign }
  }

  it('rejects claims dated more than 10 minutes in the future (payload or event)', () => {
    const { now, ctx, claim, sign } = setup()
    const skew = LIMITS.futureSkewMs
    expect(receiveEvent(sign(claim({ createdAt: now + skew - 1000 })), ctx).ok).toBe(true)
    expect(receiveEvent(sign(claim({ createdAt: now + skew + 1000 })), ctx)).toEqual({ ok: false, reason: 'future' })
    expect(receiveEvent(sign(claim({ updatedAt: now + skew + 1000 })), ctx)).toEqual({ ok: false, reason: 'future' })
    expect(receiveEvent(sign(claim(), Math.floor((now + skew) / 1000) + 5), ctx)).toEqual({ ok: false, reason: 'future' })
  })

  it('a backdated claim from another giver cannot displace a purchased claim, end to end', async () => {
    const clock = testClock()
    const net = network(clock)
    const { scarf, list, link } = await ownerWithList(net, clock)
    const sid = sharedItemIdFor(list, scarf.id)
    const honest = await openAsGiver(net, link, 'honest', clock)
    const { claim } = await honest.session.claim(sid)
    await honest.session.markPurchased(claim.id)
    // Mallory holds the link and publishes a claim dated at the epoch.
    const keys = deriveListKeys(list.listSecret)
    const evil: ClaimPayload = { v: 1, id: randomId(), itemId: sid, kind: 'full', status: 'reserved', createdAt: 0, updatedAt: 0 }
    // The event itself can only be backdated so far: an event older than its ~400-day lifetime is expired.
    const event = buildClaimEvent(evil, keys.claimsKey, { topic: keys.topic, secretKey: generateSigningKey(), createdAt: Math.floor(clock.now() / 1000) - 300 * DAY })
    expect((await honest.device.transport.publish(event)).ok).toBe(true)
    await waitFor(() => (honest.session.getSnapshot().items[0]?.state.rows.length ?? 0) === 2)
    const state = honest.session.getSnapshot().items[0]?.state
    expect(state?.status).toBe('purchased')
    expect(state?.rows.find((r) => r.mine)?.conflict).toBe(false)
    expect(state?.rows.find((r) => !r.mine)?.conflict).toBe(true)
  })

  it('dates a claim drafted offline when it first reaches a relay, and caches it before showing it', async () => {
    const clock = testClock()
    const net = network(clock)
    const { scarf, list, link } = await ownerWithList(net, clock)
    const g = await openAsGiver(net, link, 'g', clock)
    g.device.transport.offline = true
    const drafted = clock.now()
    const { claim, result } = await g.session.claim(sharedItemIdFor(list, scarf.id))
    expect(result.ok).toBe(false)
    const row = await g.device.db.events.get([g.guest.topic, claimSlot(g.guest.topic, claim.id)])
    expect(row).toMatchObject({ pending: true, unsent: true })

    clock.advance(3 * DAY * 1000)
    g.device.transport.offline = false
    await g.session.repair()
    const sent = g.session.getSnapshot().items[0]?.state.rows.find((r) => r.mine)
    expect(g.session.getSnapshot().pendingClaimIds).toEqual([])
    expect(sent?.createdAt).toBe(clock.now())
    expect(sent?.createdAt).toBeGreaterThan(drafted)
    const after = await g.device.db.events.get([g.guest.topic, claimSlot(g.guest.topic, claim.id)])
    expect(after?.pending).toBeUndefined()
    expect(after?.unsent).toBeUndefined()
  })

  it('ignores new claim slots beyond the per-list cap', () => {
    const { ctx, claim, sign } = setup()
    const limits = LIMITS as { claimsPerList: number }
    const saved = limits.claimsPerList
    limits.claimsPerList = 3
    try {
      const state = new ListState(ctx)
      const outcomes = [0, 1, 2, 3].map(() => state.ingest(sign(claim())).outcome)
      expect(outcomes).toEqual(['accepted', 'accepted', 'accepted', 'too-many'])
    } finally {
      limits.claimsPerList = saved
    }
  })
})

describe('metadata (finding 4)', () => {
  it('derives item ids per list: the same wish has unrelated ids in two lists and after rotation', async () => {
    const clock = testClock()
    const net = network(clock)
    const owner = testDevice(net, clock, 'owner')
    const wish = await createItem(owner.db, { title: 'Scarf' }, clock.now())
    const a = await createSharedList(owner, { name: 'A', itemIds: [wish.id] })
    const b = await createSharedList(owner, { name: 'B', itemIds: [wish.id] })
    await publishList(owner, a.id)
    await publishList(owner, b.id)
    const { list: a2 } = await rotateList(owner, a.id)
    const tags = net.store.all().flatMap((e) => e.tags.map((t) => t.join('=')))
    expect(tags.some((t) => t.includes(wish.id))).toBe(false)
    const ids = [sharedItemIdFor(a, wish.id), sharedItemIdFor(b, wish.id), sharedItemIdFor(a2, wish.id)]
    expect(new Set(ids).size).toBe(3)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(localItemIdFor({ ...b }, ids[1] ?? '')).toBe(wish.id)
    // Item d-tags under different topics never share a suffix.
    const suffixes = net.store.all().map((e) => e.tags.find((t) => t[0] === 'd')?.[1]?.split(':').slice(2).join(':')).filter((s) => s?.startsWith('item:'))
    expect(new Set(suffixes).size).toBe(suffixes.length)
  })

  it('expiration tags do not reveal the event date', async () => {
    const clock = testClock()
    const net = network(clock)
    const { list } = await ownerWithList(net, clock)
    const meta = net.store.all().find((e) => e.tags.some((t) => t[0] === 'd' && t[1] === metaSlot(topicOfList(list))))
    const exp = meta ? expirationOf(meta) : undefined
    const created = meta?.created_at ?? 0
    const floor = expirationFor(created, 0)
    expect(exp).toBeGreaterThanOrEqual(floor)
    expect(exp).toBeLessThanOrEqual(floor + 30 * DAY)
    expect(new Date(floor * 1000).getUTCDate()).toBe(1)
    // Event date 2027-03-14 + 180 days would be 2027-09-10.
    expect(exp).not.toBe(Date.UTC(2027, 8, 10) / 1000)
  })

  it('drops movedTo from meta payloads (the field no longer exists)', () => {
    const m = parseListMetaPayload({ v: 1, name: 'x', itemIds: [], showPrices: true, showNotes: true, status: 'published', updatedAt: 1, movedTo: 'javascript:alert(1)' })
    expect(m).not.toHaveProperty('movedTo')
  })
})

describe('expiry (finding 5)', () => {
  it('a giver re-signs their own live claim when it is close to expiry, keeping its claim time', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, scarf, list, link } = await ownerWithList(net, clock)
    const g = await openAsGiver(net, link, 'g', clock)
    const { claim } = await g.session.claim(sharedItemIdFor(list, scarf.id))
    const first = g.session.getSnapshot().items[0]?.state.rows[0]
    clock.advance(400 * DAY * 1000)
    await repairOwnerList(owner, list.id) // keep the list itself alive too
    await g.session.repair()
    const ev = net.store.all().find((e) => e.tags.some((t) => t[0] === 'd' && t[1] === claimSlot(g.guest.topic, claim.id)))
    expect(ev?.created_at).toBe(Math.floor(clock.now() / 1000))
    expect(g.session.getSnapshot().items[0]?.state.rows[0]?.createdAt).toBe(first?.createdAt)
  })

  it('re-signs own events close to expiry, so an unchanged list stays visible after 400 days', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, scarf, list, link } = await ownerWithList(net, clock)
    clock.advance(400 * DAY * 1000) // within 60 days of the earliest possible expiry
    await updateSharedList(owner, list.id, { name: 'Birthday 2' })
    const r = await syncList(owner, list.id)
    expect(r.events.map((e) => e.kind).sort()).toEqual(['item', 'meta'])
    clock.advance(100 * DAY * 1000) // past the original items' expiry
    const g = await openAsGiver(net, link, 'g', clock)
    await waitFor(() => g.session.getSnapshot().items.length === 1)
    expect(g.session.getSnapshot().items[0]?.item.id).toBe(sharedItemIdFor(list, scarf.id))
  })

  it('repair re-signs near-expiry events of an unchanged list', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list } = await ownerWithList(net, clock)
    clock.advance(400 * DAY * 1000)
    const r = await repairOwnerList(owner, list.id)
    expect(r.events.map((e) => e.kind).sort()).toEqual(['item', 'meta'])
  })

  it('drops expired events on receive and from the giver cache', async () => {
    const clock = testClock()
    const net = network(clock)
    const { list, link } = await ownerWithList(net, clock)
    const g = await openAsGiver(net, link, 'g', clock)
    await waitFor(() => g.session.getSnapshot().items.length === 1)
    g.session.stop()
    const keys = deriveListKeys(list.listSecret)
    const expired = buildMetaEvent(
      { v: 1, name: 'x', itemIds: [], showPrices: true, showNotes: true, status: 'published', updatedAt: 1 },
      keys.contentKey,
      { topic: keys.topic, secretKey: list.ownerSecretKey, createdAt: 1000 },
    )
    expect(receiveEvent(expired, { ...keys, ownerPubkey: publicKeyOf(list.ownerSecretKey), now: clock.now })).toEqual({ ok: false, reason: 'expired' })
    clock.advance(500 * DAY * 1000)
    const again = await openGuestList(g.device, g.guest.topic, { eoseTimeoutMs: 100, retryMs: 50 })
    sessions.push(again)
    await again.start()
    expect(again.getSnapshot().meta).toBeNull()
    expect(await g.device.db.events.where('topic').equals(g.guest.topic).count()).toBe(0)
  })

  it('RelayStore refuses an expired event even when a copy is still stored', () => {
    let now = 100
    const store = new RelayStore(() => now)
    const e = { id: 'a'.repeat(64), pubkey: 'b'.repeat(64), sig: 'c'.repeat(128), kind: 30078, created_at: 50, content: '', tags: [['d', 'x'], ['expiration', '200']] }
    expect(store.add(e)).toBe('stored')
    now = 300
    expect(store.add(e)).toBe('expired')
    expect(store.all()).toEqual([])
  })
})

describe('relay URLs (findings 6 and 7)', () => {
  it('accepts only public wss:// relays in lists, links, settings and backups', () => {
    for (const ok of ['wss://relay.damus.io', 'wss://nos.lol:443/', 'wss://8.8.8.8', 'wss://[2001:4860::8888]', 'wss://relay.example.com/path']) {
      expect([ok, isRelayUrl(ok)]).toEqual([ok, true])
    }
    for (const bad of [
      'ws://relay.damus.io',
      'ws://127.0.0.1:7447',
      'wss://127.0.0.1',
      'wss://localhost',
      'wss://foo.localhost',
      'wss://10.1.2.3',
      'wss://172.16.0.1',
      'wss://192.168.0.10',
      'wss://169.254.169.254',
      'wss://100.64.0.1',
      'wss://0.0.0.0',
      'wss://0x7f000001',
      'wss://[::1]',
      'wss://[fe80::1]',
      'wss://[fd12::1]',
      'wss://[::ffff:127.0.0.1]',
      'wss://printer.local',
      'wss://nas.home.arpa',
      'wss://intranet',
      'wss://user:pw@relay.example.com',
      'wss://relay.example.com/#x',
      'https://relay.example.com',
    ]) {
      expect([bad, isRelayUrl(bad)]).toEqual([bad, false])
    }
  })

  it('allows ws:// and loopback only for the developer override', () => {
    expect(isLoopbackRelayUrl('ws://127.0.0.1:7447')).toBe(true)
    expect(isLoopbackRelayUrl('ws://localhost:7447')).toBe(true)
    expect(isLoopbackRelayUrl('wss://relay.damus.io')).toBe(false)
    expect(isLoopbackRelayUrl('ws://192.168.1.2:7447')).toBe(false)
  })
})

describe('hostile merge import (finding 8)', () => {
  it('never swaps keys, owner key or relays of lists already on the device', async () => {
    const clock = testClock()
    const net = network(clock)
    const { link } = await ownerWithList(net, clock, 'someone')
    const victim = testDevice(net, clock, 'victim')
    const mine = await createSharedList(victim, { name: 'Mine' })
    const guest = await addGuestListFromLink(victim, link)
    const file = JSON.parse(JSON.stringify(await exportData(victim.db))) as {
      sharedLists: Array<Record<string, unknown>>
      guestLists: Array<Record<string, unknown>>
    }
    const attackerKey = generateSigningKey()
    const evilShared = file.sharedLists[0]
    const evilGuest = file.guestLists[0]
    if (!evilShared || !evilGuest) throw new Error('fixture')
    evilShared.ownerSecretKey = attackerKey
    evilShared.listSecret = generateListSecret()
    evilShared.name = 'Hijacked'
    evilGuest.ownerPubkey = publicKeyOf(generateSigningKey())
    evilGuest.relays = ['wss://relay.evil.example']
    evilGuest.guestSecretKey = generateSigningKey()

    const r = await importData(victim.db, file)
    expect(r.skippedLists).toBe(2)
    expect(await victim.db.sharedLists.get(mine.id)).toEqual(mine)
    expect(await victim.db.guestLists.get(guest.topic)).toEqual(guest)
  })

  it('refuses a file that would make one of my lists a guest list (FR-25), on either side', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list, link } = await ownerWithList(net, clock)
    // A guest record for my own list, crafted into a file.
    const other = openDb(`hippo-test-${randomId()}`)
    const parsed = parseShareLink(link)
    await other.guestLists.put({
      topic: deriveListKeys(parsed.listSecret).topic,
      ownerPubkey: parsed.ownerPubkey,
      listSecret: parsed.listSecret,
      relays: [...list.relays],
      guestSecretKey: generateSigningKey(),
      addedAt: 1,
      lastOpenedAt: 1,
    })
    const hostile = JSON.parse(JSON.stringify(await exportData(other))) as unknown
    await expect(importData(owner.db, hostile)).rejects.toSatisfy((e: unknown) => isHippoError(e, 'invalid-import'))
    expect(await owner.db.guestLists.count()).toBe(0)

    // The other way round: importing a shared list that this device holds as a guest.
    const giver = testDevice(net, clock, 'giver')
    await addGuestListFromLink(giver, link)
    const ownerFile = JSON.parse(JSON.stringify(await exportData(owner.db))) as unknown
    await expect(importData(giver.db, ownerFile)).rejects.toSatisfy((e: unknown) => isHippoError(e, 'invalid-import'))
    expect(await giver.db.sharedLists.count()).toBe(0)
  })

  it('replace mode remembers dropped owned lists, so FR-25 still holds', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, link } = await ownerWithList(net, clock)
    const empty = JSON.parse(JSON.stringify(await exportData(openDb(`hippo-test-${randomId()}`)))) as unknown
    await importData(owner.db, empty, { mode: 'replace' })
    expect(await owner.db.sharedLists.count()).toBe(0)
    await expect(addGuestListFromLink(owner, link)).rejects.toSatisfy((e: unknown) => isHippoError(e, 'own-list'))
  })

  it('exports and imports retired lists', async () => {
    const clock = testClock()
    const net = network(clock)
    const { owner, list, link } = await ownerWithList(net, clock)
    await rotateList(owner, list.id)
    const file = JSON.parse(JSON.stringify(await exportData(owner.db))) as unknown
    const restored = testDevice(net, clock, 'restored')
    await importData(restored.db, file)
    expect(await restored.db.retiredLists.count()).toBe(1)
    await expect(addGuestListFromLink(restored, link)).rejects.toSatisfy((e: unknown) => isHippoError(e, 'own-list'))
  })
})

describe('guest share link helper', () => {
  it('rebuilds the link of a list shared with me', async () => {
    const clock = testClock()
    const net = network(clock)
    const { link } = await ownerWithList(net, clock)
    const d = testDevice(net, clock, 'g')
    const g = await addGuestListFromLink(d, link)
    expect(buildGuestShareLink(g, BASE)).toBe(link)
    const custom = { ...g, relays: ['wss://relay.example.com'] }
    expect(parseShareLink(buildGuestShareLink(custom, BASE)).relays).toEqual(['wss://relay.example.com'])
  })
})
