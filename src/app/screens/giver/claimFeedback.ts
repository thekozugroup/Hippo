// What a giver is told about one claim action, and when. The first message comes as soon as the
// action is saved and judged on this device; the sync servers answer later. From then on a
// message is only added when it says something new, and never takes back what was said:
//   online:  "You are getting Wool socks."
//   offline: "You are getting Wool socks. Saved on this device and sent when you are back online."
//            (said to screen readers; on screen the card and the waiting line say it)
// A gift that could not be sent says so where it is (its card, and the screen's line for gifts
// that are still waiting), so no message repeats it; once every such gift has gone out, "Sent." once.

import { useEffect, useState } from 'react'
import type { ClaimActionResult, GiverListSession, OnLocalClaim } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { claimResultMessage, isCounted, NOT_SENT_NOTE, offlineSavedMessage, outcomeProblem, SENT_NOTE } from './giverText.ts'

/** Gifts the giver was told are not sent yet; "Sent." is said once all of them have been. */
export interface SentWatch {
  /** Starts watching the claims that are still waiting to be sent. False when none of them is (they went out meanwhile). */
  watch: (claimIds: readonly string[]) => boolean
  /** These claims were sent (the action's own answer said so). */
  settle: (claimIds: readonly string[]) => void
}

/**
 * A `SentWatch` over a session's pending claims: `pending` reads the claim ids no sync server has
 * accepted yet, `check` is called on every change of them.
 */
export function createSentWatch(pending: () => readonly string[], notify: (message: string) => void): SentWatch & { check: () => void } {
  const waiting = new Set<string>()
  const cleared = (ids: Iterable<string>) => {
    let any = false
    for (const id of ids) any = waiting.delete(id) || any
    if (any && waiting.size === 0) notify(SENT_NOTE)
  }
  return {
    watch: (claimIds) => {
      const now = new Set(pending())
      let any = false
      for (const id of claimIds) {
        if (!now.has(id)) continue
        waiting.add(id)
        any = true
      }
      return any
    },
    settle: (claimIds) => cleared(claimIds),
    check: () => {
      if (waiting.size === 0) return
      const now = new Set(pending())
      cleared([...waiting].filter((id) => !now.has(id)))
    },
  }
}

/** The screen's `SentWatch`, fed by the session (the sheet closes long before a slow send ends). */
export function useSentWatch(session: GiverListSession): SentWatch {
  // The app's notify is one function for the app's lifetime (NotifyProvider), so the watch can keep it.
  const notify = useNotify()
  const [sent] = useState(() => createSentWatch(() => session.getSnapshot().pendingClaimIds, notify))
  useEffect(() => session.subscribe(sent.check), [session, sent])
  return sent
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
      if (told !== null) return
      ids.push(claim.id)
      const problem = outcomeProblem(outcome, title)
      if (problem) say(problem, problem, false)
      else if (!online()) {
        unsent = true
        watching = sent.watch([claim.id])
        // Saved while offline with nothing else to say: the gift's card ("Not sent yet") and the
        // screen's line for gifts that wait say the same, so this too is plain.
        say(offline ?? offlineSavedMessage(ok), ok, false, offline === undefined)
      } else say(ok, ok, outcome.kind === 'counted')
    },
    saved: () => {
      if (told === null) say(ok, ok, false)
    },
    finish: (results) => {
      for (const r of results) if (!ids.includes(r.claim.id)) ids.push(r.claim.id)
      const meaning = claimResultMessage(results, ok, title)
      const sentAll = results.every((r) => r.result.ok)
      if (told === null) {
        // Nothing was said yet (no local judgement came): say it all at once.
        if (!sentAll && sent.watch(ids)) {
          unsent = watching = true
          say(`${meaning} ${NOT_SENT_NOTE}`, meaning, false)
        } else say(meaning, meaning, isCounted(results))
        return
      }
      const changed = meaning !== told
      told = meaning
      if (sentAll) {
        // Told it was not sent: say once that it now is (the watch may have said so already).
        if (unsent && watching) sent.settle(ids)
        else if (unsent) notify(SENT_NOTE)
        if (changed) notify(meaning)
        return
      }
      // Not sent. The card and the screen's waiting line say so; a message adds it only when it has
      // something else to say anyway. Either way "Sent." follows once the gift has gone out.
      const waiting = sent.watch(ids)
      watching ||= waiting
      const tellUnsent = waiting && !unsent
      unsent ||= waiting
      if (changed) notify(tellUnsent ? `${meaning} ${NOT_SENT_NOTE}` : meaning)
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
