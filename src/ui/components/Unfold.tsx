import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../cx.ts'
import { glideFollowers } from '../followMotion.ts'
import { durationToken, motionOff, useOwnAnchoring } from '../motion.ts'

export interface UnfoldProps extends HTMLAttributes<HTMLDivElement> {
  open: boolean
  /**
   * False: what follows the part is moved by the part this one is in (`useFollowMotion`, which
   * glides for the same change), so it is not moved here as well. Closing then takes as long as
   * that glide (`--dur-page`), so the edge that wipes away and what moves up behind it stay together.
   * The part is then out of the flow before anything on the page is measured for that change
   * (its room is known from the render before), so the one that moves what follows sees where
   * everything ends up, whichever of the two is first in the page.
   */
  follow?: boolean
  /** The part's element, for a screen that moves what is inside it (`useFollowMotion`). */
  ref?: Ref<HTMLDivElement>
}

/**
 * The room a part takes among its siblings, read off the layout as it is: to the top of the one
 * after it, or from the end of the one before it (a stack's gap is part of the room).
 */
function roomAmong(el: HTMLElement): number {
  const next = el.nextElementSibling
  if (next instanceof HTMLElement && next.offsetParent === el.offsetParent && (next.offsetHeight > 0 || next.offsetWidth > 0)) return next.offsetTop - el.offsetTop
  const before = el.previousElementSibling
  if (before instanceof HTMLElement && before.offsetParent === el.offsetParent) return el.offsetTop + el.offsetHeight - (before.offsetTop + before.offsetHeight)
  return el.offsetHeight
}

/** Past the end of the leaving animation, for where its end is not reported. */
const LEAVE_SPARE_MS = 100

/**
 * A part that a press opens in place and a press closes again (a field asked for by a chip).
 * Opening, it is wiped in from its top edge (`.motion-unfold`) while what follows it on the sheet
 * glides down to make room, on the same clock, so nothing jumps and nothing is covered. Closing
 * is the same in reverse and quicker: the part is wiped out toward its top edge while what
 * follows glides up into its place, both over `--dur-exit` on the curve of the opening. It is
 * out of the flow for that moment (a negative margin the size of its room) and cannot be used
 * or read (`inert`). A press that opens it again in that moment starts the wipe anew, from the
 * top edge; what follows carries on from where it is.
 *
 * Only screens that load after the first one use it, so it is not in the `ui` index: import it
 * by path.
 *
 * The element is always there (hidden while closed), so a control can name it with
 * `aria-controls`; its children are only there while it is open or leaving, and while it leaves
 * they are the ones of its last open render. A part that is open when the screen arrives was not
 * opened by a press, and does not unfold.
 */
export function Unfold({ open, follow = true, className, children, ref: outer, ...rest }: UnfoldProps) {
  const ref = useRef<HTMLDivElement>(null)
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      ref.current = el
      if (typeof outer === 'function') return outer(el)
      if (outer) outer.current = el
    },
    [outer],
  )
  const [was, setWas] = useState(open)
  const [leaving, setLeaving] = useState(false)
  const [pressed, setPressed] = useState(false)
  if (was !== open) {
    setWas(open)
    setPressed(true)
    setLeaving(!open && !motionOff())
  }
  // What follows is measured below, and another part of the page may read a place before that.
  // (On the render that opens or closes it, as the effect below.)
  const staged = useRef('')
  useOwnAnchoring(() => {
    const stage = `${open} ${leaving} ${pressed}`
    const changed = staged.current !== stage
    staged.current = stage
    return changed && pressed && (open || leaving)
  })
  // A part whose followers another one moves (`follow` false): its room while it is open, and
  // out of the flow with the commit that closes it, before any layout effect measures the page.
  const room = useRef(0)
  useLayoutEffect(() => {
    if (!follow && open && ref.current) room.current = roomAmong(ref.current)
  })
  // Its size can change with no render of it: a new text size, a phone turned, "Details" opened
  // in a result it holds, a line that a part inside it shows by itself. The room is read again
  // then, or the part would close by a room it no longer has, and what follows would stop short
  // of its place (or pass it) and be put there in one frame when the fold is over.
  useLayoutEffect(() => {
    const el = ref.current
    if (follow || !open || !el || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => {
      room.current = roomAmong(el)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [follow, open])
  useInsertionEffect(() => {
    const el = ref.current
    if (!el || follow || !leaving) return
    el.style.marginBlockEnd = `${-room.current}px`
    return () => {
      el.style.marginBlockEnd = ''
    }
  }, [leaving, follow])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !pressed) return
    if (open) {
      // The app marks what is on screen when it starts as shown already; this is shown anew.
      el.removeAttribute('data-shown')
      if (follow) glideFollowers(el, 'in')
      return
    }
    if (!leaving || !follow) return
    el.style.marginBlockEnd = `${-glideFollowers(el, 'out')}px`
    return () => {
      el.style.marginBlockEnd = ''
    }
  }, [open, leaving, pressed, follow])
  useEffect(() => {
    if (!leaving) return
    const t = setTimeout(() => setLeaving(false), (follow ? durationToken('--dur-exit', 160) : durationToken('--dur-page', 280)) + LEAVE_SPARE_MS)
    return () => clearTimeout(t)
  }, [leaving, follow])
  // While it leaves it shows what it held when it was last open: the press that closes a part
  // often takes its content away in the same render (a link's box that is only there while a
  // switch is on), and the part would be empty before it is wiped out.
  // (Kept as state, set while rendering: the component runs once more with the same children
  // and what is inside it is rendered once.)
  const [held, setHeld] = useState<ReactNode>(children)
  if (open && held !== children) setHeld(children)
  const shown = open || leaving
  return (
    <div
      {...rest}
      ref={setRef}
      hidden={!shown}
      inert={leaving}
      className={cx('unfold', pressed && shown && 'motion-unfold', leaving && 'is-leaving', !follow && 'unfold--led', className)}
      // Only the part's own end counts: what is inside may have animations of its own.
      onAnimationEnd={leaving ? (e) => e.target === e.currentTarget && setLeaving(false) : undefined}
    >
      {open ? children : leaving ? held : null}
    </div>
  )
}
