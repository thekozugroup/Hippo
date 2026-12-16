import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HippoError, resolveItemState, type ClaimActionResult, type ClaimOutcome, type ClaimPayload, type GiverItemView, type GiverListSession, type GiverListView, type ItemPayload, type OnLocalClaim } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { ClaimSheet, type SheetRequest } from './ClaimSheet.tsx'
import { createSentWatch, type SentWatch } from './claimFeedback.ts'
import { SENT_NOTE } from './giverText.ts'

const haptic = vi.hoisted(() => vi.fn())
vi.mock('../../native/index.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), haptic }))

// jsdom does not implement <dialog> methods; model the parts the sheet relies on.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})

let online = true
beforeEach(() => {
  online = true
  haptic.mockClear()
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
})
afterEach(() => vi.restoreAllMocks())

const T = Date.UTC(2026, 10, 1)
const item: ItemPayload = { v: 1, id: '1'.repeat(32), title: 'Desk lamp', quantity: 1, importance: 'want', allowContributions: false, updatedAt: T }
const view: GiverItemView = { item, state: resolveItemState(item, []) }
const claim: ClaimPayload = { v: 1, id: 'c'.repeat(32), itemId: item.id, kind: 'full', quantity: 1, status: 'reserved', createdAt: T, updatedAt: T }
const OK = 'You are getting Desk lamp.'

function result(ok: boolean, outcome: ClaimOutcome = { kind: 'counted' }): ClaimActionResult {
  return { claim, result: { ok, relays: [{ relay: 'r', ok }] }, outcome }
}

/** A session whose `claim` runs `act`: it gets the local callback and decides what happens. */
function fakeSession(act: (onLocal: OnLocalClaim) => Promise<ClaimActionResult>, snapshot: Partial<GiverListView> = {}) {
  let pending: string[] = []
  const listeners = new Set<() => void>()
  const session = {
    claim: vi.fn((_itemId: string, _q: number, onLocal: OnLocalClaim) => act(onLocal)),
    getSnapshot: () => ({ items: [view], pendingClaimIds: pending, ...snapshot }) as GiverListView,
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
  return {
    session: session as unknown as GiverListSession,
    claimSpy: session.claim,
    setPending: (ids: string[]) => {
      pending = ids
      for (const l of listeners) l()
    },
  }
}

function renderSheet(session: GiverListSession, request: SheetRequest = { mode: 'claim', view }) {
  const notify = vi.fn()
  const onClose = vi.fn()
  const sent: SentWatch & { check: () => void } = createSentWatch(() => session.getSnapshot().pendingClaimIds, notify)
  session.subscribe(sent.check)
  function Harness() {
    const [r, setR] = useState<SheetRequest | null>(request)
    return (
      <ClaimSheet
        request={r}
        session={session}
        sent={sent}
        onClose={(ok) => {
          onClose(ok)
          setR(null)
        }}
      />
    )
  }
  render(
    <NotifyContext value={notify}>
      <Harness />
    </NotifyContext>,
  )
  const submit = () => userEvent.click(screen.getByRole('button', { name: "I'll get this" }))
  const messages = () => notify.mock.calls.map((c) => c[0] as string)
  /** The messages shown in a toast: without those that are only said to screen readers. */
  const shown = () => notify.mock.calls.filter((c) => !(c[1] as { quiet?: boolean } | undefined)?.quiet).map((c) => c[0] as string)
  return { notify, onClose, submit, messages, shown }
}

const deferred = <T,>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('ClaimSheet: what the giver is told', () => {
  it('one message when the local and the final judgement agree, and the sheet closes on the first', async () => {
    const answer = deferred<ClaimActionResult>()
    const { session } = fakeSession(async (onLocal) => {
      onLocal({ claim, outcome: { kind: 'counted' } })
      return answer.promise
    })
    const h = renderSheet(session)
    await h.submit()
    await waitFor(() => expect(h.onClose).toHaveBeenCalledWith(true))
    expect(h.messages()).toEqual([OK])
    // The card shows the gift as the sheet leaves, so the plain success is only said, not shown.
    expect(h.shown()).toEqual([])
    expect(haptic).toHaveBeenCalledOnce()
    answer.resolve(result(true))
    await answer.promise
    await new Promise((r) => setTimeout(r, 0))
    expect(h.messages()).toEqual([OK])
    expect(h.onClose).toHaveBeenCalledOnce()
  })

  it('a second message only when the final judgement differs', async () => {
    const { session } = fakeSession(async (onLocal) => {
      onLocal({ claim, outcome: { kind: 'counted' } })
      return result(true, { kind: 'not-counted', reason: 'taken' })
    })
    const h = renderSheet(session)
    await h.submit()
    await waitFor(() => expect(h.messages()).toHaveLength(2))
    // It can arrive late, with another card in view, so it names the wish.
    expect(h.messages()).toEqual([OK, 'Someone else got Desk lamp first, so yours does not count.'])
    // What the card cannot say is shown.
    expect(h.shown()).toEqual(['Someone else got Desk lamp first, so yours does not count.'])
  })

  it('someone else got it first: the sheet closes and says so, with no error left in a form', async () => {
    const taken: GiverItemView = { item, state: { ...view.state, status: 'claimed', remainingQuantity: 0 } }
    const { session } = fakeSession(() => Promise.reject(new HippoError('item-unavailable', 'not enough quantity left')), { items: [taken] })
    const h = renderSheet(session)
    await h.submit()
    await waitFor(() => expect(h.onClose).toHaveBeenCalledWith(true))
    expect(h.messages()).toEqual(['Someone else is getting Desk lamp. Pick another wish.'])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(haptic).not.toHaveBeenCalled()
  })

  it('the wish left the list: the sheet closes and says so', async () => {
    const { session } = fakeSession(() => Promise.reject(new HippoError('item-unavailable', 'item is not on this list')), { items: [] })
    const h = renderSheet(session)
    await h.submit()
    await waitFor(() => expect(h.onClose).toHaveBeenCalledWith(true))
    expect(h.messages()).toEqual(['Desk lamp is no longer on the list. Pick another wish.'])
  })

  it('an error before anything was saved stays in the open sheet', async () => {
    const { session } = fakeSession(() => Promise.reject(new HippoError('list-unpublished', 'gone')))
    const h = renderSheet(session)
    await h.submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('This list is no longer shared.')
    expect(h.onClose).not.toHaveBeenCalled()
    expect(h.messages()).toEqual([])
  })

  it('an error after the sheet closed does not contradict the success', async () => {
    const { session } = fakeSession(async (onLocal) => {
      onLocal({ claim, outcome: { kind: 'counted' } })
      throw new Error('storage failed')
    })
    const h = renderSheet(session)
    await h.submit()
    await waitFor(() => expect(h.onClose).toHaveBeenCalledWith(true))
    await new Promise((r) => setTimeout(r, 0))
    expect(h.messages()).toEqual([OK])
  })

  it('offline: the first message is the success (the waiting line says the rest), and "Sent." comes once when it goes out', async () => {
    online = false
    const fake = fakeSession(async (onLocal) => {
      fake.setPending([claim.id])
      onLocal({ claim, outcome: { kind: 'counted' } })
      return result(false)
    })
    const h = renderSheet(fake.session)
    await h.submit()
    await waitFor(() => expect(h.onClose).toHaveBeenCalledWith(true))
    await new Promise((r) => setTimeout(r, 0))
    expect(h.messages()).toEqual([OK])
    // The card ("Not sent yet") and the screen's waiting line say it, so no toast repeats them.
    expect(h.shown()).toEqual([])
    // No tap for a gift other devices cannot count yet.
    expect(haptic).not.toHaveBeenCalled()
    fake.setPending([])
    fake.setPending([])
    expect(h.messages()).toEqual([OK, SENT_NOTE])
  })

  it('online, the send is refused: the success is not followed by a second toast, and "Sent." only ends a wait the screen said', async () => {
    const fake = fakeSession(async (onLocal) => {
      fake.setPending([claim.id])
      onLocal({ claim, outcome: { kind: 'counted' } })
      return result(false)
    })
    const h = renderSheet(fake.session)
    await h.submit()
    await waitFor(() => expect(h.messages()).toEqual([OK]))
    // The answer from the sync servers has come (not sent); nothing is added to the toast.
    await new Promise((r) => setTimeout(r, 20))
    expect(h.messages()).toEqual([OK])
    // It goes out with the retry a moment later: nothing was said of a wait, so nothing ends one.
    fake.setPending([])
    fake.setPending([])
    expect(h.messages()).toEqual([OK])
  })
})

describe('ClaimSheet: covering the rest', () => {
  const bike: ItemPayload = { ...item, title: 'Bike', allowContributions: true, price: { amount: 20000, currency: 'USD' } }
  const pledged = (amount: number) =>
    resolveItemState(bike, [{ eventId: 'e'.repeat(64), pubkey: 'b'.repeat(64), eventCreatedAt: Math.floor(T / 1000), payload: { v: 1, id: 'd'.repeat(32), itemId: bike.id, kind: 'pledge', status: 'reserved', amount: { amount, currency: 'USD' }, createdAt: T, updatedAt: T } }])
  const cover = (now: GiverItemView) => {
    const fake = fakeSession(() => Promise.resolve(result(true)), { items: [now] })
    const coverTheRest = vi.fn(async (_id: string, onLocal: OnLocalClaim) => {
      onLocal({ claim, outcome: { kind: 'counted' } })
      return result(true)
    })
    Object.assign(fake.session, { coverTheRest })
    return renderSheet(fake.session, { mode: 'cover', view: { item: bike, state: pledged(5000) } })
  }

  it('the rest is what the sheet showed: the card shows it covered, so the words are only said', async () => {
    const h = cover({ item: bike, state: pledged(5000) })
    expect(screen.getByText('You will cover the remaining $150.00.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cover the rest' }))
    await waitFor(() => expect(h.onClose).toHaveBeenCalledWith(true))
    expect(h.messages()).toEqual(['Bike is now covered.'])
    expect(h.shown()).toEqual([])
  })

  it('someone chipped in while the sheet was open: the message names the amount covered in the end, and it is shown', async () => {
    const h = cover({ item: bike, state: pledged(12000) })
    await userEvent.click(screen.getByRole('button', { name: 'Cover the rest' }))
    await waitFor(() => expect(h.onClose).toHaveBeenCalledWith(true))
    expect(h.shown()).toEqual(['You are covering the last $80.00 of Bike.'])
  })
})

describe('ClaimSheet: taking a gift back', () => {
  it('says what happens in one tense in the sheet and in the message', async () => {
    const withdraw = vi.fn(async (_id: string, onLocal: OnLocalClaim) => {
      onLocal({ claim: { ...claim, status: 'withdrawn' }, outcome: { kind: 'counted' } })
      return result(true)
    })
    const { session } = fakeSession(() => Promise.resolve(result(true)))
    Object.assign(session, { withdraw })
    const notify = vi.fn()
    const sent = createSentWatch(() => [], notify)
    render(
      <NotifyContext value={notify}>
        <ClaimSheet request={{ mode: 'withdraw', title: 'Desk lamp', claimId: claim.id, itemId: item.id, what: { kind: 'open' } }} session={session} sent={sent} onClose={() => undefined} />
      </NotifyContext>,
    )
    expect(screen.getByText('Desk lamp. Others will see it as open again.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Take it back' }))
    // Nothing on a card shows a gift taken back, so this one is a toast.
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Taken back. Others will see it as open again.', { quiet: false }))
  })
})
