import type { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { resolveItemState, type ClaimActionResult, type ClaimPayload, type ClaimRow, type GiverItemView, type GiverListSession, type GiverListView, type ItemPayload, type ItemStatus, type OnLocalClaim } from '../../../core/index.ts'
import { NotifyContext } from '../../core/notify.ts'
import { createSentWatch } from './claimFeedback.ts'
import { myRow, takesBackAtOnce, useTakeBack } from './useTakeBack.ts'

const T = Date.UTC(2026, 10, 1)
const ME = 'a'.repeat(64)
const item: ItemPayload = { v: 1, id: '1'.repeat(32), title: 'Kite', quantity: 1, importance: 'want', allowContributions: false, updatedAt: T }
const claim: ClaimPayload = { v: 1, id: 'c'.repeat(32), itemId: item.id, kind: 'full', quantity: 1, status: 'withdrawn', createdAt: T, updatedAt: T + 1 }
const result = (ok = true): ClaimActionResult => ({ claim, result: { ok, relays: ok ? [{ relay: 'r', ok: true }] : [] }, outcome: { kind: 'counted' } })
const row = (over: Partial<ClaimRow> = {}): ClaimRow => ({ claimId: claim.id, eventId: 'e', kind: 'full', quantity: 1, status: 'reserved', mine: true, conflict: false, currencyMismatch: false, ...over }) as ClaimRow

/** `mine`: my gift on the wish as the list shows it at the press (none: its wish has left the list); `status`: what others see of the wish then. */
function setup(act1: (onLocal: OnLocalClaim) => Promise<ClaimActionResult>, mine: ClaimRow | null = row(), status: ItemStatus = 'claimed') {
  const withdraw = vi.fn((_claimId: string, onLocal: OnLocalClaim) => act1(onLocal))
  const items = mine ? [{ item, state: { rows: [mine], status, grantedQuantity: 2, remainingQuantity: 1 } }] : []
  const session = { withdraw, getSnapshot: () => ({ items, pendingClaimIds: [] }) as unknown as GiverListView, subscribe: () => () => undefined } as unknown as GiverListSession
  const notify = vi.fn()
  const settled = vi.fn()
  const sent = createSentWatch(() => [], notify)
  const wrapper = ({ children }: { children: ReactNode }) => <NotifyContext value={notify}>{children}</NotifyContext>
  const hook = renderHook(() => useTakeBack(session, sent, settled), { wrapper })
  return { hook, notify, settled, withdraw }
}

describe('which gifts "Take back" takes back with one press', () => {
  it('one of a wish, not bought yet: yes', () => {
    expect(takesBackAtOnce(row())).toBe(true)
  })
  it('a gift that does not count: yes, whatever it is', () => {
    expect(takesBackAtOnce(row({ conflict: true, status: 'purchased' }))).toBe(true)
  })
  it('bought, several of a wish, money, someone else\'s, or a wish no longer on the list: it asks first', () => {
    expect(takesBackAtOnce(row({ status: 'purchased' }))).toBe(false)
    expect(takesBackAtOnce(row({ quantity: 2 }))).toBe(false)
    expect(takesBackAtOnce(row({ kind: 'pledge', quantity: 0 }))).toBe(false)
    expect(takesBackAtOnce(row({ mine: false }))).toBe(false)
    expect(takesBackAtOnce(undefined)).toBe(false)
  })
  it('finds my gift on a wish that is on the list', () => {
    const mine = { v: 1 as const, id: claim.id, itemId: item.id, kind: 'full' as const, quantity: 1, status: 'reserved' as const, createdAt: T, updatedAt: T }
    const view: GiverItemView = { item, state: resolveItemState(item, [{ payload: mine, pubkey: ME, eventId: 'e'.repeat(64), eventCreatedAt: Math.floor(T / 1000) + 1 }], { myPubkey: ME }) }
    expect(myRow([view], item.id, claim.id)?.claimId).toBe(claim.id)
    expect(myRow([view], item.id, 'x')).toBeUndefined()
    expect(myRow([view], 'gone', claim.id)).toBeUndefined()
  })
})

describe('useTakeBack: the press takes the gift back', () => {
  it('takes it back, moves focus to the wish and only says it to screen readers (the card shows it)', async () => {
    const { hook, notify, settled, withdraw } = setup(async (onLocal) => {
      onLocal({ claim, outcome: { kind: 'counted' } })
      return result()
    })
    await act(async () => {
      await hook.result.current(claim.id, item.id)
    })
    expect(withdraw).toHaveBeenCalledWith(claim.id, expect.any(Function))
    expect(settled).toHaveBeenCalledWith(item.id)
    expect(notify.mock.calls).toEqual([['Taken back. Others will see it as open again.', { quiet: true }]])
  })

  it('offline: says what the card cannot, that others see it once back online', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { hook, notify } = setup(async (onLocal) => {
      onLocal({ claim, outcome: { kind: 'counted' } })
      return result(false)
    })
    await act(async () => {
      await hook.result.current(claim.id, item.id)
    })
    expect(notify.mock.calls).toEqual([['Taken back on this device. Others will see it as open again once you are back online.', { quiet: false }]])
    vi.restoreAllMocks()
  })

  it('a gift that did not count: only "Taken back.", since the wish stays with whoever has it', async () => {
    const { hook, notify } = setup(
      async (onLocal) => {
        onLocal({ claim, outcome: { kind: 'counted' } })
        return result()
      },
      row({ conflict: true }),
    )
    await act(async () => {
      await hook.result.current(claim.id, item.id)
    })
    expect(notify.mock.calls).toEqual([['Taken back.', { quiet: true }]])
  })

  it('one of several, with some still to get: the wish was open all along, so "open again" is not said', async () => {
    const { hook, notify } = setup(
      async (onLocal) => {
        onLocal({ claim, outcome: { kind: 'counted' } })
        return result()
      },
      row(),
      'partial',
    )
    await act(async () => {
      await hook.result.current(claim.id, item.id)
    })
    expect(notify.mock.calls).toEqual([['Taken back. Others will see 2 of 3 still wanted.', { quiet: true }]])
  })

  it('a second press before the first is saved does nothing; a failure is said', async () => {
    const { hook, withdraw } = setup(() => new Promise<ClaimActionResult>(() => undefined))
    act(() => {
      void hook.result.current(claim.id, item.id)
    })
    await act(async () => {
      await hook.result.current(claim.id, item.id)
    })
    expect(withdraw).toHaveBeenCalledTimes(1)

    const again = setup(() => Promise.reject(new Error('x')))
    await act(async () => {
      await again.hook.result.current(claim.id, item.id)
    })
    expect(again.notify.mock.calls).toEqual([['Something went wrong. Please try again.']])
  })
})
