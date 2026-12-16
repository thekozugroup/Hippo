// Background retry of owner-side sync (shared lists whose latest state no
// relay has accepted yet). Runs one pass at start, when the browser comes
// back online, when the page becomes visible, and on a backoff timer while
// anything is still pending. Passes never overlap, and events closer
// together than `minGapMs` are folded into one pass, so relays are not
// hammered (a browser that comes back online is not held up by a pass that
// began while it was offline: that pass could send nothing). A list that
// newly became pending gets a pass a moment later
// (`changed`), whoever made the change and whether or not they send it.
// While the person is on a page that shows something waiting (`hurry`), the
// passes follow each other at a steady short delay: the backoff is for an app
// left alone, not for someone who is watching for their link.

export interface RetryPass {
  /** True while something is still waiting for a relay. */
  pending: boolean
}

interface Listenable {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

export interface SyncRetryOptions {
  /** First timer delay after a pass that left something pending. */
  baseMs?: number
  /** Longest timer delay. */
  maxMs?: number
  /** Ignore event triggers this soon after the previous pass started. */
  minGapMs?: number
  /** How soon a pass follows `changed()`. */
  changeMs?: number
  /** The delay between passes while `hurry` holds. */
  quickMs?: number
  /** Event source for `online` (window). */
  target?: Listenable
  /** Event source for `visibilitychange` (document). */
  doc?: Listenable & { readonly visibilityState: DocumentVisibilityState }
  now?: () => number
  /** Whether the browser is online (`navigator.onLine`). */
  online?: () => boolean
}

export interface SyncRetry {
  /** Schedule a pass after the base delay (unless one is due already), e.g. after a local change failed to send. */
  nudge(): void
  /** Conditions changed (the Android app came back to the foreground): run a pass now, as for `online`. */
  resume(): void
  /**
   * Something is newly waiting for a relay: run a pass in a moment (changes a moment apart share
   * it). The moment lets whoever made the change send it first, and then the pass finds nothing to do.
   */
  changed(): void
  /**
   * Someone is looking at something that waits (a link's page is open): until the returned
   * function is called, a pass that leaves something pending is followed by the next one after
   * `quickMs`, with no backoff. A longer wait that is under way is cut to that; one with less
   * left is kept as it is.
   */
  hurry(): () => void
  stop(): void
}

export function startSyncRetry(run: () => Promise<RetryPass>, options: SyncRetryOptions = {}): SyncRetry {
  const baseMs = options.baseMs ?? 8_000
  const maxMs = options.maxMs ?? 5 * 60_000
  const minGapMs = options.minGapMs ?? 3_000
  const changeMs = options.changeMs ?? 2_000
  const quickMs = options.quickMs ?? 5_000
  const target = options.target ?? window
  const doc = options.doc ?? document
  const now = options.now ?? (() => Date.now())
  const online = options.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)

  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  /** When the pass that `timer` waits for is due. */
  let due = 0
  let changeTimer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let again = false
  let stopped = false
  let lastStart = -Infinity
  /** The last pass began while the browser was offline. */
  let lastOffline = false
  let hurried = 0

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  const schedule = () => {
    if (stopped || timer !== null) return
    const delay = hurried > 0 ? Math.min(quickMs, maxMs) : Math.min(maxMs, baseMs * 2 ** attempt)
    if (hurried === 0) attempt++
    due = now() + delay
    timer = setTimeout(() => {
      timer = null
      void pass()
    }, delay)
  }

  const pass = async (): Promise<void> => {
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = true
    lastStart = now()
    lastOffline = !online()
    clearTimer()
    let pending = true
    try {
      pending = (await run()).pending
    } catch {
      pending = true
    }
    running = false
    if (stopped) return
    if (again) {
      again = false
      void pass()
      return
    }
    if (pending) schedule()
    else attempt = 0
  }

  const onEvent = () => {
    if (now() - lastStart < minGapMs) return
    attempt = 0 // conditions changed: start the backoff over
    void pass()
  }
  // Back online after a pass that began offline: what waits is sent now, however short a while
  // ago that pass was (it is run again when it is still under way).
  const onOnline = () => {
    if (!lastOffline) return onEvent()
    attempt = 0
    void pass()
  }
  const onVisible = () => {
    if (doc.visibilityState === 'visible') onEvent()
  }

  target.addEventListener('online', onOnline)
  doc.addEventListener('visibilitychange', onVisible)
  void pass()

  return {
    resume: () => onEvent(),
    changed: () => {
      if (stopped || changeTimer !== null) return
      changeTimer = setTimeout(() => {
        changeTimer = null
        void pass()
      }, changeMs)
    },
    nudge: () => {
      // A change just failed to send: try again after the base delay (not at once, which would fail the same way).
      if (running || timer !== null) return
      attempt = 0
      schedule()
    },
    hurry: () => {
      let over = false
      hurried++
      // What is waiting out a longer delay is tried sooner (a wait with less left is kept: it is
      // never made longer); a pass under way schedules by itself.
      if (!stopped && !running && timer !== null && due - now() > quickMs) {
        clearTimer()
        schedule()
      }
      return () => {
        if (over) return
        over = true
        hurried--
      }
    },
    stop: () => {
      stopped = true
      clearTimer()
      if (changeTimer !== null) clearTimeout(changeTimer)
      changeTimer = null
      target.removeEventListener('online', onOnline)
      doc.removeEventListener('visibilitychange', onVisible)
    },
  }
}

/**
 * Tells `changed` when a list starts waiting for a relay. Feed it every state of the shared
 * lists: the first one is where things stand (what waits then is the start pass's work), and
 * after that a list counts when it waits and did not in the state before. A list that goes on
 * waiting (a send that keeps failing) is not news, so it never shortens the backoff.
 */
export function pendingWatch(changed: () => void): (lists: readonly { id: string; syncPending?: boolean }[]) => void {
  let waiting: ReadonlySet<string> | null = null
  return (lists) => {
    const now = new Set(lists.filter((l) => l.syncPending === true).map((l) => l.id))
    const before = waiting
    waiting = now
    if (before !== null && [...now].some((id) => !before.has(id))) changed()
  }
}

/** How long after a failed query the lists are watched again. */
export const WATCH_AGAIN_MS = 30_000

/**
 * Keeps `pendingWatch` fed from a live query of the shared lists (`subscribe` starts one). A
 * query that fails has ended, so the lists are watched again a while later (the database may be
 * back). What waited before the failure is remembered: a list that started waiting in between
 * is news when the query answers again.
 */
export function watchPending(
  subscribe: (observer: { next: (lists: readonly { id: string; syncPending?: boolean }[]) => void; error: () => void }) => unknown,
  changed: () => void,
): void {
  const next = pendingWatch(changed)
  const watch = () => void subscribe({ next, error: () => void setTimeout(watch, WATCH_AGAIN_MS) })
  watch()
}
