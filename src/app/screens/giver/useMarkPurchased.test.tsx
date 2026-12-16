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
      done = hook.result.current.mark(row('a'), true)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(notify.mock.calls).toEqual([['Marked as bought.']])
    await act(async () => {
      answers.get('a')!.resolve(result('a'))
      await done
    })
    expect(notify.mock.calls).toEqual([['Marked as bought.']])
    expect(hook.result.current.marking).toBeNull()
  })

  it('the first call finishing does not clear the busy state of a later one', async () => {
    const { hook, answers, markPurchased } = setup()
    let first!: Promise<void>
    act(() => {
      first = hook.result.current.mark(row('a'), true)
    })
    // The first is saved and told, so it is no longer busy; its send is still on its way.
    await act(async () => {
      await Promise.resolve()
    })
    expect(hook.result.current.marking).toBeNull()
    // A second press on another gift, whose session call has not got as far as its local save.
    markPurchased.mockImplementationOnce(() => new Promise<ClaimActionResult>(() => undefined))
    act(() => {
      void hook.result.current.mark(row('b'), true)
    })
    expect(hook.result.current.marking).toBe('b')
    await act(async () => {
      answers.get('a')!.resolve(result('a'))
      await first
    })
    expect(hook.result.current.marking).toBe('b')
  })

  it('a refusal before anything was saved is said', async () => {
    const { hook, notify, markPurchased } = setup()
    markPurchased.mockImplementationOnce(() => Promise.reject(new Error('x')))
    await act(async () => {
      await hook.result.current.mark(row('a'), true)
    })
    expect(notify.mock.calls).toEqual([['Something went wrong. Please try again.']])
    expect(hook.result.current.marking).toBeNull()
  })
})
