// A scroll the app makes itself (to the top of a new screen, to a wish that was just added, back
// to where a screen was) is not the person reading on. What reacts to scrolling as a sign of
// reading (the floating action, which steps aside) asks here first.

/** How long after the app's call its scroll events may still arrive. */
const APP_SCROLL_MS = 300

let until = 0

/** Call right before the app scrolls the page. */
export function appScrolls(): void {
  until = performance.now() + APP_SCROLL_MS
}

/** Whether a scroll seen now is the app's own. */
export function scrolledByApp(): boolean {
  return performance.now() < until
}
