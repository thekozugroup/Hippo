// What a list's page says of a change (a switch, a wish taken off) once its send has ended: the
// result when the page sent it, nothing new when a send in the background had taken it first,
// and one line under the link when it still waits.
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

  it('a change that the page sends itself shows its result', async () => {
    await listPage()
    expect(await pressAndWatch()).toEqual([SENT])
  })

  it('a change that is sent is confirmed once: by the status line where that is in view, by a toast where it is not', async () => {
    await listPage()
    const toast = () => document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent ?? ''
    const quiet = () => document.querySelector('[data-notify-quiet]')?.textContent ?? ''
    // (No layout here: the line has no place, as one that is out of the window.)
    expect(await pressAndWatch()).toEqual([SENT])
    expect(toast()).toBe('Prices are hidden. Friends will see the update.')
    // In view: the page shows that the change is sent, and the words are only said.
    const place = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.dataset.syncResult === 'changed' ? { top: 200, bottom: 340, height: 140, left: 0, right: 300, width: 300, x: 0, y: 200 } : { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0 }) as DOMRect
    })
    try {
      fireEvent.click(screen.getByRole('switch', { name: /Show notes/ }))
      await waitFor(() => expect(quiet()).toContain('Friends will see the update.'))
      expect(toast()).not.toContain('Notes')
      expect(document.querySelector('main')?.textContent).toContain(SENT)
    } finally {
      place.mockRestore()
    }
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

  it('a change that the send in the background took first is answered as sent, with no result of its own', async () => {
    await listPage()
    race.on = true
    expect(await pressAndWatch()).toEqual([])
    expect(screen.queryByText(/Not sent/)).toBeNull()
  })

  it('a change that could not be sent is said once, by the line under the link, at once and until it is sent', async () => {
    const { core, transport } = await listPage()
    expect(await pressAndWatch()).toEqual([SENT])
    transport.offline = true
    // The result of the change before goes as the line comes, with the answer (not 2 s later).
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
