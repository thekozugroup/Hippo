// Re-sync published lists after local edits (FR-12: items are linked, not
// copied). Runs in the background; the local change is already saved, and
// core flags the list so the background retry (core.ts) sends it later if
// no relay accepts it now.

import { syncList, syncListsForItem, type Core, type SyncReport } from '../../core/index.ts'
import { nudgeSyncRetry } from '../core/core.ts'

/**
 * What is said when a change is saved on the device and no sync server has it yet. The reason
 * is the browser being offline, or the servers, as on a list's page. `said`: what the action's
 * own toast said ("Deleted Mug."): it is said again with the news, in one toast, so the first
 * is not replaced by the second before it could be read.
 */
export function unsentNote(said = 'Saved here.'): string {
  return `${said} ${typeof navigator !== 'undefined' && navigator.onLine === false ? 'Friends see the change once you are back online.' : 'Not sent to friends yet. Hippo keeps trying.'}`
}

function settle(p: Promise<SyncReport[]>, notify: (m: string) => void, said?: string): void {
  const unsent = () => {
    nudgeSyncRetry()
    notify(unsentNote(said))
  }
  p.then((reports) => {
    if (reports.some((r) => !r.ok)) unsent()
  }, unsent)
}

/** Sends the shared lists a wish is on, after a change to it. `said`: see `unsentNote`. */
export function resyncItem(core: Core, itemId: string, notify: (m: string) => void, said?: string): void {
  settle(syncListsForItem(core, itemId), notify, said)
}

export function resyncLists(core: Core, listIds: readonly string[], notify: (m: string) => void, said?: string): void {
  if (listIds.length === 0) return
  settle(Promise.all(listIds.map((id) => syncList(core, id))), notify, said)
}
