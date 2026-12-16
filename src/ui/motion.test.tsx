import { useRef } from 'react'
import { render } from '@testing-library/react'
import { useListMotion, useShiftMotion, type ListMotionOptions } from './motion.ts'

/** jsdom has no layout: each element's place is what the test says it is. */
const tops = new Map<string, number>()
const midway = new Map<string, number>()
const moves: { id: string; from: string }[] = []

beforeEach(() => {
  tops.clear()
  midway.clear()
  moves.length = 0
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hidden ? 0 : 100
  })
  // Where each element is seen: its place plus what is left of a glide that is under way.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { top: (tops.get(this.id) ?? 0) + (midway.get(this.id) ?? 0) } as DOMRect
  })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return tops.get(this.id) ?? 0
  })
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    moves.push({ id: this.id, from: String((frames[0] as { transform?: string }).transform) })
    return {} as Animation
  } as never
})
afterEach(() => {
  vi.restoreAllMocks()
  delete (Element.prototype as { animate?: unknown }).animate
})

function Page({ cards, options }: { cards: string[]; options?: ListMotionOptions }) {
  const list = useRef<HTMLDivElement>(null)
  useListMotion(list, true, options)
  return (
    <div className="sheet">
      <section id="wishes">
        <div id="list" ref={list}>
          {cards.map((id) => (
            <article key={id} id={id} />
          ))}
        </div>
        <p id="after-list" />
      </section>
      <section id="footer" />
      <dialog id="closed" hidden />
    </div>
  )
}

describe('useListMotion', () => {
  it('glides the children that moved and lets new ones rise in', () => {
    tops.set('a', 0).set('b', 100)
    const { rerender } = render(<Page cards={['a', 'b']} />)
    expect(moves).toEqual([])
    // The first card grew by 41px, and a card was added under the two.
    tops.set('b', 141).set('c', 241)
    rerender(<Page cards={['a', 'b', 'c']} />)
    expect(moves).toEqual([
      { id: 'b', from: 'translateY(-41px)' },
      { id: 'c', from: 'translateY(8px)' },
    ])
  })

  it('with `tail`, what follows the list on its sheet glides with it, and nothing else does', () => {
    tops.set('a', 0).set('b', 100).set('after-list', 200).set('footer', 300)
    const { rerender } = render(<Page cards={['a', 'b']} options={{ tail: true, enter: false }} />)
    tops.set('b', 141).set('after-list', 241).set('footer', 341).set('c', 500)
    rerender(<Page cards={['a', 'b', 'c']} options={{ tail: true, enter: false }} />)
    // The card below, the line after the list and the next section move by the same 41px. The new
    // card has a motion of its own (`enter: false`), and a closed dialog has no place to move from.
    expect(moves).toEqual([
      { id: 'b', from: 'translateY(-41px)' },
      { id: 'after-list', from: 'translateY(-41px)' },
      { id: 'footer', from: 'translateY(-41px)' },
    ])
  })

  it('a second change while a glide is under way starts from where the card is seen, not from its old place', () => {
    tops.set('a', 0).set('b', 100)
    const { rerender } = render(<Page cards={['a', 'b']} />)
    // The card above grew by 65px, and the card below set off from 65px higher.
    tops.set('b', 165)
    rerender(<Page cards={['a', 'b']} />)
    // A moment later it shrinks by 24px. The card below is still 60px short of its place.
    midway.set('b', -60)
    tops.set('b', 141)
    rerender(<Page cards={['a', 'b']} />)
    expect(moves).toEqual([
      { id: 'b', from: 'translateY(-65px)' },
      // 24px down for the new place, less the 60px still to go: it carries on from 36px above.
      { id: 'b', from: 'translateY(-36px)' },
    ])
  })

  it('a render with nothing moved leaves a glide that is under way alone', () => {
    tops.set('a', 0).set('b', 100)
    const { rerender } = render(<Page cards={['a', 'b']} />)
    tops.set('b', 141)
    rerender(<Page cards={['a', 'b']} />)
    midway.set('b', -30)
    rerender(<Page cards={['a', 'b']} />)
    expect(moves).toHaveLength(1)
  })

  it('without `tail`, only the list moves', () => {
    tops.set('a', 0).set('b', 100).set('footer', 300)
    const { rerender } = render(<Page cards={['a', 'b']} />)
    tops.set('b', 141).set('footer', 341)
    rerender(<Page cards={['a', 'b']} />)
    expect(moves.map((m) => m.id)).toEqual(['b'])
  })
})

function Part({ ready = true }: { ready?: boolean }) {
  const part = useRef<HTMLElement>(null)
  useShiftMotion(part, ready)
  return <section id="part" ref={part} />
}

describe('useShiftMotion', () => {
  it('glides the part from its old place when what is above it changed height', () => {
    tops.set('part', 200)
    const { rerender } = render(<Part />)
    expect(moves).toEqual([])
    tops.set('part', 252)
    rerender(<Part />)
    tops.set('part', 200)
    rerender(<Part />)
    expect(moves).toEqual([
      { id: 'part', from: 'translateY(-52px)' },
      { id: 'part', from: 'translateY(52px)' },
    ])
  })

  it('does not move on the render that follows loading, or after the window changed width', () => {
    tops.set('part', 120)
    const { rerender } = render(<Part ready={false} />)
    // Loaded: the bar above is there now. That is the page arriving, not a move.
    tops.set('part', 180)
    rerender(<Part />)
    expect(moves).toEqual([])
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width + 200 })
    tops.set('part', 240)
    rerender(<Part />)
    expect(moves).toEqual([])
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  })
})
