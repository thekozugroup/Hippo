import { isHippoError, type GiverItemView, type GiverListSession } from '../../../core/index.ts'
import { useNotify } from '../../core/notify.ts'
import { haptic } from '../../native/index.ts'
import { claimFeedback, type SentWatch } from './claimFeedback.ts'
import { actionErrorMessage, unavailableMessage } from './giverText.ts'
import { useTurn } from './useTurn.ts'

/**
 * "I'll get this" on a wish with one left to get: there is nothing to choose, so the press is the
 * claim, and "Take back" on the card undoes it. (Several left, or an amount to give, is a choice,
 * and opens the sheet.) `onSettled` runs once the card shows the outcome, so focus can move to the
 * wish: the button that was pressed is gone by then.
 */
export function useClaimNow(session: GiverListSession, sent: SentWatch, onSettled: (itemId: string) => void): (view: GiverItemView) => Promise<void> {
  const notify = useNotify()
  const begin = useTurn()

  return async (view: GiverItemView) => {
    const done = begin()
    if (!done) return
    const { id, title } = view.item
    const fb = claimFeedback({
      ok: `You are getting ${title}.`,
      title,
      notify,
      sent,
      first: (message, counted, plain) => {
        done()
        onSettled(id)
        // The card says it (the pill, the check that draws): a toast is for what the card cannot say.
        notify(message, { quiet: plain })
        if (counted) haptic('confirm')
      },
    })
    try {
      fb.finish([await session.claim(id, 1, fb.local)])
    } catch (e) {
      if (fb.failed(e)) return
      if (isHippoError(e, 'item-unavailable')) {
        // Someone else got there first, or the wish left the list: the card already shows it.
        const now = session.getSnapshot().items.find((v) => v.item.id === id)
        onSettled(id)
        notify(unavailableMessage(title, 'claim', now))
      } else notify(actionErrorMessage(e))
    } finally {
      done()
    }
  }
}
