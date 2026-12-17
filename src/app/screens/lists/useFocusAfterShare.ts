import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { focusReplacement, takeFocusFromNothing } from '../../../ui/focusReplacement.ts'

/** How long the control that replaces a share button may take to come once the share is sent. */
const REPLACED_WITHIN_MS = 500

const replacement = (area: RefObject<HTMLElement | null>, pending: boolean) => area.current?.querySelector<HTMLElement>(pending ? '[data-share-retry]' : '[data-share-copy]')
/**
 * Whichever of the two is in the link's part now. The part shows the link (or "Try again") as
 * soon as it knows of the share, which can be a commit before the page reads the shared list
 * from the device: what is in the part is asked, not what the page was last told.
 */
const replacementThere = (area: RefObject<HTMLElement | null>) => area.current?.querySelector<HTMLElement>('[data-share-copy], [data-share-retry]')

/**
 * A share button disappears once its list is shared: focus moves to what replaces it, the link's
 * "Copy link" or, where no server took the link, "Try again" (`pending`), unless the person has
 * put focus somewhere of their own. Returns what the share is made through: the hand-over is
 * watched for from its start, and is off again where the share fails before the list is shared.
 *
 * The hand-over is over once that control has focus. What happens to focus when "Try again"
 * later turns into the link by itself is not this hook's: it goes on to "Copy link" only where
 * it was still on "Try again" (`useLinkWords`). Focus the person has put on the page meanwhile
 * (a click on its text) is never taken from there.
 */
export function useFocusAfterShare(area: RefObject<HTMLElement | null>, send: string | null, published: boolean, pending: boolean): <T>(share: () => Promise<T>) => Promise<T> {
  const armed = useRef(false)
  // The button can go in a commit of the link's own part of the page, with no render of this
  // one. While a share is watched for, focus is taken as the page changes, while it is on
  // nothing: before a frame is drawn in which a screen reader would start on the page.
  const watch = useRef<MutationObserver | null>(null)
  const disarm = () => {
    armed.current = false
    watch.current?.disconnect()
    watch.current = null
  }
  useEffect(
    () => () => {
      watch.current?.disconnect()
      watch.current = null
    },
    [],
  )
  const take = () => {
    if (armed.current) takeFocusFromNothing(() => replacementThere(area), REPLACED_WITHIN_MS)
  }
  // At once, in the commit that takes the button away, whichever that is. That commit can come
  // before the send is marked as over (the list is shared on this device first), so it is not
  // waited for. (Bringing the control into the window for the keyboard waits a frame, below.)
  useLayoutEffect(take)
  useEffect(() => {
    if (!armed.current || send !== null || !published) return
    const id = window.requestAnimationFrame(() => {
      const target = replacement(area, pending)
      // (Focus on the control this hook put it on a frame ago may move: into the window.)
      const free = focusReplacement(target, (el) => el === target)
      // Over: the control has focus, or the person's own focus was left where it is.
      if (target || !free) disarm()
    })
    return () => window.cancelAnimationFrame(id)
  }, [area, send, published, pending])
  return async (share) => {
    armed.current = true
    if (!watch.current && typeof MutationObserver === 'function') {
      watch.current = new MutationObserver(take)
      watch.current.observe(document.body, { childList: true, subtree: true })
    }
    try {
      return await share()
    } catch (e) {
      // Not shared: no control comes, and a share made elsewhere later is not this press's.
      disarm()
      throw e
    }
  }
}
