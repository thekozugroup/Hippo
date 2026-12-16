import { createElement, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import type { ClaimActionResult, ClaimOutcome, ClaimPayload, GiverListSession } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { claimFeedback, CONFIRM_MS, createSentWatch, SETTLE_MS, useSentWatch, type MyGift } from './claimFeedback.ts'
import { SENT_NOTE } from './giverText.ts'

const OK = 'You are getting Wool socks.'
const claim: ClaimPayload = { v: 1, id: 'c1', itemId: 'i1', kind: 'full', status: 'reserved', createdAt: 1, updatedAt: 1 }
const counted: ClaimOutcome = { kind: 'counted' }
const taken: ClaimOutcome = { kind: 'not-counted', reason: 'taken' }
const TAKEN = 'Someone else got there first, so yours does not count. You can take it back.'

function result(ok: boolean, outcome: ClaimOutcome = counted, c: ClaimPayload = claim): ClaimActionResult {
  return { claim: c, result: { ok, relays: [{ relay: 'r', ok }] }, outcome }
}

/** A screen's worth of feedback: every message shown, in order, and a sent watch over `pending`. */
function harness(options: { online?: boolean; afterError?: string; title?: string } = {}) {
  const shown: string[] = []
  const firsts: { message: string; counted: boolean }[] = []
  const plains: boolean[] = []
  let pending: string[] = []
  let gifts: MyGift[] = []
  const watch = createSentWatch(
    () => pending,
    (m) => shown.push(m),
    () => gifts,
  )
  const fb = claimFeedback({
    ok: OK,
    ...(options.title ? { title: options.title } : {}),
    ...(options.afterError ? { afterError: options.afterError } : {}),
    online: () => options.online ?? true,
    sent: watch,
    notify: (m) => shown.push(m),
    first: (message, c, plain) => {
      firsts.push({ message, counted: c })
      plains.push(plain)
      shown.push(message)
    },
  })
  return {
    fb,
    shown,
    firsts,
    plains,
    watch,
    setPending: (ids: string[]) => {
      pending = ids
      watch.check()
    },
    /** My gift as its card shows it now: counting, or not (`lost`). */
    setGift: (lost: MyGift['lost'], id = 'c1') => {
      gifts = [{ id, title: 'Wool socks', lost }]
      watch.check()
    },
  }
}

describe('claimFeedback: one message unless something changed', () => {
  it('says the success once when the local and the final judgement agree', () => {
    const h = harness()
    h.fb.local({ claim, outcome: counted })
    h.fb.finish([result(true)])
    expect(h.shown).toEqual([OK])
    expect(h.firsts).toEqual([{ message: OK, counted: true }])
  })

  it('adds a second message only when the final judgement differs', () => {
    const h = harness()
    h.fb.local({ claim, outcome: counted })
    h.fb.finish([result(true, taken)])
    expect(h.shown).toEqual([OK, TAKEN])
  })

  it('a problem found here is said first and not repeated', () => {
    const h = harness()
    h.fb.local({ claim, outcome: taken })
    h.fb.finish([result(true, taken)])
    expect(h.shown).toEqual([TAKEN])
    expect(h.firsts[0]!.counted).toBe(false)
  })
})

describe('claimFeedback: sending', () => {
  it('online, the send fails: the success stands with no second message (the screen shows what waits), then "Sent." once', () => {
    const h = harness()
    h.setPending(['c1'])
    h.fb.local({ claim, outcome: counted })
    h.fb.finish([result(false)])
    expect(h.shown).toEqual([OK])
    h.setPending(['c1'])
    h.setPending([])
    h.setPending([])
    expect(h.shown).toEqual([OK, SENT_NOTE])
  })

  it('offline: says the success (the waiting line says it is sent later), then "Sent." once when it goes out', () => {
    const h = harness({ online: false })
    h.setPending(['c1'])
    h.fb.local({ claim, outcome: counted })
    expect(h.shown).toEqual([OK])
    // Plain: the card and the waiting line show it, so a caller with a card only says it.
    expect(h.plains).toEqual([true])
    // The send fails: nothing new to say, it was already said.
    h.fb.finish([result(false)])
    expect(h.shown).toHaveLength(1)
    h.setPending([])
    expect(h.shown.at(-1)).toBe(SENT_NOTE)
    expect(h.shown.filter((m) => m === SENT_NOTE)).toHaveLength(1)
  })

  it('offline, but the send went through after all: "Sent." exactly once, whichever comes first', () => {
    // The session reports the claim sent before the action's own answer arrives.
    const a = harness({ online: false })
    a.setPending(['c1'])
    a.fb.local({ claim, outcome: counted })
    a.setPending([])
    a.fb.finish([result(true)])
    expect(a.shown.filter((m) => m === SENT_NOTE)).toHaveLength(1)
    // The action's answer comes first.
    const b = harness({ online: false })
    b.setPending(['c1'])
    b.fb.local({ claim, outcome: counted })
    b.fb.finish([result(true)])
    b.setPending([])
    expect(b.shown.filter((m) => m === SENT_NOTE)).toHaveLength(1)
    expect(b.shown).toHaveLength(2)
  })

  it('a failed send that went out meanwhile (a retry) is not reported as not sent', () => {
    const h = harness()
    h.setPending([])
    h.fb.local({ claim, outcome: counted })
    h.fb.finish([result(false)])
    expect(h.shown).toEqual([OK])
  })

  it('"Sent." waits until every gift reported as not sent has gone out', () => {
    const other: ClaimPayload = { ...claim, id: 'c2' }
    const shown: string[] = []
    let pending = ['c1', 'c2']
    const watch = createSentWatch(
      () => pending,
      (m) => shown.push(m),
    )
    expect(watch.watch(['c1'])).toBe(true)
    expect(watch.watch([other.id])).toBe(true)
    pending = ['c2']
    watch.check()
    expect(shown).toEqual([])
    pending = []
    watch.check()
    watch.check()
    expect(shown).toEqual([SENT_NOTE])
  })
})

describe('a gift that stops counting', () => {
  const LOST = 'Someone else got Wool socks first, so yours does not count.'

  it('is said once, by name, when the card changes with no press of mine', () => {
    const h = harness({ title: 'Wool socks' })
    h.fb.local({ claim, outcome: counted })
    h.setGift(null)
    h.fb.finish([result(true)])
    // Later, someone else's gift arrives with an earlier date.
    h.setGift('taken')
    h.setGift('taken')
    expect(h.shown).toEqual([OK, LOST])
  })

  it('says nothing about a gift that did not count when the list was opened', () => {
    const h = harness()
    h.setGift('taken')
    h.setGift('taken')
    expect(h.shown).toEqual([])
  })

  it('is not also said by the action whose answer arrives after the card changed, nor the other way round', () => {
    const a = harness({ title: 'Wool socks' })
    a.fb.local({ claim, outcome: counted })
    a.setGift(null)
    a.setGift('taken')
    a.fb.finish([result(true, taken)])
    expect(a.shown).toEqual([OK, LOST])
    const b = harness({ title: 'Wool socks' })
    b.fb.local({ claim, outcome: counted })
    b.setGift(null)
    b.fb.finish([result(true, taken)])
    b.setGift('taken')
    expect(b.shown).toEqual([OK, LOST])
  })

  it('sent late and found not to count: its own message, and never "Sent."', () => {
    const h = harness({ online: false, title: 'Wool socks' })
    h.setPending(['c1'])
    h.fb.local({ claim, outcome: counted })
    h.setGift(null)
    h.fb.finish([result(false)])
    // Back online: the other gift is read first (the card changes), then mine goes out.
    h.setGift('taken')
    h.setPending([])
    expect(h.shown).toEqual([OK, LOST])
  })

  it('is said again if it counted once more in between', () => {
    const h = harness({ title: 'Wool socks' })
    h.setGift(null)
    h.setGift('taken')
    h.setGift(null)
    h.setGift('taken')
    expect(h.shown).toEqual([LOST, LOST])
  })

  it('names the reason: an amount in another currency', () => {
    const h = harness()
    h.setGift(null)
    h.setGift('currency')
    expect(h.shown).toEqual(['Your amount for Wool socks is in another currency, so it does not count.'])
  })
})

describe('claimFeedback: errors', () => {
  it('before anything was said, the caller shows the error', () => {
    const h = harness()
    expect(h.fb.failed(new Error('x'))).toBe(false)
    expect(h.shown).toEqual([])
  })

  it('after the success was said, no error contradicts it', () => {
    const h = harness()
    h.fb.local({ claim, outcome: counted })
    expect(h.fb.failed(new Error('storage'))).toBe(true)
    expect(h.shown).toEqual([OK])
  })

  it('after the first message, says only what did not happen when there is such a thing', () => {
    const h = harness({ afterError: 'Your earlier gifts still show your old name. Please try again.' })
    h.fb.saved()
    expect(h.fb.failed(new Error('storage'))).toBe(true)
    expect(h.shown).toEqual([OK, 'Your earlier gifts still show your old name. Please try again.'])
  })
})

describe('claimFeedback: an action judged only at the end (a nickname)', () => {
  it('says the saved message once, and "Sent." once republishing has gone through after failing', () => {
    const h = harness()
    h.setPending(['c1'])
    h.fb.saved()
    h.fb.finish([result(false)])
    expect(h.shown).toEqual([OK])
    h.setPending([])
    expect(h.shown).toEqual([OK, SENT_NOTE])
  })

  it('says nothing more when there was nothing to send', () => {
    const h = harness()
    h.fb.saved()
    h.fb.finish([])
    expect(h.shown).toEqual([OK])
  })
})


describe('"Sent." on the giver screen waits for the list to be read again', () => {
  const LOST = 'Someone else got Wool socks first, so yours does not count.'

  /** A watch as the screen makes it: `read` is the list being read again, ended by `answer()`. */
  function screenWatch() {
    const log: string[] = []
    let pending: string[] = ['c1']
    let gifts: MyGift[] = [{ id: 'c1', title: 'Wool socks', lost: null }]
    let answer: () => void = () => undefined
    let reads = 0
    const watch = createSentWatch(
      () => pending,
      (m) => log.push(m),
      () => gifts,
      () => log.push('SENT'),
      {
        confirm: () => {
          reads += 1
          return new Promise<void>((resolve) => (answer = resolve))
        },
        hold: (held) => log.push(held.length > 0 ? `hold ${held.join(' ')}` : 'release'),
        unsay: () => log.push('UNSAY'),
      },
    )
    watch.check()
    return {
      watch,
      log,
      reads: () => reads,
      setPending: (ids: string[]) => {
        pending = ids
        watch.check()
      },
      setGifts: (next: MyGift[]) => {
        gifts = next
        watch.check()
      },
      answer: async () => {
        answer()
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      },
    }
  }

  it('holds the line while it reads, then says "Sent." for a gift that still counts', async () => {
    const h = screenWatch()
    expect(h.watch.watch(['c1'])).toBe(true)
    h.setPending([])
    // Accepted by the servers: not "Sent." yet, and the line is held as it is.
    expect(h.log).toEqual(['hold c1'])
    expect(h.reads()).toBe(1)
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'release', 'SENT'])
  })

  it('never says "Sent." for a gift the read shows was beaten: only its own message', async () => {
    const h = screenWatch()
    h.watch.watch(['c1'])
    h.setPending([])
    // The read brings the other giver's earlier gift.
    h.setGifts([{ id: 'c1', title: 'Wool socks', lost: 'taken' }])
    await h.answer()
    expect(h.log).toEqual(['hold c1', LOST, 'release'])
  })

  it('takes "Sent." back when the gift it was said for is beaten a moment later', async () => {
    const h = screenWatch()
    h.watch.watch(['c1'])
    h.setPending([])
    await h.answer()
    h.setGifts([{ id: 'c1', title: 'Wool socks', lost: 'taken' }])
    h.setGifts([{ id: 'c1', title: 'Wool socks', lost: 'taken' }])
    expect(h.log).toEqual(['hold c1', 'release', 'SENT', 'UNSAY', LOST])
  })

  it('keeps "Sent." while one of the gifts it was said for still counts', async () => {
    const h = screenWatch()
    h.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: null },
    ])
    h.setPending(['c1', 'c2'])
    h.watch.watch(['c1', 'c2'])
    h.setPending([])
    await h.answer()
    h.setGifts([
      { id: 'c1', title: 'Wool socks', lost: 'taken' },
      { id: 'c2', title: 'Tea set', lost: null },
    ])
    expect(h.log).toEqual(['hold c1 c2', 'release', 'SENT', LOST])
  })

  it('a gift that begins to wait during the read joins the others: one "Sent." for all, after one more read', async () => {
    const h = screenWatch()
    h.watch.watch(['c1'])
    h.setPending([])
    h.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: null },
    ])
    h.setPending(['c2'])
    h.watch.watch(['c2'])
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'release'])
    h.setPending([])
    expect(h.reads()).toBe(2)
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'release', 'hold c1 c2', 'release', 'SENT'])
  })

  it('a gift that goes out during the read is held with the others, and "Sent." is said once for all', async () => {
    const h = screenWatch()
    h.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: null },
    ])
    h.watch.watch(['c1'])
    h.setPending(['c2'])
    expect(h.log).toEqual(['hold c1'])
    h.watch.watch(['c2'])
    h.setPending([])
    // Any other change to the list meanwhile is not news to the screen.
    h.setPending([])
    expect(h.log).toEqual(['hold c1', 'hold c1 c2'])
    expect(h.reads()).toBe(1)
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'release', 'SENT'])
  })

  it('says "Sent." on the servers\' own word when the read fails', async () => {
    const log: string[] = []
    let pending = ['c1']
    const watch = createSentWatch(
      () => pending,
      (m) => log.push(m),
      () => [{ id: 'c1', title: 'Wool socks', lost: null }],
      () => log.push('SENT'),
      { confirm: () => Promise.reject(new Error('no answer')) },
    )
    watch.watch(['c1'])
    pending = []
    watch.check()
    expect(log).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(log).toEqual(['SENT'])
  })
})

describe('useSentWatch: what the screen waits for before "Sent."', () => {
  const row = (lost: boolean) => ({ claimId: 'c1', mine: true, conflict: lost, currencyMismatch: false })

  /** A list with my gift `c1` on it, waiting to be sent; `read` is the list being read again. */
  function screen() {
    const notify = vi.fn()
    const listeners = new Set<() => void>()
    let view = { pendingClaimIds: ['c1'], items: [{ item: { title: 'Wool socks' }, state: { rows: [row(false)] } }] }
    const read = vi.fn(() => new Promise<never[]>(() => undefined))
    const session = {
      getSnapshot: () => view,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      refresh: read,
    } as unknown as GiverListSession
    const hook = renderHook(() => useSentWatch(session), { wrapper: ({ children }: { children: ReactNode }) => createElement(NotifyContext, { value: notify }, children) })
    const change = (next: Partial<typeof view>) =>
      act(() => {
        view = { ...view, ...next }
        for (const fn of listeners) fn()
      })
    return { hook, notify, read, change, said: () => hook.result.current[1] }
  }

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('gives a gift sent just before mine a moment to arrive, then reads the list, then says "Sent."', async () => {
    const s = screen()
    s.hook.result.current[0].watch(['c1'])
    s.change({ pendingClaimIds: [] })
    expect(s.said()).toMatchObject({ said: 0, held: ['c1'] })
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS - 1))
    expect(s.read).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(s.read).toHaveBeenCalledTimes(1)
    expect(s.read).toHaveBeenCalledWith({ timeoutMs: CONFIRM_MS })
    // The read does not answer: the servers' acceptance is the word once it has had its time.
    await act(() => vi.advanceTimersByTimeAsync(CONFIRM_MS - 1))
    expect(s.said()).toMatchObject({ said: 0, held: ['c1'] })
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(s.said()).toMatchObject({ said: 1, unsaid: 0, held: [] })
  })

  it('says only that the gift does not count when the other gift arrives in that moment', async () => {
    const s = screen()
    s.hook.result.current[0].watch(['c1'])
    s.change({ pendingClaimIds: [] })
    await act(() => vi.advanceTimersByTimeAsync(300))
    s.change({ items: [{ item: { title: 'Wool socks' }, state: { rows: [row(true)] } }] })
    expect(s.notify.mock.calls).toEqual([['Someone else got Wool socks first, so yours does not count.']])
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS + CONFIRM_MS))
    expect(s.said()).toMatchObject({ said: 0, unsaid: 0, held: [] })
    expect(s.notify).toHaveBeenCalledTimes(1)
  })

  it('reads nothing once the screen has gone', async () => {
    const s = screen()
    s.hook.result.current[0].watch(['c1'])
    s.change({ pendingClaimIds: [] })
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS - 1))
    s.hook.unmount()
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS + CONFIRM_MS))
    expect(s.read).not.toHaveBeenCalled()
  })
})
