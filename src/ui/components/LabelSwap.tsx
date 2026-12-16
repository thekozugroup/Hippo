import './LabelSwap.css'

export interface LabelSwapProps {
  /** The label at rest. */
  from: string
  /** The label shown while `swapped`. */
  to: string
  swapped: boolean
}

/**
 * Two labels in one place, for a button whose words change with its state ("Copy link", then
 * "Copied"). Both are laid out in the same cell, so the button keeps the width of the longer one
 * and nothing beside the label moves when it changes; one fades into the other (opacity only).
 * Only the label that shows is read out.
 */
export function LabelSwap({ from, to, swapped }: LabelSwapProps) {
  return (
    <span className="label-swap" data-swapped={swapped || undefined}>
      <span className="label-swap__label" aria-hidden={swapped || undefined}>
        {from}
      </span>
      <span className="label-swap__label" aria-hidden={!swapped || undefined}>
        {to}
      </span>
    </span>
  )
}
