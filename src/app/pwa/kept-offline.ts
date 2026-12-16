// Whether the app itself (its pages and code) is kept on this device, so that it opens with no
// connection. "Your data" says so, and must only say what is true where it is read.

import { useEffect, useState, useSyncExternalStore } from 'react'

/** `yes`: kept. `soon`: the browser is still saving it. `no`: this browser does not keep it. */
export type KeptOffline = 'yes' | 'soon' | 'no'

/**
 * How long after Hippo asked the browser to keep it a browser that does has at least begun to.
 * With no registration by then, registering failed.
 */
export const REGISTERED_BY_MS = 10_000
/**
 * How long after the page loaded the question must have been asked. It is asked by code that
 * loads after the first screen, which takes a while on a slow connection; after this long it
 * did not load, and nothing is being saved.
 */
export const ASKED_BY_MS = 60_000

// When Hippo asked the browser to register its worker, and whether the browser refused.
let asked: { at: number; refused: boolean } | null = null
const watchers = new Set<() => void>()
const watchAsked = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

/** `UpdatePrompt` says when it asks the browser to keep the app, and again if the browser refuses. */
export function askedToKeep(refused = false): void {
  asked = { at: asked?.at ?? performance.now(), refused }
  for (const fn of watchers) fn()
}

/** For tests: nothing has been asked. */
export function forgetAsked(): void {
  asked = null
}

/** When the page finished loading (the browser registers nothing before that); 0 while it has not. */
function loadedAt(): number {
  if (document.readyState !== 'complete') return 0
  const [page] = typeof performance.getEntriesByType === 'function' ? (performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]) : []
  return page?.loadEventStart ?? 0
}

export function useKeptOffline(native: boolean): KeptOffline {
  // The Android app carries its own copy. A browser keeps one through a service worker.
  const workers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker
  const [kept, setKept] = useState<KeptOffline>(native || workers?.controller ? 'yes' : workers ? 'soon' : 'no')
  const waiting = !native && workers !== undefined && !workers.controller
  const ask = useSyncExternalStore(watchAsked, () => asked)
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
    // is being saved, and the line says that. It is not said early either: the wait counts from
    // when the browser was asked, which on a slow first load is long after the page began to load.
    const check = async () => {
      const registration = await workers.getRegistration().catch(() => undefined)
      const saving = registration !== undefined && (registration.installing ?? registration.waiting ?? registration.active) !== null
      if (live && !saving) setKept((now) => (now === 'soon' ? 'no' : now))
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(timer)
      if (document.readyState !== 'complete') return
      const due = ask?.refused ? 0 : ask ? Math.max(ask.at, loadedAt()) + REGISTERED_BY_MS : loadedAt() + ASKED_BY_MS
      timer = setTimeout(() => void check(), Math.max(0, due - performance.now()))
    }
    arm()
    window.addEventListener('load', arm)
    return () => {
      live = false
      clearTimeout(timer)
      window.removeEventListener('load', arm)
    }
  }, [waiting, workers, ask])
  return kept
}

/** The "Offline" line on "Your data". */
export function offlineFact(kept: KeptOffline): string {
  if (kept === 'yes') return 'Hippo opens and works without a connection. What you share or sync is sent when you are back online.'
  if (kept === 'soon') return 'Hippo is still being saved on this device. After that it opens and works without a connection.'
  return 'This browser does not keep Hippo itself, so Hippo needs a connection to open. What you have made stays on this device.'
}
