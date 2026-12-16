import { useState } from 'react'
import type { ClaimRow, GiverListSession } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { haptic } from '../../native/index.ts'
import { claimFeedback, type SentWatch } from './claimFeedback.ts'
import { actionErrorMessage } from './giverText.ts'

/**
 * "Mark bought" and "Not bought yet" on one of my gifts. `marking` is the claim being marked: a
 * second press waits until the first is saved here (it is told then, and sending goes on behind it).
 */
export function useMarkPurchased(session: GiverListSession, sent: SentWatch): { marking: string | null; mark: (row: ClaimRow, purchased: boolean) => Promise<void> } {
  const notify = useNotify()
  const [marking, setMarking] = useState<string | null>(null)
  // Only this call's busy state is cleared: a later call may own it by then.
  const done = (claimId: string) => setMarking((m) => (m === claimId ? null : m))

  const mark = async (row: ClaimRow, purchased: boolean) => {
    if (marking) return
    setMarking(row.claimId)
    const fb = claimFeedback({
      ok: purchased ? 'Marked as bought.' : 'Marked as not bought yet.',
      notify,
      sent,
      first: (message, counted) => {
        done(row.claimId)
        notify(message)
        if (purchased && counted) haptic('confirm')
      },
    })
    try {
      fb.finish([await session.markPurchased(row.claimId, purchased, fb.local)])
    } catch (e) {
      if (!fb.failed(e)) notify(actionErrorMessage(e))
    } finally {
      done(row.claimId)
    }
  }

  return { marking, mark }
}
