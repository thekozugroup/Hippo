// A share that no sync server has yet (`linkPending`): the link is not out, so the app does not
// speak or count as if it were.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, ensureMainList, MemoryTransport, publishList, retryPendingSync, setOnboarding } from '../core/index.ts'
import { App } from './App.tsx'
import { newFlow, toStored } from './core/onboarding.ts'

function device() {
  const transport = new MemoryTransport()
  const core = createCore({ dbName: `list-never-out-${Math.random()}`, transport })
  return { core, transport }
}

describe('a share that no sync server has yet', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('Home does not tick "Share your wishlist" until a server has the link', async () => {
    const { core, transport } = device()
    await setOnboarding(core.db, toStored({ ...newFlow(), status: 'completed' }, 1))
    await createItem(core.db, { title: 'Kite' })
    const main = await ensureMainList(core)
    transport.offline = true
    expect((await publishList(core, main.id)).ok).toBe(false)
    render(<App core={core} />)
    const tasks = await screen.findByRole('list', { name: 'Setup tasks' })
    const step = () => within(tasks).getByText('Share your wishlist').closest('li')!
    expect(step()).not.toHaveTextContent('(done)')
    expect(within(step()).getByRole('link')).toHaveAttribute('href', '#/list/main')
    transport.offline = false
    await retryPendingSync(core)
    await waitFor(() => expect(step()).toHaveTextContent('(done)'))
  })

  it('the delete sheet speaks of the list\'s own link only when a server has it', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const waits = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    const out = await createSharedList(core, { name: 'Books', itemIds: [item.id] })
    expect((await publishList(core, out.id)).ok).toBe(true)
    transport.offline = true
    expect((await publishList(core, waits.id)).ok).toBe(false)

    const sheetOf = async (id: string, name: string) => {
      window.location.hash = `#/list/${id}`
      await screen.findByDisplayValue(name)
      fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
      return screen.findByRole('dialog', { name: 'Delete this list?' })
    }
    render(<App core={core} />)
    const first = await sheetOf(waits.id, 'Kites')
    expect(first).toHaveTextContent('The list is deleted. Its wishes stay in your wishlist.')
    expect(first).not.toHaveTextContent('link')
    fireEvent.click(within(first).getByRole('button', { name: 'Keep it' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete this list?' })).toBeNull())

    const second = await sheetOf(out.id, 'Books')
    expect(second).toHaveTextContent('Its own link stops working and the list is deleted. Its wishes stay in your wishlist.')
  })

  it('deleting it leaves the page without waiting for a sync server', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    transport.offline = true
    expect((await publishList(core, list.id)).ok).toBe(false)
    // Servers that take their time to say no.
    let answered = 0
    const publish = transport.publish.bind(transport)
    transport.publish = async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      answered += 1
      return publish(event)
    }
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
    await waitFor(() => expect(window.location.hash).toBe('#/lists'))
    expect(answered).toBe(0)
    expect(await core.db.sharedLists.get(list.id)).toBeUndefined()
  })
})
