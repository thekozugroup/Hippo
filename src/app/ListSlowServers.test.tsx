// A change whose send gave up waiting: the press stays busy for an answer that is only late.
// Where a sync server has answered a send since the press, the servers answer, slowly, and the
// press waits for the try that is still going on; where none has, it says "not sent" after a moment.
import { fireEvent, render, screen } from '@testing-library/react'
import { createCore, createItem, createSharedList, MemoryTransport, publishList, TIMED_OUT_MESSAGE } from '../core/index.ts'
import { App } from './App.tsx'

const servers = vi.hoisted(() => ({ answeredAt: -Infinity, retryMs: 0, beforeRetry: () => undefined as void }))

vi.mock('../core/index.ts', async (original) => {
  const real = await original<typeof import('../core/index.ts')>()
  return {
    ...real,
    lastSendAnswerAt: () => servers.answeredAt,
    // The try after a send that gave up: its answers come after `retryMs`.
    retryPendingSync: async (...args: Parameters<typeof real.retryPendingSync>) => {
      await new Promise((resolve) => setTimeout(resolve, servers.retryMs))
      servers.beforeRetry()
      return real.retryPendingSync(...args)
    },
  }
})

async function listPage() {
  const transport = new MemoryTransport()
  const send = transport.publish.bind(transport)
  const gate = { givesUp: false }
  transport.publish = async (event) => (gate.givesUp ? { ok: false, relays: [{ relay: 'memory', ok: false, message: TIMED_OUT_MESSAGE }] } : send(event))
  const core = createCore({ dbName: `list-slow-${Math.random()}`, transport })
  const item = await createItem(core.db, { title: 'Kite', price: { amount: 1200, currency: 'USD' } })
  const list = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
  await publishList(core, list.id)
  window.location.hash = `#/list/${list.id}`
  render(<App core={core} />)
  await screen.findByRole('textbox', { name: 'Link on its own' })
  await new Promise((resolve) => setTimeout(resolve, 300))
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
  }, 15_000)
  it('a try that has ended without getting through is not waited for, also where a server answered since the press', async () => {
    const gate = await listPage()
    gate.givesUp = true
    // The try gives up as the send did, 300 ms on: no answer is on its way any more.
    servers.retryMs = 300
    servers.answeredAt = Date.now() + 60_000
    const { ms } = await pressAndTime(/Not sent to friends yet\. Hippo keeps trying\./)
    expect(ms).toBeGreaterThan(1400)
    expect(ms).toBeLessThan(3500)
  }, 15_000)
})
