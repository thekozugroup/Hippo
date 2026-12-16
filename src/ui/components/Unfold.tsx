import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react'
import { cx } from '../cx.ts'
import { glideFollowers } from '../followMotion.ts'
import { durationToken, motionOff } from '../motion.ts'

export interface UnfoldProps extends HTMLAttributes<HTMLDivElement> {
  open: boolean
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
 * `aria-controls`; its children are only there while it is open or leaving. A part that is open
 * when the screen arrives was not opened by a press, and does not unfold.
 */
export function Unfold({ open, className, children, ...rest }: UnfoldProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [was, setWas] = useState(open)
  const [leaving, setLeaving] = useState(false)
  const [pressed, setPressed] = useState(false)
  if (was !== open) {
    setWas(open)
    setPressed(true)
    setLeaving(!open && !motionOff())
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !pressed) return
    if (open) {
      // The app marks what is on screen when it starts as shown already; this is shown anew.
      el.removeAttribute('data-shown')
      glideFollowers(el, 'in')
      return
    }
    if (!leaving) return
    const room = glideFollowers(el, 'out')
    el.style.marginBlockEnd = `${-room}px`
    return () => {
      el.style.marginBlockEnd = ''
    }
  }, [open, leaving, pressed])
  useEffect(() => {
    if (!leaving) return
    const t = setTimeout(() => setLeaving(false), durationToken('--dur-exit', 160) + LEAVE_SPARE_MS)
    return () => clearTimeout(t)
  }, [leaving])
  const shown = open || leaving
  return (
    <div
      {...rest}
      ref={ref}
      hidden={!shown}
      inert={leaving}
      className={cx('unfold', pressed && shown && 'motion-unfold', leaving && 'is-leaving', className)}
      // Only the part's own end counts: what is inside may have animations of its own.
      onAnimationEnd={leaving ? (e) => e.target === e.currentTarget && setLeaving(false) : undefined}
    >
      {shown ? children : null}
    </div>
  )
}
