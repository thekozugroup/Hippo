// Whether the app itself (its pages and code) is kept on this device, so that it opens with no
// connection. "Your data" says so, and must only say what is true where it is read.

import { useEffect, useState } from 'react'

/** `yes`: kept. `soon`: the browser is still saving it. `no`: this browser does not keep it. */
export type KeptOffline = 'yes' | 'soon' | 'no'

/**
 * How long after the page loaded a browser that keeps the app has at least begun to (the
 * registration is made as the page finishes loading). With none by then, registering failed.
 */
export const REGISTERED_BY_MS = 10_000

export function useKeptOffline(native: boolean): KeptOffline {
  // The Android app carries its own copy. A browser keeps one through a service worker.
  const workers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker
  const [kept, setKept] = useState<KeptOffline>(native || workers?.controller ? 'yes' : workers ? 'soon' : 'no')
  const waiting = !native && workers !== undefined && !workers.controller
  useEffect(() => {
    if (!waiting || !workers) return
    let live = true
    // `ready` settles once a worker that has the whole app is active; never where none is registered.
    void workers.ready.then(
      () => {
        if (live) setKept('yes')
      },
      () => undefined,
    )
    // So "still being saved" must not be all there is to go by: where the browser refused to
    // register a worker (storage blocked for the site, a private window in some browsers) nothing
    // is being saved, and the line says that.
    const check = async () => {
      const registration = await workers.getRegistration().catch(() => undefined)
      const saving = registration !== undefined && (registration.installing ?? registration.waiting ?? registration.active) !== null
      if (live && !saving) setKept((now) => (now === 'soon' ? 'no' : now))
    }
    const timer = setTimeout(() => void check(), Math.max(0, REGISTERED_BY_MS - performance.now()))
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [waiting, workers])
  return kept
}

/** The "Offline" line on "Your data". */
export function offlineFact(kept: KeptOffline): string {
  if (kept === 'yes') return 'Hippo opens and works without a connection. What you share or sync is sent when you are back online.'
  if (kept === 'soon') return 'Hippo is still being saved on this device. After that it opens and works without a connection.'
  return 'This browser does not keep Hippo itself, so Hippo needs a connection to open. What you have made stays on this device.'
}
