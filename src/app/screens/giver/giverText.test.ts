import { resolveItemState, type ClaimPayload, type ItemPayload, type ResolveClaim } from '../../../core/index.ts'
import { claimResultMessage, coveredMessage, coveredPercent, describeRow, fundingProgress, orderHighlights, outcomeProblem, sentNote, takeBackOf, takeBackQuestion, takenBack, unavailableMessage, todayIso } from './giverText.ts'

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

describe('outcomeProblem', () => {
  it('has nothing to say about a counted outcome', () => {
    expect(outcomeProblem({ kind: 'counted' })).toBeUndefined()
  })

  it('explains a rejected outcome, with a clock hint for a future date', () => {
    expect(outcomeProblem({ kind: 'rejected', reason: 'future' })).toBe("Others cannot see this: fix this device's clock and try again.")
    expect(outcomeProblem({ kind: 'rejected', reason: 'invalid' })).toBe('Others cannot see this. Please try again.')
  })

  it('explains each not-counted reason', () => {
    expect(outcomeProblem({ kind: 'not-counted', reason: 'taken' })).toBe('Someone else got there first, so yours does not count. You can take it back.')
    expect(outcomeProblem({ kind: 'not-counted', reason: 'currency' })).toBe('Your amount is in another currency, so it does not count.')
    expect(outcomeProblem({ kind: 'not-counted', reason: 'unavailable' })).toBe('This wish is no longer on the list, so it does not count.')
    // With the wish's name, for a message that can arrive while another card is in view.
    expect(outcomeProblem({ kind: 'not-counted', reason: 'taken' }, 'Tea set')).toBe('Someone else got Tea set first, so yours does not count.')
    expect(outcomeProblem({ kind: 'not-counted', reason: 'currency' }, 'Bike')).toBe('Your amount for Bike is in another currency, so it does not count.')
    expect(outcomeProblem({ kind: 'not-counted', reason: 'unavailable' }, 'Kite')).toBe('Kite is no longer on the list, so yours does not count.')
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

  it('chipping in on a wish someone took in full says who has it, not that it is covered', () => {
    expect(unavailableMessage('Desk lamp', 'pledge', view(0))).toBe('Someone else is getting Desk lamp. Pick another wish.')
    expect(unavailableMessage('Desk lamp', 'cover', view(0))).toBe('Someone else is getting Desk lamp. Pick another wish.')
    expect(unavailableMessage('Desk lamp', 'pledge', view(1, 3))).toBe('Desk lamp is already covered. Pick another wish.')
  })
})

describe('coveredMessage', () => {
  const usd = (amount: number) => ({ amount, currency: 'USD' })
  it('says the wish is covered when the rest is what the sheet showed', () => {
    expect(coveredMessage('Bike')).toBe('Bike is now covered.')
  })

  it('names the amount when the rest changed while the sheet was open', () => {
    expect(coveredMessage('Bike', usd(8000))).toBe('You are covering the last $80.00 of Bike.')
  })
})

describe('describeRow', () => {
  const row = (over: object) => ({ claimId: 'c', eventId: 'e', kind: 'full', quantity: 1, status: 'reserved', mine: false, conflict: false, currencyMismatch: false, createdAt: T, ...over }) as Parameters<typeof describeRow>[0]
  it('says "this" for a wish wanted once', () => {
    expect(describeRow(row({ nickname: 'Maya' }))).toBe('Maya is getting this')
    expect(describeRow(row({ mine: true, status: 'purchased' }))).toBe('You bought this')
  })

  it('says how many of them when several are wanted, also for one', () => {
    expect(describeRow(row({}), 3)).toBe('Someone is getting 1 of these')
    expect(describeRow(row({ mine: true, quantity: 2 }), 3)).toBe('You are getting 2 of these')
  })

  it('an amount chipped in is paid, not bought', () => {
    expect(describeRow(row({ kind: 'pledge', quantity: 0, amount: { amount: 500, currency: 'USD' }, status: 'purchased', mine: true }))).toBe('You chipped in $5.00 (paid)')
  })
})

describe('taking a gift back: what is said is what happens', () => {
  const row = (over: object) => ({ claimId: 'c', eventId: 'e', kind: 'full', quantity: 1, status: 'reserved', mine: true, conflict: false, currencyMismatch: false, createdAt: T, ...over }) as Parameters<typeof takeBackOf>[0]
  const usd = { amount: 2000, currency: 'USD' }

  it('a gift that counts leaves the wish open again', () => {
    const what = takeBackOf(row({ status: 'purchased' }))
    expect(takeBackQuestion(what, 'Tea set')).toBe('Tea set. Others will see it as open again.')
    expect(takenBack(what)).toBe('Taken back. Others will see it as open again.')
    expect(takenBack(what, true)).toBe('Taken back on this device. Others will see it as open again once you are back online.')
  })

  it('money chipped in comes off the wish, which is not "open again" for that', () => {
    const what = takeBackOf(row({ kind: 'pledge', quantity: 0, amount: usd }))
    expect(takeBackQuestion(what, 'Reading lamp')).toBe('Your $20.00 comes off Reading lamp.')
    expect(takenBack(what)).toBe('Taken back. Your $20.00 no longer counts.')
    expect(takenBack(what, true)).toBe('Taken back on this device. Your $20.00 comes off once you are back online.')
  })

  it('a gift that did not count changes nothing for others: someone else still has the wish', () => {
    for (const what of [takeBackOf(row({ conflict: true })), takeBackOf(row({ kind: 'pledge', quantity: 0, amount: usd, currencyMismatch: true }))]) {
      expect(takeBackQuestion(what, 'Kite')).toBe('Kite. Your gift does not count, so nothing changes for others.')
      expect(takenBack(what)).toBe('Taken back.')
      expect(takenBack(what, true)).toBe('Taken back on this device. It is sent once you are back online.')
    }
  })

  it('a gift on a wish that left the list is only cleared from my gifts', () => {
    const what = takeBackOf(undefined)
    expect(takeBackQuestion(what, 'Board game')).toBe('Board game is no longer on the list. This clears it from your gifts.')
    expect(takenBack(what)).toBe('Taken back.')
  })
  it('a gift on a wish that others saw open all along (some were still left): "open again" is not said, and the card\'s own words are', () => {
    // Wanted 3: I am getting one, and one is still left.
    const one = takeBackOf(row({}), { status: 'partial', grantedQuantity: 2, remainingQuantity: 1 })
    expect(one).toEqual({ kind: 'more', left: 2, of: 3 })
    expect(takeBackQuestion(one, 'Mug')).toBe('Mug. Others will see 2 of 3 still wanted.')
    expect(takenBack(one)).toBe('Taken back. Others will see 2 of 3 still wanted.')
    expect(takenBack(one, true)).toBe('Taken back on this device. Others will see 2 of 3 still wanted once you are back online.')
    // I am getting two of the three, and nobody else any.
    const two = takeBackOf(row({ quantity: 2 }), { status: 'partial', grantedQuantity: 2, remainingQuantity: 1 })
    expect(takeBackQuestion(two, 'Mug')).toBe('Mug. Others will see 3 of 3 still wanted.')
    expect(takenBack(two)).toBe('Taken back. Others will see 3 of 3 still wanted.')
    // Mine was the last one: the wish was closed, and is open again.
    expect(takeBackOf(row({}), { status: 'claimed', grantedQuantity: 3, remainingQuantity: 0 })).toEqual({ kind: 'open' })
    expect(takeBackOf(row({ status: 'purchased' }), { status: 'purchased', grantedQuantity: 1, remainingQuantity: 0 })).toEqual({ kind: 'open' })
    // A gift that does not count changes nothing, however many are left.
    expect(takeBackOf(row({ conflict: true }), { status: 'partial', grantedQuantity: 1, remainingQuantity: 2 })).toEqual({ kind: 'not-counted' })
  })
  it('a wish whose rest is paid for with money shows "Covered": it was closed, so my gift taken back opens it again', () => {
    // Wanted twice at $10. I am getting one, and someone chipped in the $10 for the other.
    const kite: ItemPayload = { v: 1, id: '0'.repeat(32), title: 'Kite', quantity: 2, importance: 'want', allowContributions: true, updatedAt: T, price: { amount: 1000, currency: 'USD' } }
    const claim = (pubkey: string, id: string, over: Partial<ClaimPayload>): ResolveClaim => ({
      eventId: id.repeat(64),
      pubkey,
      eventCreatedAt: Math.floor(T / 1000) + 1,
      payload: { v: 1, id: id.repeat(32), itemId: kite.id, kind: 'full', status: 'reserved', quantity: 1, createdAt: T, updatedAt: T, ...over } as ClaimPayload,
    })
    const state = resolveItemState(kite, [claim('a'.repeat(64), '1', {}), claim('b'.repeat(64), '2', { kind: 'pledge', quantity: undefined, amount: { amount: 1000, currency: 'USD' } })], { myPubkey: 'a'.repeat(64) })
    // One of the two is still not claimed, and nobody can get it: the wish is covered.
    expect(state).toMatchObject({ status: 'funded', remainingQuantity: 1 })
    const what = takeBackOf(state.rows.find((r) => r.mine), state)
    expect(what).toEqual({ kind: 'open' })
    expect(takeBackQuestion(what, 'Kite')).toBe('Kite. Others will see it as open again.')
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

describe('what is said once waiting gifts have gone out', () => {
  it('is "Sent." alone, unless a gift of the same wait did not count: then it says which gifts it is about', () => {
    expect(sentNote()).toBe('Sent.')
    expect(sentNote(0)).toBe('Sent.')
    expect(sentNote(1)).toBe('Your other gift is sent.')
    expect(sentNote(2)).toBe('Your other gifts are sent.')
  })
})
