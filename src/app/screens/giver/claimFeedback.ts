// What a giver is told about one claim action, and when. The first message comes as soon as the
// action is saved and judged on this device; the sync servers answer later. From then on a
// message is only added when it says something new, and never takes back what was said:
//   online:  "You are getting Wool socks."
//   offline: "You are getting Wool socks." (said to screen readers; the screen's waiting line says,
//            and announces, that gifts are sent once back online, and the card says "Not sent yet")
// A gift that could not be sent says so where it is (its card, and the screen's line for gifts
// that are still waiting), so no message repeats it; once every such gift has gone out and the
// list has been read again, "Sent." once, in that same line, and only if the line was showing.
// A gift that stops counting, whenever that is learned, is said once by name, and never as "Sent.".

import { useEffect, useState } from 'react'
import type { ClaimActionResult, GiverListSession, GiverListView, OnLocalClaim } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { claimResultMessage, isCounted, NOT_SENT_NOTE, outcomeProblem, sentNote } from './giverText.ts'

/** One of my gifts on the list: whether other devices count it, and if not, why. */
export interface MyGift {
  id: string
  title: string
  lost: 'taken' | 'currency' | null
}

/** My gifts as the list shows them. */
export function myGifts({ items }: Pick<GiverListView, 'items'>): MyGift[] {
  return items.flatMap((v) =>
    v.state.rows.filter((r) => r.mine).map((r) => ({ id: r.claimId, title: v.item.title, lost: r.currencyMismatch ? ('currency' as const) : r.conflict ? ('taken' as const) : null })),
  )
}

/** Which of my gifts do not count: the one rule for the watch, the cards and the screen's line. */
export function lostGiftIds(view: Pick<GiverListView, 'items'>): string[] {
  return myGifts(view).flatMap((g) => (g.lost ? [g.id] : []))
}

// When the person last made or changed each gift, in this run of the app. A list that is opened
// again (from another screen, or as another view of the same wishlist) finds the gift waiting
// and cannot tell a send that began a second ago from one that has failed since yesterday; this
// can. Nothing is removed: an old entry says "long ago", which is what no entry says too.
const changedAt = new Map<string, number>()

/** How long ago, in ms, the person made or last changed this gift; `Infinity` when not in this run of the app. */
export function sinceChanged(claimId: string): number {
  const at = changedAt.get(claimId)
  return at === undefined ? Infinity : Math.max(0, Date.now() - at)
}

/**
 * What the screen keeps an eye on for my gifts after an action has ended: gifts the giver was told
 * are not sent yet ("Sent." is said once all of them have been), and gifts that stop counting
 * (someone else's turns out to have come first), which is said once per gift, by name.
 */
export interface SentWatch {
  /** Starts watching the claims that are still waiting to be sent. False when none of them is (they went out meanwhile). */
  watch: (claimIds: readonly string[]) => boolean
  /** These claims were sent (the action's own answer said so). */
  settle: (claimIds: readonly string[]) => void
  /** The giver is being told these gifts do not count. False when they were told already (say nothing more). */
  lost: (claimIds: readonly string[]) => boolean
  /** Says "Sent." where the screen says it. `others`: how many gifts went out, when another gift of the same wait did not count (`sentNote`). */
  saySent: (others?: number) => void
}

/** What the giver screen adds to a `SentWatch`, so "Sent." is only said when it is true. */
export interface SentWatchScreen {
  /**
   * Reads the list again from the sync servers. A send that was accepted says nothing about what
   * the servers held already: someone else's gift for the same wish may have reached them a
   * moment earlier, and then mine does not count. "Sent." waits for this read.
   */
  confirm?: () => Promise<unknown>
  /**
   * The gifts that have gone out and are not yet known to count (the read is under way): they
   * are no longer waiting, and "Sent." is not said yet. None once the read is over (also while
   * another gift still waits), and a gift found not to count leaves them at once.
   */
  hold?: (claimIds: readonly string[]) => void
  /**
   * The gifts the watch waits for (an action was told they are not sent, or the screen said so):
   * the screen says it of each of them, so that "Sent." never follows a wait nobody was shown.
   * A gift that does not count is never among them: the screen does not say it waits, and the
   * watch does not wait for it.
   */
  waits?: (claimIds: readonly string[]) => void
  /** Takes "Sent." back: every gift it was said for has turned out not to count. */
  unsay?: () => void
}

/**
 * A `SentWatch` over a session: `pending` reads the claim ids no sync server has accepted yet,
 * `gifts` my gifts as the list shows them, and `check` is called on every change of either.
 * `saySent` says "Sent." (the giver screen says it in its waiting line, which is where "not sent
 * yet" was said); without it, it is a message like any other.
 */
export function createSentWatch(
  pending: () => readonly string[],
  notify: (message: string) => void,
  gifts: () => readonly MyGift[] = () => [],
  saySent: (others?: number) => void = (others) => notify(sentNote(others)),
  { confirm, hold = () => undefined, waits = () => undefined, unsay = () => undefined }: SentWatchScreen = {},
): SentWatch & { check: () => void } {
  const waiting = new Set<string>()
  // The gifts that have gone out since "not sent yet" was said, until "Sent." is said for them,
  // and the gifts "Sent." was last said for.
  const batch = new Set<string>()
  let said = new Set<string>()
  let confirming = false
  // A gift went out after the read that is under way began: that read says nothing about it.
  let again = false
  // The gifts of this wait that turned out not to count. While one of them still does not when
  // the others have gone out, "Sent." says it is about the others. One that counts again by then
  // (the other giver took theirs back) is a gift like the rest.
  const fell = new Set<string>()
  // Gifts seen counting, and gifts the giver has been told do not count.
  const counted = new Set<string>()
  const told = new Set<string>()
  const lostNow = () => new Set(gifts().filter((g) => g.lost).map((g) => g.id))
  // What the screen was last told is held, so it is told only of a change.
  let holding = 0
  const holds = (ids: readonly string[]) => {
    if (holding === 0 && ids.length === 0) return
    holding = ids.length
    hold(ids)
  }
  // A gift that does not count is neither held nor waited for: it lost, and its own message
  // says so. Saying in the same moment that it is "not sent yet" would be false twice over, and
  // waiting for it would keep "Sent." from the gifts that did go out.
  const beaten = (id: string) => {
    if (batch.delete(id)) {
      fell.add(id)
      if (confirming) holds([...batch])
    }
    if (!waiting.delete(id)) return
    fell.add(id)
    waits([...waiting])
    // It was the last one waited for, and the gifts that went out before it have been read
    // again already (or are being): their "Sent." is due now.
    if (!confirming) finish()
  }
  const read = (confirm: () => Promise<unknown>) => {
    confirming = true
    again = false
    holds([...batch])
    void confirm()
      .catch(() => undefined)
      .then(finish)
  }
  const finish = () => {
    // Each gift gets a read that began after it went out: the one that just ended began before
    // some of them did. The gifts stay held meanwhile.
    if (again && batch.size > 0 && confirm) return read(confirm)
    again = false
    confirming = false
    holds([])
    // "Sent." is said once, for all of them: with a gift still waiting (one that began to wait
    // meanwhile too), when that one has gone out and been read.
    if (waiting.size > 0 || batch.size === 0) return
    // "Sent." is good news, and is not said for a gift that turned out not to count (its own
    // message says that).
    const lost = lostNow()
    const worth = [...batch].filter((id) => !lost.has(id))
    const others = worth.length < batch.size || [...fell].some((id) => lost.has(id)) ? worth.length : 0
    batch.clear()
    fell.clear()
    said = new Set(worth)
    if (worth.length > 0) saySent(others)
  }
  const cleared = (ids: Iterable<string>) => {
    let more = false
    for (const id of ids) {
      if (!waiting.delete(id)) continue
      batch.add(id)
      more = true
    }
    if (!more) return
    waits([...waiting])
    // A gift that went out while the others are being read again is held with them, and the
    // list is read once more for it before "Sent." is said.
    if (confirming) {
      again = true
      return holds([...batch])
    }
    // The read begins when a gift has gone out, also while others still wait: until it is over
    // the gift is held, so gifts that go out one after the other (as they do when the servers
    // are back) keep what is said of them until "Sent." ends it for all in one moment. Where
    // another gift goes on waiting for longer than the read takes, this one is let go then,
    // known to count: it is not said to wait for as long as some other gift does.
    if (!confirm) return finish()
    read(confirm)
  }
  const lost = (claimIds: readonly string[]) => {
    let news = false
    for (const id of claimIds) {
      news ||= !told.has(id)
      told.add(id)
      counted.delete(id)
      beaten(id)
    }
    return news
  }
  return {
    watch: (claimIds) => {
      const now = new Set(pending())
      const lost = lostNow()
      let any = false
      let more = false
      // A new wait: a gift that lost in an earlier one is not part of what is said of this one.
      if (waiting.size === 0 && batch.size === 0) fell.clear()
      for (const id of claimIds) {
        if (!now.has(id) || lost.has(id)) continue
        more ||= !waiting.has(id)
        waiting.add(id)
        any = true
      }
      if (more) waits([...waiting])
      return any
    },
    settle: (claimIds) => cleared(claimIds),
    lost,
    saySent,
    check: () => {
      // A gift that counted and no longer does: someone else's reached the sync servers with an
      // earlier date. The card changes without a press, so it is said here, once, by name. A gift
      // first seen not counting is told by the action that made it, or was so when the list opened.
      for (const g of gifts()) {
        if (!g.lost) {
          counted.add(g.id)
          told.delete(g.id)
          continue
        }
        beaten(g.id)
        // "Sent." is on the screen for this gift alone, and it does not count after all.
        if (said.delete(g.id) && said.size === 0) unsay()
        if (counted.has(g.id) && lost([g.id])) {
          const problem = outcomeProblem({ kind: 'not-counted', reason: g.lost }, g.title)
          if (problem) notify(problem)
        }
      }
      if (waiting.size === 0) return
      const now = new Set(pending())
      cleared([...waiting].filter((id) => !now.has(id)))
    },
  }
}

/** What the giver screen's waiting line needs from the watch (`SendingNote`). */
export interface SentSaid {
  /** How many times "Sent." was said. */
  said: number
  /** The last time: how many gifts it was said of, when another gift of the same wait did not count (`sentNote`); else none. */
  others: number
  /** How many times it was taken back while it showed. */
  unsaid: number
  /**
   * The gifts that have gone out while the list is read again: what the screen says of them
   * (the waiting line, "Not sent yet" on their cards) stays as it is until "Sent." or nothing follows.
   */
  held: readonly string[]
  /** The gifts the watch knows are not sent: the screen says so of each (`useNotSent`). */
  waiting: readonly string[]
}

/**
 * Before "Sent.": a moment for a gift that was sent just before mine and is still on its way to
 * the sync servers (after an outage everyone's gifts go out together), then the read, which may
 * take this long at most. The screen still says the gifts wait while this runs, and a server has
 * accepted them, so both are short. A gift that goes out while this runs gets both again once
 * this has ended, so its read too begins after it went out. After that the servers' acceptance is the word; a gift found
 * beaten later is said then, and "Sent." is taken away if it still shows.
 */
export const SETTLE_MS = 1000
export const CONFIRM_MS = 1500
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * The screen's `SentWatch`, fed by the session (the sheet closes long before a slow send ends),
 * and what the screen's waiting line shows of it (`SendingNote`).
 */
export function useSentWatch(session: GiverListSession): [SentWatch, SentSaid] {
  // The app's notify is one function for the app's lifetime (NotifyProvider), so the watch can keep it.
  const notify = useNotify()
  const [state, setState] = useState<SentSaid>({ said: 0, others: 0, unsaid: 0, held: [], waiting: [] })
  const [{ watch: sent, shown }] = useState(() => {
    // False once the screen has gone: nothing is read for a list nobody is looking at.
    let open = true
    const watch = createSentWatch(
      () => session.getSnapshot().pendingClaimIds,
      notify,
      () => myGifts(session.getSnapshot()),
      (others = 0) => setState((s) => ({ ...s, said: s.said + 1, others })),
      {
        confirm: async () => {
          await pause(SETTLE_MS)
          if (!open) return
          await Promise.race([session.refresh({ timeoutMs: CONFIRM_MS }), pause(CONFIRM_MS)])
        },
        hold: (held) => setState((s) => (s.held.length === 0 && held.length === 0 ? s : { ...s, held })),
        waits: (waiting) => setState((s) => (s.waiting.length === 0 && waiting.length === 0 ? s : { ...s, waiting })),
        unsay: () => setState((s) => ({ ...s, unsaid: s.unsaid + 1 })),
      },
    )
    // What counts when the screen opens is the starting point: nothing is said about it.
    watch.check()
    return { watch, shown: (now: boolean) => void (open = now) }
  })
  useEffect(() => {
    shown(true)
    const off = session.subscribe(sent.check)
    return () => {
      off()
      shown(false)
    }
  }, [session, sent, shown])
  return [sent, state]
}

export interface ClaimFeedbackOptions {
  /** What is true once the action counts: "You are getting Wool socks." */
  ok: string
  /** The wish the action is about, when it is about one: a problem then names it. */
  title?: string
  /** The first message when the browser is offline; by default `ok` and that it is sent later. */
  offline?: string
  /** Said when an error comes after the first message, if there is something true to say (else nothing). */
  afterError?: string
  /**
   * Shows the first message; the caller closes its sheet or ends its busy state here. `counted`:
   * other devices count it. `plain`: the message is the success and nothing else (or the success
   * saved while offline, which the card and the screen's waiting line say too), so a caller whose
   * card already shows the result only says it to screen readers.
   */
  first: (message: string, counted: boolean, plain: boolean) => void
  /** Every later message. */
  notify: (message: string) => void
  sent: SentWatch
  /** Whether the browser thinks it is online. */
  online?: () => boolean
}

export interface ClaimFeedback {
  /** Pass to the session's claim action: the first message, as soon as it is saved and judged here. */
  local: OnLocalClaim
  /** For an action without a local judgement (a nickname): saved here, so the first message is `ok`. */
  saved: () => void
  /** The action has ended with the sync servers' answer. */
  finish: (results: readonly ClaimActionResult[]) => void
  /** The action threw. False when nothing was said yet, so the caller shows the error where the giver is. */
  failed: (err: unknown) => boolean
}

const browserOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false

export function claimFeedback({ ok, title, offline, afterError, first, notify, sent, online = browserOnline }: ClaimFeedbackOptions): ClaimFeedback {
  // What the giver was told the action means (the success or a problem), and whether they were told it is not sent yet.
  let told: string | null = null
  let unsent = false
  // Whether the sent watch holds this action's gifts (it then says "Sent." when they go out).
  let watching = false
  const ids: string[] = []
  const say = (message: string, meaning: string, counted: boolean, plain = message === ok) => {
    told = meaning
    first(message, counted, plain)
  }
  return {
    local: ({ claim, outcome }) => {
      changedAt.set(claim.id, Date.now())
      if (told !== null) return
      ids.push(claim.id)
      const problem = outcomeProblem(outcome, title)
      if (problem) {
        if (outcome.kind === 'not-counted') sent.lost([claim.id])
        say(problem, problem, false)
      } else if (!online()) {
        unsent = true
        watching = sent.watch([claim.id])
        // Saved while offline with nothing else to say: the screen's line for gifts that wait says
        // (and announces) that they are sent once back online, and the card says "Not sent yet",
        // so the success is all there is to add, and this too is plain.
        say(offline ?? ok, ok, false, offline === undefined)
      } else say(ok, ok, outcome.kind === 'counted')
    },
    saved: () => {
      if (told === null) say(ok, ok, false)
    },
    finish: (results) => {
      for (const r of results) if (!ids.includes(r.claim.id)) ids.push(r.claim.id)
      const meaning = claimResultMessage(results, ok, title)
      const sentAll = results.every((r) => r.result.ok)
      // A gift that does not count is said once: here, unless the screen's watch has said it
      // already (it sees the card change the moment the other gift arrives).
      const losers = results.filter((r) => r.outcome.kind === 'not-counted').map((r) => r.claim.id)
      const news = losers.length === 0 || sent.lost(losers)
      if (told === null) {
        // Nothing was said yet (no local judgement came): say it all at once.
        if (!sentAll && sent.watch(ids)) {
          unsent = watching = true
          say(`${meaning} ${NOT_SENT_NOTE}`, meaning, false)
        } else say(meaning, meaning, isCounted(results))
        return
      }
      const changed = meaning !== told && news
      told = meaning
      if (sentAll) {
        // Told it was not sent: say once that it now is (the watch may have said so already).
        // Not for a gift that does not count: "Sent." would read as good news.
        if (unsent && watching) sent.settle(ids)
        else if (unsent && losers.length === 0) sent.saySent()
        if (changed) notify(meaning)
        return
      }
      // Not sent. A send that is refused is tried again within seconds, and usually goes out
      // then (a connection that dropped for a moment): nothing is said of it here. The card and
      // the screen's waiting line say it once the gift has waited as long as any gift may
      // (`useNotSent`), and "Sent." follows a wait that was said. Only a message that has
      // something else to say anyway adds it, and then card and line say it at once with it.
      if (!changed) return
      const waiting = sent.watch(ids)
      notify(waiting && !unsent ? `${meaning} ${NOT_SENT_NOTE}` : meaning)
    },
    failed: () => {
      if (told === null) return false
      // What can still fail after the first message is this device's storage once the gift was
      // sent, or (for a nickname) a later gift taking the new name. The gift as told stands, so
      // there is no error to show, only what did not happen, when there is such a thing.
      if (afterError) notify(afterError)
      return true
    },
  }
}
