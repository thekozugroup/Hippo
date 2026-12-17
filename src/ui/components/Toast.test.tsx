// The toast keeps clear of the control whose press it answers.
import { fireEvent, render } from '@testing-library/react'
import { Toast } from './Toast.tsx'

/** Where things are drawn (jsdom draws nothing): the toast's place at rest, and the pressed row. */
function drawn(row: { top: number; bottom: number }, nav?: number) {
  const box = (top: number, bottom: number) => new DOMRect(16, top, 358, bottom - top)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('toast-region')) {
      // (As the browser reports it: lifted by what it is lifted by now.)
      const lift = Number.parseFloat((this as HTMLElement).style.getPropertyValue('--toast-lift')) || 0
      return box(668 - lift, 732 - lift)
    }
    if (this.tagName === 'LABEL') return box(row.top, row.bottom)
    if (this.classList.contains('bottom-nav') && nav !== undefined) return box(nav, 800)
    // (The toast's own button is where the toast is.)
    if (this.classList.contains('toast__close')) return box(680, 724)
    return box(0, 0)
  })
}

function Page({ words, open = true, row = true }: { words: string; open?: boolean; row?: boolean }) {
  return (
    <>
      {row ? (
        <label id="row">
          <input type="checkbox" role="switch" /> Show prices
        </label>
      ) : null}
      <button id="far">Far</button>
      <dialog open>
        <label>
          <input id="in-sheet" type="checkbox" /> In a sheet
        </label>
      </dialog>
      <nav className="bottom-nav" />
      <Toast open={open} message={words} onDismiss={() => undefined} />
    </>
  )
}

const lift = () => document.querySelector<HTMLElement>('.toast-region')!.style.getPropertyValue('--toast-lift')

beforeEach(() => Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 }))
afterEach(() => {
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('data-fab')
  delete (Element.prototype as { animate?: unknown }).animate
  delete (window as { matchMedia?: unknown }).matchMedia
})

/** What a press on the row at `row` brings: the toast's lift. */
function pressAt(row: { top: number; bottom: number }, nav?: number): string {
  drawn(row, nav)
  const { container, rerender, unmount } = render(<Page words="" open={false} />)
  fireEvent.pointerDown(container.querySelector('#row input')!)
  rerender(<Page words="Prices are hidden." />)
  const by = lift()
  unmount()
  return by
}

describe('Toast: its place after a press', () => {
  it('stays where it is when the pressed control is nowhere near it', () => {
    drawn({ top: 300, bottom: 344 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('input')!)
    rerender(<Page words="Prices are hidden." />)
    expect(lift()).toBe('')
  })

  it('is lifted above the pressed row and the one before it when the row is where the toast would be', () => {
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="" open={false} />)
    // (The press is on the switch: the row is its label.)
    fireEvent.pointerDown(container.querySelector('input')!)
    rerender(<Page words="Prices are hidden." />)
    // The row is 44 tall: clear of 675 - 44 - 8 = 623, with 8 between: the toast's end is at 615.
    expect(lift()).toBe('117px')
  })

  it('also when the toast would lie on the row after the pressed one, or the one before it', () => {
    drawn({ top: 610, bottom: 654 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('input')!)
    rerender(<Page words="Prices are hidden." />)
    expect(lift()).toBe('182px')
  })

  it('a press with the keyboard counts the same, and the next toast goes back when the press is elsewhere', () => {
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.keyDown(container.querySelector('input')!, { key: ' ' })
    rerender(<Page words="Prices are hidden." />)
    expect(lift()).toBe('117px')
    // (A button with no box near the toast.)
    fireEvent.pointerDown(container.querySelector('#far')!)
    rerender(<Page words="Link copied." />)
    expect(lift()).toBe('0px')
  })

  // Large text in a short window: a row is taller than the room above it.
  it('stays at its own place where there is no room above the three rows and that place is clear of the pressed row itself', () => {
    // The row with one above and one below reaches the toast's place (668 to 732); above them
    // is out of the window; the row itself (300 to 600) ends well before the toast.
    expect(pressAt({ top: 300, bottom: 600 })).toBe('')
  })

  it('goes above the pressed row alone where its own place is on that row and there is no room above the three', () => {
    // 732 - (100 - 8): the toast ends 8 above the row, at 28 to 92.
    expect(pressAt({ top: 100, bottom: 700 })).toBe('640px')
  })

  it('goes under the pressed row where there is no room above it, as far as the navigation under it allows; else it stays', () => {
    // Under the row: 693 to 757, the navigation is at 770.
    expect(pressAt({ top: 40, bottom: 685 }, 770)).toBe('-25px')
    // The navigation is at 760: no room for it there either.
    expect(pressAt({ top: 40, bottom: 685 }, 760)).toBe('')
    // No navigation under the toast (a wide window): the window's end counts.
    expect(pressAt({ top: 40, bottom: 685 }, 0)).toBe('-25px')
    // A screen with a floating action right under the toast: not lowered.
    document.documentElement.setAttribute('data-fab', '')
    expect(pressAt({ top: 40, bottom: 685 }, 770)).toBe('')
  })

  it('is not moved for a press in a sheet, or for a control that has left the page', () => {
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#in-sheet')!)
    rerender(<Page words="Saved." />)
    expect(lift()).toBe('')
    // The row is pressed, and is gone when the toast comes (a wish taken off).
    rerender(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Taken off." row={false} />)
    expect(lift()).toBe('')
  })

  it('a toast that is showing glides to its new place; one that comes is drawn there', () => {
    const glides: Keyframe[][] = []
    Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
      if (this.classList.contains('toast-region')) glides.push(frames)
      return { finished: new Promise(() => undefined) } as never
    } as never
    window.matchMedia = ((q: string) => ({ matches: false, media: q })) as never
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Prices are hidden." />)
    expect(lift()).toBe('117px')
    expect(glides).toEqual([])
    // The next press is far from the toast, which still shows: it goes back, gliding.
    fireEvent.pointerDown(container.querySelector('#far')!)
    rerender(<Page words="Link copied." />)
    expect(lift()).toBe('0px')
    expect(glides).toEqual([[{ transform: 'translateY(-117px)' }, { transform: 'translateY(0px)' }]])
  })

  it('is not moved for a press on the toast itself', () => {
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="Prices are hidden." />)
    fireEvent.pointerDown(container.querySelector('.toast__close')!)
    rerender(<Page words="Link copied." />)
    expect(lift()).toBe('')
  })
})
