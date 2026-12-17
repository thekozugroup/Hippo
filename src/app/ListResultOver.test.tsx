// "Not sent yet" under a link's box is over once the list was sent after all. The next change
// marks the list as waiting again while it is sent, and the old result does not come back for that.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, publishList, retryPendingSync, unpublishList } from '../core/index.ts'
import { App } from './App.tsx'

describe('a result that the retry in the background has made untrue', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('"Not sent yet" under the link goes when the list is sent, and does not come back while the next change is being sent', async () => {
    const transport = new MemoryTransport()
    const send = transport.publish.bind(transport)
    let slowMs = 0
    transport.publish = async (event) => {
      if (slowMs > 0) await new Promise((resolve) => setTimeout(resolve, slowMs))
      return send(event)
    }
    const core = createCore({ dbName: `list-result-over-${Math.random()}`, transport })
    const item = await createItem(core.db, { title: 'Kite', price: { amount: 1200, currency: 'USD' } })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    await unpublishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const result = () => document.querySelector('[data-link-result="own"]')?.textContent ?? ''

    // Shared again while the servers are away: the link is back, with "Not sent yet" under it.
    transport.offline = true
    fireEvent.click(await screen.findByRole('button', { name: 'Share again' }))
    await screen.findByRole('textbox', { name: 'Link on its own' })
    await waitFor(() => expect(result()).toContain('Not sent yet. Hippo keeps trying.'))

    // The servers are back, and the retry gets the list through: the result is over.
    transport.offline = false
    await retryPendingSync(core)
    await waitFor(() => expect(result()).toBe(''))

    // The next change marks the list as waiting while it is sent.
    let cameBack = false
    const watch = new MutationObserver(() => {
      if (result().includes('Not sent yet')) cameBack = true
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    slowMs = 600
    fireEvent.click(screen.getByRole('switch', { name: /Show prices/ }))
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.syncPending).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(result()).not.toContain('Not sent yet')
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.syncPending).toBeUndefined())
    watch.disconnect()
    expect(cameBack).toBe(false)
  }, 15_000)
})
