import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import type { ClaimActionResult, ClaimPayload, ClaimRow, GiverListSession, OnLocalClaim } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { createSentWatch } from './claimFeedback.ts'
import { useMarkPurchased } from './useMarkPurchased.ts'

vi.mock('../../native/index.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), haptic: vi.fn() }))

const T = Date.UTC(2026, 10, 1)
const row = (claimId: string): ClaimRow => ({ claimId, eventId: '', kind: 'full', quantity: 1, status: 'reserved', mine: true, conflict: false, currencyMismatch: false, createdAt: T })
const payload = (id: string): ClaimPayload => ({ v: 1, id, itemId: 'i', kind: 'full', quantity: 1, status: 'purchased', createdAt: T, updatedAt: T })
const result = (id: string, ok = true): ClaimActionResult => ({ claim: payload(id), result: { ok, relays: [{ relay: 'r', ok }] }, outcome: { kind: 'counted' } })

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

/** A session whose markPurchased calls back at once and answers when the test says so. */
function setup() {
  const answers = new Map<string, ReturnType<typeof deferred<ClaimActionResult>>>()
  const markPurchased = vi.fn(async (claimId: string, _purchased: boolean, onLocal: OnLocalClaim) => {
    onLocal({ claim: payload(claimId), outcome: { kind: 'counted' } })
    const d = deferred<ClaimActionResult>()
    answers.set(claimId, d)
    return d.promise
  })
  const session = { markPurchased, getSnapshot: () => ({ pendingClaimIds: [] }), subscribe: () => () => undefined } as unknown as GiverListSession
  const notify = vi.fn()
  const sent = createSentWatch(() => [], notify)
  const wrapper = ({ children }: { children: ReactNode }) => <NotifyContext value={notify}>{children}</NotifyContext>
  const hook = renderHook(() => useMarkPurchased(session, sent), { wrapper })
  return { hook, notify, answers, markPurchased }
}

describe('useMarkPurchased', () => {
  it('one message when the local and the final judgement agree', async () => {
    const { hook, notify, answers } = setup()
    let done!: Promise<void>
    act(() => {
      done = hook.result.current(row('a'), true)
    })
    await act(async () => {
      await Promise.resolve()
    })
    // The card's pill changes with the press, so the words are only said to screen readers.
    expect(notify.mock.calls).toEqual([['Marked as bought.', { quiet: true }]])
    await act(async () => {
      answers.get('a')!.resolve(result('a'))
      await done
    })
    expect(notify.mock.calls).toEqual([['Marked as bought.', { quiet: true }]])
  })

  it('a press made before the one before it is saved does nothing; after that the next press is taken', async () => {
    const { hook, markPurchased } = setup()
    // The first call has not got as far as its local save.
    let save!: () => void
    markPurchased.mockImplementationOnce((claimId: string, _purchased: boolean, onLocal: OnLocalClaim) => {
      save = () => onLocal({ claim: payload(claimId), outcome: { kind: 'counted' } })
      return new Promise<ClaimActionResult>(() => undefined)
    })
    act(() => {
      void hook.result.current(row('a'), true)
    })
    await act(async () => {
      await hook.result.current(row('a'), true)
    })
    expect(markPurchased).toHaveBeenCalledTimes(1)
    // Saved and told: its send is still on its way, and the next press is taken.
    act(() => save())
    act(() => {
      void hook.result.current(row('a'), false)
    })
    expect(markPurchased).toHaveBeenCalledTimes(2)
  })

  it('the answer to an earlier call does not end the turn of a later call on the same gift', async () => {
    const { hook, answers, markPurchased } = setup()
    let first!: Promise<void>
    act(() => {
      first = hook.result.current(row('a'), true)
    })
    await act(async () => {
      await Promise.resolve()
    })
    const firstAnswer = answers.get('a')!
    // "Mark not bought" on the same gift, not saved yet when the first send is answered.
    markPurchased.mockImplementationOnce(() => new Promise<ClaimActionResult>(() => undefined))
    act(() => {
      void hook.result.current(row('a'), false)
    })
    expect(markPurchased).toHaveBeenCalledTimes(2)
    await act(async () => {
      firstAnswer.resolve(result('a'))
      await first
    })
    // The second call is still saving, so a third press does nothing.
    await act(async () => {
      await hook.result.current(row('a'), true)
    })
    expect(markPurchased).toHaveBeenCalledTimes(2)
  })

  it('a refusal before anything was saved is said, and the next press is taken', async () => {
    const { hook, notify, markPurchased } = setup()
    markPurchased.mockImplementationOnce(() => Promise.reject(new Error('x')))
    await act(async () => {
      await hook.result.current(row('a'), true)
    })
    expect(notify.mock.calls).toEqual([['Something went wrong. Please try again.']])
    act(() => {
      void hook.result.current(row('a'), true)
    })
    expect(markPurchased).toHaveBeenCalledTimes(2)
  })
})
