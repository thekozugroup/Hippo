import { render } from '@testing-library/react'
import { SuccessCheck } from './SuccessCheck.tsx'

function svg(container: HTMLElement): SVGSVGElement {
  const el = container.querySelector('svg')
  if (!el) throw new Error('no svg')
  return el
}

describe('SuccessCheck', () => {
  it('is decorative: hidden from assistive tech', () => {
    const { container } = render(<SuccessCheck />)
    expect(svg(container)).toHaveAttribute('aria-hidden', 'true')
  })

  it('draws the pulse circle and the check mark, without a ring by default', () => {
    const { container } = render(<SuccessCheck />)
    const el = svg(container)
    expect(el).toHaveClass('success-check')
    expect(el).not.toHaveClass('success-check--still')
    expect(el.querySelector('circle.success-check__pulse')).not.toBeNull()
    expect(el.querySelector('path.success-check__mark')).not.toBeNull()
    expect(el.querySelector('.success-check__ring')).toBeNull()
  })

  it('adds the ring circle with the ring prop', () => {
    const { container } = render(<SuccessCheck ring />)
    const el = svg(container)
    expect(el.querySelector('circle.success-check__ring')).not.toBeNull()
    expect(el).toHaveClass('success-check--ring')
  })

  it('adds success-check--still with the still prop', () => {
    const { container } = render(<SuccessCheck still />)
    expect(svg(container)).toHaveClass('success-check--still')
  })

  it('keeps a custom class name', () => {
    const { container } = render(<SuccessCheck className="extra" />)
    expect(svg(container)).toHaveClass('success-check', 'extra')
  })

  describe('started while a screen is still arriving', () => {
    afterEach(() => {
      delete document.documentElement.dataset.navDir
    })

    it('waits for the screen, and keeps that once the screen is there', () => {
      document.documentElement.dataset.navDir = 'lateral'
      const { container, rerender } = render(<SuccessCheck ring />)
      expect(svg(container)).toHaveClass('success-check--late')
      delete document.documentElement.dataset.navDir
      rerender(<SuccessCheck ring />)
      // Dropping the wait now would cut the animation short.
      expect(svg(container)).toHaveClass('success-check--late')
    })

    it('does not wait on a screen that is already there', () => {
      const { container, rerender } = render(<SuccessCheck ring />)
      expect(svg(container)).not.toHaveClass('success-check--late')
      document.documentElement.dataset.navDir = 'forward'
      rerender(<SuccessCheck ring />)
      expect(svg(container)).not.toHaveClass('success-check--late')
    })

    it('is decided when a still check starts to play, not when it was first shown', () => {
      const { container, rerender } = render(<SuccessCheck ring still />)
      expect(svg(container)).not.toHaveClass('success-check--late')
      document.documentElement.dataset.navDir = 'back'
      rerender(<SuccessCheck ring />)
      expect(svg(container)).toHaveClass('success-check--late')
      expect(svg(container)).not.toHaveClass('success-check--still')
    })
  })
})
