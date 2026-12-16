import { render, screen } from '@testing-library/react'
import { IconSwap } from './IconSwap.tsx'

function setup(swapped: boolean) {
  const { container } = render(<IconSwap from={<svg data-testid="from" />} to={<svg data-testid="to" />} swapped={swapped} />)
  return container.querySelector<HTMLElement>('.icon-swap')!
}

describe('IconSwap', () => {
  it('renders both icons and hides the wrapper from assistive tech', () => {
    const root = setup(false)
    expect(screen.getByTestId('from')).toBeInTheDocument()
    expect(screen.getByTestId('to')).toBeInTheDocument()
    expect(root).toHaveAttribute('aria-hidden', 'true')
  })

  it('has no data-swapped at rest', () => {
    expect(setup(false)).not.toHaveAttribute('data-swapped')
  })

  it('sets data-swapped when swapped', () => {
    expect(setup(true)).toHaveAttribute('data-swapped', 'true')
  })

  it('keeps both icons mounted in either state', () => {
    setup(true)
    expect(screen.getByTestId('from').closest('.icon-swap__from')).not.toBeNull()
    expect(screen.getByTestId('to').closest('.icon-swap__to')).not.toBeNull()
  })
})
