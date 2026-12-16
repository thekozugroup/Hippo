// The single Core instance for the running app. `applyRelayOverrideFromUrl`
// must run before `createCore`, so both happen here, once.

import { liveQuery } from 'dexie'
import { applyRelayOverrideFromUrl, createCore, TimeSync, type Core } from '../../core/index.ts'
import { startSyncRetry, type SyncRetry } from '../lib/sync-retry.ts'
import { siteAddress } from '../lib/site-address.ts'
import { clockFetch, isNativeApp, siteFileFetcher } from '../native/index.ts'
import { bootAccount, resumeAccount } from './account.ts'
import { applySiteOverrideFromUrl } from '../screens/account/address.ts'
import { applyOwnerOverrideFromUrl, refreshOwnerFromSite } from '../owner/site-owner.ts'
import { bootOwner } from '../owner/owner-boot.ts'

let instance: Core | null = null
let retry: SyncRetry | null = null
let timeSync: TimeSync | null = null

/** Measure again when the app comes back to the foreground, at most this often. */
const VISIBLE_REFRESH_MS = 5 * 60 * 1000

function localStore(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * The corrected clock: the `Date` header of a HEAD request to the app's own address (the host that
 * serves Hippo, never a third party). Measured at start, every 30 minutes, when the page becomes
 * visible again, and when the device clock jumps. Inside the Android app the page's own origin has no
 * server, so the request goes to the public website through native HTTP; without an answer the
 * device clock is used, as on the website.
 */
function startTimeSync(): TimeSync {
  const nativeFetch = clockFetch()
  const site = siteAddress()
  const sync =
    nativeFetch && site
      ? new TimeSync({ url: site, fetch: nativeFetch, storage: localStore() })
      : new TimeSync({ url: new URL('./', window.location.href), storage: localStore() })
  void sync.ready()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void sync.refreshIfOlderThan(VISIBLE_REFRESH_MS)
  })
  window.addEventListener('online', () => void sync.refresh())
  return sync
}

export function getAppCore(): Core {
  if (!instance) {
    applyRelayOverrideFromUrl(window.location.href)
    applySiteOverrideFromUrl(window.location.href)
    applyOwnerOverrideFromUrl(window.location.href)
    timeSync = startTimeSync()
    const core = createCore({ clock: timeSync })
    instance = core
    // Finish sending list changes, unpublishes and link cut-offs that no relay
    // has accepted yet: at start, when back online, when the page becomes
    // visible, and on a backoff timer while anything is pending.
    // Lists with rules follow the wishlist; once at start (a change may have been cut short), then
    // after every change. Sending loads with the first pass, outside the first screen's code.
    const sending = import('../../core/services/owner-lists.ts')
    const reconciled = import('../../core/services/list-rules.ts').then((m) => m.reconcileLists(core.db, core.now())).catch(() => [])
    retry = startSyncRetry(async () => {
      await reconciled
      return (await sending).retryPendingSync(core)
    })
    // A list that starts waiting by any route (a list made on a shared wishlist, a change that
    // came from another device) is sent a moment later, whether or not a screen sends it itself.
    let waiting: ReadonlySet<string> | null = null
    liveQuery(() => core.db.sharedLists.toArray()).subscribe({
      next: (lists) => {
        const now = new Set(lists.filter((l) => l.syncPending === true).map((l) => l.id))
        // What waits at start is the first pass's work.
        const fresh = waiting !== null && [...now].some((id) => !waiting?.has(id))
        waiting = now
        if (fresh) retry?.changed()
      },
      error: () => undefined,
    })
    // Once at start: what the relays hold for the shared wishlist may differ from what this device
    // would publish (a device on 0.2.2 sent it without the lists inside it); then it is sent again.
    void reconciled
      .then(async () => (await sending).refreshMainList(core))
      .then((pending) => {
        if (pending) retry?.resume()
      })
      .catch(() => undefined)
    // Your Hippo account: loads its sync engine only on a signed-in device.
    bootAccount(core)
    // The site's owner: keeps the front page and the passkey lockers current, on a device with a site key.
    bootOwner(core)
  }
  return instance
}

/**
 * The Android app came back to the foreground (its WebView may not report it as a visibility
 * change): retry pending sync and measure the clock again if the last answer is old.
 */
export function appResumed(): void {
  if (!isNativeApp()) return
  retry?.resume()
  resumeAccount()
  void timeSync?.refreshIfOlderThan(VISIBLE_REFRESH_MS)
  // The site may have been claimed or redeployed meanwhile: read its owner again if the answer is
  // more than a few minutes old (every screen follows at once, no restart).
  void refreshOwnerFromSite(siteFileFetcher(), Date.now(), false, 10 * 60 * 1000)
}

/** Asks the background retry to run soon, e.g. after a change could not be sent. No-op in tests that pass their own core. */
export function nudgeSyncRetry(): void {
  retry?.nudge()
}
