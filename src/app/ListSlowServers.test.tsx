// A change whose send gave up waiting: the press stays busy for an answer that is only late.
// Where a sync server has answered a send since the press, the servers answer, slowly, and the
// press waits for the try that is still going on; where none has, it says "not sent" after a moment.
import { fireEvent, render, screen } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, publishList, TIMED_OUT_MESSAGE } from '../core/index.ts'
import { App } from './App.tsx'

const servers = vi.hoisted(() => ({ answeredAt: -Infinity, retryMs: 0, tries: 0, beforeRetry: (_nth: number) => undefined as void }))

vi.mock('../core/index.ts', async (original) => {
  const real = await original<typeof import('../core/index.ts')>()
  return {
    ...real,
    lastSendAnswerAt: () => servers.answeredAt,
    // The try after a send that gave up: its answers come after `retryMs`.
    retryPendingSync: async (...args: Parameters<typeof real.retryPendingSync>) => {
      servers.tries += 1
      const nth = servers.tries
      await new Promise((resolve) => setTimeout(resolve, servers.retryMs))
      servers.beforeRetry(nth)
      return real.retryPendingSync(...args)
    },
  }
})

async function listPage() {
  const transport = new MemoryTransport()
  const send = transport.publish.bind(transport)
  const gate = { givesUp: false, refuses: false }
  transport.publish = async (event) => (gate.refuses || gate.givesUp ? { ok: false, relays: [{ relay: 'memory', ok: false, message: gate.refuses ? 'blocked: too many events' : TIMED_OUT_MESSAGE }] } : send(event))
  const core = createCore({ dbName: `list-slow-${Math.random()}`, transport })
  const item = await createItem(core.db, { title: 'Kite', price: { amount: 1200, currency: 'USD' } })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
  await publishList(core, list.id)
  window.location.hash = `#/list/${list.id}`
  render(<App core={core} />)
  await screen.findByRole('textbox', { name: 'Link on its own' })
  await new Promise((resolve) => setTimeout(resolve, 300))
  servers.tries = 0
  return gate
}

/** Presses "Show prices" and gives how long the answer took, and whether "not sent" was on the page meanwhile. */
async function pressAndTime(answer: RegExp): Promise<{ ms: number; notSent: boolean }> {
  let notSent = false
  const watch = new MutationObserver(() => {
    if (/Not sent|not reached friends/.test(document.body.textContent ?? '')) notSent = true
  })
  watch.observe(document.body, { childList: true, subtree: true, characterData: true })
  const began = Date.now()
  fireEvent.click(screen.getByRole('switch', { name: /Show prices/ }))
  await screen.findByText(answer, undefined, { timeout: 8000 })
  const ms = Date.now() - began
  watch.disconnect()
  return { ms, notSent }
}

describe('a change whose send gave up waiting for the sync servers', () => {
  beforeEach(() => {
    window.location.hash = '#/'
    servers.answeredAt = -Infinity
    servers.retryMs = 0
    servers.beforeRetry = () => undefined
  })

  it('servers that have answered since the press are waited for: the change is said once, as sent', async () => {
    const gate = await listPage()
    gate.givesUp = true
    servers.retryMs = 2500
    servers.beforeRetry = () => {
      gate.givesUp = false
    }
    // (Any time after the press: an earlier send of the same action was answered late.)
    servers.answeredAt = Date.now() + 60_000
    const { ms, notSent } = await pressAndTime(/Friends will see the update\./)
    expect(ms).toBeGreaterThan(2400)
    expect(notSent).toBe(false)
  }, 15_000)

  it('servers that have not answered are not: "not sent" is said after a moment, while the try goes on', async () => {
    const gate = await listPage()
    gate.givesUp = true
    servers.retryMs = 4000
    servers.beforeRetry = () => {
      gate.givesUp = false
    }
    const { ms } = await pressAndTime(/Not sent to friends yet\. Hippo keeps trying\./)
    expect(ms).toBeGreaterThan(1400)
    expect(ms).toBeLessThan(3500)
    // (One try, which is still going on. It heard nothing: no other follows it here.)
    expect(servers.tries).toBe(1)
  }, 15_000)

  it('a try that the servers refused is not waited for and not followed by another, also where a server answered since the press', async () => {
    const gate = await listPage()
    gate.givesUp = true
    // The try is refused, 300 ms on: no answer is on its way any more.
    servers.retryMs = 300
    servers.beforeRetry = () => {
      gate.refuses = true
    }
    servers.answeredAt = Date.now() + 60_000
    const { ms } = await pressAndTime(/Not sent to friends yet\. Hippo keeps trying\./)
    expect(ms).toBeGreaterThan(1400)
    expect(ms).toBeLessThan(3500)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(servers.tries).toBe(1)
  }, 15_000)

  it('a try that gave up on sends while a server answered is followed by another: the servers answer slowly, and the change is said once, as sent', async () => {
    const gate = await listPage()
    gate.givesUp = true
    // Each try ends at the first sends that nobody answers in time; the second gets through.
    servers.retryMs = 300
    servers.beforeRetry = (nth) => {
      if (nth === 2) gate.givesUp = false
    }
    servers.answeredAt = Date.now() + 60_000
    const { ms, notSent } = await pressAndTime(/Friends will see the update\./)
    expect(ms).toBeGreaterThan(500)
    expect(notSent).toBe(false)
    expect(servers.tries).toBe(2)
  }, 15_000)

  it('a try that gave up while no server has answered since it began is not followed by another', async () => {
    const gate = await listPage()
    gate.givesUp = true
    servers.retryMs = 300
    // (An answer from before the press says nothing of this try.)
    servers.answeredAt = Date.now() - 1000
    const { ms } = await pressAndTime(/Not sent to friends yet\. Hippo keeps trying\./)
    expect(ms).toBeGreaterThan(1400)
    expect(ms).toBeLessThan(3500)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(servers.tries).toBe(1)
  }, 15_000)

  it('servers that answer slowly are waited for from their last answer on, not from the first try', async () => {
    const gate = await listPage()
    gate.givesUp = true
    // The first try ends 11 seconds after it began (the clock is put forward: the test does
    // not wait them out) with an answer heard at its end; the second gets through 2 seconds
    // later, 13 seconds after the first began and 2 after the last answer.
    const real = Date.now
    const clock = { ahead: 0 }
    vi.spyOn(Date, 'now').mockImplementation(() => real() + clock.ahead)
    try {
      servers.retryMs = 300
      servers.beforeRetry = (nth) => {
        if (nth === 1) {
          clock.ahead = 11_000
          servers.answeredAt = Date.now()
          servers.retryMs = 2000
        } else gate.givesUp = false
      }
      servers.answeredAt = Date.now()
      const { notSent } = await pressAndTime(/Friends will see the update\./)
      expect(notSent).toBe(false)
      expect(servers.tries).toBe(2)
    } finally {
      vi.restoreAllMocks()
    }
  }, 15_000)

  it('no more than three tries follow the first: then "not sent" is said, and the retry in the background takes over', async () => {
    const gate = await listPage()
    gate.givesUp = true
    servers.retryMs = 300
    servers.answeredAt = Date.now() + 60_000
    const { ms } = await pressAndTime(/Not sent to friends yet\. Hippo keeps trying\./)
    expect(ms).toBeGreaterThan(1400)
    expect(ms).toBeLessThan(4500)
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(servers.tries).toBe(4)
  }, 15_000)
})
