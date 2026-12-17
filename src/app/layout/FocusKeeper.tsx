import { useEffect } from 'react'
import { focusPutOnPage, replacementExpected } from '../../ui/focusExpected.ts'

/** What a press can be meant for: a press on one of these is not a press on the page's text. */
const CONTROLS = 'button, a[href], input, select, textarea, summary, label, [role="button"], [tabindex]'

/**
 * When the screen replaces the element that had focus without a route change (a loading state
 * becoming the content, a button that disappears once pressed), focus would fall to the page itself.
 * Then it goes to the screen's heading. Focus the person put somewhere (a field, a click on the page)
 * is never moved: this acts only when the focused element left the page and nothing else took focus.
 * A click on the page's text takes focus from a control that is still there and could have kept
 * it: from then on focus is where the person put it, and that control leaving later moves nothing.
 * The screens that hand focus to a control that replaces a pressed one are told the same
 * (`focusPutOnPage`): a send that ends later does not take that focus either.
 */
export function FocusKeeper() {
  useEffect(() => {
    let last: Element | null = null
    // Whether the last press was on a control (a browser that gives a pressed button no focus
    // takes it from a field then: the person pressed the button, not the page).
    let onControl = false
    const onIn = (e: FocusEvent) => {
      last = e.target instanceof Element ? e.target : null
      focusPutOnPage(false)
    }
    const onDown = (e: PointerEvent) => {
      onControl = e.target instanceof Element && e.target.closest(CONTROLS) !== null
      if (onControl) focusPutOnPage(false)
    }
    // Focus left a control for nothing (no `focusin` follows). Looked at once the change of
    // focus is over: the control is still on the page and could hold focus (it is not in a part
    // that is going, and not turned off), and focus is on the page, so the person moved it.
    const onOut = (e: FocusEvent) => {
      const from = e.target
      if (e.relatedTarget !== null || !(from instanceof Element) || from !== last) return
      window.setTimeout(() => {
        if (last !== from || !from.isConnected || document.activeElement !== document.body) return
        // (A sheet that has closed took its buttons with it: focus did not leave them for the page.)
        if (from.closest('[inert], [hidden], dialog:not([open])') !== null || from.matches(':disabled') || from.checkVisibility?.() === false) return
        last = null
        if (!onControl) focusPutOnPage(true)
      }, 0)
    }
    let frame = 0
    let later = 0
    const check = () => {
      frame = 0
      const active = document.activeElement
      if (active && active !== document.body) return
      if (!last || last.isConnected) return
      if (document.querySelector('dialog[open]')) return
      // The screen is about to put focus on what took the control's place: looked at again
      // when it has had its time.
      const wait = replacementExpected()
      if (wait > 0) {
        window.clearTimeout(later)
        later = window.setTimeout(() => {
          if (!frame) frame = window.requestAnimationFrame(check)
        }, wait + 20)
        return
      }
      last = null
      document.querySelector<HTMLElement>('main h1, h1')?.focus({ preventScroll: true })
    }
    const observer = new MutationObserver(() => {
      if (!frame) frame = window.requestAnimationFrame(check)
    })
    document.addEventListener('focusin', onIn, true)
    document.addEventListener('focusout', onOut, true)
    document.addEventListener('pointerdown', onDown, true)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => {
      document.removeEventListener('focusin', onIn, true)
      document.removeEventListener('focusout', onOut, true)
      document.removeEventListener('pointerdown', onDown, true)
      focusPutOnPage(false)
      observer.disconnect()
      window.clearTimeout(later)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])
  return null
}
