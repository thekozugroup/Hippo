// A share that no sync server has yet (`linkPending`): the link is not out, so the app does not
// speak or count as if it were.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { addWishToList, createCore, createItem, createSharedList, ensureMainList, MemoryTransport, publishList, retryPendingSync, rotateList, setOnboarding, stopStaysUnsent, unpublishList } from '../core/index.ts'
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
    // Everything said from the press on.
    const said: string[] = []
    const watch = new MutationObserver(() => {
      const words = document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
      if (words && said[said.length - 1] !== words) said.push(words)
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
      const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
      // Nobody has this list's link: the sheet does not speak of one.
      await waitFor(() => expect(sheet).toHaveTextContent('The list is deleted. Its wishes stay in your wishlist.'))
      fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
      await waitFor(() => expect(window.location.hash).toBe('#/lists'))
      expect(answered).toBe(0)
      expect(await core.db.sharedLists.get(list.id)).toBeUndefined()
      // And neither does what is said after it: one toast, with no word about a link, also
      // when the servers have said no to what the retry sends.
      await new Promise((resolve) => setTimeout(resolve, 700))
      expect(said).toEqual(['Deleted Kites. Wishes stay in your wishlist.'])
    } finally {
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

  it('a deleted list is said to be not stopped yet with the first send of its cut-off that no server takes, once; a cut-off whose sends are all taken, however slowly, says nothing more', async () => {
    const { core, transport } = device()
    const items = [await createItem(core.db, { title: 'Kite' }), await createItem(core.db, { title: 'Reel' })]
    const toast = () => document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
    const node = () => document.querySelector('.toast:not(.is-leaving) .toast__message')
    const no = { ok: false, relays: [{ relay: 'memory', ok: false, message: 'offline' }] }
    // The cut-off of a list with two wishes is three sends: the two wishes' together, then the
    // list's own. Each waits here until it is answered by hand: `true` lets the server take it.
    const deleteNow = async (name: string) => {
      const list = await createSharedList(core, { name, itemIds: items.map((i) => i.id) })
      expect((await publishList(core, list.id)).ok).toBe(true)
      const real = transport.publish.bind(transport)
      const asked: ((ok: boolean) => void)[] = []
      transport.publish = (...args) => new Promise<boolean>((resolve) => asked.push(resolve)).then((ok) => (ok ? real(...args) : no))
      window.location.hash = `#/list/${list.id}`
      const view = render(<App core={core} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
      const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
      await waitFor(() => expect(toast()).toBe(`Deleted ${name}. Wishes stay in your wishlist.`))
      const answer = async (nth: number, ok: boolean) => {
        await waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(nth))
        asked[nth - 1]!(ok)
      }
      return { answer, asked, done: () => ((transport.publish = real), view.unmount()) }
    }
    // The first send is given up: that is said then, while the second is still to be answered.
    const silent = await deleteNow('Kites')
    await silent.answer(1, false)
    await waitFor(() => expect(toast()).toBe('Deleted Kites. Its link has not stopped yet. Hippo keeps trying.'))
    await waitFor(() => expect(silent.asked).toHaveLength(2))
    // (The same words said again would be a new node in the toast.) Not said again for the
    // next send that fails, or for the end of the cut-off. (No server answered either send:
    // the list's own event is not tried after them, and the cut-off ends there. The pass that
    // waited behind it tries the same two again.)
    const first = node()
    await silent.answer(2, false)
    for (let answered = 2, waited = 0; waited < 3; waited++) {
      await new Promise((resolve) => setTimeout(resolve, 80))
      while (answered < silent.asked.length) silent.asked[answered++]!(false)
    }
    expect(node()).toBe(first)
    silent.done()
    // The first send is taken, the second is not: said with the second.
    const later = await deleteNow('Planes')
    await later.answer(1, true)
    await waitFor(() => expect(later.asked).toHaveLength(2))
    expect(toast()).toBe('Deleted Planes. Wishes stay in your wishlist.')
    await later.answer(2, false)
    await waitFor(() => expect(toast()).toBe('Deleted Planes. Its link has not stopped yet. Hippo keeps trying.'))
    await later.answer(3, true)
    later.done()
    // Every send is taken, each after a wait (a slow connection): the first toast is the only one.
    const slow = await deleteNow('Boats')
    const only = node()
    for (const nth of [1, 2, 3]) {
      await new Promise((resolve) => setTimeout(resolve, 120))
      await slow.answer(nth, true)
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(node()).toBe(only)
    expect(toast()).toBe('Deleted Boats. Wishes stay in your wishlist.')
    expect(document.querySelectorAll('.toast')).toHaveLength(1)
    slow.done()
  })

  it('the delete sheet speaks of the link of a list whose stop no server has taken: the link still opens it', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    transport.offline = true
    expect((await unpublishList(core, list.id)).ok).toBe(false)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    await screen.findByText('Sharing not stopped yet')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    await waitFor(() => expect(sheet).toHaveTextContent('Its own link stops working and the list is deleted. Its wishes stay in your wishlist.'))
    // And a list whose stop went out has no link to speak of.
    cleanup()
    transport.offline = false
    const other = await createSharedList(core, { name: 'Planes', itemIds: [item.id] })
    expect((await publishList(core, other.id)).ok).toBe(true)
    expect((await unpublishList(core, other.id)).ok).toBe(true)
    window.location.hash = `#/list/${other.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const second = await screen.findByRole('dialog', { name: 'Delete this list?' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(second).toHaveTextContent('The list is deleted. Its wishes stay in your wishlist.')
  })

  /** Every toast that shows from now on, in order. */
  function toasts() {
    const said: string[] = []
    const watch = new MutationObserver(() => {
      const words = document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent
      if (words && said[said.length - 1] !== words) said.push(words)
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    return { said, stop: () => watch.disconnect() }
  }

  it('a list whose stop the servers took, opened where they cannot be reached: the page does not say the stop waits, and its delete says nothing of a link, also with a wish put on it since', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const reel = await createItem(core.db, { title: 'Reel' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    expect((await unpublishList(core, list.id)).ok).toBe(true)
    await addWishToList(core, list.id, reel.id)
    transport.offline = true
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    // (The check the page makes when it opens has been made by then: it reached no server.)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(screen.queryByText('Sharing not stopped yet')).toBeNull()
    expect(await stopStaysUnsent(core.db, list.id)).toBe(false)
    expect(sheet).toHaveTextContent('The list is deleted. Its wishes stay in your wishlist.')
    const seen = toasts()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
    await waitFor(() => expect(window.location.hash).toBe('#/lists'))
    await new Promise((resolve) => setTimeout(resolve, 800))
    seen.stop()
    expect(seen.said).toEqual(['Deleted Kites. Wishes stay in your wishlist.'])
  })

  it('a stopped list whose link says "no longer shared" while one of its wishes is not cut off yet: its delete says nothing of a link either', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    // The stop: the wish's own event is refused by the server, the list's is taken.
    const publish = transport.publish.bind(transport)
    let nth = 0
    transport.publish = async (...args) => {
      nth += 1
      return nth === 1 ? { ok: false, relays: [{ relay: 'memory', ok: false, message: 'blocked: too many events' }] } : publish(...args)
    }
    expect((await unpublishList(core, list.id)).ok).toBe(false)
    expect(await stopStaysUnsent(core.db, list.id)).toBe(false)
    transport.publish = async () => ({ ok: false, relays: [{ relay: 'memory', ok: false, message: 'offline' }] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(sheet).toHaveTextContent('The list is deleted. Its wishes stay in your wishlist.')
    const seen = toasts()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
    await waitFor(() => expect(window.location.hash).toBe('#/lists'))
    await new Promise((resolve) => setTimeout(resolve, 800))
    seen.stop()
    expect(seen.said).toEqual(['Deleted Kites. Wishes stay in your wishlist.'])
  })

  it('deleting a shared list on a device that says it is offline says at once that the link has not stopped yet, in one toast', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    transport.offline = true
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      window.location.hash = `#/list/${list.id}`
      render(<App core={core} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
      const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
      await waitFor(() => expect(sheet).toHaveTextContent('Its own link stops working and the list is deleted.'))
      const seen = toasts()
      fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
      await waitFor(() => expect(window.location.hash).toBe('#/lists'))
      await new Promise((resolve) => setTimeout(resolve, 800))
      seen.stop()
      expect(seen.said).toEqual(['Deleted Kites. Its link stops working once you are back online.'])
    } finally {
      offline.mockRestore()
    }
  })

  it('deleting a list whose stop no server has taken says at once that the link has not stopped yet, in one toast, and nothing says "Sharing stopped."', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, list.id)).ok).toBe(true)
    transport.offline = true
    expect((await unpublishList(core, list.id)).ok).toBe(false)
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    await screen.findByText('Sharing not stopped yet')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
    const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
    await waitFor(() => expect(sheet).toHaveTextContent('Its own link stops working and the list is deleted.'))
    const seen = toasts()
    // Everything that is said to a screen reader without a toast, too.
    const quiet: string[] = []
    const heard = new MutationObserver(() => {
      const words = document.querySelector('[data-notify-quiet]')?.textContent
      if (words && quiet[quiet.length - 1] !== words) quiet.push(words)
    })
    heard.observe(document.body, { childList: true, subtree: true, characterData: true })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
    await waitFor(() => expect(window.location.hash).toBe('#/lists'))
    await new Promise((resolve) => setTimeout(resolve, 1200))
    seen.stop()
    heard.disconnect()
    // The link still opens the list: the delete says so, once, and the warning that left the
    // page with the list did not turn into "Sharing stopped.".
    expect(seen.said).toEqual(['Deleted Kites. Its link has not stopped yet. Hippo keeps trying.'])
    expect(quiet.filter((words) => words.includes('Sharing stopped'))).toEqual([])
  })

  it('deleting a list that was never shared on a device that says it is offline says nothing of a link: it has none', async () => {
    const { core, transport } = device()
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    transport.offline = true
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      window.location.hash = `#/list/${list.id}`
      render(<App core={core} />)
      fireEvent.click(await screen.findByRole('button', { name: 'Delete list' }))
      const sheet = await screen.findByRole('dialog', { name: 'Delete this list?' })
      expect(sheet).toHaveTextContent('The list is deleted. Its wishes stay in your wishlist.')
      const seen = toasts()
      fireEvent.click(within(sheet).getByRole('button', { name: 'Delete list' }))
      await waitFor(() => expect(window.location.hash).toBe('#/lists'))
      await new Promise((resolve) => setTimeout(resolve, 800))
      seen.stop()
      expect(seen.said).toEqual(['Deleted Kites. Wishes stay in your wishlist.'])
    } finally {
      offline.mockRestore()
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
