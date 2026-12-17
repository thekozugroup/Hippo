// A control that was pressed goes away with what it did (a share button once the list is shared,
// "Stop sharing" once sharing is stopped), and focus would fall to the page. The rule for where
// it goes is here once, for every screen that replaces a pressed control.
import { expectReplacement, focusIsPutOnPage } from './focusExpected.ts'
import { lastInput } from './lastInput.ts'

/**
 * Whether focus is on nothing: on the page itself because what had it left, or on a control in
 * a part that is leaving (`inert`: the browser takes focus from it when it next draws, so it is
 * as good as gone). Focus the person put on the page (a click on its text, while the control
 * that had focus was still there) is not on nothing: it is theirs, however long a send that
 * was under way then takes.
 */
export function focusOnNothing(): boolean {
  const active = document.activeElement
  if (focusIsPutOnPage()) return false
  return !active || active === document.body || active.closest('[inert]') !== null
}

/**
 * As the page changes (in the commit that takes a pressed control away, or in a change that
 * follows it): puts focus on what stands in its place (`find`) at once, while focus is on
 * nothing and no sheet is open, and tells the page's heading that it has come (`within` ms:
 * for that long the heading does not take focus that falls to the page, which matters where
 * the control cannot take focus yet and is asked again a frame later). Not a frame later: a
 * screen reader would start on the page in between. The page is not scrolled for it.
 */
export function takeFocusFromNothing(find: () => HTMLElement | null | undefined, within: number): void {
  if (document.querySelector('dialog[open]') !== null || !focusOnNothing()) return
  const target = find()
  if (!target) return
  expectReplacement(within)
  target.focus({ preventScroll: true })
}

/**
 * Focuses `target`, the control that now stands where the pressed one was, unless the person has
 * put focus somewhere of their own. Focus is free to move while it is on nothing (the page), on
 * the heading where the app parked it there (not where a press of the person's own put it
 * there: `focusIsPutOnPage`; it is not in the Tab order), or on an element `also` accepts. The page is never moved by the focus itself; for someone using the
 * keyboard, a target outside the window is then brought in the shortest way.
 *
 * Returns false when focus was not free, and nothing was done.
 */
export function focusReplacement(target: HTMLElement | null | undefined, also?: (active: Element) => boolean): boolean {
  const active = document.activeElement
  const free = focusOnNothing() || (active !== null && ((active.tagName === 'H1' && !focusIsPutOnPage()) || also?.(active) === true))
  if (!free) return false
  if (!target) return true
  target.focus({ preventScroll: true })
  if (lastInput() !== 'pointer') {
    const box = target.getBoundingClientRect()
    if (box.top < 0 || box.bottom > window.innerHeight) target.scrollIntoView({ block: 'nearest' })
  }
  return true
}
