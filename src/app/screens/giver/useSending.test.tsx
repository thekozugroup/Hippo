import { useSyncExternalStore, type ReactNode } from 'react'
import { act, render, screen } from '@testing-library/react'
import type { ClaimPayload, GiverListSession, GiverListView } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { claimFeedback, CONFIRM_MS, SETTLE_MS, type SentWatch } from './claimFeedback.ts'
import { SendingNote } from './GiverScreen.tsx'
import { LATE_SEND_MS } from './giverText.ts'
import { useSending } from './useSending.ts'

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
  const viewOf = (gifts: Gift[], meta: boolean) =>
    ({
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
  function Screen() {
    const now = useSyncExternalStore(session.subscribe, session.getSnapshot)
    const sending = useSending(session, now)
    sent = sending.sent
    return (
      <>
        <span data-testid="labels">{sending.notSent.claimIds.join(' ')}</span>
        <SendingNote waiting={sending.notSent.claimIds.length > 0} offline={sending.notSent.offline} sent={sending.said.said} others={sending.said.others} unsent={sending.said.unsaid} />
      </>
    )
  }
  const shown = render(<Screen />, { wrapper: ({ children }: { children: ReactNode }) => <NotifyContext value={notify}>{children}</NotifyContext> })
  return {
    notify,
    refresh,
    sent: () => sent!,
    /** The list changes, as it does when a server answers or another gift arrives. */
    to: (gifts: Gift[]) =>
      act(() => {
        view = viewOf(gifts, true)
        for (const fn of listeners) fn()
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
