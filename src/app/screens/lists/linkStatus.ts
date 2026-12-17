import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { oldLinkStaysOn, stopStaysUnsent, type SharedList } from '../../../core/index.ts'
import { useCore } from '../../core/context.ts'
import { useHeld } from '../../lib/useHeld.ts'
import type { SyncSummary } from '../../lib/format.ts'
import type { FeedbackKind } from './SyncFeedback.tsx'
import { isMainList } from '../../../core/index.ts'
import type { Actions, SendResult } from './useEditorActions.ts'

/** A page's two links: the wishlist's (which opens this list too), and the list's own. */
export type LinkPart = 'main' | 'own'

/** The link that a list's part of a page is about. */
export function partOfList(list: SharedList): LinkPart {
  return isMainList(list) ? 'main' : 'own'
}

/** The action under way on this list's link, by its label (`sendOf`): none when it is on the page's other link. */
export function sendOn(list: SharedList, actions: Pick<Actions, 'sendOf'>): string | null {
  return actions.sendOf(partOfList(list))
}

/** How long changes may be on their way before the page says they have not reached friends yet. */
const SYNC_NOTE_MS = 2000

/**
 * A link no server has taken yet (`linkPending`: a first send, or a new link) is shown as "Not
 * shared yet". Not while "Make a new link" is being sent for this link, and not in the moment after a server
 * took it, when the answer is known and the list has not been read again yet.
 */
export function linkWaits(list: SharedList, actions: Pick<Actions, 'sendOf' | 'linkSent'>): boolean {
  return list.linkPending === true && sendOn(list, actions) !== 'rotate' && !linkTaken(list, actions)
}

/** The last send of this list's link was taken by a server. */
export function linkTaken(list: SharedList, actions: Pick<Actions, 'linkSent'>): boolean {
  return actions.linkSent?.id === list.id && actions.linkSent.ok
}

/**
 * The list is saved as shared, or as stopped, before that has been sent. While the send is under
 * way the page stays as it was, with its button busy: "has not heard back from the sync servers"
 * is only said once a send has failed, never of one that is on its way; what a share brings (the
 * link, the buttons to stop it) comes when it has ended; and "Share again" is not offered while
 * "Stop sharing" is still being sent (a press on it would be refused). Returns the status to show.
 */
export function useShownStatus(list: SharedList, actions: Pick<Actions, 'sendOf'>): SharedList['status'] {
  const send = sendOn(list, actions)
  const [settled, setSettled] = useState(list.status)
  const held = send === 'publish' || send === 'unpublish'
  if (!held && settled !== list.status) setSettled(list.status)
  return held ? settled : list.status
}

/** Whether the link a list had before "Make a new link" is still on (`oldLinkStaysOn`). */
export function useOldLinkOn(list: SharedList): boolean {
  const { db } = useCore()
  return useLiveQuery(() => oldLinkStaysOn(db, list.id), [db, list.id, list.linkPending]) === true
}

/**
 * Whether a warning stands in this link's place ("Not shared yet"), and of which kind: the link
 * waits for a server (`linkWaits`), for the first time or as a new link while the old one is
 * still on (`oldOn`). A warning stays until all of that send is out: the list's own event is
 * taken first, and the wishes on it a moment or a pass later. A link shown in between would
 * open a list with wishes missing, and the line about changes that wait would speak of changes
 * nobody made. Every part of the page that goes by the warning asks here (the link's part, and
 * "Manage", which offers nothing beside "Try again"). `status`: the status the page shows.
 */
export function useLinkWarning(list: SharedList, actions: Pick<Actions, 'sendOf' | 'linkSent'>, status: SharedList['status']): { warns: 'share' | 'new-link' | false; oldOn: boolean } {
  const oldOn = useOldLinkOn(list)
  const linkWaiting = linkWaits(list, actions) && status === 'published'
  const restWaits = status === 'published' && list.syncPending === true && sendOn(list, actions) !== 'rotate' && !linkTaken(list, actions)
  const [kept, setKept] = useState<'share' | 'new-link' | false>(false)
  const warns = linkWaiting ? (oldOn ? 'new-link' : 'share') : kept !== false && restWaits ? kept : false
  if (warns !== kept) setKept(warns)
  return { warns, oldOn }
}

/** Said of a send that no server has answered: true of servers that are away and of slow ones. */
export const NOT_HEARD = 'Hippo has not heard back from the sync servers yet.'

/**
 * Whether a stop of this list's link has reached no server yet (`stopStaysUnsent`): friends who
 * have the link still open the list. `status`: the status the page shows.
 */
export function useStopUnsent(list: SharedList, status: SharedList['status']): boolean {
  const { db } = useCore()
  const known = useLiveQuery(() => stopStaysUnsent(db, list.id), [db, list.id, list.status, list.syncPending])
  // Until the device has answered, what the list itself says of its sends stands in.
  return status === 'unpublished' && (known ?? list.syncPending === true)
}

/**
 * Whether what the page says of a link stays while this send of it is under way: "Sharing
 * stopped." under a "Share again", and the last result under a link that is being stopped.
 */
export function keepsResult(send: string | null, said: FeedbackKind): boolean {
  return (send === 'publish' && said === 'stopped') || send === 'unpublish'
}

/**
 * Whether the line about changes that wait shows under a link.
 *
 * A change is usually sent within a moment: the line is for a wait, not for every change. It
 * comes once a change has waited `SYNC_NOTE_MS` with no send under way, or at once when a
 * change's send has ended and the change still waits, or with the press of a change made
 * offline. From then on it stays for as long as
 * something waits, also while the next change is tried: it does not come and go with a press.
 */
export function useWaitingLine(list: SharedList, actions: Actions): boolean {
  // (A send of this link says its own words. A send of the page's other link is not about
  // these changes: the line stays, and the button that was pressed does not move for it.)
  const pending = list.syncPending === true && sendOn(list, actions) === null
  // (`waitNow`: a change made offline. Its send is still under way and will not get through.)
  const unsent = pending && (actions.waitNow.includes(list.id) || (!actions.updating && actions.changeUnsent.includes(list.id)))
  const due = useHeld(pending && !actions.updating, SYNC_NOTE_MS) || unsent
  const [kept, setKept] = useState(false)
  if (kept !== (pending && (kept || due))) setKept(pending && (kept || due))
  const { forgetUnsent } = actions
  const stillWaits = list.syncPending === true
  useEffect(() => {
    if (!stillWaits) forgetUnsent(list.id)
  }, [stillWaits, forgetUnsent, list.id])
  return pending && (kept || due)
}

/** A "not sent yet" result goes away once the background retry has sent everything. */
export function resultShown(list: SharedList, summary: SyncSummary | null): summary is SyncSummary {
  return summary !== null && !(summary.accepted === 0 && !summary.empty && !list.syncPending && !list.linkPending)
}

const resultNumbers = new WeakMap<SyncSummary, number>()
let resultCount = 0

/**
 * What a link's part shows of a send: nothing, that a new link is going out, or a result
 * (`summary`: the one to show, if any). Each result is a stage of its own: one that takes the
 * place of another may be taller (a line of words in place of a banner), and what follows moves
 * for that as for a result that comes. `send`: the action under way on this link (`sendOf`).
 */
export function sendStage(list: SharedList, summary: SyncSummary | null, send: string | null): string {
  if (send === 'rotate') return 'rotating'
  if (!resultShown(list, summary)) return 'none'
  if (!resultNumbers.has(summary)) resultNumbers.set(summary, ++resultCount)
  return `result ${resultNumbers.get(summary)}`
}

/**
 * Whether a link's part shows the result of its last send (and not the words of one that is
 * under way). The result is said when the send is over, in the render that shows what it
 * brought. Until then "Sharing stopped." stays under a "Share again" that is being sent (see
 * `run`). `over`: the result was shown as a warning that has gone by itself, and is not shown
 * again. `send`: the action under way on this link (a send of the other link takes nothing away here).
 */
export function resultSaid(list: SharedList, result: SendResult, over: boolean, send: string | null): boolean {
  if (send !== null && !keepsResult(send, result.kind)) return false
  return !over && resultShown(list, result.summary)
}

/** Whether a page has anything to offer under "Manage" for this link (`LinkManagement`). */
export function useManageShown(list: SharedList, actions: Actions): boolean {
  const status = useShownStatus(list, actions)
  const stopUnsent = useStopUnsent(list, status)
  const { warns } = useLinkWarning(list, actions, status)
  // A link no server has yet has nothing to stop or replace, and a stop that no server has is
  // not over: "Try again", where the link is, is the one thing to do. That holds for as long as
  // the warning is in the link's place, also once the list's own event is out and its wishes wait.
  return status !== 'draft' && !linkWaits(list, actions) && warns === false && !stopUnsent
}
