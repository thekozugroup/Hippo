// The toast keeps clear of the control whose press it answers.
import { fireEvent, render } from '@testing-library/react'
import { Toast } from './Toast.tsx'

/** Where things are drawn (jsdom draws nothing): the toast's place at rest, and the pressed row. */
function drawn(row: { top: number; bottom: number }) {
  const box = (top: number, bottom: number) => new DOMRect(16, top, 358, bottom - top)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('toast-region')) {
      // (As the browser reports it: lifted by what it is lifted by now.)
      const lift = Number.parseFloat((this as HTMLElement).style.getPropertyValue('--toast-lift')) || 0
      return box(668 - lift, 732 - lift)
    }
    if (this.tagName === 'LABEL') return box(row.top, row.bottom)
    // (The toast's own button is where the toast is.)
    if (this.classList.contains('toast__close')) return box(680, 724)
    return box(0, 0)
  })
}

function Page({ words, open = true }: { words: string; open?: boolean }) {
  return (
    <>
      <label id="row">
        <input type="checkbox" role="switch" /> Show prices
      </label>
      <button id="far">Far</button>
      <Toast open={open} message={words} onDismiss={() => undefined} />
    </>
  )
}

const lift = () => document.querySelector<HTMLElement>('.toast-region')!.style.getPropertyValue('--toast-lift')

afterEach(() => vi.restoreAllMocks())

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

  it('is not moved for a press on the toast itself', () => {
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="Prices are hidden." />)
    fireEvent.pointerDown(container.querySelector('.toast__close')!)
    rerender(<Page words="Link copied." />)
    expect(lift()).toBe('')
  })
})
