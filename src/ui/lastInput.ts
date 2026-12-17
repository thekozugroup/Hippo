// The last way the person acted on the page: with a pointer (a finger, a mouse, a pen) or with
// the keyboard. Focus that the app moves goes by it: a ring, or a scroll that brings the focused
// part into view, is for someone who is using the keyboard.

let last: 'pointer' | 'keyboard' | null = null
// What was pressed last, and when: a message that answers the press keeps clear of it (`Toast`).
let pressed: { target: Element; at: number } | null = null
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (e) => {
      last = 'pointer'
      if (e.target instanceof Element) pressed = { target: e.target, at: Date.now() }
    },
    true,
  )
  document.addEventListener(
    'keydown',
    (e) => {
      // A shortcut held for something else is not a way of using the page.
      if (e.metaKey || e.ctrlKey || e.altKey) return
      last = 'keyboard'
      if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element) pressed = { target: e.target, at: Date.now() }
    },
    true,
  )
}

/** `null` until the first input. */
export function lastInput(): 'pointer' | 'keyboard' | null {
  return last
}

/**
 * The control that was pressed last (with a pointer, or with Enter or Space), if that was within
 * `withinMs` and it is still in the page: its whole row where it is a field with its label.
 */
export function lastPressed(withinMs: number): Element | null {
  if (!pressed || Date.now() - pressed.at > withinMs || !pressed.target.isConnected) return null
  return pressed.target.closest('label') ?? pressed.target.closest('button, a, input, select, textarea, summary, [role="switch"]')
}
