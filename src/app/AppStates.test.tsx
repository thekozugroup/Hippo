import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, openDb, publishList, syncList, type Core } from '../core/index.ts'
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
    expect(await screen.findByText('Hippo could not reach the sync servers.', { exact: false })).toBeInTheDocument()
    expect(screen.getAllByText('Not shared yet').length).toBeGreaterThan(0)
    expect(screen.queryByRole('textbox', { name: 'Link on its own' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy link on its own' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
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
      if (document.body.textContent?.includes('Hippo could not reach the sync servers.')) times++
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
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Make its own link' })).toHaveAttribute('aria-busy', 'true')
    slow.waits = false
    slow.answer()
    expect(await screen.findByRole('textbox', { name: 'Link on its own' })).toBeInTheDocument()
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
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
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
    expect(await screen.findByText('Hippo could not reach the sync servers.', { exact: false })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Link on its own' })).toBeNull()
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
    expect(await screen.findByText('Hippo could not reach the sync servers.', { exact: false })).toBeInTheDocument()
    await screen.findByRole('button', { name: 'Try again' })
    // One fact, one message: "Not shared yet" with the link's place, in the section that was pressed.
    expect(screen.getAllByText('Not shared yet')).toHaveLength(1)
    expect(screen.getByText('Not shared yet').closest('.list-own__body')).not.toBeNull()
    expect(screen.queryByText('Not sent yet. Hippo keeps trying.')).toBeNull()
    expect(toasts()).toEqual([])
    // Screen readers are told, once.
    expect(document.querySelector('[data-notify-quiet]')).toHaveTextContent('Not shared yet. Hippo keeps trying.')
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
    const again = await screen.findByRole('button', { name: 'Try again' })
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
