// A list's page that shows something waiting for the sync servers keeps the retry in the
// background at its short pace, for exactly as long as it shows it.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, ensureMainList, MemoryTransport, publishList, retryPendingSync } from '../core/index.ts'
import { App } from './App.tsx'

const hurry = vi.hoisted(() => ({ asked: 0, on: 0 }))

vi.mock('./core/core.ts', async (original) => ({
  ...(await original<typeof import('./core/core.ts')>()),
  hurrySyncRetry: () => {
    let over = false
    hurry.asked++
    hurry.on++
    return () => {
      if (over) return
      over = true
      hurry.on--
    }
  },
}))

async function listPage(offline: boolean) {
  const transport = new MemoryTransport()
  const core = createCore({ dbName: `list-hurry-${Math.random()}`, transport })
  const item = await createItem(core.db, { title: 'Kite' })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
  transport.offline = offline
  await publishList(core, list.id)
  window.location.hash = `#/list/${list.id}`
  const page = render(<App core={core} />)
  return { transport, core, list, page }
}

describe('the pace of the retry while a list page shows something waiting', () => {
  beforeEach(() => {
    hurry.asked = 0
    hurry.on = 0
    window.location.hash = '#/'
  })

  it('a list that is sent asks for nothing', async () => {
    await listPage(false)
    await screen.findByRole('textbox', { name: 'Link on its own' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(hurry).toEqual({ asked: 0, on: 0 })
  })

  it('a share that waits hurries the retry until it is sent', async () => {
    const { transport, core } = await listPage(true)
    await screen.findByText('Not shared yet')
    await waitFor(() => expect(hurry.on).toBe(1))
    transport.offline = false
    await retryPendingSync(core)
    await screen.findByRole('textbox', { name: 'Link on its own' })
    await waitFor(() => expect(hurry.on).toBe(0))
    // (How often it asked is not fixed: the list is written more than once while it is sent.)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(hurry.on).toBe(0)
  })

  it('a stop that waits hurries it too, and leaving the page ends that', async () => {
    const { transport } = await listPage(false)
    const stop = await screen.findByRole('button', { name: 'Stop sharing' })
    expect(hurry.on).toBe(0)
    transport.offline = true
    fireEvent.click(stop)
    const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
    await screen.findByText('Sharing not stopped yet')
    await waitFor(() => expect(hurry.on).toBe(1))
    window.location.hash = '#/lists'
    await waitFor(() => expect(screen.queryByText('Sharing not stopped yet')).toBeNull())
    await waitFor(() => expect(hurry.on).toBe(0))
  })

  it('the wishlist waiting hurries it also where its part is folded away: a list just taken off the wishlist', async () => {
    const transport = new MemoryTransport()
    const core = createCore({ dbName: `list-hurry-${Math.random()}`, transport })
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id], inWishlist: true })
    const main = await ensureMainList(core)
    expect((await publishList(core, main.id)).ok).toBe(true)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const on = await screen.findByRole('switch', { name: /Show on your wishlist/ })
    await screen.findByRole('textbox', { name: 'Link to this list' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(hurry.on).toBe(0)
    transport.offline = true
    fireEvent.click(on)
    await screen.findByText(/Off your wishlist\. Not sent to friends yet\./)
    // The part about the wishlist's link has folded away, and with it everything on the page
    // that says something waits. The wishlist still shows the list to friends until this is sent.
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Link to this list' })).toBeNull(), { timeout: 2000 })
    expect((await core.db.sharedLists.get(main.id))?.syncPending).toBe(true)
    expect(hurry.on).toBe(1)
    transport.offline = false
    await retryPendingSync(core)
    await waitFor(() => expect(hurry.on).toBe(0))
  })

  it('a page that is closed while something waits ends it as well', async () => {
    const { page } = await listPage(true)
    await screen.findByText('Not shared yet')
    await waitFor(() => expect(hurry.on).toBe(1))
    page.unmount()
    expect(hurry.on).toBe(0)
  })
})
