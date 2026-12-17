// A list's page has two links: the wishlist's (which opens this list too) and the list's own.
// An action on one of them changes nothing in what the other link's part shows.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, ensureMainList, MemoryTransport, publishList, updateSharedList } from '../core/index.ts'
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

const toasts = () => [...document.querySelectorAll('.toast:not(.is-leaving) .toast__message')].map((t) => t.textContent)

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

  it('a press on one link, with a result under each, ends that link\'s result only', async () => {
    const { share, slow } = await listPage()
    fireEvent.click(share)
    await screen.findByRole('textbox', { name: 'Link to this list' })
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
    await ownLinkMade()
    const of = (part: 'main' | 'own') => document.querySelector(`[data-link-result="${part}"]`)
    await waitFor(() => expect(of('own')).not.toBeNull())
    expect(of('main')).not.toBeNull()
    const wishlistGone = everSeen(() => of('main') === null || folded(of('main')))
    // "Make a new link" for the list's own link: its result goes with the press.
    slow.ms = 150
    fireEvent.click(screen.getByRole('button', { name: /Make a new link/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    await waitFor(() => expect(of('own') === null || folded(of('own'))).toBe(true))
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 3000 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(wishlistGone.seen()).toBe(false)
  })

  it('the wishlist shared from the page, and the list taken off it while that is sent: one toast says what is so, and no result speaks of a link the page does not show', async () => {
    const { core, main, share, slow } = await listPage()
    const quiet: string[] = []
    const hear = new MutationObserver(() => {
      const words = document.querySelector('[data-notify-quiet]')?.textContent ?? ''
      if (words && quiet.at(-1) !== words) quiet.push(words)
    })
    hear.observe(document.body, { childList: true, subtree: true, characterData: true })
    const resultSeen = everSeen(() => document.querySelector('[data-link-result]') !== null)
    slow.ms = 200
    fireEvent.click(share)
    fireEvent.click(screen.getByRole('switch', { name: /Show on your wishlist/ }))
    await waitFor(() => expect(toasts()).toEqual(['Your wishlist is shared. This list is not on it.']), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 4000 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    hear.disconnect()
    expect((await core.db.sharedLists.get(main.id))?.status).toBe('published')
    expect(screen.getByRole('switch', { name: /Show on your wishlist/ })).not.toBeChecked()
    // Nothing on the page says "Sent. Friends with the link can see it.", and no link is spoken of.
    expect(resultSeen.seen()).toBe(false)
    expect(document.querySelector('main')?.textContent).not.toContain('Friends with the link can see it')
    expect(quiet.join(' ')).not.toContain('Copy the link')
    expect(toasts()).toEqual(['Your wishlist is shared. This list is not on it.'])
  })

  it('the wishlist\'s switch is answered by a toast while the line that shows is the own link\'s: that line is not about this press', async () => {
    const { transport, share } = await listPage()
    fireEvent.click(share)
    await screen.findByRole('textbox', { name: 'Link to this list' })
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
    await ownLinkMade()
    // (No layout here: a line about changes that wait is whole in the window wherever it is.)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.hasAttribute('data-waiting-line') ? { top: 100, bottom: 140, height: 40 } : { top: 0, bottom: 0, height: 0 }) as DOMRect
    })
    try {
      transport.offline = true
      // A change of the own link: its line comes, in view, and is the answer (no toast).
      fireEvent.click(screen.getByRole('switch', { name: /Show prices/ }))
      await waitFor(() => expect(document.querySelector('[data-waiting-line]')).not.toBeNull())
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(toasts()).toEqual([])
      // The wishlist's switch: its own part folds away, and the line still in view is the other link's.
      fireEvent.click(screen.getByRole('switch', { name: /Show on your wishlist/ }))
      await waitFor(() => expect(toasts()).toEqual(['Off your wishlist. Not sent to friends yet. Hippo keeps trying.']), { timeout: 3000 })
    } finally {
      rect.mockRestore()
    }
  })

  it('a change that is not sent ends "Sent." under its own link, not under the wishlist\'s because some other list waits too', async () => {
    const { core, transport, share } = await listPage()
    const other = await createSharedList(core, { name: 'Books', itemIds: [] })
    await publishList(core, other.id)
    fireEvent.click(share)
    await screen.findByRole('textbox', { name: 'Link to this list' })
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull())
    await ownLinkMade()
    const of = (part: 'main' | 'own') => document.querySelector(`[data-link-result="${part}"]`)
    await waitFor(() => expect(of('own')).not.toBeNull())
    expect(of('main')).not.toBeNull()
    // The servers go away. Another list, which has no part on this page, gets a change that waits.
    transport.offline = true
    await updateSharedList(core, other.id, { name: 'Books to read' })
    const wishlistGone = everSeen(() => of('main') === null || folded(of('main')))
    fireEvent.click(screen.getByRole('switch', { name: /Show prices/ }))
    await screen.findByText(/Not sent to friends yet\./)
    await waitFor(() => expect(of('own') === null || folded(of('own'))).toBe(true))
    expect((await core.db.sharedLists.get(other.id))?.syncPending).toBe(true)
    // The wishlist itself waits for nothing: what the page says of its link is still true.
    expect((await ensureMainList(core)).syncPending).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(wishlistGone.seen()).toBe(false)
  })
})
