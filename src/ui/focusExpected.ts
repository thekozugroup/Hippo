// Whether a screen is about to put focus on a control that took a pressed one's place. Kept apart
// from `focusReplacement.ts`, which only screens that load later use: the app's shell reads this.
let expectedUntil = 0

/**
 * A control is about to stand where a pressed one was (`focusReplacement` will be called for it
 * within `ms`): until then, focus that fell to the page is not parked on the page's heading
 * (`FocusKeeper`, which looks again when the time is over). Without this the heading has focus
 * for a frame between the two, and a screen reader may begin to read it.
 */
export function expectReplacement(ms: number): void {
  expectedUntil = performance.now() + ms
}

/** How much longer a replacement is expected, in milliseconds (0: none is). */
export function replacementExpected(): number {
  return Math.max(0, expectedUntil - performance.now())
}
