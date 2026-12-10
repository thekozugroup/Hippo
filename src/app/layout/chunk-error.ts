// A part of the app's code that did not load: the network dropped, or a new version was deployed
// and the old file is gone. React keeps a failed lazy component's error, and browsers may keep a
// failed module import, so trying the same render again fails the same way: only a reload helps.

const CHUNK_MESSAGES = [
  /Failed to fetch dynamically imported module/i, // Chromium
  /Importing a module script failed/i, // Safari
  /error loading dynamically imported module/i, // Firefox
  /Unable to preload CSS/i, // Vite's preload helper
  /Loading (CSS )?chunk [\w-]+ failed/i, // webpack-style names, from libraries
]

/** Whether an error means a piece of the app's code could not be loaded. */
export function isChunkLoadError(e: unknown): boolean {
  if (!(e instanceof Error)) return false
  if (e.name === 'ChunkLoadError' || e.name === 'CSSChunkLoadError') return true
  return CHUNK_MESSAGES.some((re) => re.test(e.message))
}
