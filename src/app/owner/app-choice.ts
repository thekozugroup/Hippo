// The Android app's first question on an owned site (PRD FR-34): "This is my Hippo" or "I'm here to
// see the list". Remembered on this device only; the owner choice leads to owner sign-in until the
// app is confirmed, the visitor choice to the site's front page.

const KEY = 'hippo:app-choice'
export type AppChoice = 'owner' | 'visitor'

export function appChoice(): AppChoice | undefined {
  try {
    const v = globalThis.localStorage?.getItem(KEY)
    return v === 'owner' || v === 'visitor' ? v : undefined
  } catch {
    return undefined
  }
}

export function setAppChoice(choice: AppChoice | undefined): void {
  try {
    if (choice) globalThis.localStorage?.setItem(KEY, choice)
    else globalThis.localStorage?.removeItem(KEY)
  } catch {
    // Storage unavailable: asked again next time.
  }
}
