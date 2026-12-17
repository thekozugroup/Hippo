import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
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

/** Content that is leaving: the stage it showed, and how strongly it was drawn when it began to leave. */
interface Leaving {
  stage: string
  node: ReactNode
  from: number
}

/** How strongly a part is drawn now (it may itself still be fading in). */
function strength(el: Element | null): number {
  const opacity = el ? Number.parseFloat(getComputedStyle(el).opacity) : 1
  return Number.isFinite(opacity) ? opacity : 1
}

/**
 * One place whose content changes with a state (the result of a send, then the next one): the
 * old content is not taken out in one frame. It stays for `--dur-exit`, laid over the place and
 * fading, while the new content fades in under it (opacity only; nothing moves). Meanwhile the
 * old content cannot be used or read (`inert`, hidden from assistive technology). A second change
 * within that time takes nothing away in one frame: what was leaving goes on leaving, and what
 * was still coming in leaves from the strength it had reached. A stage that comes back while it
 * is still leaving (a send that ends within the fade of the press that began it) is the same
 * part of the page: it comes in again from the strength it had fallen to, and does not go to
 * nothing first.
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
  const [leaving, setLeaving] = useState<readonly Leaving[]>([])
  const [came, setCame] = useState(false)
  // How strongly the part that shows was drawn when it came (above 0: it was still leaving).
  const [cameFrom, setCameFrom] = useState(0)
  const id = useId()
  const place = useRef<HTMLDivElement>(null)
  if (stage !== now) {
    setNow(stage)
    setCame(true)
    // (Read off the page while rendering: once this render is on it, the part's fade-in is gone.)
    const root = document.getElementById(id)
    const from = strength(root?.querySelector(':scope > .held-swap__part:not(.is-leaving)') ?? null)
    const back = Array.from(root?.children ?? []).find((el) => el.classList.contains('is-leaving') && el.getAttribute('data-stage') === stage)
    setCameFrom(back ? strength(back) : 0)
    setLeaving(motionOff() ? [] : [...leaving.filter((l) => l.stage !== now && l.stage !== stage), { stage: now, node: held, from }])
    setHeld(children)
  } else if (held !== children) setHeld(children)
  // (One time for all that is leaving, from the last change: the ones before it have faded.)
  useEffect(() => {
    if (leaving.length === 0) return
    const t = setTimeout(() => setLeaving((l) => (l === leaving ? [] : l)), durationToken('--dur-exit', 160) + LEAVE_SPARE_MS)
    return () => clearTimeout(t)
  }, [leaving])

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
    <div ref={place} id={id} className="held-swap">
      {/* (One list, keyed by stage: the part that showed keeps its node when it starts to leave,
          and a part that comes back while it leaves keeps it too.) */}
      {[
        ...leaving.flatMap((l) =>
          l.stage === stage
            ? []
            : [
                <div key={l.stage} data-stage={l.stage} className="held-swap__part is-leaving" inert aria-hidden="true" style={{ '--held-from': l.from } as CSSProperties}>
                  {l.node}
                </div>,
              ],
        ),
        <div key={stage} className={cx('held-swap__part', came && 'is-in')} style={{ '--held-in-from': cameFrom } as CSSProperties}>
          {children}
        </div>,
      ]}
    </div>
  )
}
