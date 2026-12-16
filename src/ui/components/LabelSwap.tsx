import { useLayoutEffect, useRef } from 'react'
import { durationToken, easingToken, motionOff } from '../motion.ts'
import './LabelSwap.css'

export interface LabelSwapProps {
  /** The label at rest. */
  from: string
  /** The label shown while `swapped`. */
  to: string
  swapped: boolean
  /**
   * The cell is as wide as the label that shows: for a button as wide as its place, whose label
   * is centred in it. At rest the button then looks like any other (its label is not pushed aside
   * by room kept for the other one). The width changes at once with the swap, and what the
   * change moves inside the button (a spinner before the label) glides to its new place.
   */
  fit?: boolean
}

/**
 * Two labels in one place, for a button whose words change with its state ("Copy link", then
 * "Copied"). Both are laid out in the same cell, so the button keeps the width of the longer one
 * and nothing beside the label moves when it changes; one fades into the other (opacity only).
 * With `fit` the cell follows the label that shows instead (see the prop).
 * Only the label that shows is read out.
 */
export function LabelSwap({ from, to, swapped, fit = false }: LabelSwapProps) {
  const cell = useRef<HTMLSpanElement>(null)
  // The glides under way (`fit`): a swap that comes during one starts from where its parts are seen.
  const glides = useRef<Animation[]>([])
  useLayoutEffect(() => {
    const el = cell.current
    if (!fit || !el) return
    const shown = el.children[swapped ? 1 : 0]
    const other = el.children[swapped ? 0 : 1]
    if (!(shown instanceof HTMLElement) || !(other instanceof HTMLElement)) return
    // The label's own width is read with the cell free. No layout is animated (DESIGN.md 2a):
    // the cell has its new width at once, and the parts of the button that the change moved
    // start from where they were seen and glide, each by a transform.
    const size = (swap: boolean) => {
      const before = [el.style.inlineSize, shown.style.inlineSize, other.style.inlineSize] as const
      const free = (set: readonly [string, string, string]) => {
        el.style.inlineSize = set[0]
        shown.style.inlineSize = set[1]
        other.style.inlineSize = set[2]
      }
      // Each label's own width, with its words on as many lines as the button gives them room for.
      free(['', '', ''])
      const wide = shown.getBoundingClientRect().width
      const otherWide = other.getBoundingClientRect().width
      free(before)
      if (wide <= 0) return
      const now = [`${wide}px`, '', `${otherWide}px`] as const
      // Nothing to do where the widths are the ones they have (the observer's first call).
      const same = (a: string, b: string) => a === b || Math.abs(Number.parseFloat(a) - Number.parseFloat(b)) < 0.5
      if (!swap && now.every((w, i) => same(w, before[i] ?? ''))) return
      const button = el.closest('button, a')
      const parts = swap && before[0] && button && !motionOff() ? Array.from(button.children) : []
      const middle = (part: Element) => {
        const box = part.getBoundingClientRect()
        return box.left + box.width / 2
      }
      const was = parts.map(middle)
      // (Their new places are read without the glide before this one: it ends here, and the
      // new one takes over from where it had brought them.)
      for (const glide of glides.current.splice(0)) glide.cancel()
      // The label that does not show keeps its own width too, centred over the cell: laid out
      // in a cell that is narrower than its words it would wrap, which would make the button
      // taller at rest and show the label on two lines while it fades.
      free(now)
      parts.forEach((part, i) => {
        const by = (was[i] ?? 0) - middle(part)
        if (Math.abs(by) < 0.5) return
        glides.current.push(
          part.animate([{ transform: `translateX(${by}px)` }, { transform: 'none' }], {
            duration: durationToken('--dur', 180),
            easing: easingToken('--ease-move', 'ease-out'),
          }),
        )
      })
    }
    size(true)
    if (typeof ResizeObserver === 'undefined') return
    // The text can change its size later (a font that loads, the text size setting), and so can
    // the room its button has. (Neither box depends on the width set here.)
    const watch = new ResizeObserver(() => size(false))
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
