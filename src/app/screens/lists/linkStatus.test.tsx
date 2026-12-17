// What the page says of a list's link once the list is gone from this device: a list deleted on
// its own page is shown there until the page has left.
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { createCore, createItem, createSharedList, deleteSharedList, MemoryTransport, publishList, resendUnpublished, rotateList, unpublishList, type Core, type SharedList } from '../../../core/index.ts'
import { CoreContext } from '../../core/context.ts'
import { useOldLinkOn, useStopUnsent } from './linkStatus.ts'

function device() {
  const transport = new MemoryTransport()
  const core = createCore({ dbName: `link-status-${Math.random()}`, transport })
  const wrapper = ({ children }: { children: ReactNode }) => <CoreContext.Provider value={core}>{children}</CoreContext.Provider>
  return { core, transport, wrapper }
}

async function shared(core: Core): Promise<SharedList> {
  const item = await createItem(core.db, { title: 'Kite' })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
  expect((await publishList(core, list.id)).ok).toBe(true)
  return (await core.db.sharedLists.get(list.id))!
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))
/** No stop has ended on this page. */
const none = { stopEnded: {} }

describe('what the device says of a link, on the page of a list that was deleted there', () => {
  it('a stop that no server took is still a stop that no server took: the warning does not go by itself with the delete', async () => {
    const { core, transport, wrapper } = device()
    const made = await shared(core)
    transport.offline = true
    expect((await unpublishList(core, made.id)).ok).toBe(false)
    const list = (await core.db.sharedLists.get(made.id))!
    const seen: boolean[] = []
    const { result } = renderHook(() => {
      const unsent = useStopUnsent(list, 'unpublished', none)
      seen.push(unsent)
      return unsent
    }, { wrapper })
    await settle()
    expect(result.current).toBe(true)
    // The delete takes the list off this device; the page shows the list it had.
    await deleteSharedList(core, list.id)
    await settle()
    expect(result.current).toBe(true)
    expect(seen.every(Boolean)).toBe(true)
  })

  it('while the list is on the device, the stop is followed: taken by a server, it waits no longer', async () => {
    const { core, transport, wrapper } = device()
    const made = await shared(core)
    transport.offline = true
    expect((await unpublishList(core, made.id)).ok).toBe(false)
    const list = (await core.db.sharedLists.get(made.id))!
    const { result } = renderHook(() => useStopUnsent(list, 'unpublished', none), { wrapper })
    await waitFor(() => expect(result.current).toBe(true))
    transport.offline = false
    expect((await resendUnpublished(core, list.id)).ok).toBe(true)
    await waitFor(() => expect(result.current).toBe(false))
  })

  it('an old link that is still on is still on: the warning about the new link does not change with the delete', async () => {
    const { core, transport, wrapper } = device()
    const made = await shared(core)
    transport.offline = true
    await rotateList(core, made.id)
    const list = (await core.db.sharedLists.get(made.id))!
    expect(list.linkPending).toBe(true)
    const seen: boolean[] = []
    const { result } = renderHook(() => {
      const on = useOldLinkOn(list)
      seen.push(on)
      return on
    }, { wrapper })
    await waitFor(() => expect(result.current).toBe(true))
    seen.length = 0
    await deleteSharedList(core, list.id)
    await settle()
    expect(result.current).toBe(true)
    expect(seen.every(Boolean)).toBe(true)
  })

  it('a list that is not on the device when its page opens has nothing said of a link', async () => {
    const { core, transport, wrapper } = device()
    const made = await shared(core)
    transport.offline = true
    expect((await unpublishList(core, made.id)).ok).toBe(false)
    const list = (await core.db.sharedLists.get(made.id))!
    await deleteSharedList(core, list.id)
    const { result } = renderHook(() => [useStopUnsent({ ...list, syncPending: false }, 'unpublished', none), useOldLinkOn(list)], { wrapper })
    await settle()
    expect(result.current).toEqual([false, false])
  })
  it('a stop that has just ended knows what became of it before the page is told again: of the two answers the later one stands', async () => {
    const { core, transport, wrapper } = device()
    const made = await shared(core)
    transport.offline = true
    expect((await unpublishList(core, made.id)).ok).toBe(false)
    const list = (await core.db.sharedLists.get(made.id))!
    const seen: boolean[] = []
    const { result, rerender } = renderHook(
      ({ ended }: { ended: Record<string, { fact: boolean; at: number }> }) => {
        // (The list's own mark is left out: only the device's answer says that the stop waits.)
        const unsent = useStopUnsent({ ...list, syncPending: false }, 'unpublished', { stopEnded: ended })
        seen.push(unsent)
        return unsent
      },
      { wrapper, initialProps: { ended: {} } },
    )
    await waitFor(() => expect(result.current).toBe(true))
    // A send of the stop ends, and found that a server has it. The page's own answer is from
    // before that: it is not shown, not for one render.
    seen.length = 0
    rerender({ ended: { [list.id]: { fact: false, at: performance.now() } } })
    expect(result.current).toBe(false)
    expect(seen).toEqual([false])
    // What a stop of another list found says nothing of this one.
    rerender({ ended: { other: { fact: false, at: performance.now() } } })
    expect(result.current).toBe(true)
    // Nor does an answer that is older than the page's own.
    rerender({ ended: { [list.id]: { fact: false, at: 0 } } })
    expect(result.current).toBe(true)
  })

  it('what was said of one list is not said of another that the page shows next and that is not on the device', async () => {
    const { core, transport, wrapper } = device()
    const made = await shared(core)
    transport.offline = true
    expect((await unpublishList(core, made.id)).ok).toBe(false)
    const list = { ...(await core.db.sharedLists.get(made.id))!, syncPending: false }
    const { result, rerender } = renderHook(({ shown }: { shown: SharedList }) => useStopUnsent(shown, 'unpublished', none), { wrapper, initialProps: { shown: list } })
    await waitFor(() => expect(result.current).toBe(true))
    rerender({ shown: { ...list, id: 'another' } })
    await settle()
    expect(result.current).toBe(false)
  })

  it('what the stop found gives way to what the device says after it', async () => {
    const { core, transport, wrapper } = device()
    const made = await shared(core)
    transport.offline = true
    expect((await unpublishList(core, made.id)).ok).toBe(false)
    const list = (await core.db.sharedLists.get(made.id))!
    // The stop ended and found that no server has it. (The page has no answer of its own yet:
    // what the stop found stands in.)
    const ended = { [list.id]: { fact: true, at: performance.now() } }
    const { result } = renderHook(() => useStopUnsent({ ...list, syncPending: false }, 'unpublished', { stopEnded: ended }), { wrapper })
    expect(result.current).toBe(true)
    await settle()
    expect(result.current).toBe(true)
    // The retry in the background gets it through: the device says so, later than the stop asked.
    transport.offline = false
    expect((await resendUnpublished(core, list.id)).ok).toBe(true)
    await waitFor(() => expect(result.current).toBe(false))
  })
})
