import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, openDb, publishList, type Core } from '../core/index.ts'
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
