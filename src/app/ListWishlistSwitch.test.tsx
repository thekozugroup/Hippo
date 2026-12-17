// "Show on your wishlist" on a list's page folds the part about the wishlist's link with the
// press, and what follows moves once for it: no result comes or stays in the status line.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport } from '../core/index.ts'
import { App } from './App.tsx'

const toasts = () => [...document.querySelectorAll('.toast:not(.is-leaving) .toast__message')].map((t) => t.textContent)
/** A result in the page's status line (not one inside a link's part). */
const statusLine = () => document.querySelector('.list-editor__share > [data-link-result], .list-editor__share > .app-banner')

async function listOnSharedWishlist() {
  const transport = new MemoryTransport()
  const send = transport.publish.bind(transport)
  const slow = { ms: 0 }
  transport.publish = async (event) => {
    if (slow.ms > 0) await new Promise((resolve) => setTimeout(resolve, slow.ms))
    return send(event)
  }
  const core = createCore({ dbName: `list-wishlist-switch-${Math.random()}`, transport })
  const item = await createItem(core.db, { title: 'Kite' })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id], inWishlist: true })
  window.location.hash = `#/list/${list.id}`
  render(<App core={core} />)
  const share = await screen.findByRole('button', { name: 'Share this list' })
  await waitFor(() => expect(share).toBeEnabled())
  fireEvent.click(share)
  const box = await screen.findByRole('textbox', { name: 'Link to this list' })
  return { core, list, slow, part: box.closest<HTMLElement>('.unfold')! }
}

describe('"Show on your wishlist" on a list\'s page', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('turned off: the switch and the part answer with the press, before the list is stored, and nothing is put in the status line', async () => {
    const { core, list, slow, part } = await listOnSharedWishlist()
    // The share's result is in the part, with the link.
    await waitFor(() => expect(part.querySelector('[data-link-result="main"]')).not.toBeNull())
    expect(statusLine()).toBeNull()
    let inStatusLine = false
    const watch = new MutationObserver(() => {
      if (statusLine()) inStatusLine = true
    })
    watch.observe(document.body, { childList: true, subtree: true })
    slow.ms = 150
    const on = screen.getByRole('switch', { name: /Show on your wishlist/ })
    fireEvent.click(on)
    // In the commit of the press (no wait): the stored list follows a moment later.
    expect(on).not.toBeChecked()
    expect(part.hidden || part.inert).toBe(true)
    await waitFor(() => expect(toasts()).toEqual(['Off your wishlist. Friends will see the update.']))
    expect((await core.db.sharedLists.get(list.id))?.inWishlist).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 300))
    watch.disconnect()
    // Neither the share's result, moved out of the part, nor one of this change.
    expect(inStatusLine).toBe(false)
    expect(on).not.toBeChecked()
  })

  it('turned on again: the part is back with the link, and still no result takes a line', async () => {
    const { part } = await listOnSharedWishlist()
    const on = screen.getByRole('switch', { name: /Show on your wishlist/ })
    fireEvent.click(on)
    await waitFor(() => expect(toasts()).toEqual(['Off your wishlist. Friends will see the update.']))
    fireEvent.click(on)
    // (The part comes back when the list is stored as on the wishlist: what it shows depends on that.)
    await waitFor(() => expect(on).toBeChecked())
    await waitFor(() => expect(toasts()).toEqual(['On your wishlist. Friends will see the update.']))
    expect(await screen.findByRole('textbox', { name: 'Link to this list' })).toBeInTheDocument()
    expect(part.hidden).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(statusLine()).toBeNull()
    expect(document.querySelector('[data-link-result="main"]')).toBeNull()
  })

  it('a result that an earlier change left in the status line is over with the press', async () => {
    await listOnSharedWishlist()
    fireEvent.click(screen.getByRole('button', { name: 'Share on its own' }))
    // (A change with a result of its own: the list's name.)
    const name = screen.getByRole('textbox', { name: 'List name' })
    fireEvent.change(name, { target: { value: 'Kites and lines' } })
    fireEvent.submit(name.closest('form')!)
    await waitFor(() => expect(statusLine()).not.toBeNull())
    const on = screen.getByRole('switch', { name: /Show on your wishlist/ })
    fireEvent.click(on)
    expect(statusLine()).toBeNull()
    await waitFor(() => expect(toasts()).toContain('Off your wishlist. Friends will see the update.'))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(statusLine()).toBeNull()
  })
})

describe('two links on one page', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('a press on one link\'s button does not take away what the page says of the other link, until its own result comes', async () => {
    const { slow } = await listOnSharedWishlist()
    const ofWishlist = () => document.querySelector('[data-link-result="main"]')
    const ofOwn = () => document.querySelector('[data-link-result="own"]')
    await waitFor(() => expect(ofWishlist()).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Share on its own' }))
    const make = await screen.findByRole('button', { name: 'Make its own link' })
    slow.ms = 200
    fireEvent.click(make)
    // Being sent: the pressed button is busy where it was, under a result that is still there.
    await waitFor(() => expect(make).toHaveAttribute('aria-busy', 'true'))
    expect(ofWishlist()).not.toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(ofWishlist()).not.toBeNull()
    // No other button on the page is busy for it.
    expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(1)
    // Sent: the page says so with the list's own link, and what it said of the other is over.
    await screen.findByRole('textbox', { name: 'Link on its own' })
    await waitFor(() => expect(ofOwn()).not.toBeNull())
    expect(ofWishlist()).toBeNull()
  })
})
