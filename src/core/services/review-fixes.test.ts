// @vitest-environment node
// Hidden guest lists, closed contributions, owner sync tracking and
// tracking-parameter stripping.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publicKeyOf } from '../crypto/keys.ts'
import { isHippoError } from '../errors.ts'
import { testClock, testDevice, waitFor } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { exportData } from './backup.ts'
import { draftFromCapture, stripTrackingParams } from './capture.ts'
import { addGuestListFromLink, getGuestList, hideGuestList, listGuestLists, openGuestList, type GiverListSession } from './giver-lists.ts'
import {
  buildShareLink,
  createSharedList,
  getSharedList,
  hasPendingSync,
  oldLinkStaysOn,
  resendUnpublished,
  stopStaysUnsent,
  publishList,
  removeWishFromList,
  retryPendingSync,
  rotateList,
  sharedItemIdFor,
  syncList,
  syncListsForItem,
  unpublishList,
  updateSharedList,
} from './owner-lists.ts'
import { archiveItem, createItem, updateItem } from './wishlist.ts'

const BASE = 'https://hippo.example/app/'
const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
})

async function setup() {
  const network = new MemoryNetwork()
  const clock = testClock()
  const owner = testDevice(network, clock, 'owner')
  const bike = await createItem(owner.db, { title: 'Bike', price: { amount: 30000, currency: 'EUR' }, allowContributions: true }, clock.now())
  const lamp = await createItem(owner.db, { title: 'Lamp' }, clock.now())
  const list = await createSharedList(owner, { name: 'Birthday', itemIds: [bike.id, lamp.id] })
  await publishList(owner, list.id)
  return { network, clock, owner, bike, lamp, list, link: buildShareLink(list, BASE) }
}

async function open(device: ReturnType<typeof testDevice>, topic: string) {
  const s = await openGuestList(device, topic, { eoseTimeoutMs: 200, retryMs: 50 })
  sessions.push(s)
  await s.start()
  await waitFor(() => s.getSnapshot().status === 'live' && s.getSnapshot().meta !== null)
  return s
}

describe('hiding a list shared with me', () => {
  it('keeps the guest key, so reopening the link makes my claims mine again', async () => {
    const { network, clock, link, lamp, list } = await setup()
    const ann = testDevice(network, clock, 'ann')
    const guest = await addGuestListFromLink(ann, link)
    const s1 = await open(ann, guest.topic)
    await s1.setNickname('Ann')
    const lampId = sharedItemIdFor(list, lamp.id)
    const { claim } = await s1.claim(lampId)
    s1.stop()

    await hideGuestList(ann, guest.topic)
    expect(await listGuestLists(ann.db)).toEqual([])
    await expect(openGuestList(ann, guest.topic)).rejects.toSatisfy((e) => isHippoError(e, 'not-found'))
    const hidden = await getGuestList(ann.db, guest.topic)
    expect(hidden?.hiddenAt).toBeDefined()
    expect(hidden?.guestSecretKey).toBe(guest.guestSecretKey)
    // Backups still carry the key.
    expect((await exportData(ann.db)).guestLists.map((g) => g.guestSecretKey)).toEqual([guest.guestSecretKey])

    const again = await addGuestListFromLink(ann, link)
    expect(again.guestSecretKey).toBe(guest.guestSecretKey)
    expect(again.hiddenAt).toBeUndefined()
    expect(again.nickname).toBe('Ann')
    expect((await listGuestLists(ann.db)).length).toBe(1)
    const s2 = await open(ann, guest.topic)
    await waitFor(() => s2.getSnapshot().items.some((i) => i.state.rows.some((r) => r.mine)))
    const row = s2.getSnapshot().items.find((i) => i.item.id === lampId)?.state.rows[0]
    expect(row).toMatchObject({ mine: true, claimId: claim.id })
    await s2.withdraw(claim.id)
  })
})

describe('contributions switched off after pledges', () => {
  it('refuses new pledges and "cover the rest", allows lowering or taking back my pledge', async () => {
    const { network, clock, owner, link, bike, list } = await setup()
    const ann = testDevice(network, clock, 'ann')
    const s = await open(ann, (await addGuestListFromLink(ann, link)).topic)
    const bikeId = sharedItemIdFor(list, bike.id)
    const { claim } = await s.pledge(bikeId, 5000)

    await updateItem(owner.db, bike.id, { allowContributions: false })
    await syncListsForItem(owner, bike.id)
    await waitFor(() => s.getSnapshot().items.find((i) => i.item.id === bikeId)?.item.allowContributions === false)

    await expect(s.pledge(bikeId, 1000)).rejects.toSatisfy((e) => isHippoError(e, 'contributions-disabled'))
    await expect(s.coverTheRest(bikeId)).rejects.toSatisfy((e) => isHippoError(e, 'contributions-disabled'))
    await expect(s.updateClaim(claim.id, { amount: 9000 })).rejects.toSatisfy((e) => isHippoError(e, 'contributions-disabled'))
    await s.updateClaim(claim.id, { amount: 3000 })
    expect(s.getSnapshot().items.find((i) => i.item.id === bikeId)?.state.pledged).toBe(3000)
    await s.withdraw(claim.id)
    expect(s.getSnapshot().items.find((i) => i.item.id === bikeId)?.state.pledged).toBe(0)
  })
})

describe('titles of my claims after the owner stops sharing', () => {
  it('keeps the remembered title for removed items', async () => {
    const { network, clock, owner, link, lamp, list } = await setup()
    const ann = testDevice(network, clock, 'ann')
    const s = await open(ann, (await addGuestListFromLink(ann, link)).topic)
    await s.claim(sharedItemIdFor(list, lamp.id))
    await unpublishList(owner, list.id)
    await waitFor(() => s.getSnapshot().status === 'unpublished')
    await waitFor(() => s.getSnapshot().removedItemsWithMyClaims.length === 1)
    const removed = s.getSnapshot().removedItemsWithMyClaims[0]
    expect(removed?.item).toBeNull()
    expect(removed?.title).toBe('Lamp')
  })
})

describe('owner sync tracking', () => {
  it('a first publish no relay accepts leaves the link pending; a retry fixes it', async () => {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const item = await createItem(owner.db, { title: 'Kite' })
    const list = await createSharedList(owner, { name: 'Kites', itemIds: [item.id] })
    owner.transport.offline = true
    const r = await publishList(owner, list.id)
    expect(r.ok).toBe(false)
    expect(await getSharedList(owner.db, list.id)).toMatchObject({ status: 'published', syncPending: true, linkPending: true })
    expect(await hasPendingSync(owner.db)).toBe(true)
    expect((await retryPendingSync(owner)).pending).toBe(true)

    owner.transport.offline = false
    expect((await retryPendingSync(owner)).pending).toBe(false)
    const after = await getSharedList(owner.db, list.id)
    expect(after?.syncPending).toBeUndefined()
    expect(after?.linkPending).toBeUndefined()
  })

  it('"Try again" for a list the retry has sent meanwhile asks no relay and does not mark the list as waiting', async () => {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const item = await createItem(owner.db, { title: 'Kite' })
    const list = await createSharedList(owner, { name: 'Kites', itemIds: [item.id] })
    owner.transport.offline = true
    await publishList(owner, list.id)
    // Still waiting: "Try again" sends it like any sync.
    owner.transport.offline = false
    const publish = vi.spyOn(owner.transport, 'publish')
    const sent = await syncList(owner, list.id, { pendingOnly: true })
    expect(sent.ok).toBe(true)
    expect(publish).toHaveBeenCalled()
    expect((await getSharedList(owner.db, list.id))?.linkPending).toBeUndefined()
    // Nothing waits now: a second press is answered with an empty report, and nothing is written.
    publish.mockClear()
    const writes: unknown[] = []
    const note = (mods: unknown) => void writes.push(mods)
    owner.db.sharedLists.hook('updating', note)
    try {
      const again = await syncList(owner, list.id, { pendingOnly: true })
      expect(again).toEqual({ listId: list.id, ok: true, events: [] })
      expect(publish).not.toHaveBeenCalled()
      expect(writes).toEqual([])
    } finally {
      owner.db.sharedLists.hook('updating').unsubscribe(note)
    }
  })

  it('a send that finds nothing to send never marks the list as waiting, and one with something to send does before it leaves', async () => {
    const { owner, list, lamp } = await setup()
    const marks: unknown[] = []
    const note = (mods: object) => void ('syncPending' in mods && marks.push(mods.syncPending))
    owner.db.sharedLists.hook('updating', note)
    try {
      // (A send of a change that waited its turn behind another one, which took the change.)
      expect(await syncList(owner, list.id)).toEqual({ listId: list.id, ok: true, events: [] })
      expect(marks).toEqual([])
      // A wish that changed: the list is marked before the event is sent, and cleared after.
      await updateItem(owner.db, lamp.id, { title: 'Desk lamp' })
      await owner.db.sharedLists.update(list.id, { syncPending: undefined })
      marks.length = 0
      const publish = vi.spyOn(owner.transport, 'publish').mockImplementation(async (event) => {
        expect((await getSharedList(owner.db, list.id))?.syncPending).toBe(true)
        publish.mockRestore()
        return owner.transport.publish(event)
      })
      expect((await syncList(owner, list.id)).ok).toBe(true)
      expect(marks).toEqual([true, undefined])
    } finally {
      owner.db.sharedLists.hook('updating').unsubscribe(note)
    }
  })

  it('an item edit made offline reaches givers on the next retry, without opening the list', async () => {
    const { network, clock, owner, link, lamp, list } = await setup()
    owner.transport.offline = true
    await updateItem(owner.db, lamp.id, { title: 'Desk lamp' })
    expect((await getSharedList(owner.db, list.id))?.syncPending).toBe(true)
    await syncListsForItem(owner, lamp.id)
    expect((await getSharedList(owner.db, list.id))?.syncPending).toBe(true)
    expect((await getSharedList(owner.db, list.id))?.linkPending).toBeUndefined()

    owner.transport.offline = false
    expect((await retryPendingSync(owner)).pending).toBe(false)
    const ann = testDevice(network, clock, 'ann')
    const s = await open(ann, (await addGuestListFromLink(ann, link)).topic)
    await waitFor(() => s.getSnapshot().items.some((i) => i.item.title === 'Desk lamp'))
  })

  it('a wish taken off while its own event waited does not keep the list waiting once the rest is sent', async () => {
    const { network, clock, owner, link, bike, list } = await setup()
    owner.transport.offline = true
    // The switch signs the wish with a price anew, and no relay accepts it.
    await updateSharedList(owner, list.id, { showPrices: false })
    await syncList(owner, list.id)
    await removeWishFromList(owner, list.id, bike.id)
    await syncList(owner, list.id)
    expect((await getSharedList(owner.db, list.id))?.syncPending).toBe(true)

    owner.transport.offline = false
    expect((await retryPendingSync(owner)).pending).toBe(false)
    expect((await getSharedList(owner.db, list.id))?.syncPending).toBeUndefined()
    const ann = testDevice(network, clock, 'ann')
    const s = await open(ann, (await addGuestListFromLink(ann, link)).topic)
    expect(s.getSnapshot().items.map((i) => i.item.title)).toEqual(['Lamp'])

    // Put back on the list, the wish is sent: its event still waits.
    await updateSharedList(owner, list.id, { itemIds: [...(await getSharedList(owner.db, list.id))!.itemIds, bike.id] })
    await syncList(owner, list.id)
    expect((await getSharedList(owner.db, list.id))?.syncPending).toBeUndefined()
    await waitFor(() => s.getSnapshot().items.some((i) => i.item.title === 'Bike' && i.item.price === undefined))
  })

  it('a wish deleted while its own event waited does not keep the list waiting either', async () => {
    const { owner, bike, list } = await setup()
    owner.transport.offline = true
    await updateSharedList(owner, list.id, { showPrices: false })
    await syncList(owner, list.id)
    await archiveItem(owner.db, bike.id)
    await syncListsForItem(owner, bike.id)
    owner.transport.offline = false
    expect((await retryPendingSync(owner)).pending).toBe(false)
    expect((await getSharedList(owner.db, list.id))?.syncPending).toBeUndefined()
  })

  it('an unpublish no relay accepted is resent by the retry', async () => {
    const { owner, list } = await setup()
    owner.transport.offline = true
    await unpublishList(owner, list.id)
    expect((await getSharedList(owner.db, list.id))?.syncPending).toBe(true)
    owner.transport.offline = false
    expect((await retryPendingSync(owner)).pending).toBe(false)
  })

  it('a rotated link is pending until a relay has it', async () => {
    const { owner, list } = await setup()
    owner.transport.offline = true
    const r = await rotateList(owner, list.id)
    expect(r.list.linkPending).toBe(true)
    expect((await getSharedList(owner.db, list.id))?.linkPending).toBe(true)
    owner.transport.offline = false
    await retryPendingSync(owner)
    expect((await getSharedList(owner.db, list.id))?.linkPending).toBeUndefined()
    expect(await hasPendingSync(owner.db)).toBe(false)
  })

  it('a new link that no relay took leaves the old link on: it is cut off once the new one is out, in the same pass', async () => {
    const { network, clock, owner, list, link } = await setup()
    const ann = testDevice(network, clock, 'ann')
    const old = await open(ann, (await addGuestListFromLink(ann, link)).topic)
    // The new link's events find no relay; the event that ends the old link would.
    const publish = owner.transport.publish.bind(owner.transport)
    const oldKey = publicKeyOf(list.ownerSecretKey)
    let block = true
    vi.spyOn(owner.transport, 'publish').mockImplementation(async (event) => {
      if (block && event.pubkey !== oldKey) return { ok: false, relays: [{ relay: 'wss://relay.test', ok: false, message: 'away' }] }
      return publish(event)
    })
    const r = await rotateList(owner, list.id)
    expect(r.published.ok).toBe(false)
    expect(r.unpublishedOld).toEqual({ listId: list.id, ok: false, events: [] })
    expect(await oldLinkStaysOn(owner.db, list.id)).toBe(true)
    // A pass that still cannot send the new link leaves the old one alone.
    expect((await retryPendingSync(owner)).pending).toBe(true)
    expect(await oldLinkStaysOn(owner.db, list.id)).toBe(true)
    expect(old.getSnapshot().status).toBe('live')
    block = false
    expect((await retryPendingSync(owner)).pending).toBe(false)
    expect((await getSharedList(owner.db, list.id))?.linkPending).toBeUndefined()
    expect(await oldLinkStaysOn(owner.db, list.id)).toBe(false)
    await waitFor(() => old.getSnapshot().status === 'unpublished')
  })

  it('says the old link stays on for as long as the new link has not cut it off, and not for any other wait', async () => {
    const { owner, list } = await setup()
    expect(await oldLinkStaysOn(owner.db, list.id)).toBe(false)
    owner.transport.offline = true
    await rotateList(owner, list.id)
    // No server has heard of the new link, or that the old one is over: friends still open the old one.
    expect(await oldLinkStaysOn(owner.db, list.id)).toBe(true)
    expect(await oldLinkStaysOn(owner.db, 'another-list')).toBe(false)
    owner.transport.offline = false
    await retryPendingSync(owner)
    expect(await oldLinkStaysOn(owner.db, list.id)).toBe(false)
    // A stop that waits is not an old link that stays on.
    owner.transport.offline = true
    await unpublishList(owner, list.id)
    expect(await oldLinkStaysOn(owner.db, list.id)).toBe(false)
  })
})

describe('a stop that no server has taken', () => {
  it('is known as unsent until a server has the event that says the list is no longer shared', async () => {
    const { owner, list } = await setup()
    // Shared: there is no stop to speak of.
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
    expect(await stopStaysUnsent(owner.db, 'another-list')).toBe(false)
    owner.transport.offline = true
    expect((await unpublishList(owner, list.id)).ok).toBe(false)
    // Saved here as stopped; friends with the link still open what the servers hold.
    expect((await getSharedList(owner.db, list.id))?.status).toBe('unpublished')
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(true)
    // "Try again" while the servers are still away changes nothing.
    expect((await resendUnpublished(owner, list.id)).ok).toBe(false)
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(true)
    owner.transport.offline = false
    expect((await resendUnpublished(owner, list.id)).ok).toBe(true)
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
  })

  it('is not said of a stop that went out at once', async () => {
    const { owner, list } = await setup()
    expect((await unpublishList(owner, list.id)).ok).toBe(true)
    expect(await stopStaysUnsent(owner.db, list.id)).toBe(false)
  })
})

describe('tracking parameters', () => {
  it('removes campaign and click ids but keeps product parameters', () => {
    expect(stripTrackingParams('https://shop.example/p?id=42&utm_source=x&utm_medium=y&fbclid=abc&color=red')).toBe(
      'https://shop.example/p?id=42&color=red',
    )
    expect(stripTrackingParams('https://shop.example/p?gclid=1')).toBe('https://shop.example/p')
    expect(stripTrackingParams('https://shop.example/p?sku=9#:~:text=hello')).toBe('https://shop.example/p?sku=9')
    expect(stripTrackingParams('https://shop.example/p?ref=abc#reviews')).toBe('https://shop.example/p?ref=abc#reviews')
    expect(stripTrackingParams('not a url')).toBe('not a url')
  })

  it('is applied to captured links', () => {
    expect(draftFromCapture({ url: 'https://shop.example/lamp?variant=2&utm_campaign=xmas' }).url).toBe('https://shop.example/lamp?variant=2')
  })
})

describe('publishing a list with many wishes', () => {
  it('sends the wishes a few at a time and the list meta event last', async () => {
    const clock = testClock()
    const owner = testDevice(new MemoryNetwork(), clock, 'owner')
    const itemIds: string[] = []
    for (let i = 0; i < 9; i++) itemIds.push((await createItem(owner.db, { title: `Wish ${i}` }, clock.now())).id)
    const list = await createSharedList(owner, { name: 'Big list', itemIds })

    const original = owner.transport.publish.bind(owner.transport)
    const order: string[] = []
    let inFlight = 0
    let peak = 0
    owner.transport.publish = async (event) => {
      const d = event.tags.find((t) => t[0] === 'd')?.[1] ?? ''
      order.push(d.endsWith(':meta') ? 'meta' : 'item')
      inFlight++
      peak = Math.max(peak, inFlight)
      try {
        // Stay in flight for a moment so overlapping publishes can be seen.
        await new Promise((r) => setTimeout(r, 5))
        return await original(event)
      } finally {
        inFlight--
      }
    }

    expect((await publishList(owner, list.id)).ok).toBe(true)
    expect(order.filter((x) => x === 'item')).toHaveLength(9)
    expect(order.filter((x) => x === 'meta')).toHaveLength(1)
    expect(order[order.length - 1]).toBe('meta')
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(4)
  })
})
