// @vitest-environment node
// A giver's list whose start fails after it opened: it stays open and shows as not reached, then
// recovers, instead of loading forever.
import { afterEach, describe, expect, it } from 'vitest'
import { testClock, testDevice, waitFor } from '../testing/fixtures.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { addGuestListFromLink, openGuestList, type GiverListSession } from './giver-lists.ts'
import { buildShareLink, createSharedList, publishList } from './owner-lists.ts'
import { createItem } from './wishlist.ts'

const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
})

describe('a giver session whose start fails', () => {
  it('shows as offline, keeps trying, and goes live once the sync servers answer', async () => {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const lamp = await createItem(owner.db, { title: 'Lamp' }, clock.now())
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: [lamp.id] })
    await publishList(owner, list.id)
    const ann = testDevice(network, clock, 'ann')
    const guest = await addGuestListFromLink(ann, buildShareLink(list, 'https://hippo.example/app/'))

    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 200, retryMs: 50 })
    sessions.push(s)
    // Reading the saved copy fails (a storage hiccup).
    const events = ann.db.events
    const where = events.where.bind(events)
    events.where = (() => {
      throw new Error('disk error')
    }) as typeof events.where
    await expect(s.start()).rejects.toThrow('disk error')
    expect(s.getSnapshot().status).toBe('offline')
    events.where = where

    // The retry reaches the sync servers: the list arrives.
    await waitFor(() => s.getSnapshot().status === 'live' && s.getSnapshot().meta !== null)
    expect(s.getSnapshot().meta?.name).toBe('Birthday')
  })
})
