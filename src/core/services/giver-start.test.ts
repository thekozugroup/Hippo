// @vitest-environment node
// A giver's list whose start fails after it opened: it stays open and shows as not reached, then
// recovers, instead of loading forever.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testClock, testDevice, waitFor } from '../testing/fixtures.ts'
import { metaSlot } from '../protocol/slots.ts'
import { MemoryNetwork } from '../transport/memory.ts'
import { addGuestListFromLink, openGuestList, type GiverListSession } from './giver-lists.ts'
import { buildShareLink, createSharedList, publishList } from './owner-lists.ts'
import { createItem } from './wishlist.ts'

const sessions: GiverListSession[] = []
afterEach(() => {
  for (const s of sessions.splice(0)) s.stop()
  vi.unstubAllGlobals()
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

  it('a late answer to a list that was never shown is drawn once, whole, and as far as it came when the rest does not follow', async () => {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const ids = []
    for (const title of ['Lamp', 'Socks', 'Kettle']) ids.push((await createItem(owner.db, { title }, clock.now())).id)
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: ids })
    await publishList(owner, list.id)
    const ann = testDevice(network, clock, 'ann')
    const guest = await addGuestListFromLink(ann, buildShareLink(list, 'https://hippo.example/app/'))
    // Slow servers: what they hold comes one event at a time when the test gives it, and that
    // it is all comes last.
    type Held = Array<{ meta: boolean; give: () => void }>
    const isMeta = (e: { tags: string[][] }, topic: string) => e.tags.some((tag) => tag[0] === 'd' && tag[1] === metaSlot(topic))
    // Gives the meta event, or one wish.
    const give = (from: Held, meta: boolean) => from.splice(from.findIndex((h) => h.meta === meta), 1)[0]!.give()
    const held: Held = []
    let late: (() => void) | undefined
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      const subscribe = t.subscribe.bind(t)
      t.subscribe = (filter, onEvent, onEose, _onStored, onLate) => {
        late = onLate
        const stop = subscribe(filter, (e) => held.push({ meta: isMeta(e, guest.topic), give: () => onEvent(e) }))
        setTimeout(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1 }), 50)
        return stop
      }
      return t
    }
    const seen: string[] = []
    const watch = (s: GiverListSession) => s.subscribe(() => seen.push(`${s.getSnapshot().status} ${s.getSnapshot().meta === null ? 'none' : s.getSnapshot().items.length}`))
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 5000, firstRetryMs: 600, retryMs: 60_000 })
    sessions.push(s)
    watch(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(held.length).toBe(4)
    // The meta event and the first wish: nothing of the list is shown yet.
    give(held, true)
    give(held, false)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(s.getSnapshot()).toMatchObject({ status: 'offline', meta: null, items: [] })
    // The rest, and that it is all: the list is there, whole.
    for (const h of held.splice(0)) h.give()
    late?.()
    await waitFor(() => s.getSnapshot().status === 'live')
    expect(s.getSnapshot().items.length).toBe(3)
    expect(seen.filter((x) => !x.endsWith(' none'))).toEqual(['live 3'])

    // The same, but the rest does not follow: after a moment what came is shown, as not reached.
    const bob = testDevice(network, clock, 'bob')
    const guest2 = await addGuestListFromLink(bob, buildShareLink(list, 'https://hippo.example/app/'))
    const transports2 = bob.transports
    const held2: Held = []
    bob.transports = (relays) => {
      const t = transports2(relays)
      const subscribe = t.subscribe.bind(t)
      t.subscribe = (filter, onEvent, onEose) => {
        const stop = subscribe(filter, (e) => held2.push({ meta: isMeta(e, guest2.topic), give: () => onEvent(e) }))
        setTimeout(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1 }), 50)
        return stop
      }
      return t
    }
    const s2 = await openGuestList(bob, guest2.topic, { eoseTimeoutMs: 5000, firstRetryMs: 600, retryMs: 60_000 })
    sessions.push(s2)
    await s2.start()
    await waitFor(() => s2.getSnapshot().status === 'offline')
    give(held2, true)
    give(held2, false)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(s2.getSnapshot().meta).toBeNull()
    await waitFor(() => s2.getSnapshot().meta !== null)
    expect(s2.getSnapshot()).toMatchObject({ status: 'offline', silent: true })
    expect(s2.getSnapshot().items.length).toBe(1)
    // What follows now is shown as it comes: the list is on the page.
    give(held2, false)
    await waitFor(() => s2.getSnapshot().items.length === 2)
  })

  it('"Try again" while slow sync servers have the question keeps it asked, and their answer is taken', async () => {
    const { ann, guest } = await shared()
    let asked = 0
    let closed = 0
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
        return () => {
          closed++
          stop()
        }
      }
      return t
    }
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 2000, firstRetryMs: 100, retryMs: 60_000 })
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(s.getSnapshot()).toMatchObject({ silent: true, meta: null })

    // The press is answered (the list waits again), and the question the servers have stays theirs.
    s.retryNow()
    await waitFor(() => s.getSnapshot().status === 'loading')
    expect([asked, closed]).toEqual([1, 0])
    // Still nothing: said again after the same short wait, in the same words.
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(s.getSnapshot().silent).toBe(true)
    expect([asked, closed]).toEqual([1, 0])

    // Pressed again, and the answer to the first question comes: it is the list.
    s.retryNow()
    answers[0]?.()
    await waitFor(() => s.getSnapshot().status === 'live')
    expect(s.getSnapshot().items.map((i) => i.item?.title)).toEqual(['Lamp'])
    expect([asked, closed]).toEqual([1, 0])
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(s.getSnapshot().status).toBe('live')
    expect(asked).toBe(1)
  })

  it('a connection that comes back asks anew, also where slow sync servers had the question', async () => {
    const events = new EventTarget()
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
    vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events))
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
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 2000, firstRetryMs: 100, retryMs: 60_000 })
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(asked).toBe(1)
    events.dispatchEvent(new Event('online'))
    expect(asked).toBe(2)
    await waitFor(() => s.getSnapshot().status === 'loading')
  })

  it('"Try again" asks anew where the sync servers closed the question at once and hold none', async () => {
    const { ann, guest } = await shared()
    let asked = 0
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      const subscribe = t.subscribe.bind(t)
      t.subscribe = (filter, onEvent, onEose) => {
        asked++
        // The first question is refused within a moment (a server that is busy); the next is answered.
        if (asked > 1) return subscribe(filter, onEvent, onEose)
        setTimeout(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1 }), 20)
        return () => undefined
      }
      return t
    }
    // (The app's pace: the next try by itself would be seconds away.)
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 8000, firstRetryMs: 2000, retryMs: 15_000 })
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(s.getSnapshot()).toMatchObject({ silent: true, meta: null })
    expect(asked).toBe(1)
    s.retryNow()
    expect(asked).toBe(2)
    await waitFor(() => s.getSnapshot().status === 'live')
    expect(s.getSnapshot().items.map((i) => i.item?.title)).toEqual(['Lamp'])
  })

  it('a second "Try again" while the first one waits does not bring "not heard back" back sooner', async () => {
    const { ann, guest } = await shared()
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      t.subscribe = (_filter, _onEvent, onEose) => {
        setTimeout(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1 }), 150)
        return () => undefined
      }
      return t
    }
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 5000, firstRetryMs: 100, retryMs: 60_000 })
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'offline')
    const seen: string[] = []
    s.subscribe(() => seen.push(s.getSnapshot().status))
    s.retryNow()
    await new Promise((resolve) => setTimeout(resolve, 60))
    s.retryNow()
    await waitFor(() => s.getSnapshot().status === 'offline')
    await new Promise((resolve) => setTimeout(resolve, 150))
    // One wait, said once: the second press started no wait of its own.
    expect(seen).toEqual(['loading', 'offline'])
  })

  it('a list shown as not reached stays shown when more of it comes late', async () => {
    const network = new MemoryNetwork()
    const clock = testClock()
    const owner = testDevice(network, clock, 'owner')
    const ids = []
    for (const title of ['Lamp', 'Socks']) ids.push((await createItem(owner.db, { title }, clock.now())).id)
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: ids })
    await publishList(owner, list.id)
    const ann = testDevice(network, clock, 'ann')
    const guest = await addGuestListFromLink(ann, buildShareLink(list, 'https://hippo.example/app/'))
    const isMeta = (e: { tags: string[][] }) => e.tags.some((tag) => tag[0] === 'd' && tag[1] === metaSlot(guest.topic))
    // The servers send the list's own event and one wish, then nothing for a long while.
    const late: Array<() => void> = []
    const transports = ann.transports
    ann.transports = (relays) => {
      const t = transports(relays)
      const subscribe = t.subscribe.bind(t)
      t.subscribe = (filter, onEvent, onEose) => {
        let wishes = 0
        const stop = subscribe(filter, (e) => (isMeta(e) || wishes++ === 0 ? onEvent(e) : late.push(() => onEvent(e))))
        setTimeout(() => onEose?.({ relaysReached: 1, relaysAnswered: 0, relaysTotal: 1 }), 50)
        return stop
      }
      return t
    }
    const s = await openGuestList(ann, guest.topic, { eoseTimeoutMs: 5000, firstRetryMs: 600, retryMs: 60_000 })
    sessions.push(s)
    await s.start()
    await waitFor(() => s.getSnapshot().status === 'offline')
    expect(s.getSnapshot().items.length).toBe(1)
    const seen: string[] = []
    s.subscribe(() => seen.push(`${s.getSnapshot().meta === null ? 'none' : s.getSnapshot().items.length}`))
    expect(late.length).toBe(1)
    late[0]?.()
    await waitFor(() => s.getSnapshot().items.length === 2)
    // At no moment was the list taken off the page to wait for the rest.
    expect(seen).not.toContain('none')
    expect(s.getSnapshot().status).toBe('offline')
  })

  it('slow sync servers that never answer are asked again after as long again, at every try', async () => {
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
    // The second question gets its time too, though the retries' own pace would ask sooner
    // (it is said silent 150 ms after it was asked, and kept for 300 ms more).
    const second = Date.now()
    await waitFor(() => asked === 3, 1000)
    expect(Date.now() - second).toBeGreaterThanOrEqual(400)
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
