import { render, screen } from '@testing-library/react'
import { afterEach, vi } from 'vitest'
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

  describe('fit: the cell is as wide as the label that shows', () => {
    // A layout for jsdom: a label is as wide as its words say here, the cell as wide as its
    // style says, and the spinner stands before a label that is centred in the button at 200.
    const WIDE: Record<string, number> = { 'Share your wishlist': 160, 'Still sending…': 100 }
    const box = (left: number, width: number) => ({ left, width, right: left + width, top: 0, bottom: 20, height: 20, x: left, y: 0, toJSON: () => ({}) })
    const layout = () => {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const cell = this.closest('button')?.querySelector<HTMLElement>('.label-swap')
        const cellWide = Number.parseFloat(cell?.style.inlineSize ?? '') || 0
        // The group (a 20px spinner, an 8px gap, the cell) is centred on 200.
        const start = 200 - (28 + cellWide) / 2
        if (this.classList.contains('spinner')) return box(start, 20)
        if (this.classList.contains('label-swap__label')) return box(0, WIDE[this.textContent ?? ''] ?? 0)
        return box(start + 28, cellWide)
      })
    }
    const glides = () => {
      const seen: Array<{ on: string; from: string; cancelled?: boolean }> = []
      Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
        const glide: (typeof seen)[number] = { on: this.className, from: String(frames[0]?.transform) }
        seen.push(glide)
        return { cancel: () => (glide.cancelled = true) } as unknown as Animation
      } as unknown as typeof Element.prototype.animate
      return seen
    }
    const button = (swapped: boolean) => (
      <button type="button">
        <span className="spinner" />
        <span className="label">
          <LabelSwap from="Share your wishlist" to="Still sending…" swapped={swapped} fit />
        </span>
      </button>
    )
    afterEach(() => {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      Reflect.deleteProperty(Element.prototype, 'animate')
    })

    it('has the new width at once, and what the change moved in the button glides there by a transform', () => {
      layout()
      const seen = glides()
      const { rerender, container } = render(button(false))
      const cell = container.querySelector<HTMLElement>('.label-swap')!
      expect(cell.style.inlineSize).toBe('160px')
      expect(Array.from(cell.children).map((label) => (label as HTMLElement).style.inlineSize)).toEqual(['', '100px'])
      // Nothing glides for the first layout.
      expect(seen).toEqual([])

      rerender(button(true))
      // No size is animated: the width is the new one in the same commit.
      expect(cell.style.inlineSize).toBe('100px')
      expect(getComputedStyle(cell).transitionProperty).not.toContain('inline-size')
      // The spinner stood 30px further left; the label's middle did not move, so it has no glide.
      expect(seen).toEqual([{ on: 'spinner', from: 'translateX(-30px)' }])
      // The label that does not show keeps its own width (in a narrower cell it would wrap,
      // and make the button taller); the one that shows is free.
      const [from, to] = Array.from(cell.children) as HTMLElement[]
      expect([from?.style.inlineSize, to?.style.inlineSize]).toEqual(['160px', ''])

      rerender(button(false))
      expect(cell.style.inlineSize).toBe('160px')
      expect(seen.at(-1)).toEqual({ on: 'spinner', from: 'translateX(30px)' })
      // The glide before it was ended before the new places were read: its transform is in
      // neither of the two readings, so the new one starts where the spinner was seen.
      expect(seen[0]?.cancelled).toBe(true)
      expect([from?.style.inlineSize, to?.style.inlineSize]).toEqual(['', '100px'])
    })

    it('moves nothing by a glide with reduced motion', () => {
      layout()
      const seen = glides()
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener: () => undefined, removeEventListener: () => undefined }))
      const { rerender, container } = render(button(false))
      rerender(button(true))
      expect(container.querySelector<HTMLElement>('.label-swap')!.style.inlineSize).toBe('100px')
      expect(seen).toEqual([])
    })
  })
})
