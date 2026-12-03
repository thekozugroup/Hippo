import { useLayoutEffect, useRef } from 'react'
import type { ComponentPropsWithRef } from 'react'
import { cx } from '../cx.ts'
import './HeroBackground.css'

export interface HeroBackgroundProps extends Omit<ComponentPropsWithRef<'div'>, 'children'> {
  /**
   * `blue` follows the theme (blue in light, deep glow in dark); `dark` is always dark; `night` is the
   * setup field in either theme: grainy blue at the top falling to slate-950 where the text sits.
   */
  variant?: 'blue' | 'dark' | 'night'
  /**
   * Where the field's light leans, from -1 (inline start) to 1 (inline end). Screens pass the place
   * of their destination in the navigation, so the light moves a little when the destination
   * changes. Without it the field keeps the place the last screen gave it.
   */
  lean?: number | undefined
}

/** One full drift of the slower light, in ms; the phase below is taken against it. */
const DRIFT_MS = 34_000

// The field is drawn again by every screen. These carry its state from one to the next, so a new
// screen's field starts where the last one was and moves on from there instead of starting over.
let lastLean = 0
const startedAt = typeof performance === 'undefined' ? 0 : performance.now()

/**
 * The grainy gradient field that sits behind a screen's top bar and sheet. Two soft lights drift
 * across it slowly, lean toward the current destination and give a little as the page scrolls.
 * They never make the field lighter than its fill, so text on it keeps its contrast. Under reduced
 * motion the field is still.
 */
export function HeroBackground({ variant = 'blue', lean, className, ...rest }: HeroBackgroundProps) {
  const field = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = field.current
    if (!el) return
    // Start in step with the field the last screen showed: same phase of the drift, same lean.
    el.style.setProperty('--hero-phase', `${-Math.round((performance.now() - startedAt) % (DRIFT_MS * 2))}ms`)
    el.style.setProperty('--hero-lean', String(lastLean))
    if (lean === undefined || lean === lastLean) return
    lastLean = Math.max(-1, Math.min(1, lean))
    // One frame later, so the move from the old place to the new one is a transition.
    const frame = requestAnimationFrame(() => el.style.setProperty('--hero-lean', String(lastLean)))
    return () => cancelAnimationFrame(frame)
  }, [lean])
  return (
    <div
      aria-hidden="true"
      // `dark` and `night` are dark in either page theme: data-theme scopes the tokens to this element.
      {...(variant === 'blue' ? {} : { 'data-theme': 'dark' })}
      {...rest}
      className={cx('hero-bg', variant === 'night' && 'hero-bg--night', className)}
    >
      <span className="hero-bg__lean" ref={field}>
        <span className="hero-bg__give">
          <span className="hero-bg__light hero-bg__light--a" />
          <span className="hero-bg__light hero-bg__light--b" />
        </span>
      </span>
    </div>
  )
}
