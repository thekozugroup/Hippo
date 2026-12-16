// Plain-English descriptions of claim rows, states and errors for the giver
// view. Vocabulary: "wish" (an entry on a list), "I'll get this" / "getting
// this" (a full claim), "chip in" (a partial contribution), "bought" (a gift someone got),
// "paid" (an amount chipped in that has been handed over).

import { isHippoError, type ClaimActionResult, type ClaimOutcome, type ClaimRow, type GiverHighlight, type GiverItemView, type ItemPayload, type ItemState, type Money } from '../../../core/index.ts'
import type { Status } from '../../../ui/index.ts'
import { moneyText } from '../../lib/format.ts'
import type { SheetRequest } from './ClaimSheet.tsx'

/** Shown wherever the app talks about what the list owner can see. Hiding is done by the app, not by encryption (PRD 4.5). */
export const OWNER_HIDDEN_NOTE = 'The list owner does not see who is getting what. Friends with the link do.'

/** Said once when a gift the giver was told is saved has not reached any sync server yet. */
export const NOT_SENT_NOTE = 'Not sent yet. Hippo keeps trying.'

/**
 * What taking one of my gifts back changes for everyone else: the wish is open again, more of
 * it is still wanted (others saw it open all along), an amount comes off it, or nothing (the
 * gift did not count, or the wish has left the list). The sheet that asks and the words said
 * afterwards both go by it, so neither promises what will not happen.
 */
export type TakeBack = { kind: 'open' | 'not-counted' | 'gone' } | { kind: 'more'; left: number; of: number } | { kind: 'money'; amount: Money }

/**
 * `row` is my gift as the list shows it now, and `state` its wish; none when the wish is no
 * longer on the list.
 */
export function takeBackOf(row: ClaimRow | undefined, state?: Pick<ItemState, 'status' | 'grantedQuantity' | 'remainingQuantity'>): TakeBack {
  if (!row) return { kind: 'gone' }
  if (row.conflict || row.currencyMismatch) return { kind: 'not-counted' }
  if (row.kind === 'pledge' && row.amount) return { kind: 'money', amount: row.amount }
  // Others see the wish as open with my gift counted: it never stopped being open. What they
  // see decides, not how many are left: the rest of a wish may be paid for with money chipped in
  // ("Covered"), and such a wish is closed until my gift is taken back.
  if (state && (state.status === 'available' || state.status === 'partial')) {
    return { kind: 'more', left: state.remainingQuantity + Math.max(1, row.quantity), of: state.grantedQuantity + state.remainingQuantity }
  }
  return { kind: 'open' }
}

/** The card's own words for what is left of a wish wanted several times, so they cannot be read as "that many in all". */
const moreLeft = (what: { left: number; of: number }) => `Others will see ${what.left} of ${what.of} still wanted`

/** Under "Take this back?", in the sheet that asks first. */
export function takeBackQuestion(what: TakeBack, title: string): string {
  switch (what.kind) {
    case 'open':
      return `${title}. Others will see it as open again.`
    case 'more':
      return `${title}. ${moreLeft(what)}.`
    case 'money':
      return `Your ${moneyText(what.amount)} comes off ${title}.`
    case 'gone':
      return `${title} is no longer on the list. This clears it from your gifts.`
    case 'not-counted':
      return `${title}. Your gift does not count, so nothing changes for others.`
  }
}

/** Said once a gift is taken back; `offline` when it is saved on this device and sent later. */
export function takenBack(what: TakeBack, offline = false): string {
  switch (what.kind) {
    case 'open':
      return offline ? 'Taken back on this device. Others will see it as open again once you are back online.' : 'Taken back. Others will see it as open again.'
    case 'more':
      return offline ? `Taken back on this device. ${moreLeft(what)} once you are back online.` : `Taken back. ${moreLeft(what)}.`
    case 'money':
      return offline ? `Taken back on this device. Your ${moneyText(what.amount)} comes off once you are back online.` : `Taken back. Your ${moneyText(what.amount)} no longer counts.`
    case 'gone':
    case 'not-counted':
      return offline ? 'Taken back on this device. It is sent once you are back online.' : 'Taken back.'
  }
}

/**
 * How long a gift may be on its way before the screen says it is not sent yet (its line, and the
 * line for all waiting gifts). A send usually ends sooner, also on a slow connection, and then
 * nothing is shown. It is longer than the wait before the first retry (2 seconds, counted from
 * the same moment) by the time a retry takes to be answered: a send that fails once and goes
 * out with its first retry shows nothing either.
 */
export const LATE_SEND_MS = 3000
/** How long the waiting line says "Sent." before it goes. */
export const SENT_SHOWN_MS = 2400

/** Said once when every gift that was reported as not sent yet has been sent after all. */
export const SENT_NOTE = 'Sent.'

/**
 * What is said once the waiting gifts have gone out. `others`: how many did, when a gift in the
 * same wait turned out not to count. Its own message has just said so by name, and a bare "Sent."
 * beside that could be read as being about it; none when every gift of the wait went out.
 */
export function sentNote(others = 0): string {
  return others === 0 ? SENT_NOTE : others === 1 ? 'Your other gift is sent.' : 'Your other gifts are sent.'
}

/** Today's date as YYYY-MM-DD on this device, to tell coming dates from past ones. */
export function todayIso(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * The lists inside a shared wishlist, in chip order: coming dates first (soonest first, today
 * included), then lists without a date, then past dates (most recent first). Stable otherwise.
 */
export function orderHighlights(highlights: readonly GiverHighlight[], today: string): GiverHighlight[] {
  const rank = (h: GiverHighlight) => (h.eventDate === undefined ? 1 : h.eventDate >= today ? 0 : 2)
  return [...highlights].sort((a, b) => {
    const r = rank(a) - rank(b)
    if (r !== 0 || !a.eventDate || !b.eventDate || a.eventDate === b.eventDate) return r
    const soonerFirst = a.eventDate < b.eventDate ? -1 : 1
    return rank(a) === 2 ? -soonerFirst : soonerFirst
  })
}

/**
 * What to tell a giver after a claim action: the success message only when other devices would
 * accept and count it (the outcome is worked out with their rules), otherwise what happened.
 */
/** Every action reached a relay and other devices will count it. */
export function isCounted(results: readonly ClaimActionResult[]): boolean {
  return results.length > 0 && results.every((r) => r.result.ok && r.outcome.kind === 'counted')
}

/**
 * What went wrong with one action as other devices will see it, or nothing when it counts. With
 * the wish's `title` the message names it: it can arrive late (back online), while the giver is
 * looking at another card.
 */
export function outcomeProblem(outcome: ClaimOutcome, title?: string): string | undefined {
  if (outcome.kind === 'rejected') {
    return outcome.reason === 'future'
      ? "Others cannot see this: fix this device's clock and try again."
      : 'Others cannot see this. Please try again.'
  }
  if (outcome.kind === 'not-counted') {
    if (outcome.reason === 'taken') {
      return title ? `Someone else got ${title} first, so yours does not count.` : 'Someone else got there first, so yours does not count. You can take it back.'
    }
    if (outcome.reason === 'currency') return title ? `Your amount for ${title} is in another currency, so it does not count.` : 'Your amount is in another currency, so it does not count.'
    return title ? `${title} is no longer on the list, so yours does not count.` : 'This wish is no longer on the list, so it does not count.'
  }
  return undefined
}

/**
 * What an action means once it has been judged, leaving sending aside: the first problem, or
 * `success`. Whether it was sent is said separately (`NOT_SENT_NOTE`, `SENT_NOTE`), so a late
 * answer from the sync servers never takes back what the giver was told.
 */
export function claimResultMessage(results: readonly ClaimActionResult[], success: string, title?: string): string {
  for (const { outcome } of results) {
    const problem = outcomeProblem(outcome, title)
    if (problem) return problem
  }
  return success
}

export function whoName(row: Pick<ClaimRow, 'mine' | 'nickname'>): string {
  return row.mine ? 'You' : (row.nickname ?? 'Someone')
}

/** One claim in words. `wanted` is how many of the wish are wanted: with several, the line says how many of them this claim is for. */
export function describeRow(row: ClaimRow, wanted = 1): string {
  const who = whoName(row)
  if (row.kind === 'full') {
    const what = wanted > 1 || row.quantity > 1 ? `${row.quantity} of these` : 'this'
    if (row.status === 'purchased') return `${who} bought ${what}`
    return `${who} ${row.mine ? 'are' : 'is'} getting ${what}`
  }
  const amount = row.amount ? moneyText(row.amount) : 'an amount'
  return `${who} chipped in ${amount}${row.status === 'purchased' ? ' (paid)' : ''}`
}

export interface PillState {
  status: Status
  label: string
  /** The claim of mine the pill is about ("You're getting this", "You bought this"). */
  mine?: string
}

/**
 * The status pill for a wish card, or null when the wish is still open to givers (available or
 * partly covered): an ordinary state carries no pill. Names the giver when one person is behind
 * the state, so a single "is getting this" claim needs no extra line; for a wish wanted several
 * times it also says how many ("You're getting all 3", "Someone is getting both"), which is what
 * the giver goes shopping by.
 */
export function giverStatus(item: ItemPayload, state: ItemState): PillState | null {
  if (state.rows.some((r) => r.mine && r.conflict)) return { status: 'conflict', label: 'Not counted' }
  // Several wanted and one person behind all of them: the pill says how many, since no line does.
  const these = item.quantity > 2 ? `all ${item.quantity}` : item.quantity === 2 ? 'both' : 'this'
  const granted = state.rows.filter((r) => r.kind === 'full' && !r.conflict)
  const allMine = granted.length > 0 && granted.every((r) => r.mine)
  const one = allMine ? granted[0] : granted.length === 1 ? granted[0] : undefined
  switch (state.status) {
    case 'available':
    case 'partial':
      return null
    case 'funded':
      return { status: 'funded', label: 'Covered' }
    case 'purchased':
      return { status: 'purchased', label: one ? `${whoName(one)} bought ${these}` : 'Bought', ...(one?.mine ? { mine: one.claimId } : {}) }
    case 'claimed':
      if (!one) return { status: 'claimed', label: 'All taken care of' }
      return one.mine ? { status: 'claimed', label: `You're getting ${these}`, mine: one.claimId } : { status: 'claimed', label: `${whoName(one)} is getting ${these}` }
  }
}

/**
 * Whether a claim row needs its own line of text. A single full claim is already named by the
 * status pill, so only pledges (an amount), claims for several, conflicts and claims outside
 * the counted ones get a line. One giver getting all of a wish wanted several times is named by
 * the pill too ("Someone is getting all 3"), so that line would only repeat it.
 */
export function rowNeedsText(row: ClaimRow, item: ItemPayload, state: ItemState): boolean {
  if (row.kind === 'pledge' || row.conflict || row.currencyMismatch) return true
  const granted = state.rows.filter((r) => r.kind === 'full' && !r.conflict)
  if (granted.length === 1 && granted[0] === row && row.quantity >= item.quantity) return false
  return item.quantity > 1 || granted.length > 1
}

export interface Funding {
  /** Share of the target that is covered, 0..1 (drives the dots). */
  value: number
  /** Text alternative for the progressbar: "20% covered, $199.00 left". */
  text: string
  /** Start of the line under the bar: a whole-number percentage such as "20%". */
  percent: string
  /** End of the line: "$199.00 left", or "Covered" when nothing is needed any more. */
  rest: string
  /** Separate note for pledges beyond the price ("$50.00 more than needed"), else null. */
  surplus: string | null
}

/**
 * Whole-number percentage of `target` that `covered` makes up, for display. Rounds down, so
 * 99.6% reads 99 and only a fully covered target reads 100; any amount above zero reads at
 * least 1. An unusable target or a negative or non-finite amount reads 0.
 */
export function coveredPercent(covered: number, target: number): number {
  if (!Number.isFinite(covered) || !Number.isFinite(target) || target <= 0 || covered <= 0) return 0
  if (covered >= target) return 100
  return Math.min(99, Math.max(1, Math.floor((covered / target) * 100)))
}

/** Funding progress for a wish, or null when funding is not shown. */
export function fundingProgress(item: ItemPayload, state: ItemState): Funding | null {
  if (!state.target || state.target.amount <= 0) return null
  if (!item.allowContributions && state.pledgeCount === 0) return null
  const remaining = Math.max(0, state.remainingAmount ?? 0)
  const covered = Math.max(0, state.target.amount - remaining)
  const currency = state.target.currency
  const pct = coveredPercent(covered, state.target.amount)
  const percent = `${pct}%`
  const left = remaining > 0 ? `${moneyText({ amount: remaining, currency })} left` : null
  return {
    value: covered / state.target.amount,
    text: left ? `${percent} covered, ${left}` : `${percent} covered`,
    percent,
    rest: left ?? 'Covered',
    surplus: remaining === 0 && state.surplus > 0 ? `${moneyText({ amount: state.surplus, currency })} more than needed` : null,
  }
}

export function actionErrorMessage(e: unknown): string {
  if (isHippoError(e, 'item-unavailable')) return 'Someone else got this first, or it left the list. Pick another wish.'
  if (isHippoError(e, 'contributions-disabled')) return 'This wish takes no new contributions. You can lower yours or take it back.'
  if (isHippoError(e, 'list-unpublished')) return 'This list is no longer shared.'
  if (isHippoError(e, 'not-my-claim')) return 'You can only change your own gifts.'
  if (isHippoError(e, 'invalid-input')) {
    if (/pledges/.test(e.message)) return 'Friends already chipped in. Use "Cover the rest" instead.'
    return 'That amount or number does not work.'
  }
  return 'Something went wrong. Please try again.'
}

/**
 * After a new gift was refused because the wish is no longer open (someone else got there first,
 * or it left the list): what changed, from the session's view of the wish now (undefined when it
 * is no longer on the list). The sheet closes, so the card behind shows the same.
 */
export function unavailableMessage(title: string, mode: 'claim' | 'pledge' | 'cover', now: GiverItemView | undefined): string {
  if (!now) return `${title} is no longer on the list. Pick another wish.`
  if (now.state.pledgeCount === 0) {
    const left = now.state.remainingQuantity
    if (left === 0) return `Someone else is getting ${title}. Pick another wish.`
    if (mode === 'claim') return `Someone else got some of ${title}. ${left} still wanted.`
  }
  return `${title} is already covered. Pick another wish.`
}

/**
 * What "Cover the rest" says when it is done. The sheet named an amount; if someone chipped in
 * while it was open, the rest is another amount, and `last` is what was covered in the end.
 */
export function coveredMessage(title: string, last?: Money): string {
  return last ? `You are covering the last ${moneyText(last)} of ${title}.` : `${title} is now covered.`
}

/** The wish a request is about, so focus can return to its card when the sheet closes. */
export function requestItemId(r: SheetRequest): string | undefined {
  if ('view' in r) return r.view.item.id
  if (r.mode === 'withdraw') return r.itemId
  return undefined
}

/** The id of a wish card's heading, the focus target after an action on that wish. */
export function itemHeadingId(itemId: string): string {
  return `item-${itemId}`
}
