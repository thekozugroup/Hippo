import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { HippoError, resolveItemState, type ClaimActionResult, type ClaimOutcome, type ClaimPayload, type GiverItemView, type GiverListSession, type GiverListView, type ItemPayload, type OnLocalClaim } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { createSentWatch } from './claimFeedback.ts'
import { useClaimNow } from './useClaimNow.ts'

const haptic = vi.hoisted(() => vi.fn())
vi.mock('../../native/index.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), haptic }))
beforeEach(() => haptic.mockClear())

const T = Date.UTC(2026, 10, 1)
const item: ItemPayload = { v: 1, id: '1'.repeat(32), title: 'Kite', quantity: 1, importance: 'want', allowContributions: false, updatedAt: T }
const view: GiverItemView = { item, state: resolveItemState(item, []) }
const claim: ClaimPayload = { v: 1, id: 'c'.repeat(32), itemId: item.id, kind: 'full', quantity: 1, status: 'reserved', createdAt: T, updatedAt: T }
const result = (outcome: ClaimOutcome = { kind: 'counted' }): ClaimActionResult => ({ claim, result: { ok: true, relays: [{ relay: 'r', ok: true }] }, outcome })

function setup(act1: (onLocal: OnLocalClaim) => Promise<ClaimActionResult>, items: GiverItemView[] = [view]) {
  const claimSpy = vi.fn((_itemId: string, _q: number, onLocal: OnLocalClaim) => act1(onLocal))
  const session = { claim: claimSpy, getSnapshot: () => ({ items, pendingClaimIds: [] }) as unknown as GiverListView, subscribe: () => () => undefined } as unknown as GiverListSession
  const notify = vi.fn()
  const settled = vi.fn()
  const sent = createSentWatch(() => [], notify)
  const wrapper = ({ children }: { children: ReactNode }) => <NotifyContext value={notify}>{children}</NotifyContext>
  const hook = renderHook(() => useClaimNow(session, sent, settled), { wrapper })
  return { hook, notify, settled, claimSpy }
}

describe('useClaimNow: the press is the claim', () => {
  it('claims one, moves focus to the wish and only says the plain success (the card shows it)', async () => {
    const { hook, notify, settled, claimSpy } = setup(async (onLocal) => {
      onLocal({ claim, outcome: { kind: 'counted' } })
      return result()
    })
    await act(async () => {
      await hook.result.current(view)
    })
    expect(claimSpy).toHaveBeenCalledWith(item.id, 1, expect.any(Function))
    expect(settled).toHaveBeenCalledWith(item.id)
    expect(notify.mock.calls).toEqual([['You are getting Kite.', { quiet: true }]])
    expect(haptic).toHaveBeenCalledOnce()
  })

  it('shows what the card cannot say: a claim that does not count', async () => {
    const { hook, notify } = setup(async (onLocal) => {
      onLocal({ claim, outcome: { kind: 'not-counted', reason: 'taken' } })
      return result({ kind: 'not-counted', reason: 'taken' })
    })
    await act(async () => {
      await hook.result.current(view)
    })
    expect(notify.mock.calls).toEqual([['Someone else got there first, so yours does not count. You can take it back.', { quiet: false }]])
    expect(haptic).not.toHaveBeenCalled()
  })

  it('someone else got it first: says so, and focus still goes to the wish', async () => {
    const taken: GiverItemView = { item, state: { ...view.state, status: 'claimed', remainingQuantity: 0 } }
    const { hook, notify, settled } = setup(() => Promise.reject(new HippoError('item-unavailable', 'not enough quantity left')), [taken])
    await act(async () => {
      await hook.result.current(view)
    })
    expect(notify.mock.calls).toEqual([['Someone else is getting Kite. Pick another wish.']])
    expect(settled).toHaveBeenCalledWith(item.id)
  })

  it('a second press before the first is saved does nothing; after a failure the next press is taken', async () => {
    const { hook, notify, claimSpy } = setup(() => new Promise<ClaimActionResult>(() => undefined))
    act(() => {
      void hook.result.current(view)
    })
    await act(async () => {
      await hook.result.current(view)
    })
    expect(claimSpy).toHaveBeenCalledTimes(1)

    const again = setup(() => Promise.reject(new Error('x')))
    await act(async () => {
      await again.hook.result.current(view)
    })
    expect(again.notify.mock.calls).toEqual([['Something went wrong. Please try again.']])
    act(() => {
      void again.hook.result.current(view)
    })
    expect(again.claimSpy).toHaveBeenCalledTimes(2)
    expect(notify).not.toHaveBeenCalled()
  })
})
