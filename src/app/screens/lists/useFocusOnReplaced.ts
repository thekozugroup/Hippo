import { useLayoutEffect, useRef, type RefObject } from 'react'
import { expectReplacement } from '../../../ui/focusExpected.ts'
import { focusOnNothing, focusReplacement } from '../../../ui/focusReplacement.ts'

const WATCH_MS = 1000
const sheetOpen = () => document.querySelector('dialog[open]') !== null

/**
 * A button that was pressed goes away with what it did ("Stop sharing" once sharing is stopped,
 * "Make a new link" when no server took the new one), and focus would fall to the page's
 * heading. It goes to the control that now stands for that link (`selector`, inside `area`),
 * unless the person has put focus somewhere else. `gone`: turns true with the change this page
 * made (never for one made in another tab), in the commit that shows it: a send that is under
 * way keeps the page as it was, button and all, however long it takes (`useShownStatus`).
 */
export function useFocusOnReplaced(area: RefObject<HTMLElement | null>, gone: boolean, selector: string): void {
  const was = useRef(gone)
  // Until when the hand-over is watched for: a second after the change.
  const watched = useRef(0)
  // (Layout effects: the heading is told not to take focus before the frame in which it would.)
  useLayoutEffect(() => {
    const before = was.current
    was.current = gone
    if (before || !gone) return
    expectReplacement(WATCH_MS)
    const until = performance.now() + WATCH_MS
    watched.current = until
    const target = () => area.current?.querySelector<HTMLElement>(selector)
    // (Focus is taken in this commit, below. Bringing the control into the window for someone
    // using the keyboard waits a frame, for the page to settle.)
    let settled = false
    let id = 0
    const tick = () => {
      // The sheet that asked first is still closing: focus cannot leave it yet. And once it has
      // closed it hands focus back to the button that opened it, which is gone, so focus falls
      // to the page: it is watched for that long, and taken from there whenever it is. (Focus
      // the person has put somewhere is not free, and is left alone.)
      if (!sheetOpen()) {
        const now = target()
        focusReplacement(now, settled ? undefined : (el) => el === now)
        settled = true
      }
      if (performance.now() < until) id = window.requestAnimationFrame(tick)
    }
    id = window.requestAnimationFrame(tick)
    // The pressed button can also go a little later, in a change of another part of the page
    // (the part that held it folds away, and is taken out when it has). Focus is taken as the
    // page changes, while it is on nothing, and not a frame later: a screen reader would start
    // on the page in between.
    const watch =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            if (performance.now() >= until) return watch?.disconnect()
            if (sheetOpen()) return
            if (!focusOnNothing()) return
            const now = target()
            if (!now) return
            expectReplacement(WATCH_MS)
            now.focus({ preventScroll: true })
          })
        : null
    watch?.observe(document.body, { childList: true, subtree: true })
    return () => {
      window.cancelAnimationFrame(id)
      watch?.disconnect()
    }
  }, [area, gone, selector])
  // In the commit that takes the button away, while focus is on nothing, and in this part's
  // later commits while the hand-over is watched for.
  useLayoutEffect(() => {
    if (performance.now() >= watched.current || sheetOpen() || !focusOnNothing()) return
    const now = area.current?.querySelector<HTMLElement>(selector)
    if (!now) return
    expectReplacement(WATCH_MS)
    now.focus({ preventScroll: true })
  })
}
