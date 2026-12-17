import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, openDb, publishList, retryPendingSync, syncList, type Core } from '../core/index.ts'
import { App } from './App.tsx'
import { CoreProvider } from './core/CoreProvider.tsx'
import { ErrorBoundary } from './layout/ErrorBoundary.tsx'

function testCore(transport = new MemoryTransport()): Core {
  return createCore({ dbName: `app-states-${Math.random()}`, transport })
}

function Boom({ error }: { error: Error }): never {
  throw error
}

describe('owner list editor sharing state', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('shows "Not shared yet" and no link when no relay accepted the first publish', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    transport.offline = true
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    expect(await screen.findByText('Hippo has not heard back from the sync servers yet.', { exact: false })).toBeInTheDocument()
    expect(screen.getAllByText('Not shared yet').length).toBeGreaterThan(0)
    expect(screen.queryByRole('textbox', { name: 'Link on its own' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy link on its own' })).toBeNull()
    // Named for its link: a list's page can have two of these.
    expect(screen.getByRole('button', { name: 'Try again: link on its own' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Your list - Hippo'))
  })

  /** A transport whose answer to a send takes until `answer()`, while `waits` is set. */
  function slowTransport() {
    return new (class extends MemoryTransport {
      waits = false
      answer: () => void = () => undefined
      override async publish(...args: Parameters<MemoryTransport['publish']>) {
        if (this.waits) await new Promise<void>((resolve) => (this.answer = resolve))
        return super.publish(...args)
      }
    })()
  }

  /** Counts the renders in which the page said the servers could not be reached, however short. */
  function watchNotReached() {
    let times = 0
    const look = () => {
      if (document.body.textContent?.includes('Hippo has not heard back from the sync servers yet.')) times++
    }
    const watch = new MutationObserver(look)
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    return () => {
      look()
      watch.disconnect()
      return times
    }
  }

  it('says nothing of the sync servers while the first send is on its way: the button is busy until its answer', async () => {
    const slow = slowTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const make = await screen.findByRole('button', { name: 'Make its own link' })
    const notReached = watchNotReached()
    slow.waits = true
    fireEvent.click(make)
    // Saved as shared on this device, and being sent: the page still shows the button, busy.
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.status).toBe('published'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('button', { name: /^Try again/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Make its own link' })).toHaveAttribute('aria-busy', 'true')
    // What the share brings comes with the link: nothing offers to stop a link no server has yet.
    expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Make a new link' })).toBeNull()
    slow.waits = false
    slow.answer()
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop sharing' })).toBeInTheDocument()
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBeUndefined())
    await new Promise((resolve) => setTimeout(resolve, 50))
    // Not while it was sent, and not in the moment between the answer and the list being read again.
    expect(notReached()).toBe(0)
  })

  it('says nothing of the sync servers while a new link is on its way either', async () => {
    const slow = slowTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const box = await screen.findByRole('textbox', { name: 'Link on its own' })
    const old = (box as HTMLInputElement).value
    const notReached = watchNotReached()
    slow.waits = true
    fireEvent.click(screen.getByRole('button', { name: 'Make a new link' }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    // The new link is saved on this device and waits for a server (`linkPending`).
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('button', { name: /^Try again/ })).toBeNull()
    slow.waits = false
    slow.answer()
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBeUndefined())
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Link on its own' }) as HTMLInputElement).value).not.toBe(old))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(notReached()).toBe(0)
  })

  it('says a new link is not shared when its send broke off, also after an earlier send got through', async () => {
    const broken = new (class extends MemoryTransport {
      breaks = false
      override async publish(...args: Parameters<MemoryTransport['publish']>) {
        if (this.breaks) throw new Error('broke off')
        return super.publish(...args)
      }
    })()
    const core = testCore(broken)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    // The first share gets through: the page knows a server took this list's link.
    fireEvent.click(await screen.findByRole('button', { name: 'Make its own link' }))
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBeUndefined())
    // The new link is saved on this device, and its send ends without an answer.
    broken.breaks = true
    fireEvent.click(screen.getByRole('button', { name: 'Make a new link' }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBe(true))
    // What the earlier send said is not about this link: no server has it, and the page says so.
    expect(await screen.findByText('Hippo has not heard back from the sync servers yet.', { exact: false })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Link on its own' })).toBeNull()
    // Friends still open the list with the link they have: it is not called "not shared".
    expect(await screen.findByText('New link not sent yet')).toBeInTheDocument()
    expect(screen.getByText('Until it has, the old link stays on.', { exact: false })).toBeInTheDocument()
    expect(screen.queryByText('Not shared yet')).toBeNull()
  })

  /** The toasts on the screen now (not what is only said to screen readers). */
  const toasts = () => [...document.querySelectorAll('.toast:not(.is-leaving) .toast__message')].map((el) => el.textContent)

  it('a share that fails is said once, where the button was: no second banner and no toast beside it', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    transport.offline = true
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Make its own link' }))
    expect(await screen.findByText('Hippo has not heard back from the sync servers yet.', { exact: false })).toBeInTheDocument()
    await screen.findByRole('button', { name: /^Try again/ })
    // One fact, one message: "Not shared yet" with the link's place, in the section that was pressed.
    expect(screen.getAllByText('Not shared yet')).toHaveLength(1)
    expect(screen.getByText('Not shared yet').closest('.list-own__body')).not.toBeNull()
    expect(screen.queryByText('Not sent yet. Hippo keeps trying.')).toBeNull()
    expect(toasts()).toEqual([])
    // Screen readers are told, once.
    expect(document.querySelector('[data-notify-quiet]')).toHaveTextContent('Not shared yet. Hippo keeps trying.')
    // A link no server has: there is nothing to stop or replace, only "Try again".
    expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Make a new link' })).toBeNull()
    // The retry in the background gets it through: the link takes the warning's place, and that is said.
    transport.offline = false
    expect((await syncList(core, list.id)).ok).toBe(true)
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    await waitFor(() => expect(document.querySelector('[data-notify-quiet]')).toHaveTextContent('Shared. Copy the link and send it.'))
    expect(toasts()).toEqual([])
    expect(screen.getByRole('button', { name: 'Stop sharing' })).toBeInTheDocument()
  })

  it('"Try again" that finds the list sent already says it is shared, not that nothing changed', async () => {
    const slow = slowTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    slow.offline = true
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const again = await screen.findByRole('button', { name: /^Try again/ })
    // Everything said to screen readers from here on.
    const said: string[] = []
    const quiet = document.querySelector('[data-notify-quiet]') as HTMLElement
    const hear = new MutationObserver(() => {
      const words = quiet.textContent?.trim()
      if (words) said.push(words)
    })
    hear.observe(quiet, { childList: true, subtree: true, characterData: true })
    // The servers are back, and the retry in the background is sending the list when the press comes.
    slow.offline = false
    slow.waits = true
    const background = syncList(core, list.id)
    await new Promise((resolve) => setTimeout(resolve, 20))
    fireEvent.click(again)
    slow.waits = false
    slow.answer()
    expect((await background).ok).toBe(true)
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    await waitFor(() => expect(toasts()).toEqual(['Shared. Copy the link and send it.']))
    expect(screen.queryByText('Everything was already up to date.')).toBeNull()
    // The press is answered once: the toast is the answer, and the same words are not also said
    // for the link that came while it was under way.
    await new Promise((resolve) => setTimeout(resolve, 50))
    hear.disconnect()
    expect(said).toEqual([])
  })

  it('while a new link is being sent the page says so, and does not go on saying the old one was sent', async () => {
    const slow = slowTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Make its own link' }))
    // The result is with the link, in the section that was pressed.
    const sent = await screen.findByText('Sent. Friends with the link can see it.')
    expect(sent.closest('.list-own__body')).not.toBeNull()
    expect(toasts()).toEqual([])
    slow.waits = true
    fireEvent.click(screen.getByRole('button', { name: 'Make a new link' }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBe(true))
    expect(await screen.findByText('Sending the new link…')).toBeInTheDocument()
    // No server has the new link yet: nothing says friends can see it.
    expect(screen.queryByText('Sent. Friends with the link can see it.')).toBeNull()
    slow.waits = false
    slow.answer()
    expect(await screen.findByText('New link sent. The old link no longer shows the list.')).toBeInTheDocument()
    expect(screen.queryByText('Sending the new link…')).toBeNull()
    // The page says it; the words go to screen readers only.
    expect(toasts()).toEqual([])
  })

  it('"Stop sharing" is answered once: said where its result is in view, shown as a toast where it is not, and a new share takes that toast away', async () => {
    const core = testCore()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const said = () => document.querySelector('[data-notify-quiet]')?.textContent?.trim()
    const stop = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Stop sharing' }))
      const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
      return screen.findByText('Sharing stopped. The link now says the list is no longer shared.')
    }
    // In view (the result is where the page is): the words are for screen readers.
    const result = await stop()
    expect(result.closest('[data-link-result="own"]')).not.toBeNull()
    await waitFor(() => expect(said()).toBe('Sharing stopped.'))
    expect(toasts()).toEqual([])
    // The pressed button is gone: focus is on the one that stands for the link now.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share again' })).toHaveFocus())
    fireEvent.click(screen.getByRole('button', { name: 'Share again' }))
    await screen.findByText('Sent. Friends with the link can see it.')
    // Scrolled past: the result is above the window, so the press is answered by a toast.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, this.matches('[data-link-result]') ? -200 : 0, 300, 80)
    })
    await stop()
    await waitFor(() => expect(toasts()).toEqual(['Sharing stopped.']))
    rect.mockRestore()
    // Sharing again is said by the page, and the toast about the stop does not stay over it.
    fireEvent.click(screen.getByRole('button', { name: 'Share again' }))
    await screen.findByText('Sent. Friends with the link can see it.')
    await waitFor(() => expect(toasts()).toEqual([]))
  })

  /** A transport whose sends wait, each until it is let go, in the order they were made. */
  it('"Stop sharing" stays in its place, busy, until the stop has been sent: "Share again" is not offered before that', async () => {
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    // A list with a link of its own shows that part open.
    expect(await screen.findByRole('button', { name: 'Share on its own' })).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    slow.waits = true
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
    // Saved as stopped on this device, and on its way: the page is as it was, with the button busy.
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.status).toBe('unpublished'))
    await waitFor(() => expect(slow.held.length).toBeGreaterThan(0))
    expect(screen.getByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Share again' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Stop sharing' })).toHaveAttribute('aria-busy', 'true')
    expect(toasts()).toEqual([])
    await slow.flow()
    expect(await screen.findByRole('button', { name: 'Share again' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Link on its own' })).toBeNull()
  })

  function queuedTransport() {
    return new (class extends MemoryTransport {
      waits = false
      held: (() => void)[] = []
      override async publish(...args: Parameters<MemoryTransport['publish']>) {
        if (this.waits) await new Promise<void>((resolve) => this.held.push(resolve))
        return super.publish(...args)
      }
      /** Lets go of every send that waits, and of those made while doing so. */
      async flow() {
        this.waits = false
        while (this.held.length > 0) {
          this.held.shift()?.()
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      }
    })()
  }

  /** The buttons that are busy now, by their words. */
  const busy = () => Array.from(document.querySelectorAll('button[aria-busy="true"]')).map((b) => b.querySelector('.label-swap__label:not([aria-hidden])')?.textContent ?? b.textContent)

  it('a new link made while a result shows says that it is being sent in that result\'s place; with nothing said there, no line comes and the button is busy', async () => {
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const press = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Make a new link' }))
      fireEvent.click(within(await screen.findByRole('dialog', { name: 'Make a new link?' })).getByRole('button', { name: 'Make a new link' }))
      await waitFor(() => expect(busy()).toEqual(['Make a new link']))
    }
    // Nothing is said under the link: no line comes for the send.
    slow.waits = true
    // (The five seconds after which a send is called slow are run by hand.)
    const realSet = globalThis.setTimeout
    const slowAfter: (() => void)[] = []
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => (ms === 5000 ? (slowAfter.push(fn), -1) : realSet(fn, ms, ...rest))) as typeof setTimeout
    try {
      await press()
    } finally {
      globalThis.setTimeout = realSet
    }
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBe(true))
    expect(screen.queryByText('Sending the new link…')).toBeNull()
    // A send that takes long says so in the pressed button, as every button of a link does.
    const swap = screen.getByRole('button', { name: /Make a new link/ }).querySelector('.label-swap')
    expect(swap).not.toHaveAttribute('data-swapped')
    expect(slowAfter.length).toBeGreaterThan(0)
    act(() => slowAfter.forEach((run) => run()))
    expect(swap).toHaveAttribute('data-swapped')
    expect(screen.queryByText('Sending the new link…')).toBeNull()
    await slow.flow()
    const result = await screen.findByText('New link sent. The old link no longer shows the list.')
    const place = result.closest('.held-swap')
    expect(place).not.toBeNull()
    // The next one, with that result showing: the words stand in its place while it is sent.
    await press()
    expect((await screen.findByText('Sending the new link…')).closest('.held-swap')).toBe(place)
    await slow.flow()
    await waitFor(() => expect(screen.queryByText('Sending the new link…')).toBeNull())
    expect(await screen.findByText('New link sent. The old link no longer shows the list.')).toBeInTheDocument()
  })

  it('a change to the list that ends while a new link is being sent does not end what the page says of the link', async () => {
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const notes = await screen.findByRole('switch', { name: /Show notes/ })
    // A change is being sent when "Make a new link" is pressed and confirmed.
    slow.waits = true
    fireEvent.click(notes)
    await waitFor(() => expect(slow.held.length).toBe(1))
    fireEvent.click(screen.getByRole('button', { name: 'Make a new link' }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    await waitFor(() => expect(busy()).toEqual(['Make a new link']))
    // The change ends first (the new link waits its turn behind it).
    slow.held.shift()?.()
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBe(true))
    await waitFor(() => expect(slow.held.length).toBeGreaterThan(0))
    // The page is still busy with the link, and says nothing of the change in its place.
    expect(busy()).toEqual(['Make a new link'])
    expect(screen.queryByText('Sent. Friends with the link can see it.')).toBeNull()
    await slow.flow()
    expect(await screen.findByText('New link sent. The old link no longer shows the list.')).toBeInTheDocument()
    expect(busy()).toEqual([])
  })

  it('what the last send said is gone when the next one breaks off with an error', async () => {
    const breaking = new (class extends MemoryTransport {
      breaks = false
      override async publish(...args: Parameters<MemoryTransport['publish']>) {
        if (this.breaks) throw new Error('broken')
        return super.publish(...args)
      }
    })()
    const core = testCore(breaking)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Make its own link' }))
    await screen.findByText('Sent. Friends with the link can see it.')
    breaking.breaks = true
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
    await waitFor(() => expect(toasts()).toEqual(['Something went wrong. Your change is saved here; try again soon.']))
    // The stop is saved on this device and no server has it: the page says that friends still
    // see the list, offers the one thing to do, and does not go on saying "Sent." of the link.
    expect(await screen.findByText('Sharing not stopped yet')).toBeInTheDocument()
    expect(screen.getByText('Until it has, people with the link can still see the list.', { exact: false })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Try again/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Share again' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Make a new link' })).toBeNull()
    expect(screen.queryByText('Sent. Friends with the link can see it.')).toBeNull()
  })

  it('"Share this list" on a list\'s page says nothing of the sync servers while the wishlist is being sent, and only the pressed button is busy', async () => {
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id], inWishlist: true })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const share = await screen.findByRole('button', { name: 'Share this list' })
    await waitFor(() => expect(share).toBeEnabled())
    const notReached = watchNotReached()
    slow.waits = true
    fireEvent.click(share)
    // The wishlist is saved as shared on this device, and is being sent.
    await waitFor(() => expect(slow.held.length).toBeGreaterThan(0))
    await waitFor(async () => expect((await core.db.sharedLists.toArray()).find((l) => l.id !== list.id)?.status).toBe('published'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The page is as it was, with the pressed button busy, and no other.
    expect(screen.getByRole('button', { name: 'Share this list' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByRole('button', { name: /^Try again/ })).toBeNull()
    // (The list's own link is behind "Share on its own", closed on a list that the wishlist shows.)
    const opener = screen.getByRole('button', { name: 'Share on its own' })
    expect(opener).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Make its own link' })).toBeNull()
    fireEvent.click(opener)
    expect(opener).toHaveAttribute('aria-expanded', 'true')
    const own = screen.getByRole('button', { name: 'Make its own link' })
    expect(own).not.toHaveAttribute('aria-busy')
    // A press on the other one meanwhile is answered in words, and starts nothing.
    fireEvent.click(own)
    await waitFor(() => expect(toasts()).toEqual(['Still sending. Try again in a moment.']))
    expect((await core.db.sharedLists.get(list.id))?.status).toBe('draft')
    await slow.flow()
    expect(await screen.findByRole('textbox', { name: 'Link to this list' })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(notReached()).toBe(0)
  })

  it('a change to the list made while a link is being sent is made, and what is said of the link stays', async () => {
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const make = await screen.findByRole('button', { name: 'Make its own link' })
    slow.waits = true
    fireEvent.click(make)
    await waitFor(() => expect(slow.held.length).toBe(1))
    // The switch is pressed while the link is on its way: the change is saved, not refused.
    const before = (await core.db.sharedLists.get(list.id))?.showNotes
    fireEvent.click(screen.getByRole('switch', { name: /Show notes/ }))
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.showNotes).toBe(!before))
    expect(toasts()).toEqual([])
    // The link's button is still the busy one.
    expect(screen.getByRole('button', { name: 'Make its own link' })).toHaveAttribute('aria-busy', 'true')
    await slow.flow()
    // The link's result is shown with the link; the change's result is not put in its place.
    const sent = await screen.findByText('Sent. Friends with the link can see it.')
    expect(sent.closest('[data-link-result="own"]')).not.toBeNull()
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.syncPending).toBeUndefined())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getAllByText('Sent. Friends with the link can see it.')).toHaveLength(1)
    // Nor is the change's toast put over what was said of the link: its words are only said.
    expect(toasts()).toEqual([])
  })

  it('a stop that no server took says that friends still see the list, offers "Try again" and nothing else, and is over once it is sent', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const said = () => document.querySelector('[data-notify-quiet]')?.textContent?.trim()
    const stop = await screen.findByRole('button', { name: 'Stop sharing' })
    transport.offline = true
    fireEvent.click(stop)
    const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
    // Not "Sharing is stopped": the link still opens the list.
    const title = await screen.findByText('Sharing not stopped yet')
    expect(title.closest('[data-link-result="own"]')).not.toBeNull()
    expect(screen.getByText('Hippo has not heard back from the sync servers yet. Until it has, people with the link can still see the list.')).toBeInTheDocument()
    expect(screen.queryByText('Sharing is stopped.', { exact: false })).toBeNull()
    expect(screen.queryByText('Not sent yet. Hippo keeps trying.')).toBeNull()
    await waitFor(() => expect(said()).toBe('Sharing not stopped yet. Hippo keeps trying.'))
    expect(toasts()).toEqual([])
    // One thing to do, and focus is on it.
    const again = () => screen.getByRole('button', { name: 'Try again: link on its own' })
    await waitFor(() => expect(again()).toHaveFocus())
    expect(screen.queryByRole('button', { name: 'Share again' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Make a new link' })).toBeNull()
    // The servers are still away.
    fireEvent.click(again())
    await waitFor(() => expect(toasts()).toEqual(['Sharing still not stopped. Hippo keeps trying.']))
    expect(screen.getByText('Sharing not stopped yet')).toBeInTheDocument()
    // They are back: the stop goes out, and the page is as after any stop.
    transport.offline = false
    fireEvent.click(again())
    expect(await screen.findByText('Sharing stopped. The link now says the list is no longer shared.')).toBeInTheDocument()
    expect(screen.queryByText('Sharing not stopped yet')).toBeNull()
    // The result says it; the note that says the same is not put over it.
    expect(screen.queryByText('Sharing is stopped. People with the link see it is no longer shared.')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share again' })).toHaveFocus())
    expect(screen.getByRole('button', { name: 'Make a new link' })).toBeInTheDocument()
    await waitFor(() => expect(toasts()).toEqual([]))
  })

  it('a stop that waits and goes out by itself: the page says so, and focus that was on "Try again" goes to "Share again"', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const stop = await screen.findByRole('button', { name: 'Stop sharing' })
    transport.offline = true
    fireEvent.click(stop)
    const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Try again/ })).toHaveFocus())
    transport.offline = false
    await retryPendingSync(core)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share again' })).toHaveFocus())
    expect(screen.queryByText('Sharing not stopped yet')).toBeNull()
    await waitFor(() => expect(document.querySelector('[data-notify-quiet]')).toHaveTextContent('Sharing stopped.'))
  })

  it('a new link that waits and goes out by itself: the words are of a new link, the toast that said "not sent" goes, and focus goes to the link', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const make = await screen.findByRole('button', { name: 'Make a new link' })
    // The link's part is scrolled out of view: the press is answered by a toast.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, this.matches('[data-link-result]') ? -200 : 0, 300, 80)
    })
    transport.offline = true
    make.focus()
    fireEvent.click(make)
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    await waitFor(() => expect(toasts()).toEqual(['New link not sent yet. Hippo keeps trying.']))
    rect.mockRestore()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Try again/ })).toHaveFocus())
    // The servers are back, and the retry in the background gets the new link through.
    transport.offline = false
    await retryPendingSync(core)
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    await waitFor(() => expect(document.querySelector('[data-notify-quiet]')).toHaveTextContent('New link ready. The old link no longer works.'))
    // Nothing on the page says the opposite any more.
    expect(toasts()).toEqual([])
    expect(screen.queryByText('New link not sent yet')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy link on its own' })).toHaveFocus())
  })

  it('says that the browser is offline, where that is why a link waits', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    transport.offline = true
    await publishList(core, list.id)
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      window.location.hash = `#/list/${list.id}`
      render(<App core={core} />)
      expect(await screen.findByText('You are offline. Hippo shares the list when you are back online.')).toBeInTheDocument()
      expect(screen.queryByText('Hippo has not heard back', { exact: false })).toBeNull()
      // Back online: what waits is sent at once, and the words do not change for that moment.
      onLine.mockReturnValue(true)
      fireEvent(window, new Event('online'))
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(screen.getByText('You are offline. Hippo shares the list when you are back online.')).toBeInTheDocument()
      // The servers are still not heard from after it: the words say that.
      expect(await screen.findByText('Hippo has not heard back from the sync servers yet. The link shows here once it has.', {}, { timeout: 3000 })).toBeInTheDocument()
    } finally {
      onLine.mockRestore()
    }
  })

  it('what comes to the page after it was opened is revealed, also the second time: a failed share on a list\'s page, and the link after "Share again"', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id], inWishlist: true })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const share = await screen.findByRole('button', { name: 'Share this list' })
    await waitFor(() => expect(share).toBeEnabled())
    transport.offline = true
    fireEvent.click(share)
    // The warning takes the button's place as one part, and unfolds.
    const warning = await screen.findByText('Not shared yet')
    expect(warning.closest('.motion-unfold')).not.toBeNull()
    expect(warning.closest('.motion-unfold')?.querySelector('[data-share-retry]')).not.toBeNull()
    transport.offline = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again: link to this list' }))
    const box = await screen.findByRole('textbox', { name: 'Link to this list' })
    expect(box.closest('.motion-unfold')).not.toBeNull()
  })

  it('a link that was there when the page opened is not revealed, and is when it comes back after a stop', async () => {
    const core = testCore()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const box = await screen.findByRole('textbox', { name: 'Link on its own' })
    expect(box.closest('.motion-unfold')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }))
    const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Share again' }))
    const again = await screen.findByRole('textbox', { name: 'Link on its own' })
    expect(again.closest('.motion-unfold')).not.toBeNull()
    // "Sharing stopped." stayed until the link took its place, and is gone with it.
    expect(screen.queryByText('Sharing stopped. The link now says the list is no longer shared.')).toBeNull()
  })

  it('a link copied while it is being sent is not said to be ready to send on', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const said = () => document.querySelector('[data-notify-quiet]')?.textContent?.trim()
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link on its own' }))
    await waitFor(() => expect(said()).toBe('Link copied. Send it to your friends.'))
    slow.waits = true
    fireEvent.click(screen.getByRole('button', { name: 'Make a new link' }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    await waitFor(() => expect(busy()).toEqual(['Make a new link']))
    await waitFor(async () => expect((await core.db.sharedLists.get(list.id))?.linkPending).toBe(true))
    // The box shows the new link, which no server has yet.
    fireEvent.click(await screen.findByRole('button', { name: /^Cop/ }))
    // (Words that come within a moment of the last ones are said with them.)
    await waitFor(() => expect(said()).toMatch(/(^| )Link copied\. It works once Hippo has sent it\.$/))
    await slow.flow()
    await screen.findByText('New link sent. The old link no longer shows the list.')
  })

  it('a send that ends after its page was left is answered on the next screen, by the list\'s name', async () => {
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    slow.waits = true
    fireEvent.click(await screen.findByRole('button', { name: 'Make a new link' }))
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    await waitFor(() => expect(busy()).toEqual(['Make a new link']))
    window.location.hash = '#/lists'
    await waitFor(() => expect(screen.queryByRole('button', { name: /Make a new link/ })).toBeNull())
    await slow.flow()
    await waitFor(() => expect(toasts()).toEqual(['Kites: New link ready. The old link no longer works.']))
  })

  it('a press that was answered while its result was not drawn yet is answered on the next screen when the page is left then', async () => {
    const core = testCore()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const stop = await screen.findByRole('button', { name: 'Stop sharing' })
    // The page does not get to draw the result: the answer waits for it.
    let asked = 0
    const find = Element.prototype.querySelectorAll
    const hidden = vi.spyOn(Element.prototype, 'querySelectorAll').mockImplementation(function (this: Element, selector: string) {
      if (!selector.includes('data-link-result')) return find.call(this, selector)
      asked++
      return document.createDocumentFragment().querySelectorAll('*')
    })
    try {
      fireEvent.click(stop)
      const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
      await waitFor(() => expect(asked).toBeGreaterThan(0))
      expect(toasts()).toEqual([])
      window.location.hash = '#/lists'
      await waitFor(() => expect(toasts()).toEqual(['Kites: Sharing stopped.']))
      // Once: the wait that was under way on the page says nothing more.
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(toasts()).toEqual(['Kites: Sharing stopped.'])
    } finally {
      hidden.mockRestore()
    }
  })

  it('a new send of a link takes away the toast about the last one as it starts', async () => {
    const slow = queuedTransport()
    const core = testCore(slow)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    // The result is out of view, so the stop is answered by a toast.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, this.matches('[data-link-result]') ? -200 : 0, 300, 80)
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Stop sharing' }))
    const sheet = await screen.findByRole('dialog', { name: 'Stop sharing this link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop sharing' }))
    await waitFor(() => expect(toasts()).toEqual(['Sharing stopped.']))
    rect.mockRestore()
    slow.waits = true
    fireEvent.click(screen.getByRole('button', { name: 'Share again' }))
    await waitFor(() => expect(slow.held.length).toBeGreaterThan(0))
    // The send has only begun, and nothing of the stop is left over it.
    expect(toasts()).toEqual([])
    // Nor does the page offer yet to stop what is still being sent.
    expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull()
    await slow.flow()
    await screen.findByText('Sent. Friends with the link can see it.')
  })

  it('a new link that no server took: "Make a new link" goes with the link, and focus goes to "Try again"', async () => {
    const transport = new MemoryTransport()
    const core = testCore(transport)
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const make = await screen.findByRole('button', { name: 'Make a new link' })
    transport.offline = true
    make.focus()
    fireEvent.click(make)
    const sheet = await screen.findByRole('dialog', { name: 'Make a new link?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Make a new link' }))
    const again = await screen.findByRole('button', { name: /^Try again/ })
    expect(screen.queryByRole('button', { name: 'Make a new link' })).toBeNull()
    await waitFor(() => expect(again).toHaveFocus())
  })

  it('offers the link once a relay has the list', async () => {
    const core = testCore()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    await publishList(core, list.id)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
    // The visible text leads the button's name; the name says which link it copies.
    expect(screen.getByRole('button', { name: 'Copy link on its own' })).toHaveTextContent('Copy link')
    expect(screen.queryByText('Not shared yet', { exact: false })).toBeNull()
  })
})

describe('document titles', () => {
  it('names each route without list names or link data', async () => {
    window.location.hash = '#/'
    render(<App core={testCore()} />)
    await waitFor(() => expect(document.title).toBe('Home - Hippo'))
    window.location.hash = '#/l/AAAAsecret'
    expect(await screen.findByRole('heading', { level: 1, name: 'This link does not work' })).toBeInTheDocument()
    expect(document.title).toBe('Opening a shared list - Hippo')
    expect(document.title).not.toContain('AAAA')
  })
})

describe('storage problems and render errors', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('explains when the database cannot be opened instead of loading forever', async () => {
    const db = openDb(`broken-${Math.random()}`)
    const failure = Object.assign(new Error('blocked'), { name: 'OpenFailedError' })
    db.open = (() => Promise.reject(failure)) as typeof db.open
    render(<App core={createCore({ db, transport: new MemoryTransport() })} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Hippo cannot save on this device' })).toBeInTheDocument()
    expect(screen.getByText(/private or incognito browsing/)).toBeInTheDocument()
    // The title follows the screen in an effect: wait for it, as the first test does.
    await waitFor(() => expect(document.title).toBe('Cannot save on this device - Hippo'))
  })

  it('shows a recovery screen with reload and backup when a screen fails to render', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    render(
      <CoreProvider core={testCore()}>
        <ErrorBoundary>
          <Boom error={new Error('render bug')} />
        </ErrorBoundary>
      </CoreProvider>,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload Hippo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save a backup' })).toBeInTheDocument()
    spy.mockRestore()
    warn.mockRestore()
  })

  it('shows the storage screen when a render error comes from the database', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    render(
      <CoreProvider core={testCore()}>
        <ErrorBoundary>
          <Boom error={Object.assign(new Error('gone'), { name: 'DatabaseClosedError' })} />
        </ErrorBoundary>
      </CoreProvider>,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Hippo cannot save on this device' })).toBeInTheDocument()
    spy.mockRestore()
    warn.mockRestore()
  })
})
