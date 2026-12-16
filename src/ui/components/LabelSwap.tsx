import { useLayoutEffect, useRef } from 'react'
import './LabelSwap.css'

export interface LabelSwapProps {
  /** The label at rest. */
  from: string
  /** The label shown while `swapped`. */
  to: string
  swapped: boolean
  /**
   * The cell is as wide as the label that shows, and changes its width in step with the fade:
   * for a button as wide as its place, whose label is centred in it. At rest the button then
   * looks like any other (its label is not pushed aside by room kept for the other one).
   */
  fit?: boolean
}

/**
 * Two labels in one place, for a button whose words change with its state ("Copy link", then
 * "Copied"). Both are laid out in the same cell, so the button keeps the width of the longer one
 * and nothing beside the label moves when it changes; one fades into the other (opacity only).
 * Only the label that shows is read out.
 */
export function LabelSwap({ from, to, swapped, fit = false }: LabelSwapProps) {
  const cell = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = cell.current
    if (!fit || !el) return
    const shown = el.children[swapped ? 1 : 0]
    if (!(shown instanceof HTMLElement)) return
    // The label's own width is read with the cell free, and the cell goes there from the width
    // it had (set back first, so the change has a place to start from).
    const size = () => {
      const before = el.style.inlineSize
      el.style.inlineSize = ''
      const wide = shown.getBoundingClientRect().width
      el.style.inlineSize = before
      if (wide <= 0) return
      if (before) void el.offsetWidth
      el.style.inlineSize = `${wide}px`
    }
    size()
    if (typeof ResizeObserver === 'undefined') return
    // The text can change its size later (a font that loads, the text size setting), and so can
    // the room its button has. (Neither box depends on the width set here.)
    const watch = new ResizeObserver(size)
    watch.observe(shown)
    const button = el.closest('button, a')
    if (button) watch.observe(button)
    return () => watch.disconnect()
  }, [fit, swapped, from, to])
  return (
    <span ref={cell} className="label-swap" data-swapped={swapped || undefined} data-fit={fit || undefined}>
      <span className="label-swap__label" aria-hidden={swapped || undefined}>
        {from}
      </span>
      <span className="label-swap__label" aria-hidden={!swapped || undefined}>
        {to}
      </span>
    </span>
  )
}
