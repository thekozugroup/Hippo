import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cx } from '../cx.ts'
import { durationToken, motionOff } from '../motion.ts'
import './HeldSwap.css'

export interface HeldSwapProps {
  /** Names what is shown. When it changes, what was shown fades out while what takes its place fades in. */
  stage: string
  /**
   * While true the place is at least as tall as it was before: for a short word that stands in
   * for a result while its successor is on the way ("Sending the new link…" between two results),
   * so what follows on the page does not move up for it and down again.
   */
  hold?: boolean
  children: ReactNode
}

/** Past the end of the fade, for where its end is not reported. */
const LEAVE_SPARE_MS = 50

/**
 * One place whose content changes with a state (the result of a send, then the next one): the
 * old content is not taken out in one frame. It stays for `--dur-exit`, laid over the place and
 * fading, while the new content fades in under it (opacity only; nothing moves). Meanwhile the
 * old content cannot be used or read (`inert`, hidden from assistive technology).
 *
 * The place has the new content's height at once, or keeps its height (`hold`). What follows it
 * is moved by the part it is in (`useFollowMotion`), once, when the height does change.
 *
 * Only screens that load after the first one use it, so it is not in the `ui` index: import it
 * by path.
 */
export function HeldSwap({ stage, hold = false, children }: HeldSwapProps) {
  const [now, setNow] = useState(stage)
  // What the stage that shows holds, as of the render before (kept as state, set while
  // rendering, as `Unfold` does: the component runs once more with the same children).
  const [held, setHeld] = useState<ReactNode>(children)
  const [leaving, setLeaving] = useState<{ stage: string; node: ReactNode } | null>(null)
  const [came, setCame] = useState(false)
  if (stage !== now) {
    setNow(stage)
    setCame(true)
    setLeaving(motionOff() ? null : { stage: now, node: held })
    setHeld(children)
  } else if (held !== children) setHeld(children)
  useEffect(() => {
    if (!leaving) return
    const t = setTimeout(() => setLeaving((l) => (l === leaving ? null : l)), durationToken('--dur-exit', 160) + LEAVE_SPARE_MS)
    return () => clearTimeout(t)
  }, [leaving])

  const place = useRef<HTMLDivElement>(null)
  // The place's height at rest, read while nothing is held (its size can change with no render
  // of it: "Details" opened in a result).
  const rest = useRef(0)
  useLayoutEffect(() => {
    const el = place.current
    if (el) el.style.minBlockSize = hold && rest.current > 0 ? `${rest.current}px` : ''
  }, [hold])
  useLayoutEffect(() => {
    const el = place.current
    if (!el || hold) return
    rest.current = el.offsetHeight
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => {
      rest.current = el.offsetHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hold])

  return (
    <div ref={place} className="held-swap">
      {leaving && leaving.stage !== stage ? (
        <div key={leaving.stage} className="held-swap__part is-leaving" inert aria-hidden="true">
          {leaving.node}
        </div>
      ) : null}
      <div key={stage} className={cx('held-swap__part', came && 'is-in')}>
        {children}
      </div>
    </div>
  )
}
