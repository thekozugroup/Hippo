// A list's page has two links: the wishlist's (which opens this list too) and the list's own.
// An action on one of them changes nothing in what the other link's part shows.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, ensureMainList, MemoryTransport } from '../core/index.ts'
import { App } from './App.tsx'

/** A list that is on the wishlist, with neither link shared, on its page. `slow.ms` holds every send back. */
async function listPage() {
  const transport = new MemoryTransport()
  const send = transport.publish.bind(transport)
  const slow = { ms: 0 }
  transport.publish = async (event) => {
    if (slow.ms > 0) await new Promise((resolve) => setTimeout(resolve, slow.ms))
    return send(event)
  }
  const core = createCore({ dbName: `list-two-links-${Math.random()}`, transport })
  const item = await createItem(core.db, { title: 'Kite' })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id], inWishlist: true })
  const main = await ensureMainList(core)
  window.location.hash = `#/list/${list.id}`
  render(<App core={core} />)
  const share = await screen.findByRole('button', { name: 'Share this list' })
  await waitFor(() => expect(share).toBeEnabled())
  return { core, transport, list, main, slow, share }
}

/** Opens "Share on its own" and gives the list its own link. */
async function ownLinkMade() {
  fireEvent.click(screen.getByRole('button', { name: 'Share on its own' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Make its own link' }))
  await screen.findByRole('textbox', { name: 'Link on its own' })
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
}

/** Watches a condition after every change of the page, and tells whether it ever held. */
function everSeen(test: () => boolean): { seen: () => boolean } {
  let seen = false
  const watch = new MutationObserver(() => {
    if (test()) seen = true
  })
  watch.observe(document.body, { childList: true, subtree: true, attributes: true })
  return {
    seen: () => {
      watch.disconnect()
      return seen || test()
    },
  }
}

const folded = (el: Element | null): boolean => {
  const part = el?.closest<HTMLElement>('.unfold')
  return !part || part.hidden !== false || part.inert === true || part.hasAttribute('inert')
}

describe('two links on one page: an action on one leaves the other link\'s part as it is', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('a new link for the list does not put the wishlist\'s link in the place of its "Not shared yet"', async () => {
    const { transport, slow, share } = await listPage()
    await ownLinkMade()
    // An outage: the wishlist's share reaches no server.
    transport.offline = true
    fireEvent.click(share)
    const warning = await screen.findByText('Not shared yet', undefined, { timeout: 6000 })
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
    const linkOffered = everSeen(() => screen.queryByRole('textbox', { name: 'Link to this list' }) !== null)
    const warningGone = everSeen(() => !warning.isConnected)
    slow.ms = 150
    fireEvent.click(screen.getByRole('button', { name: 'Make a new link' }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    // While the new link is sent, and after: the wishlist's part says what it said.
    await screen.findByText('Sending the new link…')
    expect(warning).toBeInTheDocument()
    await screen.findByText('New link not sent yet', undefined, { timeout: 6000 })
    expect(linkOffered.seen()).toBe(false)
    expect(warningGone.seen()).toBe(false)
  }, 20_000)

  it('a share of the list\'s own link leaves the wishlist\'s line about changes that wait where it is', async () => {
    const { transport, main, slow, share } = await listPage()
    fireEvent.click(share)
    await screen.findByRole('textbox', { name: 'Link to this list' })
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Share on its own' }))
    const make = await screen.findByRole('button', { name: 'Make its own link' })
    // An outage: a change of the list's name leaves the wishlist waiting, and the line says so.
    transport.offline = true
    const name = screen.getByRole('textbox', { name: 'List name' })
    fireEvent.change(name, { target: { value: 'Kites and lines' } })
    fireEvent.submit(name.closest('form')!)
    const line = () => document.querySelector(`[data-waiting-line="${main.id}"]`)
    await waitFor(() => expect(folded(line())).toBe(false), { timeout: 6000 })
    const lineFolded = everSeen(() => folded(line()))
    slow.ms = 150
    fireEvent.click(make)
    await waitFor(() => expect(make).toHaveAttribute('aria-busy', 'true'))
    expect(folded(line())).toBe(false)
    // The send ends (no server took it): the line was there throughout.
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 6000 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(lineFolded.seen()).toBe(false)
  }, 20_000)

  it('the wishlist\'s share is busy on its own button only, where both links show a share button', async () => {
    const { slow, share } = await listPage()
    fireEvent.click(screen.getByRole('button', { name: 'Share on its own' }))
    const make = await screen.findByRole('button', { name: 'Make its own link' })
    slow.ms = 200
    fireEvent.click(share)
    await waitFor(() => expect(share).toHaveAttribute('aria-busy', 'true'))
    expect(make).not.toHaveAttribute('aria-busy', 'true')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect([...document.querySelectorAll('[aria-busy="true"]')]).toEqual([share])
    await screen.findByRole('textbox', { name: 'Link to this list' })
    expect(make).not.toHaveAttribute('aria-busy', 'true')
  })

  it('"Show on your wishlist" turned off leaves what the page says of the list\'s own link', async () => {
    const { share } = await listPage()
    fireEvent.click(share)
    await screen.findByRole('textbox', { name: 'Link to this list' })
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
    await ownLinkMade()
    const ofOwn = () => document.querySelector('[data-link-result="own"]')
    await waitFor(() => expect(ofOwn()).not.toBeNull())
    const resultGone = everSeen(() => ofOwn() === null)
    fireEvent.click(screen.getByRole('switch', { name: /Show on your wishlist/ }))
    expect(ofOwn()).not.toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(resultGone.seen()).toBe(false)
  })
})
