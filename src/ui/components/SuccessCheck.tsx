import { cx } from '../cx.ts'
import './SuccessCheck.css'

export interface SuccessCheckProps {
  /** `ring` keeps a circle around the check (a banner icon); without it only the check shows (inside a button). */
  ring?: boolean
  /** Shows the finished check without playing: for a state that was already true when the screen opened. */
  still?: boolean
  className?: string
}

/**
 * The confirmation for a deliberate action that worked: the check draws itself in and a ring
 * pulses out once. Decorative: the words beside it say what happened. Give it a new `key` to play
 * again. Still under reduced motion.
 */
export function SuccessCheck({ ring = false, still = false, className }: SuccessCheckProps) {
  return (
    <svg className={cx('success-check', ring && 'success-check--ring', still && 'success-check--still', className)} viewBox="0 0 24 24" width="24" height="24" fill="none" aria-hidden="true">
      <circle className="success-check__pulse" cx="12" cy="12" r="10" />
      {ring ? <circle className="success-check__ring" cx="12" cy="12" r="10" /> : null}
      <path className="success-check__mark" pathLength="1" d="M7.5 12.5l3 3 6-6.5" />
    </svg>
  )
}
