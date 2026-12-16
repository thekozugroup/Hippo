import { useEffect, useState } from 'react'
import type { GiverListSession, GiverListView } from '../../../core/index.ts'
import { lostGiftIds, sinceChanged, useSentWatch, type SentSaid, type SentWatch } from './claimFeedback.ts'
import { LATE_SEND_MS } from './giverText.ts'
import { useNotSent, type NotSent } from './useNotSent.ts'

/** Everything the giver screen knows and says about my gifts being sent. */
export interface Sending {
  /** Handed to every claim action: it reports to it what it was told. */
  sent: SentWatch
  /** What the screen's line shows of "Sent." (`SendingNote`). */
  said: SentSaid
  /** The gifts that say "Not sent yet", on their cards and in the screen's line. */
  notSent: NotSent
  /**
   * The connection banner says the wait in the line's place (`SendingNote`'s `elsewhere`): while
   * the sync servers are not reached, and for the moment after, in which the gifts go out.
   */
  banner: boolean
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
  const held = said.held
  const banner = useBannerSpoke(
    view?.status === 'offline',
    saidToWait.length > 0,
    saidToWait.some((id) => !held.includes(id)),
  )
  return { sent, said, notSent, banner }
}

/**
 * While the sync servers are not reached at all, the connection banner says so and the line is
 * not shown beside it. When they are reached again the gifts go out in that moment, so the line
 * does not come then to say they are not sent yet, a second before "Sent.": the banner's word
 * stands until the gifts have gone out, or until one has still not after `LATE_SEND_MS` (the
 * line says it then). The same moment a gift gets when the browser comes back online
 * (`useNotSent`). `waits`: a gift is said to wait. `unsent`: one of them has yet to go out; the
 * others are held while the list is read again, however long that takes, and are not what the
 * moment is counted for.
 */
function useBannerSpoke(offline: boolean, waits: boolean, unsent: boolean): boolean {
  const [spoke, setSpoke] = useState(offline)
  if (offline && !spoke) setSpoke(true)
  // Nothing waits any more: there is nothing left that the banner spoke for.
  if (!offline && !waits && spoke) setSpoke(false)
  useEffect(() => {
    if (offline || !spoke || !unsent) return
    const t = setTimeout(() => setSpoke(false), LATE_SEND_MS)
    return () => clearTimeout(t)
  }, [offline, spoke, unsent])
  return spoke
}

/**
 * Whether the screen's line says the wait although the banner would (`banner`, above): the
 * banner is not in the window (the giver has scrolled down to the wishes), so nothing in view
 * would say that a gift waits. Decided while the servers are not reached. In the moment after, in
 * which the gifts go out, it stays as it was, so the line that said the wait also says its end.
 */
export function useLineForBanner(banner: boolean, offline: boolean, bannerSeen: boolean): boolean {
  const [byLine, setByLine] = useState(false)
  const now = !banner ? false : offline ? !bannerSeen : byLine
  if (now !== byLine) setByLine(now)
  return now
}
