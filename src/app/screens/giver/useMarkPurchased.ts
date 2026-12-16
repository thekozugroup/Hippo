import type { ClaimRow, GiverListSession } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { haptic } from '../../native/index.ts'
import { claimFeedback, type SentWatch } from './claimFeedback.ts'
import { actionErrorMessage } from './giverText.ts'
import { useTurn } from './useTurn.ts'

/**
 * "Mark bought" and "Mark not bought" on one of my gifts ("paid" for an amount chipped in). A press
 * made before the one before it is saved here does nothing; once it is saved and told, the next
 * press is taken, and sending goes on behind it.
 */
export function useMarkPurchased(session: GiverListSession, sent: SentWatch): (row: ClaimRow, purchased: boolean) => Promise<void> {
  const notify = useNotify()
  const begin = useTurn()

  return async (row: ClaimRow, purchased: boolean) => {
    const done = begin()
    if (!done) return
    const what = row.kind === 'pledge' ? 'paid' : 'bought'
    const fb = claimFeedback({
      ok: purchased ? `Marked as ${what}.` : `Marked as not ${what} yet.`,
      notify,
      sent,
      first: (message, counted, plain) => {
        done()
        // The card's pill or line changes with the press; the words are for screen readers.
        notify(message, { quiet: plain })
        if (purchased && counted) haptic('confirm')
      },
    })
    try {
      fb.finish([await session.markPurchased(row.claimId, purchased, fb.local)])
    } catch (e) {
      if (!fb.failed(e)) notify(actionErrorMessage(e))
    } finally {
      done()
    }
  }
}
