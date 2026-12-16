// Whether the app itself (its pages and code) is kept on this device, so that it opens with no
// connection. "Your data" says so, and must only say what is true where it is read.

import { useEffect, useState } from 'react'

/** `yes`: kept. `soon`: the browser is still saving it. `no`: this browser does not keep it. */
export type KeptOffline = 'yes' | 'soon' | 'no'

export function useKeptOffline(native: boolean): KeptOffline {
  // The Android app carries its own copy. A browser keeps one through a service worker.
  const workers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker
  const [kept, setKept] = useState<KeptOffline>(native || workers?.controller ? 'yes' : workers ? 'soon' : 'no')
  useEffect(() => {
    if (kept !== 'soon' || !workers) return
    let live = true
    // `ready` settles once a worker that has the whole app is active; never where none is registered.
    void workers.ready.then(
      () => {
        if (live) setKept('yes')
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [kept, workers])
  return kept
}

/** The "Offline" line on "Your data". */
export function offlineFact(kept: KeptOffline): string {
  if (kept === 'yes') return 'Hippo opens and works without a connection. What you share or sync is sent when you are back online.'
  if (kept === 'soon') return 'Hippo is still being saved on this device. After that it opens and works without a connection.'
  return 'This browser does not keep Hippo itself, so Hippo needs a connection to open. What you have made stays on this device.'
}
