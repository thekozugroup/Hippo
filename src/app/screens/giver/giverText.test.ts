import { resolveItemState, type ClaimPayload, type ItemPayload, type ResolveClaim } from '../../../core/index.ts'
import { claimResultMessage, coveredPercent, fundingProgress, localResultMessage, offlineSavedMessage, orderHighlights, unavailableMessage, todayIso } from './giverText.ts'

const T = Date.UTC(2026, 10, 1)
const OTHER = 'b'.repeat(64)
let n = 0

function item(over: Partial<ItemPayload> = {}): ItemPayload {
  return { v: 1, id: '0'.repeat(32), title: 'Wish', quantity: 1, importance: 'want', allowContributions: true, updatedAt: T, ...over }
}

function pledge(amount: number, currency: string): ResolveClaim {
  n++
  const id = n.toString(16).padStart(32, '0')
  const payload: ClaimPayload = { v: 1, id, itemId: '0'.repeat(32), kind: 'pledge', status: 'reserved', amount: { amount, currency }, createdAt: T, updatedAt: T }
  return { eventId: id.padStart(64, '0'), pubkey: OTHER, eventCreatedAt: Math.floor(T / 1000) + 1, payload }
}

function funding(it: ItemPayload, claims: ResolveClaim[]) {
  return fundingProgress(it, resolveItemState(it, claims, { myPubkey: 'a'.repeat(64) }))
}

describe('coveredPercent', () => {
  it('is a whole number', () => {
    expect(coveredPercent(5000, 24900)).toBe(20)
    expect(coveredPercent(1, 3)).toBe(33)
    expect(coveredPercent(2, 3)).toBe(66)
  })

  it('never reads 100 unless fully covered', () => {
    expect(coveredPercent(996, 1000)).toBe(99)
    expect(coveredPercent(99999, 100000)).toBe(99)
    expect(coveredPercent(1000, 1000)).toBe(100)
  })

  it('never goes above 100', () => {
    expect(coveredPercent(5000, 1000)).toBe(100)
  })

  it('reads at least 1 for any contribution, and 0 for none', () => {
    expect(coveredPercent(1, 100000)).toBe(1)
    expect(coveredPercent(0, 1000)).toBe(0)
  })

  it('copes with unusable input', () => {
    expect(coveredPercent(-5, 1000)).toBe(0)
    expect(coveredPercent(5, 0)).toBe(0)
    expect(coveredPercent(Number.NaN, 1000)).toBe(0)
    expect(coveredPercent(5, Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('fundingProgress', () => {
  it('shows the percentage at the start and what is left at the end', () => {
    const f = funding(item({ price: { amount: 24900, currency: 'USD' } }), [pledge(5000, 'USD')])
    expect(f).toMatchObject({ percent: '20%', rest: '$199.00 left', text: '20% covered, $199.00 left', surplus: null })
  })

  it('has no bar without a price', () => {
    expect(funding(item(), [])).toBeNull()
  })

  it('counts the whole quantity as the target', () => {
    const f = funding(item({ quantity: 3, price: { amount: 10000, currency: 'USD' } }), [pledge(7500, 'USD')])
    expect(f).toMatchObject({ percent: '25%', rest: '$225.00 left' })
  })

  it('formats a currency without decimals', () => {
    const f = funding(item({ price: { amount: 8000, currency: 'JPY' } }), [pledge(2000, 'JPY')])
    expect(f?.percent).toBe('25%')
    expect(f?.rest).toMatch(/6,000 left$/)
    expect(f?.rest).not.toMatch(/\.\d/)
  })

  it('formats a three-decimal currency', () => {
    const f = funding(item({ price: { amount: 10000, currency: 'KWD' } }), [pledge(2500, 'KWD')])
    expect(f?.percent).toBe('25%')
    expect(f?.rest).toMatch(/7\.500 left$/)
  })

  it('shows 99% for almost covered and at least 1% for a tiny pledge', () => {
    expect(funding(item({ price: { amount: 100000, currency: 'USD' } }), [pledge(99600, 'USD')])?.percent).toBe('99%')
    expect(funding(item({ price: { amount: 100000, currency: 'USD' } }), [pledge(10, 'USD')])?.percent).toBe('1%')
  })

  it('fully covered reads 100% and Covered', () => {
    const f = funding(item({ price: { amount: 20000, currency: 'USD' } }), [pledge(20000, 'USD')])
    expect(f).toMatchObject({ percent: '100%', rest: 'Covered', text: '100% covered', surplus: null })
  })

  it('over-covered keeps a separate note about the surplus', () => {
    const f = funding(item({ price: { amount: 20000, currency: 'USD' } }), [pledge(25000, 'USD')])
    expect(f).toMatchObject({ percent: '100%', rest: 'Covered', surplus: '$50.00 more than needed' })
  })
})

describe('claimResultMessage', () => {
  const ok = { ok: true, relays: [{ relay: 'r', ok: true }] }
  const claim = { v: 1 as const, id: 'c', itemId: 'i', kind: 'full' as const, status: 'reserved' as const, createdAt: 1, updatedAt: 1 }
  it('thanks the giver only when other devices would count it', () => {
    expect(claimResultMessage([{ claim, result: ok, outcome: { kind: 'counted' } }], 'Thank you!')).toBe('Thank you!')
    expect(claimResultMessage([{ claim, result: ok, outcome: { kind: 'not-counted', reason: 'taken' } }], 'Thank you!')).toBe(
      'Someone else got there first, so yours does not count. You can take it back.',
    )
    expect(claimResultMessage([{ claim, result: ok, outcome: { kind: 'rejected', reason: 'future' } }], 'Thank you!')).toBe("Others cannot see this: fix this device's clock and try again.")
    // Sending is said apart from what the action means, so a slow answer never takes back the success.
    expect(claimResultMessage([{ claim, result: { ok: false, relays: [] }, outcome: { kind: 'counted' } }], 'Thank you!')).toBe('Thank you!')
  })
})

describe('localResultMessage', () => {
  it('returns the success text for a counted outcome', () => {
    expect(localResultMessage({ kind: 'counted' }, 'Thank you!', true)).toBe('Thank you!')
    expect(localResultMessage({ kind: 'counted' }, 'Thank you!')).toBe('Thank you!')
  })

  it('explains a rejected outcome, with a clock hint for a future date', () => {
    expect(localResultMessage({ kind: 'rejected', reason: 'future' }, 'Thank you!', true)).toBe("Others cannot see this: fix this device's clock and try again.")
    expect(localResultMessage({ kind: 'rejected', reason: 'invalid' }, 'Thank you!', true)).toBe('Others cannot see this. Please try again.')
  })

  it('explains each not-counted reason', () => {
    expect(localResultMessage({ kind: 'not-counted', reason: 'taken' }, 'Thank you!', true)).toBe('Someone else got there first, so yours does not count. You can take it back.')
    expect(localResultMessage({ kind: 'not-counted', reason: 'currency' }, 'Thank you!', true)).toBe('Your amount is in another currency, so it does not count.')
    expect(localResultMessage({ kind: 'not-counted', reason: 'unavailable' }, 'Thank you!', true)).toBe('This wish is no longer on the list, so it does not count.')
  })

  it('offline: success says it is saved here and sent later; a problem is still said as it is', () => {
    expect(localResultMessage({ kind: 'counted' }, 'You are getting Socks.', false)).toBe('You are getting Socks. Saved on this device and sent when you are back online.')
    expect(offlineSavedMessage('You are getting Socks.')).toBe('You are getting Socks. Saved on this device and sent when you are back online.')
    expect(localResultMessage({ kind: 'rejected', reason: 'future' }, 'Thank you!', false)).toBe("Others cannot see this: fix this device's clock and try again.")
    expect(localResultMessage({ kind: 'not-counted', reason: 'taken' }, 'Thank you!', false)).toBe('Someone else got there first, so yours does not count. You can take it back.')
  })
})

describe('unavailableMessage', () => {
  const view = (remainingQuantity: number, pledgeCount = 0) =>
    ({ item: { title: 'Desk lamp' }, state: { remainingQuantity, pledgeCount } }) as unknown as Parameters<typeof unavailableMessage>[2]
  it('names what changed and points to the other wishes', () => {
    expect(unavailableMessage('Desk lamp', 'claim', view(0))).toBe('Someone else is getting Desk lamp. Pick another wish.')
    expect(unavailableMessage('Desk lamp', 'claim', view(1))).toBe('Someone else got some of Desk lamp. 1 still wanted.')
    expect(unavailableMessage('Desk lamp', 'cover', view(0, 2))).toBe('Desk lamp is already covered. Pick another wish.')
    expect(unavailableMessage('Desk lamp', 'pledge', undefined)).toBe('Desk lamp is no longer on the list. Pick another wish.')
  })
})

describe('orderHighlights', () => {
  const h = (id: string, eventDate?: string) => ({ id, name: id, itemIds: [], ...(eventDate ? { eventDate } : {}) })

  it('puts coming dates first (soonest first, today included), then undated, then past dates (latest first)', () => {
    const got = orderHighlights([h('none1'), h('past-old', '2025-01-01'), h('later', '2027-03-01'), h('today', '2026-12-03'), h('none2'), h('past-new', '2026-11-01'), h('soon', '2026-12-24')], '2026-12-03')
    expect(got.map((x) => x.id)).toEqual(['today', 'soon', 'later', 'none1', 'none2', 'past-new', 'past-old'])
  })

  it('writes the local date as YYYY-MM-DD', () => {
    expect(todayIso(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})
