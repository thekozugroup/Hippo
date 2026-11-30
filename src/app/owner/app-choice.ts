// The first visit on an owned site (PRD FR-32, FR-34): the welcome asks "See the list" or "Owner
// sign in" (in the Android app: "I'm here to see the list" or "This is my Hippo"). Remembered on this
// device only: the visitor choice everywhere, the owner choice in the app (it leads to owner sign-in
// until the app is confirmed). On the website "Owner sign in" is not remembered.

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
