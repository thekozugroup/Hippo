// A control that was pressed goes away with what it did (a share button once the list is shared,
// "Stop sharing" once sharing is stopped), and focus would fall to the page. The rule for where
// it goes is here once, for every screen that replaces a pressed control.
import { lastInput } from './lastInput.ts'

/**
 * Focuses `target`, the control that now stands where the pressed one was, unless the person has
 * put focus somewhere of their own. Focus is free to move while it is on nothing (the page), on
 * the heading (not in the Tab order: it holds focus only when the app parked it there), or on an
 * element `also` accepts. The page is never moved by the focus itself; for someone using the
 * keyboard, a target outside the window is then brought in the shortest way.
 *
 * Returns false when focus was not free, and nothing was done.
 */
/**
 * Whether focus is on nothing: on the page itself, or on a control in a part that is leaving
 * (`inert`: the browser takes focus from it when it next draws, so it is as good as gone).
 */
export function focusOnNothing(): boolean {
  const active = document.activeElement
  return !active || active === document.body || active.closest('[inert]') !== null
}

export function focusReplacement(target: HTMLElement | null | undefined, also?: (active: Element) => boolean): boolean {
  const active = document.activeElement
  const free = !active || focusOnNothing() || active.tagName === 'H1' || also?.(active) === true
  if (!free) return false
  if (!target) return true
  target.focus({ preventScroll: true })
  if (lastInput() !== 'pointer') {
    const box = target.getBoundingClientRect()
    if (box.top < 0 || box.bottom > window.innerHeight) target.scrollIntoView({ block: 'nearest' })
  }
  return true
}
