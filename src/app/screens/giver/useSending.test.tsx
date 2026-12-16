import { useSyncExternalStore, type ReactNode } from 'react'
import { act, render, screen } from '@testing-library/react'
import type { ClaimPayload, GiverListSession, GiverListView } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { claimFeedback, CONFIRM_MS, SETTLE_MS, type SentWatch } from './claimFeedback.ts'
import { SendingNote } from './GiverScreen.tsx'
import { LATE_SEND_MS } from './giverText.ts'
import { useLineForBanner, useSending } from './useSending.ts'

// The watch, the answer to which gifts say they wait, and the screen's line, wired as the giver
// screen wires them, over a list that changes as a session's does.

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const NOT_SENT = 'Your gifts are not sent yet. Hippo keeps trying.'

interface Gift {
  id: string
  title: string
  /** No sync server has accepted it yet. */
  pending?: boolean
  /** Someone else's came first: it does not count. */
  lost?: boolean
}

function list(first: Gift[], { ready = true }: { ready?: boolean } = {}) {
  const notify = vi.fn()
  const listeners = new Set<() => void>()
  const viewOf = (gifts: Gift[], meta: boolean, status = 'ready') =>
    ({
      status,
      meta: meta ? {} : null,
      pendingClaimIds: gifts.filter((g) => g.pending).map((g) => g.id),
      items: gifts.map((g) => ({ item: { title: g.title }, state: { rows: [{ claimId: g.id, mine: true, conflict: g.lost === true, currencyMismatch: false }] } })),
    }) as unknown as GiverListView
  let view = viewOf(first, ready)
  // The list being read again from the sync servers: answered at once, with nothing new.
  const refresh = vi.fn(() => Promise.resolve([]))
  const session = {
    getSnapshot: () => view,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    refresh,
  } as unknown as GiverListSession
  let sent: SentWatch | undefined
  // Whether the connection banner is in the window (`useInWindow` on the screen).
  let bannerSeen = true
  function Screen() {
    const now = useSyncExternalStore(session.subscribe, session.getSnapshot)
    const sending = useSending(session, now)
    sent = sending.sent
    const lineSays = useLineForBanner(sending.banner, now.status === 'offline', bannerSeen)
    const waits = sending.notSent.claimIds.length > 0
    return (
      <>
        <span data-testid="labels">{sending.notSent.claimIds.join(' ')}</span>
        <SendingNote
          waiting={waits && (!sending.banner || lineSays)}
          elsewhere={waits && sending.banner && !lineSays}
          offline={sending.notSent.offline}
          sent={sending.said.said}
          others={sending.said.others}
          unsent={sending.said.unsaid}
        />
      </>
    )
  }
  const shown = render(<Screen />, { wrapper: ({ children }: { children: ReactNode }) => <NotifyContext value={notify}>{children}</NotifyContext> })
  return {
    notify,
    refresh,
    sent: () => sent!,
    /** The list changes, as it does when a server answers or another gift arrives. */
    to: (gifts: Gift[], status?: string) =>
      act(() => {
        view = viewOf(gifts, true, status)
        for (const fn of listeners) fn()
      }),
    /** The banner scrolls out of the window, or back into it. */
    banner: (seen: boolean) =>
      act(() => {
        bannerSeen = seen
        for (const fn of listeners) fn()
        shown.rerender(<Screen />)
      }),
    labels: () => screen.getByTestId('labels').textContent,
    line: () => screen.getByRole('status').querySelector('.giver-sending__line:not(.is-leaving)')?.textContent ?? '',
    /** The moment given to a gift sent just before mine, and the read after it. */
    read: async () => {
      await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS + CONFIRM_MS))
    },
    unmount: shown.unmount,
  }
}

describe('useSending: the watch and what the screen says, together', () => {
  it('a gift said to wait is watched, held while the list is read again, and then "Sent."', async () => {
    const s = list([{ id: 'a', title: 'Kite', pending: true }])
    expect(s.labels()).toBe('a')
    expect(s.line()).toBe(NOT_SENT)
    s.to([{ id: 'a', title: 'Kite' }])
    // Gone out, not yet known to count: both places go on saying it waits.
    expect(s.labels()).toBe('a')
    expect(s.line()).toBe(NOT_SENT)
    await s.read()
    expect(s.refresh).toHaveBeenCalledTimes(1)
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })

  it('a gift that lost before it went out is not waited for: the one that did go out gets its "Sent."', async () => {
    const s = list([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Socks', pending: true },
    ])
    expect(s.labels()).toBe('a b')
    // Someone else's gift for the socks turns out to have come first, while mine is still unsent.
    s.to([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Socks', pending: true, lost: true },
    ])
    expect(s.labels()).toBe('a')
    expect(s.line()).toBe(NOT_SENT)
    // The kite goes out while the socks are still on their way: its wait ends as every wait does.
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true, lost: true },
    ])
    expect(s.labels()).toBe('a')
    expect(s.line()).toBe(NOT_SENT)
    await s.read()
    expect(s.labels()).toBe('')
    // Said of the kite, in words that cannot be read as being about the socks, whose own message
    // has just said they do not count.
    expect(s.line()).toBe('Your other gift is sent.')
    // The socks going out later says nothing more.
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', lost: true },
    ])
    await s.read()
    expect(s.refresh).toHaveBeenCalledTimes(1)
    s.unmount()
  })

  it('gifts that go out one after the other keep their words until "Sent." ends them together', async () => {
    const s = list([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Socks', pending: true },
    ])
    // The kite goes out first: it is read again from then on, and its card goes on saying it waits.
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true },
    ])
    expect(s.labels()).toBe('a b')
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS / 2))
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks' },
    ])
    expect(s.labels()).toBe('a b')
    expect(s.line()).toBe(NOT_SENT)
    // The read that was under way began before the socks went out: one more, for them.
    await act(() => vi.advanceTimersByTimeAsync(SETTLE_MS / 2))
    expect(s.refresh).toHaveBeenCalledTimes(1)
    expect(s.labels()).toBe('a b')
    expect(s.line()).toBe(NOT_SENT)
    await s.read()
    expect(s.refresh).toHaveBeenCalledTimes(2)
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })

  it('"Sent." is about the gifts of one wait: a gift that lost earlier does not change what a later wait is told', async () => {
    const s = list([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Socks', pending: true },
      { id: 'c', title: 'Mug', pending: true },
    ])
    // The socks lose; the kite and the mug go out.
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true, lost: true },
      { id: 'c', title: 'Mug' },
    ])
    await s.read()
    expect(s.line()).toBe('Your other gifts are sent.')
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(s.line()).toBe('')
    // Later the mug is changed and waits again: a new wait, with nothing lost in it.
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true, lost: true },
      { id: 'c', title: 'Mug', pending: true },
    ])
    await act(() => vi.advanceTimersByTimeAsync(LATE_SEND_MS))
    expect(s.line()).toBe(NOT_SENT)
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true, lost: true },
      { id: 'c', title: 'Mug' },
    ])
    await s.read()
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })

  it('a gift that has gone out is not said to wait for as long as another one does', async () => {
    const s = list([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Socks', pending: true },
    ])
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true },
    ])
    await s.read()
    // Read again and known to count: its card stops saying it waits; the line goes on for the socks.
    expect(s.labels()).toBe('b')
    expect(s.line()).toBe(NOT_SENT)
    // The socks turn out to have lost while still unsent: nothing waits now, and the kite's
    // "Sent." is due, where the wait was said.
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true, lost: true },
    ])
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('Your other gift is sent.')
    expect(s.refresh).toHaveBeenCalledTimes(1)
    s.unmount()
  })

  it('a gift that does not count is never said to wait, and never "Sent."', async () => {
    const s = list([{ id: 'b', title: 'Socks', pending: true, lost: true }])
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('')
    // An action told that it could not be sent does not make the watch wait for it either.
    expect(s.sent().watch(['b'])).toBe(false)
    s.to([{ id: 'b', title: 'Socks', lost: true }])
    await s.read()
    expect(s.refresh).not.toHaveBeenCalled()
    expect(s.line()).toBe('')
    s.unmount()
  })

  it('a gift that counts again while it waits is said to wait from then on, and gets its "Sent."', async () => {
    const s = list([{ id: 'b', title: 'Socks', pending: true, lost: true }])
    expect(s.labels()).toBe('')
    // The other giver took theirs back.
    s.to([{ id: 'b', title: 'Socks', pending: true }])
    expect(s.labels()).toBe('b')
    s.to([{ id: 'b', title: 'Socks' }])
    await s.read()
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })

  it('a gift that lost and counts again in the same wait is one of the gifts "Sent." is said of', async () => {
    const s = list([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Mug', pending: true },
    ])
    expect(s.labels()).toBe('a b')
    // The mug loses while both wait.
    s.to([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Mug', pending: true, lost: true },
    ])
    expect(s.labels()).toBe('a')
    // The other giver takes theirs back: the mug counts again, and waits like the kite.
    s.to([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Mug', pending: true },
    ])
    expect(s.labels()).toBe('a b')
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Mug' },
    ])
    await s.read()
    // Both went out and both count: nothing is "other" about either.
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })
})

describe('useSending: a later wait is a wait of its own', () => {
  it('a gift that lost in an earlier wait, and is still lost, does not make the next "Sent." about "other" gifts', async () => {
    const s = list([{ id: 'b', title: 'Mug', pending: true }])
    expect(s.labels()).toBe('b')
    // The only gift of the first wait loses: the wait ends there, with nothing sent to say.
    s.to([{ id: 'b', title: 'Mug', pending: true, lost: true }])
    expect(s.labels()).toBe('')
    await s.read()
    expect(s.line()).toBe('')
    // Later, another gift has to wait, and goes out. The mug is still lost, and was said then.
    s.to([
      { id: 'b', title: 'Mug', lost: true },
      { id: 'a', title: 'Kite', pending: true },
    ])
    act(() => vi.advanceTimersByTime(LATE_SEND_MS))
    expect(s.labels()).toBe('a')
    s.to([
      { id: 'b', title: 'Mug', lost: true },
      { id: 'a', title: 'Kite' },
    ])
    await s.read()
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })
})

describe('useSending: a send that is refused a moment after the gift was made', () => {
  /** A gift made now on the open list, whose first send is refused at once (the connection dropped). */
  function refused(s: ReturnType<typeof list>, id: string) {
    const claim = { v: 1, id, itemId: 'i1', kind: 'full', status: 'reserved', createdAt: 1, updatedAt: 1 } as ClaimPayload
    const fb = claimFeedback({ ok: 'You are getting Kite.', first: () => undefined, notify: s.notify, sent: s.sent(), online: () => true })
    s.to([{ id, title: 'Kite', pending: true }])
    act(() => {
      fb.local({ claim, outcome: { kind: 'counted' } })
      fb.finish([{ claim, result: { ok: false, relays: [] }, outcome: { kind: 'counted' } }])
    })
  }

  it('says nothing when the gift goes out with the first retry: no label, no line, no "Sent."', async () => {
    const s = list([])
    refused(s, 'blip')
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('')
    // The retry, two seconds after the press, gets through.
    act(() => vi.advanceTimersByTime(2000))
    expect(s.labels()).toBe('')
    s.to([{ id: 'blip', title: 'Kite' }])
    await s.read()
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('')
    expect(s.refresh).not.toHaveBeenCalled()
    expect(s.notify).not.toHaveBeenCalled()
    s.unmount()
  })

  it('says it waits once it has waited as long as any gift may, and then gets its "Sent."', async () => {
    const s = list([])
    refused(s, 'out')
    act(() => vi.advanceTimersByTime(LATE_SEND_MS - 1))
    expect(s.labels()).toBe('')
    act(() => vi.advanceTimersByTime(1))
    expect(s.labels()).toBe('out')
    expect(s.line()).toBe(NOT_SENT)
    s.to([{ id: 'out', title: 'Kite' }])
    await s.read()
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })
})

describe('useSending: while the sync servers are not reached, the connection banner says the wait', () => {
  it('the gifts go out as the servers are reached again: the line does not come to say they wait, and says "Sent."', async () => {
    const s = list([{ id: 'a', title: 'Kite', pending: true }])
    s.to([{ id: 'a', title: 'Kite', pending: true }], 'offline')
    // The card keeps its label; the banner speaks in the line's place.
    expect(s.labels()).toBe('a')
    expect(s.line()).toBe('')
    // Reached again: for a moment the gift still waits, then it has gone out.
    s.to([{ id: 'a', title: 'Kite', pending: true }])
    expect(s.line()).toBe('')
    act(() => vi.advanceTimersByTime(40))
    s.to([{ id: 'a', title: 'Kite' }])
    expect(s.labels()).toBe('a')
    expect(s.line()).toBe('')
    await s.read()
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })

  it('the gifts still wait a while after the servers are reached again: the line says so then', async () => {
    const s = list([{ id: 'a', title: 'Kite', pending: true }])
    s.to([{ id: 'a', title: 'Kite', pending: true }], 'offline')
    s.to([{ id: 'a', title: 'Kite', pending: true }])
    act(() => vi.advanceTimersByTime(LATE_SEND_MS - 1))
    expect(s.line()).toBe('')
    act(() => vi.advanceTimersByTime(1))
    expect(s.line()).toBe(NOT_SENT)
    s.to([{ id: 'a', title: 'Kite' }])
    await s.read()
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })

  it('a banner that is out of the window leaves the wait to the line, which then says its end too', async () => {
    const s = list([{ id: 'a', title: 'Kite', pending: true }])
    expect(s.line()).toBe(NOT_SENT)
    // The giver has scrolled down to the wishes: the banner comes above the window.
    s.banner(false)
    s.to([{ id: 'a', title: 'Kite', pending: true }], 'offline')
    expect(s.line()).toBe(NOT_SENT)
    // Scrolled up to the banner: one message for one fact. And down again.
    s.banner(true)
    expect(s.line()).toBe('')
    s.banner(false)
    expect(s.line()).toBe(NOT_SENT)
    // Reached again: the banner goes (nothing is out of the window then), and the line that
    // said the wait stays until it has ended.
    s.to([{ id: 'a', title: 'Kite', pending: true }])
    s.banner(true)
    expect(s.line()).toBe(NOT_SENT)
    s.to([{ id: 'a', title: 'Kite' }])
    await s.read()
    expect(s.line()).toBe('Sent.')
    s.unmount()
  })

  it('gifts that have gone out are not said to wait while the list is read again, however long the read takes', async () => {
    const s = list([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Socks', pending: true },
    ])
    // A read that takes its time, as on a slow connection.
    s.refresh.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve([]), 700)))
    s.to(
      [
        { id: 'a', title: 'Kite', pending: true },
        { id: 'b', title: 'Socks', pending: true },
      ],
      'offline',
    )
    // Reached again: the gifts go out one after the other, the second during the first's read.
    s.to([
      { id: 'a', title: 'Kite', pending: true },
      { id: 'b', title: 'Socks', pending: true },
    ])
    await act(() => vi.advanceTimersByTimeAsync(300))
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks', pending: true },
    ])
    await act(() => vi.advanceTimersByTimeAsync(300))
    s.to([
      { id: 'a', title: 'Kite' },
      { id: 'b', title: 'Socks' },
    ])
    // Past the moment the banner's word stands for a gift that has not gone out: these have.
    const lines: string[] = []
    for (let at = 600; at < 5000; at += 100) {
      await act(() => vi.advanceTimersByTimeAsync(100))
      lines.push(s.line())
    }
    expect(lines.filter((l) => l !== '' && l !== 'Sent.')).toEqual([])
    expect(lines).toContain('Sent.')
    s.unmount()
  })

  it('a banner with no gift waiting leaves nothing behind: the next gift that waits is said by the line', () => {
    const s = list([])
    s.to([], 'offline')
    s.to([])
    s.to([{ id: 'a', title: 'Kite', pending: true }])
    act(() => vi.advanceTimersByTime(LATE_SEND_MS))
    expect(s.line()).toBe(NOT_SENT)
    s.unmount()
  })
})

describe('useSending: a list opened again right after a gift', () => {
  /** The person makes the gift now, on a list that is then left. */
  function make(id: string) {
    const claim = { v: 1, id, itemId: 'i1', kind: 'full', status: 'reserved', createdAt: 1, updatedAt: 1 } as ClaimPayload
    const sent: SentWatch = { watch: () => false, settle: () => undefined, lost: () => false, saySent: () => undefined }
    claimFeedback({ ok: 'You are getting Kite.', first: () => undefined, notify: () => undefined, sent, online: () => true }).local({ claim, outcome: { kind: 'counted' } })
  }

  it('gives the gift what is left of its moment to go out, and says nothing when it does', async () => {
    make('young')
    act(() => vi.advanceTimersByTime(1000))
    const s = list([{ id: 'young', title: 'Kite', pending: true }])
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('')
    s.to([{ id: 'young', title: 'Kite' }])
    await s.read()
    expect(s.labels()).toBe('')
    expect(s.line()).toBe('')
    expect(s.refresh).not.toHaveBeenCalled()
    s.unmount()
  })

  it('says it waits once that moment is over, counted from when the gift was made', () => {
    make('slow')
    act(() => vi.advanceTimersByTime(1000))
    // The screen comes a moment before what the device saved of the list.
    const s = list([], { ready: false })
    s.to([{ id: 'slow', title: 'Kite', pending: true }])
    expect(s.labels()).toBe('')
    act(() => vi.advanceTimersByTime(LATE_SEND_MS - 1001))
    expect(s.labels()).toBe('')
    act(() => vi.advanceTimersByTime(1))
    expect(s.labels()).toBe('slow')
    expect(s.line()).toBe(NOT_SENT)
    s.unmount()
  })

  it('a gift made longer ago, or before the app was opened, says it waits at once', () => {
    make('old')
    act(() => vi.advanceTimersByTime(LATE_SEND_MS))
    const s = list([
      { id: 'old', title: 'Kite', pending: true },
      { id: 'older', title: 'Socks', pending: true },
    ])
    expect(s.labels()).toBe('old older')
    expect(s.line()).toBe(NOT_SENT)
    s.unmount()
  })
})
