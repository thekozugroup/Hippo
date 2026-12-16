import { useEffect } from 'react'
import type { GiverListSession, GiverListView } from '../../../core/index.ts'
import { lostGiftIds, sinceChanged, useSentWatch, type SentSaid, type SentWatch } from './claimFeedback.ts'
import { useNotSent, type NotSent } from './useNotSent.ts'

/** Everything the giver screen knows and says about my gifts being sent. */
export interface Sending {
  /** Handed to every claim action: it reports to it what it was told. */
  sent: SentWatch
  /** What the screen's line shows of "Sent." (`SendingNote`). */
  said: SentSaid
  /** The gifts that say "Not sent yet", on their cards and in the screen's line. */
  notSent: NotSent
}

const NONE: readonly string[] = []

/**
 * The watch over my gifts (`useSentWatch`) and the one answer to which of them say they wait
 * (`useNotSent`), tied together: what the watch holds and waits for decides what is said, and
 * every gift that is said to wait is watched from then on, however its action ends, so the line
 * that said the wait says its end.
 *
 * It goes by the list as it is now, also under a sheet. And it belongs to the list's session,
 * not to one view of it: the switch from one list inside a wishlist to the whole wishlist shows
 * other cards, and what is said of a gift on its way stays as it was.
 */
export function useSending(session: GiverListSession, view: GiverListView | null): Sending {
  const [sent, said] = useSentWatch(session)
  const notSent = useNotSent(view?.pendingClaimIds ?? NONE, {
    opened: view !== null && view.meta !== null,
    held: said.held,
    told: said.waiting,
    lost: view ? lostGiftIds(view) : NONE,
    age: sinceChanged,
  })
  const saidToWait = notSent.claimIds
  useEffect(() => {
    if (saidToWait.length > 0) sent.watch(saidToWait)
  }, [sent, saidToWait])
  return { sent, said, notSent }
}
