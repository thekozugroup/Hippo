import type { ReactNode } from 'react'
import './IconSwap.css'

export interface IconSwapProps {
  /** The icon at rest. */
  from: ReactNode
  /** The icon shown while `swapped`. */
  to: ReactNode
  swapped: boolean
}

/**
 * Two icons in one place. One turns into the other: the old one shrinks, blurs and fades while
 * the new one does the reverse, so a change of state reads as one object changing and not as a
 * flicker. Both stay mounted; the icons are decorative.
 */
export function IconSwap({ from, to, swapped }: IconSwapProps) {
  return (
    <span className="icon-swap" data-swapped={swapped || undefined} aria-hidden="true">
      <span className="icon-swap__icon icon-swap__from">{from}</span>
      <span className="icon-swap__icon icon-swap__to">{to}</span>
    </span>
  )
}
