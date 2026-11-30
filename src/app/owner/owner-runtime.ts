// Keeps the owner's published events current on this device (loaded on demand by owner-boot.ts):
// the site's front page and the passkey lockers (core/owner/owner-sync.ts). A pass runs at start,
// after local changes (coalesced: a list shared, the front page choice, the owner's name, a new
// passkey or recovery code), when the browser comes back online or the page becomes visible, and on
// the usual backoff timer while something is waiting for a relay. Passes never overlap.

import Dexie from 'dexie'
import type { Core } from '../../core/index.ts'
import { runOwnerSync } from '../../core/owner/owner-sync.ts'
import { startSyncRetry, type SyncRetry } from '../lib/sync-retry.ts'

let retry: SyncRetry | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let chain: Promise<unknown> = Promise.resolve()
let owner: Core | null = null

/** One pass after every earlier one has finished. */
function queued(core: Core): Promise<{ pending: boolean }> {
  const run = chain.then(() => runOwnerSync(core))
  chain = run.catch(() => undefined)
  return run.then((r) => ({ pending: r.pending }), () => ({ pending: true }))
}

export function startOwnerRuntime(core: Core): void {
  if (retry) {
    retry.resume()
    return
  }
  owner = core
  retry = startSyncRetry(() => queued(core))
  const prefix = `idb://${core.db.name}/`
  Dexie.on('storagemutated', (parts: Record<string, unknown>) => {
    if (!Object.keys(parts).some((k) => k.startsWith(`${prefix}sharedLists`) || k.startsWith(`${prefix}settings`))) return
    if (timer) return
    // Coalesce a burst of changes into one pass; a pass that leaves something unsent hands over to
    // the backoff timer.
    timer = setTimeout(() => {
      timer = null
      void queued(core).then((r) => {
        if (r.pending) retry?.nudge()
      })
    }, 1500)
  })
}

/** One pass now (after adding a passkey, for example). Resolves true when nothing is left waiting. */
export async function ownerSyncNow(core: Core = owner as Core): Promise<boolean> {
  return !(await queued(core)).pending
}
