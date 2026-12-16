/**
 * Setup tasks seen as not done yet in this visit to the app. A task's tick plays once, when the
 * task is found done after it was seen undone here (it was finished on this screen or on another
 * one): Home is opened many times, and a tick that plays on every visit would say nothing. A task
 * that is already done the first time it is seen, or that was done before the app opened, is old news.
 */
export const seen: { open: Set<string> } = { open: new Set() }

/** Starts a new visit: nothing has been seen yet. For tests, which share this module between cases. */
export function forgetSeen(): void {
  seen.open = new Set()
}
