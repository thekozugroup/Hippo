import { createElement, useSyncExternalStore, type ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import type { ClaimActionResult, ClaimOutcome, ClaimPayload, GiverListSession } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { claimFeedback, CONFIRM_MS, createSentWatch, lostGiftIds, SETTLE_MS, sinceChanged, useSentWatch, type MyGift } from './claimFeedback.ts'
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
  it('online, the send is refused and goes out with a retry: the success stands, and nothing more is said', () => {
    const h = harness()
    h.setPending(['c1'])
    h.fb.local({ claim, outcome: counted })
    h.fb.finish([result(false)])
    expect(h.shown).toEqual([OK])
    // The retry a moment later gets through. Nobody was shown a wait, so no "Sent." ends one.
    h.setPending(['c1'])
    h.setPending([])
    h.setPending([])
    expect(h.shown).toEqual([OK])
  })

  it('online, the send is refused and the gift still waits when the screen says so: "Sent." once when it has gone out', () => {
    const h = harness()
    h.setPending(['c1'])
    h.fb.local({ claim, outcome: counted })
    h.fb.finish([result(false)])
    // The screen says the gift waits once it has waited as long as any gift may (`useSending`).
    expect(h.watch.watch(['c1'])).toBe(true)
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
  it('says the saved message once, and "Sent." once republishing has gone through after a wait the screen said', () => {
    const h = harness()
    h.setPending(['c1'])
    h.fb.saved()
    h.fb.finish([result(false)])
    expect(h.shown).toEqual([OK])
    h.watch.watch(['c1'])
    h.setPending([])
    expect(h.shown).toEqual([OK, SENT_NOTE])
  })

  it('says only the saved message when republishing is refused once and goes through with the retry', () => {
    const h = harness()
    h.setPending(['c1'])
    h.fb.saved()
    h.fb.finish([result(false)])
    h.setPending([])
    expect(h.shown).toEqual([OK])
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
  const KITE_LOST = 'Someone else got Kite first, so yours does not count.'

  /** A watch as the screen makes it: `read` is the list being read again, ended by `answer()`. */
  function screenWatch() {
    const log: string[] = []
    const waits: string[] = []
    let pending: string[] = ['c1']
    let gifts: MyGift[] = [{ id: 'c1', title: 'Wool socks', lost: null }]
    let answer: () => void = () => undefined
    let reads = 0
    const watch = createSentWatch(
      () => pending,
      (m) => log.push(m),
      () => gifts,
      (others) => log.push(others ? `SENT ${others}` : 'SENT'),
      {
        confirm: () => {
          reads += 1
          return new Promise<void>((resolve) => (answer = resolve))
        },
        hold: (held) => log.push(held.length > 0 ? `hold ${held.join(' ')}` : 'release'),
        waits: (ids) => waits.push(ids.join(' ')),
        unsay: () => log.push('UNSAY'),
      },
    )
    watch.check()
    return {
      watch,
      log,
      waits,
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
    // The read brings the other giver's earlier gift. The gift is not held a moment longer: the
    // screen stops saying "not sent yet" of it in the same breath as it says it does not count.
    h.setGifts([{ id: 'c1', title: 'Wool socks', lost: 'taken' }])
    expect(h.log).toEqual(['hold c1', 'release', LOST])
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'release', LOST])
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

  it('a gift that goes out during the read is held with the others, and the list is read once more for it before one "Sent." for all', async () => {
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
    // The read that was under way began before "c2" went out, so it says nothing about "c2":
    // both stay held, and a read that begins now decides.
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2'])
    expect(h.reads()).toBe(2)
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2', 'release', 'SENT'])
    expect(h.reads()).toBe(2)
  })

  it('never says "Sent." for a gift that went out during the read and is beaten in the read made for it', async () => {
    const h = screenWatch()
    h.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: null },
    ])
    h.setPending(['c1', 'c2'])
    h.watch.watch(['c1', 'c2'])
    h.setPending(['c2'])
    h.setPending([])
    // "c1" went out first and its read began then; "c2" went out during it, so one more read
    // follows for it, and both are held until that one is over.
    expect(h.reads()).toBe(1)
    await h.answer()
    expect(h.reads()).toBe(2)
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2'])
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2', 'release', 'SENT'])

    // Now with "c2" going out while "c1" is read: the second read brings the other giver's gift.
    const late = screenWatch()
    late.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: null },
    ])
    late.watch.watch(['c1'])
    late.setPending(['c2'])
    late.watch.watch(['c2'])
    late.setPending([])
    await late.answer()
    expect(late.log).not.toContain('SENT')
    late.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: 'taken' },
    ])
    await late.answer()
    // What is said is true of "c1" alone ("Your other gift is sent."): "c2" has its own message.
    expect(late.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2', 'hold c1', 'Someone else got Tea set first, so yours does not count.', 'release', 'SENT 1'])
    late.setGifts([
      { id: 'c1', title: 'Wool socks', lost: 'taken' },
      { id: 'c2', title: 'Tea set', lost: 'taken' },
    ])
    expect(late.log.slice(-2)).toEqual(['UNSAY', LOST])
  })

  it('a gift that went out during the read gets a read of its own, also while another gift still waits', async () => {
    const h = screenWatch()
    h.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: null },
      { id: 'c3', title: 'Mug', lost: null },
    ])
    h.watch.watch(['c1'])
    h.setPending(['c2', 'c3'])
    h.watch.watch(['c2', 'c3'])
    h.setPending(['c3'])
    await h.answer()
    expect(h.reads()).toBe(2)
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2'])
    // That read is over and "c3" still waits: the two are known to count and are let go, with
    // no "Sent." yet. It is said once, for all three, when "c3" has gone out and been read.
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2', 'release'])
    h.setPending([])
    expect(h.reads()).toBe(3)
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'hold c1 c2', 'hold c1 c2', 'release', 'hold c1 c2 c3', 'release', 'SENT'])
    expect(h.reads()).toBe(3)
  })

  it('a gift that goes out while another still waits is read and held at once, and let go when that read is over', async () => {
    const h = screenWatch()
    h.setGifts([
      { id: 'c1', title: 'Wool socks', lost: null },
      { id: 'c2', title: 'Tea set', lost: null },
    ])
    h.setPending(['c1', 'c2'])
    h.watch.watch(['c1', 'c2'])
    h.setPending(['c2'])
    expect(h.reads()).toBe(1)
    expect(h.log).toEqual(['hold c1'])
    // "c2" takes longer than the read: "c1" is not said to wait for as long as "c2" does.
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'release'])
    h.setPending([])
    await h.answer()
    expect(h.log).toEqual(['hold c1', 'release', 'hold c1 c2', 'release', 'SENT'])
  })

  it('tells the screen which gifts it knows are not sent, as that changes', () => {
    const h = screenWatch()
    expect(h.waits).toEqual([])
    h.watch.watch(['c1'])
    // Told again of the same gift: no news.
    h.watch.watch(['c1'])
    // A gift that is not waiting (it went out meanwhile) is not taken on.
    h.watch.watch(['c9'])
    expect(h.waits).toEqual(['c1'])
    h.setPending(['c1', 'c2'])
    h.watch.watch(['c2'])
    expect(h.waits).toEqual(['c1', 'c1 c2'])
    h.setPending(['c2'])
    expect(h.waits).toEqual(['c1', 'c1 c2', 'c2'])
    h.setPending([])
    expect(h.waits).toEqual(['c1', 'c1 c2', 'c2', ''])
  })

  it('does not wait for a gift that does not count, sent or not', async () => {
    const h = screenWatch()
    const kite: MyGift = { id: 'c1', title: 'Wool socks', lost: null }
    h.setGifts([kite, { id: 'c2', title: 'Kite', lost: null }])
    h.setPending(['c1', 'c2'])
    h.watch.watch(['c1', 'c2'])
    expect(h.waits).toEqual(['c1 c2'])
    // Someone else's gift came first, while mine is still unsent: it is not waited for any more.
    h.setGifts([kite, { id: 'c2', title: 'Kite', lost: 'taken' }])
    expect(h.waits).toEqual(['c1 c2', 'c1'])
    // An action told that it could not be sent does not bring it back.
    expect(h.watch.watch(['c2'])).toBe(false)
    expect(h.waits).toEqual(['c1 c2', 'c1'])
    // So the gift that goes out is read and held, and gets its "Sent.", with the other still unsent.
    h.setPending(['c2'])
    expect(h.log).toEqual([KITE_LOST, 'hold c1'])
    await h.answer()
    expect(h.log).toEqual([KITE_LOST, 'hold c1', 'release', 'SENT 1'])
    // The lost gift going out later is no news.
    h.setPending([])
    expect(h.reads()).toBe(1)
    expect(h.log).toEqual([KITE_LOST, 'hold c1', 'release', 'SENT 1'])
  })

  it('the last gift waited for turns out lost: "Sent." for the ones that went out before it, once they are read', async () => {
    const socks: MyGift = { id: 'c1', title: 'Wool socks', lost: null }
    // During the read made for the gift that went out: "Sent." when that read is over.
    const h = screenWatch()
    h.setGifts([socks, { id: 'c2', title: 'Kite', lost: null }])
    h.setPending(['c1', 'c2'])
    h.watch.watch(['c1', 'c2'])
    h.setPending(['c2'])
    h.setGifts([socks, { id: 'c2', title: 'Kite', lost: 'taken' }])
    expect(h.log).toEqual(['hold c1', KITE_LOST])
    await h.answer()
    expect(h.log).toEqual(['hold c1', KITE_LOST, 'release', 'SENT 1'])
    expect(h.reads()).toBe(1)

    // After it: they are known to count, so "Sent." is due the moment nothing is waited for.
    const late = screenWatch()
    late.setGifts([socks, { id: 'c2', title: 'Kite', lost: null }])
    late.setPending(['c1', 'c2'])
    late.watch.watch(['c1', 'c2'])
    late.setPending(['c2'])
    await late.answer()
    expect(late.log).toEqual(['hold c1', 'release'])
    late.setGifts([socks, { id: 'c2', title: 'Kite', lost: 'taken' }])
    expect(late.log).toEqual(['hold c1', 'release', 'SENT 1', KITE_LOST])
    expect(late.reads()).toBe(1)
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
    act(() => void s.hook.result.current[0].watch(['c1']))
    // The screen says of this gift that it waits, from now on.
    expect(s.said()).toMatchObject({ held: [], waiting: ['c1'] })
    s.change({ pendingClaimIds: [] })
    expect(s.said()).toMatchObject({ said: 0, held: ['c1'], waiting: [] })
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
    expect(s.said()).toMatchObject({ held: ['c1'] })
    s.change({ items: [{ item: { title: 'Wool socks' }, state: { rows: [row(true)] } }] })
    expect(s.notify.mock.calls).toEqual([['Someone else got Wool socks first, so yours does not count.']])
    // And nothing on the screen goes on saying the gift waits: it was sent, and it lost.
    expect(s.said()).toMatchObject({ said: 0, held: [], waiting: [] })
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

describe('useSentWatch: one picture per render', () => {
  it('a gift going out reaches the screen as gone and held in the same render, never as gone and forgotten', async () => {
    // The list's own state comes through a store and the watch's through React state. The
    // screen's line and the cards rely on seeing both changes at once: a render with the gift
    // neither waiting nor held would drop "Not sent yet" and lose "Sent.".
    const notify = vi.fn()
    const listeners = new Set<() => void>()
    let view = { pendingClaimIds: ['c1'], items: [{ item: { title: 'Wool socks' }, state: { rows: [{ claimId: 'c1', mine: true, conflict: false, currencyMismatch: false }] } }] }
    const session = {
      getSnapshot: () => view,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      refresh: () => new Promise<never[]>(() => undefined),
    } as unknown as GiverListSession
    const renders: string[] = []
    const hook = renderHook(
      () => {
        const now = useSyncExternalStore(session.subscribe, session.getSnapshot)
        const [sent, said] = useSentWatch(session)
        renders.push(`pending ${now.pendingClaimIds.join(' ')} | held ${said.held.join(' ')} | waiting ${said.waiting.join(' ')}`)
        return sent
      },
      { wrapper: ({ children }: { children: ReactNode }) => createElement(NotifyContext, { value: notify }, children) },
    )
    act(() => void hook.result.current.watch(['c1']))
    expect(renders.at(-1)).toBe('pending c1 | held  | waiting c1')
    renders.length = 0
    // As in the app: the servers' answer arrives outside any React event, and nothing gathers the updates.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    env.IS_REACT_ACT_ENVIRONMENT = false
    try {
      view = { ...view, pendingClaimIds: [] }
      for (const fn of listeners) fn()
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = true
    }
    expect(renders.length).toBeGreaterThan(0)
    expect(new Set(renders)).toEqual(new Set(['pending  | held c1 | waiting ']))
    hook.unmount()
  })
})

describe('which of my gifts do not count', () => {
  it('is one rule: a gift someone else beat, or an amount in another currency', () => {
    const row = (claimId: string, mine: boolean, conflict: boolean, currencyMismatch: boolean) => ({ claimId, mine, conflict, currencyMismatch })
    const view = { items: [{ item: { title: 'Kite' }, state: { rows: [row('a', true, false, false), row('b', true, true, false), row('c', false, true, false)] } }, { item: { title: 'Fund' }, state: { rows: [row('d', true, false, true)] } }] }
    expect(lostGiftIds(view as unknown as Parameters<typeof lostGiftIds>[0])).toEqual(['b', 'd'])
  })
})

describe('when a gift was last made or changed', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is known for every gift of an action from the moment it is saved here, and for no other', () => {
    expect(sinceChanged('never')).toBe(Infinity)
    const h = harness()
    const second: ClaimPayload = { ...claim, id: 'c-second' }
    h.fb.local({ claim: { ...claim, id: 'c-first' }, outcome: counted })
    vi.advanceTimersByTime(400)
    // A later gift of the same action (a name put on every gift) says nothing more, and is known too.
    h.fb.local({ claim: second, outcome: counted })
    vi.advanceTimersByTime(100)
    expect(sinceChanged('c-first')).toBe(500)
    expect(sinceChanged('c-second')).toBe(100)
  })
})
