import { act, cleanup, render, renderHook, screen, within } from '@testing-library/react'
import { resolveItemState, type ClaimPayload, type GiverListView, type ItemPayload, type ResolveClaim } from '../../../core/index.ts'
import { GiverItemCard } from './GiverItemCard.tsx'
import { useNotSent } from './useNotSent.ts'
import { GiverRemovedSection } from './GiverScreen.tsx'

const ME = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)
const T = Date.UTC(2026, 10, 1)
let n = 0

function item(over: Partial<ItemPayload> = {}): ItemPayload {
  return { v: 1, id: '0'.repeat(32), title: 'Espresso machine', quantity: 1, importance: 'want', allowContributions: false, updatedAt: T, ...over }
}

function claim(pubkey: string, c: Partial<ClaimPayload>, at = T): ResolveClaim {
  n++
  const id = n.toString(16).padStart(32, '0')
  return {
    eventId: id.padStart(64, '0'),
    pubkey,
    eventCreatedAt: Math.floor(at / 1000) + 1,
    payload: { v: 1, id, itemId: '0'.repeat(32), kind: 'full', status: 'reserved', createdAt: at, updatedAt: at, ...c },
  }
}

function renderCard(it: ItemPayload, claims: ResolveClaim[] = [], notSentClaimIds: string[] = []) {
  const view = { item: it, state: resolveItemState(it, claims, { myPubkey: ME }) }
  render(<GiverItemCard view={view} notSentClaimIds={notSentClaimIds} onRequest={() => undefined} onMarkPurchased={() => undefined} />)
  return screen.getByRole('article', { name: it.title })
}

const priced = { price: { amount: 20000, currency: 'USD' } }

describe('giver wish card states', () => {
  it('available: no status pill, one main action "I\'ll get this"', () => {
    const card = renderCard(item())
    expect(card.querySelector('.status-pill')).toBeNull()
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    expect(within(card).getByRole('button', { name: "I'll get this" })).toBeInTheDocument()
    expect(within(card).getByRole('heading', { name: 'Espresso machine' })).toHaveAttribute('tabindex', '-1')
  })

  it('partly covered: shows progress, "Cover the rest" and "Chip in"', () => {
    const card = renderCard(item({ ...priced, allowContributions: true }), [claim(OTHER, { kind: 'pledge', amount: { amount: 5000, currency: 'USD' }, nickname: 'Maya' })])
    expect(card.querySelector('.status-pill')).toBeNull()
    expect(within(card).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '25% covered, $150.00 left')
    const line = card.querySelector('.giver-item__funding-line')
    expect(line?.textContent).toBe('25%$150.00 left')
    expect(within(card).queryByText(/ of \$/)).toBeNull()
    expect(within(card).getByText('Maya chipped in $50.00')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Cover the rest' })).toHaveClass('btn--primary')
    expect(within(card).getByRole('button', { name: 'Chip in' })).not.toHaveClass('btn--primary')
    expect(within(card).queryByRole('button', { name: "I'll get this" })).toBeNull()
  })

  it('fully covered: no actions left', () => {
    const card = renderCard(item({ ...priced, allowContributions: true }), [claim(OTHER, { kind: 'pledge', amount: { amount: 20000, currency: 'USD' } })])
    expect(within(card).getByText('Covered', { selector: '.status-pill' })).toBeInTheDocument()
    expect(card.querySelector('.giver-item__funding-line')?.textContent).toBe('100%Covered')
    expect(within(card).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '100% covered')
    expect(within(card).queryByRole('button', { name: /Cover the rest|Chip in|I'll get this/ })).toBeNull()
  })

  it('claimed by me: says so and offers my own actions', () => {
    const card = renderCard(item(), [claim(ME, { quantity: 1 })])
    expect(within(card).getByText("You're getting this", { selector: '.status-pill' })).toBeInTheDocument()
    // The pill already says it, so the line of my actions does not repeat it.
    expect(within(card).queryByText('You are getting this')).toBeNull()
    expect(within(card).queryAllByRole('button', { name: /I'll get this|Chip in|Cover/ })).toHaveLength(0)
    for (const name of ['Mark bought', 'Take back']) expect(within(card).getByRole('button', { name })).toBeInTheDocument()
    // One of one: there is nothing to change, so no sheet that could only say "Up to 1."
    expect(within(card).queryByRole('button', { name: 'Change' })).toBeNull()
    expect(within(card).queryByRole('button', { name: "I'll get this" })).toBeNull()
  })

  it('claimed by me, a wish wanted several times: how many can be changed', () => {
    const card = renderCard(item({ quantity: 3 }), [claim(ME, { quantity: 1 })])
    for (const name of ['Mark bought', 'Change', 'Take back']) expect(within(card).getByRole('button', { name })).toBeInTheDocument()
  })

  it('claimed by someone else: no actions', () => {
    const card = renderCard(item(), [claim(OTHER, { quantity: 1 })])
    expect(within(card).getByText('Someone is getting this', { selector: '.status-pill' })).toBeInTheDocument()
    expect(within(card).getAllByText(/getting this/)).toHaveLength(1)
    expect(within(card).queryAllByRole('button')).toHaveLength(0)
  })

  it('conflict: my later claim is not counted and I can take it back', () => {
    const card = renderCard(item(), [claim(OTHER, { quantity: 1 }, T), claim(ME, { quantity: 1 }, T + 5000)])
    expect(within(card).getByText('Not counted')).toBeInTheDocument()
    expect(within(card).getByRole('note')).toHaveTextContent('Someone else got this first, so yours does not count.')
    // Said once: the pill and that line. My gift keeps only its way out.
    expect(within(card).queryByText(/You are getting this/)).toBeNull()
    expect(within(card).getAllByText(/not count/i)).toHaveLength(2)
    expect(within(card).getAllByRole('button').map((b) => b.textContent)).toEqual(['Take back'])
  })

  it('contributions closed after a pledge: no "Cover the rest" or "Chip in", my pledge can still change', () => {
    const card = renderCard(item({ ...priced, allowContributions: false }), [claim(ME, { kind: 'pledge', amount: { amount: 5000, currency: 'USD' } })])
    expect(within(card).getByText(/Closed to new contributions\. You can lower yours/)).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Cover the rest' })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Chip in' })).toBeNull()
    expect(within(card).queryByRole('button', { name: "I'll get this" })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Change' })).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Take back' })).toBeInTheDocument()
  })
})

describe('giver wish card: my own gift', () => {
  it('my pledge on a wish still open: money words, and one way to change the amount', () => {
    const card = renderCard(item({ ...priced, allowContributions: true }), [claim(ME, { kind: 'pledge', amount: { amount: 5000, currency: 'USD' } })])
    // "Change" changes my amount; a second "Chip in" beside it would start a pledge I already have.
    expect(within(card).queryByRole('button', { name: 'Chip in' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Cover the rest' })).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Mark paid' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Mark bought' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Change' })).toBeInTheDocument()
  })

  it('a pledge marked paid offers "Mark not paid"', () => {
    const card = renderCard(item({ ...priced, allowContributions: true }), [claim(ME, { kind: 'pledge', status: 'purchased', amount: { amount: 5000, currency: 'USD' } })])
    expect(within(card).getByRole('button', { name: 'Mark not paid' })).toBeInTheDocument()
    expect(within(card).getByText('You chipped in $50.00 (paid)')).toBeInTheDocument()
  })

  it('one of several wanted: the line says "1 of these", the same form as any other number', () => {
    const card = renderCard(item({ quantity: 3 }), [claim(ME, { quantity: 1 })])
    expect(within(card).getByText('You are getting 1 of these')).toBeInTheDocument()
  })

  it('some of a wish still to get: the card says how many, with or without a price', () => {
    const plain = renderCard(item({ quantity: 3 }), [claim(OTHER, { quantity: 1 })])
    expect(within(plain).getByText('2 of 3 still wanted')).toBeInTheDocument()
    cleanup()
    const withPrice = renderCard(item({ ...priced, quantity: 2, allowContributions: true }), [claim(OTHER, { quantity: 1 })])
    expect(within(withPrice).getByText('1 of 2 still wanted')).toBeInTheDocument()
  })

  it('the rest paid for with money chipped in: "Covered", and no line says some are still wanted', () => {
    const half = { kind: 'pledge' as const, amount: { amount: 20000, currency: 'USD' } }
    const card = renderCard(item({ ...priced, quantity: 2, allowContributions: true }), [claim(ME, { quantity: 1 }), claim(OTHER, half)])
    expect(within(card).getByText('Covered', { selector: '.status-pill' })).toBeInTheDocument()
    expect(within(card).queryByText(/still wanted/)).toBeNull()
    expect(card.querySelector('.giver-item__funding-line')?.textContent).toBe('100%Covered')
  })

  it('one giver getting all of a wish wanted several times: the pill says it, with how many, and no line repeats it', () => {
    const theirs = renderCard(item({ quantity: 2 }), [claim(OTHER, { quantity: 2 })])
    expect(within(theirs).getByText('Someone is getting both', { selector: '.status-pill' })).toBeInTheDocument()
    expect(within(theirs).queryByText(/2 of these/)).toBeNull()
    cleanup()
    const mine = renderCard(item({ quantity: 3 }), [claim(ME, { quantity: 3 })])
    // The number is what the giver goes shopping by, so it is on the card and not only behind "Change".
    expect(within(mine).getByText("You're getting all 3", { selector: '.status-pill' })).toBeInTheDocument()
    expect(within(mine).queryByText(/3 of these/)).toBeNull()
    expect(within(mine).getByRole('button', { name: 'Take back' })).toBeInTheDocument()
    cleanup()
    const bought = renderCard(item({ quantity: 3 }), [claim(ME, { quantity: 3, status: 'purchased' })])
    expect(within(bought).getByText('You bought all 3', { selector: '.status-pill' })).toBeInTheDocument()
    cleanup()
    const named = renderCard(item({ quantity: 2 }), [claim(OTHER, { quantity: 2, status: 'purchased', nickname: 'Ben' })])
    expect(within(named).getByText('Ben bought both', { selector: '.status-pill' })).toBeInTheDocument()
    cleanup()
    // Two givers, one each: the pill cannot say who, so each has a line.
    const both = renderCard(item({ quantity: 2 }), [claim(OTHER, { quantity: 1 }), claim(ME, { quantity: 1 }, T + 1000)])
    expect(within(both).getByText('You are getting 1 of these')).toBeInTheDocument()
    expect(within(both).getByText('Someone is getting 1 of these')).toBeInTheDocument()
  })

  it('a gift made a moment ago says "Not sent yet" only once the send has taken a while, and at once when offline', () => {
    vi.useFakeTimers()
    const hook = renderHook(({ pending }: { pending: string[] }) => useNotSent(pending), { initialProps: { pending: [] as string[] } })
    // On its way: nothing flashes, and the card does not grow by a line for a send that is answered.
    hook.rerender({ pending: ['a'] })
    expect(hook.result.current.claimIds).toEqual([])
    act(() => vi.advanceTimersByTime(2999))
    expect(hook.result.current.claimIds).toEqual([])
    // A second gift a moment later has its own wait, and does not restart the first one's.
    hook.rerender({ pending: ['a', 'b'] })
    act(() => vi.advanceTimersByTime(1))
    expect(hook.result.current.claimIds).toEqual(['a'])
    act(() => vi.advanceTimersByTime(2999))
    expect(hook.result.current.claimIds).toEqual(['a', 'b'])
    // Sent. A later change to the same gift gets the same moment to go out.
    hook.rerender({ pending: ['b'] })
    expect(hook.result.current.claimIds).toEqual(['b'])
    hook.rerender({ pending: ['b', 'a'] })
    expect(hook.result.current.claimIds).toEqual(['b'])
    act(() => vi.advanceTimersByTime(3000))
    expect(hook.result.current.claimIds).toEqual(['b', 'a'])
    hook.unmount()

    // A gift that was waiting when the list opened says so at once: with the screen, or with what
    // the device saved of the list, which comes a moment after the screen.
    const opened = renderHook(() => useNotSent(['c']))
    expect(opened.result.current.claimIds).toEqual(['c'])
    opened.unmount()
    const loading = renderHook(({ pending, ready }: { pending: string[]; ready: boolean }) => useNotSent(pending, { opened: ready }), { initialProps: { pending: [] as string[], ready: false } })
    loading.rerender({ pending: ['c'], ready: true })
    expect(loading.result.current.claimIds).toEqual(['c'])
    // From then on a new gift gets its moment.
    loading.rerender({ pending: ['c', 'e'], ready: true })
    expect(loading.result.current.claimIds).toEqual(['c'])
    act(() => vi.advanceTimersByTime(3000))
    expect(loading.result.current.claimIds).toEqual(['c', 'e'])
    loading.unmount()

    // Unless the list was opened again right after the gift was made: it gets what is left of
    // its moment, as it would have on the list it was made on. One made longer ago, or one
    // nothing is known of, says it at once.
    const age = (id: string) => (id === 'young' ? 1000 : id === 'old' ? 3000 : Infinity)
    const again = renderHook(() => useNotSent(['young', 'old', 'unknown'], { age }))
    expect(again.result.current.claimIds).toEqual(['old', 'unknown'])
    act(() => vi.advanceTimersByTime(1999))
    expect(again.result.current.claimIds).toEqual(['old', 'unknown'])
    act(() => vi.advanceTimersByTime(1))
    expect(again.result.current.claimIds).toEqual(['young', 'old', 'unknown'])
    again.unmount()
    // A gift made on the open list that nothing is known of gets the whole time all the same.
    const later = renderHook(({ pending }: { pending: string[] }) => useNotSent(pending, { age }), { initialProps: { pending: [] as string[] } })
    later.rerender({ pending: ['unknown'] })
    expect(later.result.current.claimIds).toEqual([])
    act(() => vi.advanceTimersByTime(3000))
    expect(later.result.current.claimIds).toEqual(['unknown'])
    later.unmount()

    // A gift changed on the open list is a new send, whatever was done to it before: taken back a
    // while after it was made, it gets the whole time again and is not said to wait at once.
    const back = renderHook(({ pending }: { pending: string[] }) => useNotSent(pending, { age: () => 60_000 }), { initialProps: { pending: [] as string[] } })
    back.rerender({ pending: ['made-earlier'] })
    expect(back.result.current.claimIds).toEqual([])
    act(() => vi.advanceTimersByTime(2999))
    expect(back.result.current.claimIds).toEqual([])
    act(() => vi.advanceTimersByTime(1))
    expect(back.result.current.claimIds).toEqual(['made-earlier'])
    back.unmount()

    // A gift that a message said is not sent says so at once, with the message.
    const told = renderHook(({ pending, told }: { pending: string[]; told: string[] }) => useNotSent(pending, { told }), { initialProps: { pending: [] as string[], told: [] as string[] } })
    told.rerender({ pending: ['f', 'g'], told: [] })
    expect(told.result.current.claimIds).toEqual([])
    told.rerender({ pending: ['f', 'g'], told: ['f'] })
    expect(told.result.current.claimIds).toEqual(['f'])
    // And no longer once it has gone out, whatever the list of those told still holds.
    told.rerender({ pending: ['g'], told: ['f'] })
    expect(told.result.current.claimIds).toEqual([])
    told.unmount()

    // A gift that does not count is never said to wait, whatever else is true of it: its card
    // says it lost, and "not sent yet" beside that would read as if it might still win.
    const beaten = renderHook(({ pending, held, lost }: { pending: string[]; held: string[]; lost: string[] }) => useNotSent(pending, { held, lost }), {
      initialProps: { pending: ['h', 'i'], held: [] as string[], lost: [] as string[] },
    })
    expect(beaten.result.current.claimIds).toEqual(['h', 'i'])
    beaten.rerender({ pending: ['h', 'i'], held: [], lost: ['h'] })
    expect(beaten.result.current.claimIds).toEqual(['i'])
    // Also while it is held, and also offline, where every other gift says it at once.
    beaten.rerender({ pending: [], held: ['i'], lost: ['h'] })
    expect(beaten.result.current.claimIds).toEqual(['i'])
    beaten.rerender({ pending: [], held: ['i'], lost: ['h', 'i'] })
    expect(beaten.result.current.claimIds).toEqual([])
    beaten.unmount()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const beatenOffline = renderHook(() => useNotSent(['h', 'i'], { lost: ['h'] }))
    expect(beatenOffline.result.current.claimIds).toEqual(['i'])
    beatenOffline.unmount()
    vi.restoreAllMocks()

    // Offline nothing is on its way.
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const offline = renderHook(({ pending }: { pending: string[] }) => useNotSent(pending), { initialProps: { pending: [] as string[] } })
    offline.rerender({ pending: ['d'] })
    expect(offline.result.current.claimIds).toEqual(['d'])
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('a gift that went out keeps "Not sent yet" while the list is read again, as the screen\'s line does; one that never said it gets none', () => {
    vi.useFakeTimers()
    const hook = renderHook(({ pending, held }: { pending: string[]; held: string[] }) => useNotSent(pending, { held }), { initialProps: { pending: [] as string[], held: [] as string[] } })
    hook.rerender({ pending: ['a'], held: [] })
    act(() => vi.advanceTimersByTime(3000))
    hook.rerender({ pending: ['a', 'b'], held: [] })
    expect(hook.result.current.claimIds).toEqual(['a'])
    // Both went out. "a" said it was not sent, so it says so until the read is over; "b" never did.
    hook.rerender({ pending: [], held: ['a', 'b'] })
    expect(hook.result.current.claimIds).toEqual(['a'])
    act(() => vi.advanceTimersByTime(5000))
    expect(hook.result.current.claimIds).toEqual(['a'])
    hook.rerender({ pending: [], held: [] })
    expect(hook.result.current.claimIds).toEqual([])
    // The next change to "a" gets its own moment to go out, held or not.
    hook.rerender({ pending: ['a'], held: [] })
    expect(hook.result.current.claimIds).toEqual([])
    hook.unmount()

    // Offline the words show at once; back online and sent, they stay through the read too.
    const line = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const offline = renderHook(({ pending, held }: { pending: string[]; held: string[] }) => useNotSent(pending, { held }), { initialProps: { pending: ['d'], held: [] as string[] } })
    expect(offline.result.current.claimIds).toEqual(['d'])
    line.mockReturnValue(true)
    act(() => void window.dispatchEvent(new Event('online')))
    // Back online the gift is being sent: the words stay until it has gone out and been read.
    expect(offline.result.current.claimIds).toEqual(['d'])
    act(() => vi.advanceTimersByTime(400))
    expect(offline.result.current.claimIds).toEqual(['d'])
    offline.rerender({ pending: [], held: ['d'] })
    expect(offline.result.current.claimIds).toEqual(['d'])
    offline.rerender({ pending: [], held: [] })
    expect(offline.result.current.claimIds).toEqual([])
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('a gift not sent yet says so in one place and one form, with or without a line of words', () => {
    // The pill says whose it is, so the line has no words of its own: the label still shows.
    const c = claim(ME, { quantity: 1 })
    const single = renderCard(item(), [c], [c.payload.id])
    expect(within(single).getAllByText('Not sent yet')).toHaveLength(1)
    expect(within(single).getByText('Not sent yet')).toHaveClass('giver-line__pending')
    cleanup()
    const d = claim(ME, { quantity: 2 })
    const several = renderCard(item({ quantity: 3 }), [d], [d.payload.id])
    expect(within(several).getByText('You are getting 2 of these')).toBeInTheDocument()
    expect(within(several).getAllByText('Not sent yet')).toHaveLength(1)
    expect(within(several).getByText('Not sent yet')).toHaveClass('giver-line__pending')
  })
})

describe('giver wish card: one surface, exceptions only', () => {
  it('over-covered: says how much more than needed, no actions', () => {
    const it2 = item({ ...priced, allowContributions: true })
    const card = renderCard(it2, [claim(OTHER, { kind: 'pledge', amount: { amount: 25000, currency: 'USD' } })])
    expect(within(card).getByText('Covered', { selector: '.status-pill' })).toBeInTheDocument()
    expect(card.querySelector('.giver-item__funding-line')?.textContent).toBe('100%Covered')
    expect(within(card).getByText('$50.00 more than needed')).toBeInTheDocument()
    expect(within(card).queryAllByRole('button')).toHaveLength(0)
  })

  it('bought by a named friend: the pill names them and no row repeats it', () => {
    const card = renderCard(item(), [claim(OTHER, { quantity: 1, status: 'purchased', nickname: 'Ben' })])
    expect(within(card).getByText('Ben bought this', { selector: '.status-pill' })).toBeInTheDocument()
    expect(within(card).getAllByText(/bought/)).toHaveLength(1)
  })

  it('never nests a bordered box and offers each action once', () => {
    const card = renderCard(item({ ...priced, allowContributions: true }), [claim(ME, { kind: 'pledge', amount: { amount: 5000, currency: 'USD' } })])
    expect(card.querySelector('.giver-item .giver-item, .app-banner')).toBeNull()
    const names = within(card).getAllByRole('button').map((b) => b.textContent)
    expect(new Set(names).size).toBe(names.length)
    expect(card.querySelectorAll('.btn--primary')).toHaveLength(1)
  })
})

describe('giver wish card: the check when a gift becomes mine', () => {
  const check = (root: HTMLElement) => {
    const el = root.querySelector('.success-check')
    return el === null ? 'none' : el.classList.contains('success-check--still') ? 'still' : 'plays'
  }
  const cardFor = (it: ItemPayload, claims: ResolveClaim[]) => (
    <GiverItemCard view={{ item: it, state: resolveItemState(it, claims, { myPubkey: ME }) }} notSentClaimIds={[]} onRequest={() => undefined} onMarkPurchased={() => undefined} />
  )

  it('stands still for a gift that was mine when the card first showed', () => {
    const it2 = item()
    const { container } = render(cardFor(it2, [claim(ME, { quantity: 1 })]))
    expect(check(container)).toBe('still')
  })

  it('draws once for a gift made in this visit, and not again on later updates', () => {
    const it2 = item()
    const mineNow = claim(ME, { quantity: 1 })
    const { container, rerender } = render(cardFor(it2, []))
    expect(check(container)).toBe('none')
    rerender(cardFor(it2, [mineNow]))
    expect(check(container)).toBe('plays')
    const drawn = container.querySelector('.success-check')
    // A later snapshot with the same state keeps the same check, still drawing (not cut short).
    rerender(cardFor(it2, [{ ...mineNow }]))
    expect(container.querySelector('.success-check')).toBe(drawn)
    expect(check(container)).toBe('plays')
    // Marked bought, then not: the pill changes, the check does not play again.
    rerender(cardFor(it2, [{ ...mineNow, payload: { ...mineNow.payload, status: 'purchased' } }]))
    expect(screen.getByText('You bought this', { selector: '.status-pill' })).toBeInTheDocument()
    expect(check(container)).toBe('still')
    rerender(cardFor(it2, [mineNow]))
    expect(check(container)).toBe('still')
  })

  it('shows no check for someone else\'s gift', () => {
    const { container } = render(cardFor(item(), []))
    expect(check(container)).toBe('none')
    render(cardFor(item({ id: '2'.repeat(32), title: 'Kite' }), [claim(OTHER, { quantity: 1, itemId: '2'.repeat(32) })]))
    expect(document.querySelectorAll('.success-check')).toHaveLength(0)
  })
})

function viewWith(status: GiverListView['status'], title?: string): GiverListView {
  const c: ClaimPayload = { v: 1, id: '9'.repeat(32), itemId: '1'.repeat(32), kind: 'full', quantity: 1, status: 'reserved', createdAt: T, updatedAt: T }
  return {
    topic: 'f'.repeat(64),
    status,
    meta: { v: 1, name: 'Birthday', itemIds: [], showPrices: true, showNotes: true, status: status === 'unpublished' ? 'unpublished' : 'published', updatedAt: T },
    highlights: [],
    items: [],
    removedItemsWithMyClaims: [{ itemId: '1'.repeat(32), item: null, myClaims: [c], ...(title ? { title } : {}) }],
    myPubkey: ME,
    pendingClaimIds: [],
  }
}

describe('giver: my gifts on wishes no longer on the list', () => {
  it('removed by the owner keeps the remembered title', () => {
    render(<GiverRemovedSection view={viewWith('live', 'Wool socks')} onRequest={() => undefined} />)
    expect(screen.getByRole('heading', { name: 'Taken off the list' })).toBeInTheDocument()
    const card = screen.getByRole('article', { name: 'Wool socks' })
    expect(within(card).getByText('Taken off')).toBeInTheDocument()
    expect(within(card).getByText('You are getting this')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Take back' })).toBeInTheDocument()
  })

  it('unpublished list talks about the list no longer being shared, not about removal', () => {
    render(<GiverRemovedSection view={viewWith('unpublished', 'Wool socks')} onRequest={() => undefined} />)
    expect(screen.getByRole('heading', { name: 'Your gifts from this list' })).toBeInTheDocument()
    expect(screen.getByText(/stopped sharing this list/)).toBeInTheDocument()
    const card = screen.getByRole('article', { name: 'Wool socks' })
    expect(within(card).getByText('No longer shared')).toBeInTheDocument()
    expect(screen.queryByText(/Removed by the owner|A removed wish/)).toBeNull()
  })
})
