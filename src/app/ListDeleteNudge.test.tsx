// A deleted list whose cut-off no sync server took is tried again soon by the retry in the
// background, which is asked for it (`nudgeSyncRetry`); a cut-off that went through asks nothing.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, publishList } from '../core/index.ts'
import { App } from './App.tsx'
import { nudgeSyncRetry } from './core/core.ts'

vi.mock('./core/core.ts', async (original) => ({ ...(await original<typeof import('./core/core.ts')>()), nudgeSyncRetry: vi.fn() }))

async function deleteList(taken: boolean) {
  const transport = new MemoryTransport()
  const core = createCore({ dbName: `list-delete-nudge-${Math.random()}`, transport })
  const item = await createItem(core.db, { title: 'Kite' })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
  expect((await publishList(core, list.id)).ok).toBe(true)
  window.location.hash = `#/list/${list.id}`
  render(<App core={core} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
  const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
  // (The check the page makes when it opens is over: what is asked for from here on is the delete's.)
  await new Promise((resolve) => setTimeout(resolve, 300))
  vi.mocked(nudgeSyncRetry).mockClear()
  let sends = 0
  const publish = transport.publish.bind(transport)
  transport.publish = async (...args) => {
    sends += 1
    return taken ? publish(...args) : { ok: false, relays: [{ relay: 'memory', ok: false, message: 'offline' }] }
  }
  fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
  await waitFor(() => expect(window.location.hash).toBe('#/lists'))
  // (The wish's tombstone and the list's own event; where no server answers the first, it is the only one.)
  await waitFor(() => expect(sends).toBe(taken ? 2 : 1))
  await new Promise((resolve) => setTimeout(resolve, 300))
}

describe('the retry after a deleted list\'s cut-off', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('is asked for when a send of the cut-off was not taken', async () => {
    await deleteList(false)
    expect(nudgeSyncRetry).toHaveBeenCalled()
  })

  it('is not asked for when the cut-off went through', async () => {
    await deleteList(true)
    expect(nudgeSyncRetry).not.toHaveBeenCalled()
  })
})
