// A link that no server took at first goes out in parts when the servers are back: the list's own
// event, then the wishes on it. The warning in the link's place stays until all of it is out.
import { render, screen, waitFor } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, publishList, retryPendingSync } from '../core/index.ts'
import { App } from './App.tsx'

describe('a link that goes out in parts', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('the warning stays until the wishes are out too, and the share is then said once, with no line about changes', async () => {
    const transport = new MemoryTransport()
    const send = transport.publish.bind(transport)
    let wishesHeld = false
    transport.publish = async (event) => {
      const d = event.tags.find((t) => t[0] === 'd')?.[1] ?? ''
      if (wishesHeld && !d.endsWith(':meta')) return { ok: false, relays: [{ relay: 'memory', ok: false, message: 'refused' }] }
      return send(event)
    }
    const core = createCore({ dbName: `list-link-whole-${Math.random()}`, transport })
    const item = await createItem(core.db, { title: 'Kite', price: { amount: 1200, currency: 'USD' } })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    transport.offline = true
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    await screen.findByText('Not shared yet')

    // The servers are back and take the list's own event; the wish on it still waits.
    wishesHeld = true
    transport.offline = false
    await retryPendingSync(core)
    const partly = await core.db.sharedLists.get(list.id)
    expect(partly?.linkPending).toBeUndefined()
    expect(partly?.syncPending).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.getByText('Not shared yet')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Link on its own' })).toBeNull()
    expect(screen.queryByText(/Some changes have not reached friends/)).toBeNull()
    // "Try again" is the one thing to do: nothing to stop or replace is offered beside it.
    expect(screen.getAllByRole('button', { name: /^Try again/ })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Make a new link' })).toBeNull()

    wishesHeld = false
    await retryPendingSync(core)
    await screen.findByRole('textbox', { name: 'Link on its own' })
    expect(screen.queryByText('Not shared yet')).toBeNull()
    expect(await screen.findByRole('button', { name: 'Stop sharing' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make a new link' })).toBeInTheDocument()
    await waitFor(() => expect(document.querySelector('[data-notify-quiet]')).toHaveTextContent('Shared. Copy the link and send it.'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByText(/Some changes have not reached friends/)).toBeNull()
    expect(document.querySelector('[data-notify-quiet]')?.textContent).not.toContain('Your changes have reached friends')
  })
})
