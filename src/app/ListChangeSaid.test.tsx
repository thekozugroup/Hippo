// What a list's page says of a change (a switch, a wish taken off) once its send has ended: one
// toast when it is sent (the control shows the change, and no result is put on the page), and
// one line under the link when it still waits.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, publishList, retryPendingSync } from '../core/index.ts'
import { App } from './App.tsx'

const race = vi.hoisted(() => ({ on: false }))

vi.mock('../core/index.ts', async (original) => {
  const real = await original<typeof import('../core/index.ts')>()
  return {
    ...real,
    // The background pass goes first, as it does when it is due at the moment of the press.
    syncList: async (...args: Parameters<typeof real.syncList>) => {
      if (race.on) await real.retryPendingSync(args[0]).catch(() => undefined)
      return real.syncList(...args)
    },
  }
})

async function listPage() {
  const transport = new MemoryTransport()
  const core = createCore({ dbName: `list-overtaken-${Math.random()}`, transport })
  const item = await createItem(core.db, { title: 'Kite', price: { amount: 1200, currency: 'USD' } })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
  await publishList(core, list.id)
  window.location.hash = `#/list/${list.id}`
  render(<App core={core} />)
  await screen.findByRole('textbox', { name: 'Link on its own' })
  // The page checks what the servers hold when it opens, which is a send of its own: a press
  // while it is under way is the case below, so the tests wait until it is over.
  await new Promise((resolve) => setTimeout(resolve, 300))
  return { core, transport }
}

const WAITS = 'Some changes have not reached friends yet. Hippo keeps trying.'
const SENT = 'Sent. Friends will see the update.'
const WORDS = [SENT, 'Sent. Friends with the link can see it.', 'Everything was already up to date.', 'Not sent yet. Hippo keeps trying.', WAITS]

/** Presses a switch and gives what the page said of the send until the toast `answer` came, in the order it was first said. */
async function pressAndWatch(name: RegExp = /Show prices/, answer: RegExp = /Friends will see the update\./): Promise<string[]> {
  const said = new Set<string>()
  const look = () => {
    const text = document.querySelector('main')?.textContent ?? ''
    for (const words of WORDS) if (text.includes(words)) said.add(words)
  }
  const watch = new MutationObserver(look)
  watch.observe(document.body, { childList: true, subtree: true, characterData: true })
  fireEvent.click(screen.getByRole('switch', { name }))
  await screen.findByText(answer)
  await new Promise((resolve) => setTimeout(resolve, 100))
  look()
  watch.disconnect()
  return [...said]
}

describe('what a list page says of a change that was sent', () => {
  beforeEach(() => {
    race.on = false
    window.location.hash = '#/'
  })

  it('a change that is sent puts no result on the page: its switch shows it, and one toast says it', async () => {
    await listPage()
    const toast = () => [...document.querySelectorAll('.toast:not(.is-leaving) .toast__message')].map((t) => t.textContent)
    expect(await pressAndWatch()).toEqual([])
    expect(toast()).toEqual(['Prices are hidden. Friends will see the update.'])
    expect(document.querySelector('[data-link-result]')).toBeNull()
    // The next change is answered the same way, in the same place.
    // (Waited for by its own words: the toast of the press before still shows, and ends the same way.)
    expect(await pressAndWatch(/Show notes/, /^Notes are .*Friends will see the update\.$/)).toEqual([])
    expect(toast()).toEqual([expect.stringMatching(/^Notes are .*\. Friends will see the update\.$/)])
  })

  it('a change that could not be sent takes away "Sent." under the link whose changes now wait, and one that is sent leaves it', async () => {
    const transport = new MemoryTransport()
    const core = createCore({ dbName: `list-change-result-${Math.random()}`, transport })
    const item = await createItem(core.db, { title: 'Kite' })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id], inWishlist: true })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Share on its own' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Make its own link' }))
    await screen.findByRole('textbox', { name: 'Link on its own' })
    const result = () => [...document.querySelectorAll('[data-link-result="own"]')].filter((el) => el.closest('[inert], [hidden]') === null)
    await waitFor(() => expect(result()).toHaveLength(1))
    expect(await pressAndWatch()).toEqual(['Sent. Friends with the link can see it.'])
    expect(result()).toHaveLength(1)
    transport.offline = true
    await pressAndWatch(/Show notes/, /Not sent to friends yet\. Hippo keeps trying\./)
    // The line says that changes wait: "Sent." is wiped away, and is not left beside it.
    await waitFor(() => expect(result()).toHaveLength(0))
    await waitFor(() => expect(document.querySelector('[data-link-result="own"]')).toBeNull())
    expect(document.querySelector('main')?.textContent).toContain(WAITS)
  })

  it('a change made while the page says that changes wait is answered at once, not when its own send has given up too', async () => {
    const { transport } = await listPage()
    transport.offline = true
    expect(await pressAndWatch(/Show notes/, /Not sent to friends yet\. Hippo keeps trying\./)).toEqual([WAITS])
    // The servers take their time to fail, as a connection that is being made again does.
    const real = transport.publish.bind(transport)
    const slow = vi.spyOn(transport, 'publish').mockImplementation(async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 2500))
      return real(event)
    })
    try {
      fireEvent.click(screen.getByRole('switch', { name: /Show prices/ }))
      await screen.findByText(/Prices are hidden\. Not sent to friends yet\./, undefined, { timeout: 1000 })
      expect(document.querySelector('main')?.textContent).toContain(WAITS)
    } finally {
      slow.mockRestore()
    }
  })

  it('a first change made offline is answered at the press, with the line about changes that wait, and not when its send has given up', async () => {
    const { transport } = await listPage()
    const page = () => document.querySelector('main')?.textContent ?? ''
    expect(page()).not.toContain(WAITS)
    // Offline, a send takes a second to give up (the transport waits for the connection).
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const slow = vi.spyOn(transport, 'publish').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      return { ok: false, relays: [{ relay: 'memory', ok: false, message: 'offline' }] }
    })
    try {
      const at = Date.now()
      fireEvent.click(screen.getByRole('switch', { name: /Show prices/ }))
      // (The send gives up after 1500 ms. The limit leaves room for a loaded machine, and is still before that.)
      await screen.findByText(/Prices are hidden\. Friends see the change once you are back online\./, undefined, { timeout: 1400 })
      expect(Date.now() - at).toBeLessThan(1300)
      expect(page()).toContain('Some changes have not reached friends yet.')
      // The send that gives up later says nothing more.
      await waitFor(() => expect(slow).toHaveBeenCalled())
      await new Promise((resolve) => setTimeout(resolve, 1800))
      expect(screen.getAllByText(/Prices are hidden\./)).toHaveLength(1)
    } finally {
      slow.mockRestore()
      online.mockRestore()
    }
  }, 10000)

  it('a change that the send in the background took first is answered as sent, with no result of its own', async () => {
    await listPage()
    race.on = true
    expect(await pressAndWatch()).toEqual([])
    expect(screen.queryByText(/Not sent/)).toBeNull()
  })

  it('a change that could not be sent is said once, by the line under the link, at once and until it is sent', async () => {
    const { core, transport } = await listPage()
    expect(await pressAndWatch()).toEqual([])
    transport.offline = true
    // The line comes with the answer (not 2 s later).
    expect(await pressAndWatch(/Show notes/, /Not sent to friends yet\. Hippo keeps trying\./)).toEqual([WAITS])
    const page = () => document.querySelector('main')?.textContent ?? ''
    expect(page()).not.toContain(SENT)
    expect(page()).not.toContain('Not sent yet. Hippo keeps trying.')
    // The next change is tried while the line shows: the line does not go for the time of the try.
    let gone = false
    const watch = new MutationObserver(() => {
      if (!page().includes(WAITS)) gone = true
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    fireEvent.click(screen.getByRole('switch', { name: /Show prices/ }))
    await screen.findByText(/Prices are shown\. Not sent to friends yet\./)
    await new Promise((resolve) => setTimeout(resolve, 100))
    watch.disconnect()
    expect(gone).toBe(false)
    // Sent after all, by the retry in the background: the line goes, and nothing else comes.
    transport.offline = false
    await retryPendingSync(core)
    await waitFor(() => expect(page()).not.toContain(WAITS))
    expect(page()).not.toContain('Not sent yet')
  })
})
