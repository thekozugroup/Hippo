import { useRef } from 'react'
import type { ClaimRow, GiverListSession } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { haptic } from '../../native/index.ts'
import { claimFeedback, type SentWatch } from './claimFeedback.ts'
import { actionErrorMessage } from './giverText.ts'

/**
 * "Mark bought" and "Not bought yet" on one of my gifts. A press made before the one before it
 * is saved here does nothing (a double press is one action); once it is saved and told, the next
 * press is taken, and sending goes on behind it.
 */
export function useMarkPurchased(session: GiverListSession, sent: SentWatch): (row: ClaimRow, purchased: boolean) => Promise<void> {
  const notify = useNotify()
  /** The call that is not saved yet, if any. */
  const saving = useRef<symbol | null>(null)

  return async (row: ClaimRow, purchased: boolean) => {
    if (saving.current) return
    const call = Symbol('mark')
    saving.current = call
    // Only this call's turn is ended: by the time its send is answered, a later call may be saving.
    const done = () => {
      if (saving.current === call) saving.current = null
    }
    const fb = claimFeedback({
      ok: purchased ? 'Marked as bought.' : 'Marked as not bought yet.',
      notify,
      sent,
      first: (message, counted) => {
        done()
        notify(message)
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
