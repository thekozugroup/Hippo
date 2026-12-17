import 'fake-indexeddb/auto'
import '@testing-library/jest-dom/vitest'

// Each test is a fresh browser tab: tab-scoped state (unsaved form drafts) does not carry over.
afterEach(() => {
  try {
    globalThis.sessionStorage?.clear()
  } catch {
    // Not a browser environment.
  }
})

// jsdom does not scroll: its `scrollTo` only prints "not implemented" (a test that reads the call sets its own).
if (typeof window !== 'undefined') window.scrollTo = () => undefined

// The suite runs its files side by side, and a screen that reads from the device and sends can
// take over a second on a busy machine. A wait that is met returns at once, so this only gives
// a slow run the time it needs (the default is 1 s). The library is loaded here, after the
// `afterEach` above is set: it sets one of its own that takes the page down, and the two run
// last-set first, so a screen that stores a draft as it is taken down has done so before the
// tab's storage is cleared.
const { configure } = await import('@testing-library/react')
configure({ asyncUtilTimeout: 4000 })
