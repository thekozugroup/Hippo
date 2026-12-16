import { useLayoutEffect, useState } from 'react'
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useInWindow } from './useInWindow.ts'

function Part({ shown = true }: { shown?: boolean }) {
  const [ref, seen] = useInWindow()
  return (
    <>
      {shown ? <div ref={ref} data-testid="part" /> : null}
      <span data-testid="seen">{String(seen)}</span>
    </>
  )
}

/** A browser that reports what the test tells it to. */
function observers() {
  const made: Array<{ report: (ratio: number) => void; disconnect: ReturnType<typeof vi.fn> }> = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly cb: (entries: Array<{ intersectionRatio: number }>) => void
      readonly disconnect = vi.fn()
      constructor(cb: (entries: Array<{ intersectionRatio: number }>) => void) {
        this.cb = cb
        made.push({ report: (ratio) => this.cb([{ intersectionRatio: ratio }]), disconnect: this.disconnect })
      }
      observe() {}
    },
  )
  return made
}

function boxes(top: number, height: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + height, height } as DOMRect)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useInWindow', () => {
  it('counts the part as seen where the browser cannot tell', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    render(<Part />)
    expect(screen.getByTestId('seen').textContent).toBe('true')
  })

  it('reads the first answer as the part arrives: in the window, or below its half', () => {
    observers()
    boxes(100, 200)
    const first = render(<Part />)
    expect(screen.getByTestId('seen').textContent).toBe('true')
    first.unmount()
    boxes(window.innerHeight - 50, 200)
    render(<Part />)
    expect(screen.getByTestId('seen').textContent).toBe('false')
  })

  it('reads a part that is cut by the window\'s top by the same rule as the browser: seen when half of it shows', () => {
    observers()
    boxes(-20, 200)
    const most = render(<Part />)
    expect(screen.getByTestId('seen').textContent).toBe('true')
    most.unmount()
    boxes(-120, 200)
    const less = render(<Part />)
    expect(screen.getByTestId('seen').textContent).toBe('false')
    less.unmount()
    // All of it above the window (where the page is held for a part that comes in there).
    boxes(-300, 200)
    render(<Part />)
    expect(screen.getByTestId('seen').textContent).toBe('false')
  })

  it('takes its first reading after the part that arrives has made its own layout changes, not as the ref is given', () => {
    observers()
    // A part that, as it arrives above the window, has the window go with the page (as `Unfold`
    // does): read before that, the layout is one the browser may still move the window for.
    const order: string[] = []
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => {
      order.push('read')
      return { top: -300, bottom: -100, height: 200 } as DOMRect
    })
    function Arriving({ part }: { part: (el: HTMLElement | null) => void }) {
      useLayoutEffect(() => void order.push('held'), [])
      return <div ref={part} />
    }
    function Page() {
      const [ref, seen] = useInWindow()
      const [open, setOpen] = useState(false)
      return (
        <>
          {open ? <Arriving part={ref} /> : null}
          <button onClick={() => setOpen(true)}>{String(seen)}</button>
        </>
      )
    }
    render(<Page />)
    act(() => screen.getByRole('button').click())
    expect(order).toEqual(['held', 'read'])
    expect(screen.getByRole('button').textContent).toBe('false')
  })

  it('follows the browser from then on, and stops watching when the part goes', () => {
    const made = observers()
    boxes(100, 200)
    const shown = render(<Part />)
    act(() => made[0]?.report(0.2))
    expect(screen.getByTestId('seen').textContent).toBe('false')
    act(() => made[0]?.report(0.8))
    expect(screen.getByTestId('seen').textContent).toBe('true')
    // Between the two shares it stays what it was, from either side.
    act(() => made[0]?.report(0.45))
    expect(screen.getByTestId('seen').textContent).toBe('true')
    act(() => made[0]?.report(0.39))
    expect(screen.getByTestId('seen').textContent).toBe('false')
    act(() => made[0]?.report(0.55))
    expect(screen.getByTestId('seen').textContent).toBe('false')
    act(() => made[0]?.report(0.6))
    expect(screen.getByTestId('seen').textContent).toBe('true')
    act(() => made[0]?.report(0))
    shown.rerender(<Part shown={false} />)
    expect(made[0]?.disconnect).toHaveBeenCalled()
    // Nothing is there to be out of the window.
    expect(screen.getByTestId('seen').textContent).toBe('true')
  })
})
