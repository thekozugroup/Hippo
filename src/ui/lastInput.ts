// The last way the person acted on the page: with a pointer (a finger, a mouse, a pen) or with
// the keyboard. Focus that the app moves goes by it: a ring, or a scroll that brings the focused
// part into view, is for someone who is using the keyboard.

let last: 'pointer' | 'keyboard' | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => (last = 'pointer'), true)
  document.addEventListener(
    'keydown',
    (e) => {
      // A shortcut held for something else is not a way of using the page.
      if (!e.metaKey && !e.ctrlKey && !e.altKey) last = 'keyboard'
    },
    true,
  )
}

/** `null` until the first input. */
export function lastInput(): 'pointer' | 'keyboard' | null {
  return last
}
