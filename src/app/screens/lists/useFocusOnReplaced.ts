import { useLayoutEffect, useRef, type RefObject } from 'react'
import { expectReplacement } from '../../../ui/focusExpected.ts'
import { focusReplacement } from '../../../ui/focusReplacement.ts'

/**
 * A button that was pressed goes away with what it did ("Stop sharing" once sharing is stopped,
 * "Make a new link" when no server took the new one), and focus would fall to the page's
 * heading. It goes to the control that now stands for that link (`selector`, inside `area`),
 * unless the person has put focus somewhere else. `gone`: turns true with the change this page
 * made (never for one made in another tab).
 */
export function useFocusOnReplaced(area: RefObject<HTMLElement | null>, gone: boolean, selector: string): void {
  const was = useRef(gone)
  // (A layout effect: the heading is told not to take focus before the frame in which it would.)
  useLayoutEffect(() => {
    const before = was.current
    was.current = gone
    if (before || !gone) return
    const WATCH_MS = 1000
    expectReplacement(WATCH_MS)
    const until = performance.now() + WATCH_MS
    const target = () => area.current?.querySelector<HTMLElement>(selector)
    const sheetOpen = () => document.querySelector('dialog[open]') !== null
    // In the commit that takes the button away, while focus is on nothing. (Bringing the control
    // into the window for someone using the keyboard waits a frame, for the page to settle.)
    const active = document.activeElement
    const first = !sheetOpen() && (!active || active === document.body) ? target() : undefined
    first?.focus({ preventScroll: true })
    let settled = first === undefined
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
    return () => window.cancelAnimationFrame(id)
  }, [area, gone, selector])
}
