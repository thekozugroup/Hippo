import { render, screen } from '@testing-library/react'
import { LabelSwap } from './LabelSwap.tsx'

describe('LabelSwap', () => {
  it('keeps both labels in the page so the width never changes, and names the button by the one that shows', () => {
    const { rerender } = render(
      <button type="button">
        <LabelSwap from="Copy link" to="Copied" swapped={false} />
      </button>,
    )
    const button = screen.getByRole('button')
    expect(button).toHaveAccessibleName('Copy link')
    expect(button.querySelectorAll('.label-swap__label')).toHaveLength(2)
    expect(button.querySelector('.label-swap')).not.toHaveAttribute('data-swapped')

    rerender(
      <button type="button">
        <LabelSwap from="Copy link" to="Copied" swapped />
      </button>,
    )
    expect(button).toHaveAccessibleName('Copied')
    expect(button.querySelector('.label-swap')).toHaveAttribute('data-swapped')
    // Still both, in the same cell.
    expect(button.querySelectorAll('.label-swap__label')).toHaveLength(2)
  })
})
