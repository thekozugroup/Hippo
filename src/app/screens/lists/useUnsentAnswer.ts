// How a change to a list that no server has yet is answered on the list's page. Kept apart from
// the page itself (`ListEditorScreen.tsx`), which only asks it what to say and when.
import { useCallback, useRef } from 'react'
import type { Core } from '../../../core/index.ts'
import { SAID_TOGETHER_MS, type NotifyOptions } from '../../core/notify.ts'

/** Said when the line about changes that wait goes because they are sent. */
export const REACHED = 'Your changes have reached friends.'

/** How long the words about a change that is not sent wait for the page to draw its line about that. */
const LINE_DRAWN_MS = 150

/**
 * Whether the line about changes that wait of one of these lists is whole in the window (the
 * line carries its list's id, `data-waiting-line`: a page can show two links, each with a line
 * of its own, and the one in view may be the other list's). It is drawn in a commit after the
 * send's result is known and unfolds from there, at its full size under a clip: it is looked
 * for as any part that comes with a result (`drawnInWindow`; there is none where a warning
 * stands in the link's place). A line inside a part that is folding away (the wishlist's part
 * of a list's page, closed by its switch) does not count: it will not be there to be read.
 */
export function waitingLineSeen(ids: readonly string[]): Promise<boolean> {
  return drawnInWindow(() => [...document.querySelectorAll<HTMLElement>('[data-waiting-line]')].filter((line) => ids.includes(line.dataset.waitingLine ?? '')))
}

/**
 * Whether one of the parts `find` gives is whole in the window. Such a part is drawn in a
 * commit after the send's result is known and unfolds from there, at its full size under a
 * clip: it is looked for frame by frame for a moment (`LINE_DRAWN_MS`), and where it is, is
 * read on the frame after it came.
 */
async function drawnInWindow(find: () => HTMLElement[]): Promise<boolean> {
  const frame = () =>
    new Promise<void>((resolve) => {
      // (No frame is drawn in a window in the background.)
      const t = window.setTimeout(resolve, 50)
      window.requestAnimationFrame(() => (window.clearTimeout(t), resolve()))
    })
  const until = Date.now() + LINE_DRAWN_MS
  const there = () => find().filter((part) => part.closest('[inert], [hidden]') === null)
  do await frame()
  while (there().length === 0 && Date.now() < until)
  await frame()
  // (Not a line in a part that is folding away: it is leaving the page, and says nothing soon.)
  return there().some((part) => {
    const box = part.getBoundingClientRect()
    return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight
  })
}

/**
 * How a change that no server has yet is answered, and how that answer ends.
 *
 * The line about changes that wait ("Some changes have not reached friends yet") says so where
 * the link is. Where that line is whole in the window, a toast with the same news beside it
 * would be the news twice, and the words are only said; where it is not, a toast shows them.
 * When the changes have reached friends the line goes, and so does a toast that still says
 * they have not (`takeUnsent`). A change that goes out within a moment of being said as not
 * sent is said once, as sent.
 */
export function useUnsentAnswer(db: Core['db'], say: (words: string, options?: NotifyOptions) => void) {
  // What was last said as "not sent" of a change, the lists it left waiting, and whether a
  // toast showed it. `sent`: what is said in its place where the change goes out a blink later.
  // `asSent`: it went out while the page was drawn, and was said as sent.
  const unsentSaid = useRef<{ words: string; sent: string; lists: Set<string>; toast: boolean; at: number; asSent: boolean } | null>(null)
  /**
   * Says `words` of a change that left some of these lists waiting, once the change is over and
   * the page shows that. `sent`: the words for the same change when it has gone out after all.
   */
  const sayUnsent = async (words: string, sent: string, listIds: readonly string[]): Promise<void> => {
    const stillWaiting = async () => (await db.sharedLists.bulkGet([...listIds])).flatMap((l) => (l?.syncPending ? [l.id] : []))
    const waiting = await stillWaiting()
    const seen = await waitingLineSeen(waiting)
    // The toast of the press before, where it said that press was not sent: it may say the
    // opposite of the control now, and goes when this press is answered without a toast. (A
    // toast about something else stays its time.)
    const before = unsentSaid.current
    const stale = before !== null && before.toast ? { replace: before.words } : {}
    // Sent while the page was drawn: "not sent" is not said of it any more.
    // (The line that came for it goes at the same moment, and says so in a sentence of its own
    // before or after these words: that one is not said beside them.)
    if (waiting.length > 0 && (await stillWaiting()).length === 0) {
      unsentSaid.current = { words, sent, lists: new Set(waiting), toast: false, at: Date.now(), asSent: true }
      return say(sent, { quiet: true, ...stale, unsay: REACHED })
    }
    unsentSaid.current = { words, sent, lists: new Set(waiting), toast: !seen, at: Date.now(), asSent: false }
    say(words, seen ? { quiet: true, ...stale } : undefined)
  }
  /**
   * A list's changes are with friends now, and "not sent" was last said of no other list that
   * still waits. `toast`: the words of the toast that said it, which is then over. `soon`: it
   * was said only a moment ago (`SAID_TOGETHER_MS`), so the good news is said in its place and
   * not after it: the words that were said, and the ones for the change gone out (`said`: those
   * were said already).
   */
  const takeUnsent = useCallback((id: string): { toast: string | null; soon: { unsent: string; sent: string; said: boolean } | null } => {
    const t = unsentSaid.current
    if (t === null || !t.lists.delete(id) || t.lists.size > 0) return { toast: null, soon: null }
    unsentSaid.current = null
    return { toast: t.toast ? t.words : null, soon: Date.now() - t.at < SAID_TOGETHER_MS ? { unsent: t.words, sent: t.sent, said: t.asSent } : null }
  }, [])
  return { sayUnsent, takeUnsent }
}
