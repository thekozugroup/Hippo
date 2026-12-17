import { act, fireEvent, render } from '@testing-library/react'
import { Unfold } from './Unfold.tsx'

/** jsdom has no layout: what follows the part is 92px further down while the part takes room. */
const ROOM = 92
/** The room a part with id `led` takes (a test may change it, as a new text size would). */
let ledRoom = ROOM
const moves: { id: string; from: string; ms: number }[] = []
let reduced = false

beforeEach(() => {
  vi.useFakeTimers()
  moves.length = 0
  reduced = false
  ledRoom = ROOM
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hidden ? 0 : 100
  })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    const part = document.querySelector<HTMLElement>('.unfold')
    const takesRoom = part !== null && !part.hidden && part.style.display !== 'none' && part.style.marginBlockEnd === ''
    const base = this.id === 'more' ? 300 : this.id === 'save' ? 400 : 0
    if (this.id === 'led') return 200
    if (this.id === 'after-led') return 200 + (takesRoom ? ledRoom : 0)
    return this.id === 'more' || this.id === 'save' ? base + (takesRoom ? ROOM : 0) : 0
  })
  Element.prototype.animate = function (this: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    moves.push({ id: this.id, from: String((frames[0] as { transform?: string }).transform), ms: Number(timing.duration) })
    return {} as Animation
  } as never
  window.matchMedia = ((q: string) => ({ matches: reduced && q.includes('reduce') })) as never
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (Element.prototype as { animate?: unknown }).animate
  delete (window as { matchMedia?: unknown }).matchMedia
})

function Form({ open }: { open: boolean }) {
  return (
    <div className="sheet">
      <div>
        <button aria-controls="newcat" aria-expanded={open} />
        <Unfold open={open} id="newcat" className="field-box">
          <input aria-label="Category name" />
        </Unfold>
      </div>
      <details id="more" />
      <button id="save" />
    </div>
  )
}
const animationEnds = (el: Element) => fireEvent(el, new Event('webkitAnimationEnd', { bubbles: true }))

describe('Unfold', () => {
  it('closed: the part is there for the control that names it, hidden and empty', () => {
    const { container } = render(<Form open={false} />)
    const part = container.querySelector('#newcat')!
    expect(part).toHaveClass('unfold', 'field-box')
    expect(part).toHaveAttribute('hidden')
    expect(part).toBeEmptyDOMElement()
    expect(moves).toEqual([])
  })

  it('open when the screen arrives: shown as it is, with no motion', () => {
    const { container, getByLabelText } = render(<Form open />)
    expect(getByLabelText('Category name')).toBeInTheDocument()
    expect(container.querySelector('#newcat')).not.toHaveClass('motion-unfold')
    expect(moves).toEqual([])
  })

  it('opened by a press: it is wiped in while what follows glides down from where it was', () => {
    const { container, rerender, getByLabelText } = render(<Form open={false} />)
    const part = container.querySelector<HTMLElement>('#newcat')!
    // What the app marks as shown when it starts must not stop this part from being shown anew.
    part.setAttribute('data-shown', '')
    rerender(<Form open />)
    expect(getByLabelText('Category name')).toBeInTheDocument()
    expect(part).toHaveClass('motion-unfold')
    expect(part).not.toHaveClass('is-leaving')
    expect(part).not.toHaveAttribute('hidden')
    expect(part).not.toHaveAttribute('data-shown')
    // Over the time the wipe takes (`--dur-page`).
    expect(moves).toEqual([
      { id: 'more', from: `translateY(${-ROOM}px)`, ms: 280 },
      { id: 'save', from: `translateY(${-ROOM}px)`, ms: 280 },
    ])
    // Measuring took the part out for a moment, and put it back as it was.
    expect(part.style.display).toBe('')
  })

  it('closed by a press: it leaves over the exit time, out of the flow and out of reach, while what follows glides up', () => {
    const { container, rerender, queryByLabelText } = render(<Form open />)
    const part = container.querySelector<HTMLElement>('#newcat')!
    rerender(<Form open={false} />)
    // Still drawn, with what was in it, but it takes no room and cannot be used or read.
    expect(part).toHaveClass('motion-unfold', 'is-leaving')
    expect(part).not.toHaveAttribute('hidden')
    expect(part).toHaveAttribute('inert')
    expect(part.style.marginBlockEnd).toBe(`${-ROOM}px`)
    expect(queryByLabelText('Category name')).not.toBeNull()
    // Over the time the part takes to go (`--dur-exit`): they close the room as it empties.
    expect(moves).toEqual([
      { id: 'more', from: `translateY(${ROOM}px)`, ms: 160 },
      { id: 'save', from: `translateY(${ROOM}px)`, ms: 160 },
    ])
    // An animation inside it ending is not its own end.
    animationEnds(part.querySelector('input')!)
    expect(part).toHaveClass('is-leaving')
    animationEnds(part)
    expect(part).toHaveAttribute('hidden')
    expect(part).not.toHaveAttribute('inert')
    expect(part).not.toHaveClass('is-leaving')
    expect(part.style.marginBlockEnd).toBe('')
    expect(part).toBeEmptyDOMElement()
  })

  it('closed by a press that takes its content away too: it leaves with what it held', () => {
    const page = (on: boolean) => (
      <div className="sheet">
        <Unfold open={on} id="part">
          {on ? <p>Link to this list</p> : null}
        </Unfold>
        <div id="more" />
      </div>
    )
    const { container, rerender } = render(page(true))
    const part = container.querySelector<HTMLElement>('#part')!
    rerender(page(false))
    expect(part).toHaveClass('is-leaving')
    expect(part).toHaveTextContent('Link to this list')
    animationEnds(part)
    expect(part).toBeEmptyDOMElement()
    // Opened again it shows what it is given, not what it held.
    rerender(
      <div className="sheet">
        <Unfold open id="part">
          <p>Another link</p>
        </Unfold>
        <div id="more" />
      </div>,
    )
    expect(part).toHaveTextContent('Another link')
  })

  describe('a part whose followers another part moves (`follow` false)', () => {
    const page = (on: boolean) => (
      <div className="sheet">
        <Unfold open={on} follow={false} id="led">
          <p>Link to this list</p>
        </Unfold>
        <div id="after-led" />
      </div>
    )

    it('is out of the flow by its room with the commit that closes it, and starts no glide itself', () => {
      const { container, rerender } = render(page(true))
      const part = container.querySelector<HTMLElement>('#led')!
      rerender(page(false))
      expect(part).toHaveClass('is-leaving', 'unfold--led')
      expect(part.style.marginBlockEnd).toBe(`${-ROOM}px`)
      expect(moves).toEqual([])
    })

    it('closes by the room it has now, where its size changed with no render (a new text size, a phone turned)', () => {
      const watched: { el: Element; changed: () => void }[] = []
      vi.stubGlobal(
        'ResizeObserver',
        class {
          private readonly changed: () => void
          constructor(changed: () => void) {
            this.changed = changed
          }
          observe(el: Element) {
            watched.push({ el, changed: this.changed })
          }
          disconnect() {
            watched.length = 0
          }
        },
      )
      const { container, rerender } = render(page(true))
      const part = container.querySelector<HTMLElement>('#led')!
      expect(watched.map((w) => w.el)).toEqual([part])
      // The text is twice the size: the part takes 148px now, and nothing rendered.
      ledRoom = 148
      watched[0]!.changed()
      rerender(page(false))
      expect(part.style.marginBlockEnd).toBe('-148px')
      // Closed, it is watched no more.
      expect(watched).toEqual([])
      vi.unstubAllGlobals()
    })
  })

  it('goes all the same where the end of its animation is not reported', () => {
    const { container, rerender } = render(<Form open />)
    const part = container.querySelector<HTMLElement>('#newcat')!
    rerender(<Form open={false} />)
    act(() => vi.advanceTimersByTime(259))
    expect(part).toHaveClass('is-leaving')
    act(() => vi.advanceTimersByTime(1))
    expect(part).toHaveAttribute('hidden')
    expect(part.style.marginBlockEnd).toBe('')
  })

  it('opened again while it leaves: it is whole and in the flow at once', () => {
    const { container, rerender, getByLabelText } = render(<Form open />)
    const part = container.querySelector<HTMLElement>('#newcat')!
    rerender(<Form open={false} />)
    rerender(<Form open />)
    expect(part).not.toHaveClass('is-leaving')
    expect(part).not.toHaveAttribute('inert')
    expect(part.style.marginBlockEnd).toBe('')
    expect(getByLabelText('Category name')).toBeInTheDocument()
    // The timer of the leaving that was cut short changes nothing.
    act(() => vi.advanceTimersByTime(1000))
    expect(part).not.toHaveAttribute('hidden')
  })

  it('with reduced motion both are immediate: nothing glides and nothing is left half way', () => {
    reduced = true
    const { container, rerender, getByLabelText } = render(<Form open={false} />)
    const part = container.querySelector<HTMLElement>('#newcat')!
    rerender(<Form open />)
    expect(getByLabelText('Category name')).toBeInTheDocument()
    rerender(<Form open={false} />)
    expect(part).toHaveAttribute('hidden')
    expect(part).not.toHaveClass('is-leaving')
    expect(part).toBeEmptyDOMElement()
    expect(moves).toEqual([])
  })
})
