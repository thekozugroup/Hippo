import type { ClaimRow, GiverItemView, GiverListSession } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { claimFeedback, type SentWatch } from './claimFeedback.ts'
import { actionErrorMessage, takeBackOf, takenBack } from './giverText.ts'
import { useTurn } from './useTurn.ts'

/**
 * Whether "Take back" on this gift needs no question: one of a wish, said but not bought yet (or
 * a gift that does not count anyway). The card's own "I'll get this" undoes it with one press, so
 * the press is the action, as it was for the claim. A gift that was bought, several of a wish and
 * an amount of money cannot be put back with one press, so those ask first, in the sheet.
 */
export function takesBackAtOnce(row: ClaimRow | undefined): row is ClaimRow {
  if (!row || !row.mine) return false
  return row.conflict || (row.kind === 'full' && row.quantity <= 1 && row.status === 'reserved')
}

/** My gift `claimId` on a wish still on the list, as the list shows it now. */
export function myRow(items: readonly GiverItemView[], itemId: string | undefined, claimId: string): ClaimRow | undefined {
  return items.find((v) => v.item.id === itemId)?.state.rows.find((r) => r.mine && r.claimId === claimId)
}

/**
 * "Take back" as one press (see `takesBackAtOnce`). `onSettled` runs once the card shows the
 * outcome, so focus can move to the wish: the button that was pressed is gone by then.
 */
export function useTakeBack(session: GiverListSession, sent: SentWatch, onSettled: (itemId: string) => void): (claimId: string, itemId: string) => Promise<void> {
  const notify = useNotify()
  const begin = useTurn()

  return async (claimId, itemId) => {
    const done = begin()
    if (!done) return
    // What is said goes by the gift as it is at the press: a gift that did not count leaves the
    // wish with whoever has it, and one of several leaves a wish that was open all along, so
    // neither is "open again".
    const items = session.getSnapshot().items
    const what = takeBackOf(myRow(items, itemId, claimId), items.find((v) => v.item.id === itemId)?.state)
    const fb = claimFeedback({
      ok: takenBack(what),
      offline: takenBack(what, true),
      notify,
      sent,
      first: (message, _counted, plain) => {
        done()
        onSettled(itemId)
        // The card shows the outcome (open again, or whose it is): a toast is for what it cannot say.
        notify(message, { quiet: plain })
      },
    })
    try {
      fb.finish([await session.withdraw(claimId, fb.local)])
    } catch (e) {
      if (!fb.failed(e)) notify(actionErrorMessage(e))
    } finally {
      done()
    }
  }
}
