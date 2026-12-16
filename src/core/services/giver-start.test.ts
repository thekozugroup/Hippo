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

describe('a list that is read for the first time', () => {
  /** Ann's transports hold back what the sync servers say after the events, until the test lets it through. */
  function holdAnswers(ann: ReturnType<typeof testDevice>) {
    const held: Array<() => void> = []
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      const subscribe = t.subscribe.bind(t)
      t.subscribe = (filter, onEvent, onEose, onStored) =>
        subscribe(
          filter,
          onEvent,
          (info) => held.push(() => onEose?.(info)),
          () => held.push(() => onStored?.()),
        )
      return t
    }
    return held
  }

  async function shared() {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const lamp = await createItem(owner.db, { title: 'Lamp' }, clock.now())
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: [lamp.id] })
    await publishList(owner, list.id)
    const ann = testDevice(network, clock, 'ann')
    const guest = await addGuestListFromLink(ann, buildShareLink(list, 'https://hippo.example/app/'))
    return { ann, guest }
  }

  it('says that what it has may be part of the list until a sync server has sent all it holds', async () => {
    const { ann, guest } = await shared()
    const held = holdAnswers(ann)
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 5000 })
    sessions.push(s)
    expect(s.getSnapshot().reading).toBe(true)
    await s.start()
    // The events are here; no server has said that this is all.
    await waitFor(() => s.getSnapshot().meta !== null)
    expect(s.getSnapshot()).toMatchObject({ status: 'loading', reading: true })
    // One server has sent all it holds: the list is whole, before every server has answered.
    await waitFor(() => held.length === 2)
    held[0]?.()
    await waitFor(() => s.getSnapshot().reading === undefined)
    expect(s.getSnapshot().status).toBe('loading')
    held[1]?.()
    await waitFor(() => s.getSnapshot().status === 'live')
    expect(s.getSnapshot().reading).toBeUndefined()
  })

  it('a list this device holds a copy of is whole as soon as the copy is read', async () => {
    const { ann, guest } = await shared()
    const first = await openGuestList(ann, guest.topic)
    sessions.push(first)
    await first.start()
    await waitFor(() => first.getSnapshot().status === 'live' && first.getSnapshot().items.length === 1)
    first.stop()

    // No sync server gets to say anything this time.
    holdAnswers(ann)
    const again = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 5000 })
    sessions.push(again)
    await again.start()
    await waitFor(() => again.getSnapshot().meta !== null)
    expect(again.getSnapshot()).toMatchObject({ status: 'loading' })
    expect(again.getSnapshot().reading).toBeUndefined()
  })

  it('a list that was shown as not reached stays shown while "Try again" asks once more', async () => {
    const { ann, guest } = await shared()
    // The events arrive; no sync server ever says that this is all, or answers at all.
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      const subscribe = t.subscribe.bind(t)
      t.subscribe = (filter, onEvent) => subscribe(filter, onEvent)
      return t
    }
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 100, firstRetryMs: 100, retryMs: 60_000 })
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().meta !== null)
    expect(s.getSnapshot()).toMatchObject({ status: 'loading', reading: true })
    // No answer: the list is shown as not reached, with the wishes that arrived.
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(s.getSnapshot().reading).toBeUndefined()
    expect(s.getSnapshot().items.map((i) => i.item?.title)).toEqual(['Lamp'])

    // Every state from here on, until the try has failed too.
    const seen = [s.getSnapshot()]
    const unwatch = s.subscribe(() => seen.push(s.getSnapshot()))
    s.retryNow()
    await waitFor(() => s.getSnapshot().status === 'loading')
    await waitFor(() => s.getSnapshot().status === 'offline')
    unwatch()
    expect(seen.map((v) => v.status)).toContain('loading')
    expect(seen.filter((v) => v.reading)).toEqual([])
    expect(seen.every((v) => v.items.length === 1 && v.items[0]?.item?.title === 'Lamp')).toBe(true)
  })

  it('sync servers that are reached and slow: the list says "not heard back", keeps the question asked, and is read when the answer comes', async () => {
    const { ann, guest } = await shared()
    // The servers take longer than their time: the transport says "reached, no answer", and
    // what they send and that it is all comes when the test lets it.
    let asked = 0
    const answers: Array<() => void> = []
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      const subscribe = t.subscribe.bind(t)
      t.subscribe = (filter, onEvent, onEose, _onStored, onLate) => {
        asked++
        const held: Array<() => void> = []
        let open = false
        const stop = subscribe(filter, (e) => (open ? onEvent(e) : held.push(() => onEvent(e))))
        setTimeout(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1 }), 150)
        answers.push(() => {
          open = true
          for (const give of held.splice(0)) give()
          onLate?.()
        })
        return stop
      }
      return t
    }
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 400, firstRetryMs: 100, retryMs: 60_000 })
    sessions.push(s)
    await s.start()
    // Their time is over (150 ms here). Not said at once, and not asked again at once.
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(s.getSnapshot().status).toBe('loading')
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(s.getSnapshot()).toMatchObject({ silent: true, meta: null })
    expect(asked).toBe(1)
    // The answer comes on the question that is still open.
    answers[0]?.()
    await waitFor(() => s.getSnapshot().status === 'live')
    expect(s.getSnapshot().silent).toBeUndefined()
    expect(s.getSnapshot().reading).toBeUndefined()
    expect(s.getSnapshot().items.map((i) => i.item?.title)).toEqual(['Lamp'])
    expect(asked).toBe(1)
    // And nothing asks again later.
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(asked).toBe(1)
    expect(s.getSnapshot().status).toBe('live')
  })

  it('slow sync servers that never answer are asked again after as long again', async () => {
    const { ann, guest } = await shared()
    let asked = 0
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      t.subscribe = (_filter, _onEvent, onEose) => {
        asked++
        setTimeout(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1 }), 150)
        return () => undefined
      }
      return t
    }
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 300, firstRetryMs: 100, retryMs: 60_000 })
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(asked).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(asked).toBe(1)
    await waitFor(() => asked === 2, 1000)
    expect(s.getSnapshot()).toMatchObject({ status: 'offline', silent: true })
  })

  it('a list no sync server holds is read to its end and is then not being read', async () => {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const lamp = await createItem(owner.db, { title: 'Lamp' }, clock.now())
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: [lamp.id] })
    // Never published: the link leads to nothing.
    const ann = testDevice(network, clock, 'ann')
    const guest = await addGuestListFromLink(ann, buildShareLink(list, 'https://hippo.example/app/'))
    const s = await openGuestList(ann, guest.topic)
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'live')
    expect(s.getSnapshot()).toMatchObject({ meta: null })
    expect(s.getSnapshot().reading).toBeUndefined()
  })
})
