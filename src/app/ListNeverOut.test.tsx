// A share that no sync server has yet (`linkPending`): the link is not out, so the app does not
// speak or count as if it were.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCore, createItem, createSharedList, ensureMainList, MemoryTransport, publishList, retryPendingSync, rotateList, setOnboarding } from '../core/index.ts'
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
    fireEvent.click(within(second).getByRole('button', { name: 'Keep it' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete this list?' })).toBeNull())

    // A new link that no server has yet, while the link friends hold still opens the list: that
    // link stops working with the delete, and the sheet says so.
    await rotateList(core, out.id)
    expect(await core.db.sharedLists.get(out.id)).toMatchObject({ linkPending: true })
    await screen.findByText(/Not shared yet|New link not sent/)
    const third = await sheetOf(out.id, 'Books')
    await waitFor(() => expect(third).toHaveTextContent('Its own link stops working and the list is deleted.'))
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
    // Everything said from the press on, and whether a wait for the link's cut-off is begun.
    const said: string[] = []
    const watch = new MutationObserver(() => {
      const words = document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
      if (words && said[said.length - 1] !== words) said.push(words)
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    const realSet = window.setTimeout
    let waits = 0
    window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 12000) waits += 1
      return realSet(fn, ms, ...rest)
    }) as typeof window.setTimeout
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
      const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
      // Nobody has this list's link: the sheet does not speak of one.
      await waitFor(() => expect(sheet).toHaveTextContent('The list is deleted. Its wishes stay in your wishlist.'))
      fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
      await waitFor(() => expect(window.location.hash).toBe('#/lists'))
      expect(answered).toBe(0)
      expect(await core.db.sharedLists.get(list.id)).toBeUndefined()
      // And neither does what is said after it: one toast, with no word about a link, and no
      // wait after which one would be said.
      await new Promise((resolve) => realSet(resolve, 300))
      expect(said).toEqual(['Deleted Kites. Wishes stay in your wishlist.'])
      expect(waits).toBe(0)
    } finally {
      window.setTimeout = realSet
      watch.disconnect()
    }
  })

  it('deleting a list whose link is out leaves the page at once too, and says when the link is not stopped yet', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    // Servers that take their time, and then do not take the cut-off.
    let answered = 0
    let open = () => {}
    const gate = new Promise<void>((resolve) => (open = resolve))
    transport.publish = async () => {
      await gate
      answered += 1
      return { ok: false, relays: [{ relay: 'memory', ok: false, message: 'offline' }] }
    }
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    // The page never says the list is not on this device: it was deleted here, a moment ago.
    let notFound = false
    const watch = new MutationObserver(() => {
      if (document.body.textContent?.includes('Not found.')) notFound = true
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    const toast = () => document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
    await waitFor(() => expect(window.location.hash).toBe('#/lists'))
    await waitFor(() => expect(toast()).toBe('Deleted Kites. Wishes stay in your wishlist.'))
    expect(answered).toBe(0)
    await waitFor(async () => expect(await core.db.sharedLists.get(list.id)).toBeUndefined())
    await new Promise((resolve) => setTimeout(resolve, 60))
    open()
    await waitFor(() => expect(toast()).toBe('Deleted Kites. Its link has not stopped yet. Hippo keeps trying.'))
    watch.disconnect()
    expect(notFound).toBe(false)
  })

  it('a deleted list whose cut-off gets no answer is said to be not stopped yet after twelve seconds, once; a late answer that it has stopped is said then; an answer in time says nothing more', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const toast = () => document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
    const toasts = () => document.querySelectorAll('.toast').length
    // The twelve second wait is taken from the clock here, and run by hand.
    const realSet = window.setTimeout
    const realClear = window.clearTimeout
    const waits: { run: () => void; id: number; cleared: boolean }[] = []
    window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== 12000) return realSet(fn, ms, ...rest)
      const wait = { run: fn, id: -1 - waits.length, cleared: false }
      waits.push(wait)
      return wait.id
    }) as typeof window.setTimeout
    window.clearTimeout = ((id?: number) => {
      const wait = waits.find((w) => w.id === id)
      if (wait) wait.cleared = true
      else realClear(id)
    }) as typeof window.clearTimeout
    try {
      const deleteNow = async (name: string) => {
        const list = await createSharedList(core, { name, itemIds: [item.id] })
        expect((await publishList(core, list.id)).ok).toBe(true)
        let open = (_ok: boolean) => {}
        const gate = new Promise<boolean>((resolve) => (open = resolve))
        const real = transport.publish.bind(transport)
        transport.publish = async (...args) => ((await gate) ? real(...args) : { ok: false, relays: [{ relay: 'memory', ok: false, message: 'offline' }] })
        window.location.hash = `#/list/${list.id}`
        const view = render(<App core={core} />)
        fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
        const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
        fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
        await waitFor(() => expect(toast()).toBe(`Deleted ${name}. Wishes stay in your wishlist.`))
        await waitFor(() => expect(waits.filter((w) => !w.cleared)).toHaveLength(1))
        return { open, view, wait: waits.filter((w) => !w.cleared)[0]!, restore: () => (transport.publish = real) }
      }
      // No answer in twelve seconds: it is said. The answer that then comes, a refusal, is not said again.
      const silent = await deleteNow('Kites')
      silent.wait.run()
      await waitFor(() => expect(toast()).toBe('Deleted Kites. Its link has not stopped yet. Hippo keeps trying.'))
      // (The same words said again would be a new node in the toast.)
      const node = document.querySelector('.toast:not(.is-leaving) .toast__message')
      silent.open(false)
      await waitFor(() => expect(silent.wait.cleared).toBe(true))
      await new Promise((resolve) => realSet(resolve, 60))
      expect(document.querySelector('.toast:not(.is-leaving) .toast__message')).toBe(node)
      silent.restore()
      silent.view.unmount()
      // No answer in twelve seconds, and then the servers take the cut-off: that is said in its place.
      const slow = await deleteNow('Planes')
      slow.wait.run()
      await waitFor(() => expect(toast()).toBe('Deleted Planes. Its link has not stopped yet. Hippo keeps trying.'))
      slow.open(true)
      await waitFor(() => expect(toast()).toBe('Deleted Planes. Its link no longer works.'))
      expect(document.querySelectorAll('.toast:not(.is-leaving)')).toHaveLength(1)
      slow.restore()
      slow.view.unmount()
      // An answer in time: the wait is given up, and nothing more is said.
      const quick = await deleteNow('Boats')
      const before = toasts()
      quick.open(true)
      await waitFor(() => expect(quick.wait.cleared).toBe(true))
      await new Promise((resolve) => realSet(resolve, 60))
      expect(toast()).toBe('Deleted Boats. Wishes stay in your wishlist.')
      expect(toasts()).toBe(before)
      quick.restore()
    } finally {
      window.setTimeout = realSet
      window.clearTimeout = realClear
    }
  })

  it('deleting a list whose new link waits says at once that the link before it has not stopped yet, in one toast', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    transport.offline = true
    await rotateList(core, list.id)
    expect(await core.db.sharedLists.get(list.id)).toMatchObject({ linkPending: true })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const said: string[] = []
    const watch = new MutationObserver(() => {
      const words = document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
      if (words && said[said.length - 1] !== words) said.push(words)
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    await screen.findByText(/New link not sent/)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    await waitFor(() => expect(sheet).toHaveTextContent('Its own link stops working and the list is deleted.'))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
    await waitFor(() => expect(window.location.hash).toBe('#/lists'))
    await waitFor(async () => expect(await core.db.sharedLists.get(list.id)).toBeUndefined())
    await new Promise((resolve) => setTimeout(resolve, 150))
    watch.disconnect()
    expect(said).toEqual(['Deleted Kites. Its link has not stopped yet. Hippo keeps trying.'])
  })

  it('the page shows the deleted list, not "Not found", for as long as it takes to leave', async () => {
    const { core } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    // The page that leaves stays on screen while the browser prepares the page transition.
    const doc = document as { startViewTransition?: unknown }
    doc.startViewTransition = (update: () => void) => {
      const done = new Promise<void>((resolve) =>
        setTimeout(() => {
          update()
          resolve()
          // (Long against the look below at 150 ms: a loaded machine is late by more than 100 ms.)
        }, 800),
      )
      return { finished: done, ready: done, updateCallbackDone: done, skipTransition: () => undefined }
    }
    let notFound = false
    const watch = new MutationObserver(() => {
      if (document.body.textContent?.includes('Not found.')) notFound = true
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    try {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
      await waitFor(async () => expect(await core.db.sharedLists.get(list.id)).toBeUndefined())
      await new Promise((resolve) => setTimeout(resolve, 150))
      // Still the list's page, with the list as it was.
      expect(screen.getByDisplayValue('Kites')).toBeInTheDocument()
      await waitFor(() => expect(window.location.hash).toBe('#/lists'))
      await screen.findByRole('heading', { level: 1, name: 'Lists' })
    } finally {
      delete doc.startViewTransition
      watch.disconnect()
    }
    expect(notFound).toBe(false)
  })
})
