import { useLayoutEffect, useRef } from 'react'
import { render } from '@testing-library/react'
import { glideFollowers, useFollowMotion } from './followMotion.ts'
import { glideFrom, heldBy, holdView, ownAnchoring, useListMotion, useShiftMotion, type ListMotionOptions } from './motion.ts'

/** jsdom has no layout: each element's place is what the test says it is. */
const tops = new Map<string, number>()
const midway = new Map<string, number>()
const moves: { id: string; from: string }[] = []
const raised: string[] = []
/** The elements that faded in (an animation of opacity alone). */
const faded: string[] = []
/** How tall an element is (none: it has no box), how far the window is scrolled, and the scrolls the app made. */
const heights = new Map<string, number>()
let scrolled = 0
const scrolls: number[] = []

/** Two frames on: what the hooks leave for the next frame is done. */
const frames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))

beforeEach(() => {
  tops.clear()
  midway.clear()
  moves.length = 0
  raised.length = 0
  faded.length = 0
  heights.clear()
  scrolled = 0
  scrolls.length = 0
  vi.spyOn(window, 'scrollBy').mockImplementation(((to: ScrollToOptions) => void scrolls.push(to.top ?? 0)) as never)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hidden ? 0 : 100
  })
  // Where each element is seen: its place plus what is left of a glide that is under way.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = (tops.get(this.id) ?? 0) + (midway.get(this.id) ?? 0) - scrolled
    const height = heights.get(this.id) ?? 0
    return { top, height, bottom: top + height } as DOMRect
  })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return tops.get(this.id) ?? 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return heights.get(this.id) ?? 0
  })
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    const first = frames[0] as { transform?: string; zIndex?: number }
    if (first.zIndex !== undefined) raised.push(this.id)
    else if (first.transform !== undefined) moves.push({ id: this.id, from: String(first.transform) })
    else faded.push(this.id)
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
    expect(faded).toEqual(['c'])
    // The card that grew is drawn over the one that slides out from under it.
    expect(raised).toEqual(['a'])
  })

  it('with `tail`, what follows the list on its sheet glides with it, and nothing else does', () => {
    tops.set('a', 0).set('b', 100).set('after-list', 200).set('footer', 300)
    const { rerender } = render(<Page cards={['a', 'b']} options={{ tail: true, enter: false }} />)
    tops.set('b', 141).set('after-list', 241).set('footer', 341)
    rerender(<Page cards={['a', 'b']} options={{ tail: true, enter: false }} />)
    // The card below, the line after the list and the next section move by the same 41px. A
    // closed dialog has no place to move from.
    expect(moves).toEqual([
      { id: 'b', from: 'translateY(-41px)' },
      { id: 'after-list', from: 'translateY(-41px)' },
      { id: 'footer', from: 'translateY(-41px)' },
    ])
  })

  it('a card that arrives with no entry of its own is not glided over: what comes after it takes its place at once', () => {
    tops.set('a', 0).set('c', 100).set('after-list', 200).set('footer', 300)
    const { rerender } = render(<Page cards={['a', 'c']} options={{ tail: true, enter: false }} />)
    // A list that arrives a few cards at a time: `b` comes in between, and `a` has grown too.
    tops.set('b', 141).set('c', 241).set('after-list', 341).set('footer', 441)
    rerender(<Page cards={['a', 'b', 'c']} options={{ tail: true, enter: false }} />)
    expect(moves).toEqual([])
    // What is before the new card still glides for a change above it.
    tops.set('b', 161).set('d', 261).set('c', 361).set('after-list', 461).set('footer', 561)
    rerender(<Page cards={['a', 'b', 'd', 'c']} options={{ tail: true, enter: false }} />)
    expect(moves).toEqual([{ id: 'b', from: 'translateY(-20px)' }])
  })

  it('a card above the window that grew: the window goes with the page, and nothing in view glides', () => {
    tops.set('a', 0).set('b', 100).set('c', 200)
    heights.set('a', 100)
    scrolled = 150
    const { rerender } = render(<Page cards={['a', 'b', 'c']} />)
    // The first card, all of it above the window, got a line of 41px.
    tops.set('b', 141).set('c', 241)
    heights.set('a', 141)
    rerender(<Page cards={['a', 'b', 'c']} />)
    expect(scrolls).toEqual([41])
    expect(moves).toEqual([])
    // The same with the card partly in the window is a change the reader sees: the cards glide.
    scrolled = 50
    tops.set('b', 182).set('c', 282)
    heights.set('a', 182)
    rerender(<Page cards={['a', 'b', 'c']} />)
    expect(scrolls).toEqual([41])
    expect(moves).toEqual([
      { id: 'b', from: 'translateY(-41px)' },
      { id: 'c', from: 'translateY(-41px)' },
    ])
  })

  it('a card taken away above the window: the window goes with the page; one taken away in view: what follows glides into its place', () => {
    tops.set('a', 0).set('b', 300).set('c', 600)
    scrolled = 350
    const { rerender } = render(<Page cards={['a', 'b', 'c']} />)
    // The first card, all of it above the window, is gone: nothing is before the ones that moved,
    // and where they begin, before and after, is above the window.
    tops.set('b', 0).set('c', 300)
    rerender(<Page cards={['b', 'c']} />)
    expect(scrolls).toEqual([-300])
    expect(moves).toEqual([])
    // A card that is in view is gone, and the one before it is above the window: this is seen.
    tops.set('d', 600)
    rerender(<Page cards={['b', 'c', 'd']} />)
    moves.length = 0
    scrolled = 300
    tops.set('d', 300)
    rerender(<Page cards={['b', 'd']} />)
    expect(scrolls).toEqual([-300])
    expect(moves).toEqual([{ id: 'd', from: 'translateY(300px)' }])
  })

  it('gives the scroll anchoring back at once when nothing moved, but not while another part still holds it', async () => {
    const anchoring = () => document.documentElement.style.getPropertyValue('overflow-anchor')
    // Whatever an earlier test took is given back by now.
    await frames()
    tops.set('a', 0).set('b', 100)
    const { rerender } = render(<Page cards={['a', 'b']} />)
    rerender(<Page cards={['a', 'b']} />)
    expect(anchoring()).toBe('')
    // A notice above the list took it over in this commit (it will move the window itself).
    ownAnchoring()
    rerender(<Page cards={['a', 'b']} />)
    expect(anchoring()).toBe('none')
    // Two frames later it is the browser's again, whoever still held it.
    await frames()
    expect(anchoring()).toBe('')
  })

  it('takes the scroll anchoring over as the focus goes nowhere: the browser lays the page out when the focused element is taken away', async () => {
    const anchoring = () => document.documentElement.style.getPropertyValue('overflow-anchor')
    await frames()
    const a = document.createElement('button')
    const b = document.createElement('button')
    document.body.append(a, b)
    // From one element to another: nothing is taken away.
    a.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: b }))
    expect(anchoring()).toBe('')
    a.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    expect(anchoring()).toBe('none')
    await frames()
    expect(anchoring()).toBe('')
    a.remove()
    b.remove()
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

  it('a layout that changed with no render (a phone turned, a new text size) is not a move', () => {
    const resized: (() => void)[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly seen: () => void
        constructor(seen: () => void) {
          this.seen = seen
        }
        observe() {
          resized.push(this.seen)
        }
        disconnect() {}
      },
    )
    try {
      tops.set('a', 0).set('b', 100).set('footer', 300)
      const { rerender } = render(<Page cards={['a', 'b']} options={{ tail: true }} />)
      // Everything is laid out again, taller, and the list is told so by its own size changing.
      tops.set('b', 140).set('footer', 420)
      for (const seen of resized) seen()
      rerender(<Page cards={['a', 'b']} options={{ tail: true }} />)
      expect(moves).toEqual([])
      // A change a render makes is still a move, from the places as they are now.
      tops.set('b', 181).set('footer', 461)
      rerender(<Page cards={['a', 'b']} options={{ tail: true }} />)
      expect(moves).toEqual([
        { id: 'b', from: 'translateY(-41px)' },
        { id: 'footer', from: 'translateY(-41px)' },
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a list that comes after its screen (the screen loads first) is watched all the same', () => {
    const resized: (() => void)[] = []
    let stopped = 0
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly seen: () => void
        constructor(seen: () => void) {
          this.seen = seen
        }
        observe() {
          resized.push(this.seen)
        }
        disconnect() {
          stopped++
        }
      },
    )
    function Late({ cards }: { cards: string[] | null }) {
      const list = useRef<HTMLDivElement>(null)
      useListMotion(list, true)
      return <div className="sheet">{cards ? <div id="list" ref={list}>{cards.map((id) => <article key={id} id={id} />)}</div> : <p>Loading</p>}</div>
    }
    try {
      const { rerender, unmount } = render(<Late cards={null} />)
      expect(resized).toHaveLength(0)
      tops.set('a', 0).set('b', 100)
      rerender(<Late cards={['a', 'b']} />)
      rerender(<Late cards={['a', 'b']} />)
      // One watch for the one list, however many renders.
      expect(resized).toHaveLength(1)
      tops.set('b', 140)
      resized[0]!()
      rerender(<Late cards={['a', 'b']} />)
      expect(moves).toEqual([])
      unmount()
      expect(stopped).toBe(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

function Part({ ready = true }: { ready?: boolean }) {
  const part = useRef<HTMLElement>(null)
  useShiftMotion(part, ready)
  return <section id="part" ref={part} />
}

describe('one glide at a time on an element, whichever hook began it', () => {
  /** Glides that run: each is `done` of its way and goes `perMs` of it in a millisecond. */
  const running = (done: number, perMs: number, left: number) => {
    const ended: string[] = []
    const eased: string[] = []
    const noted = Element.prototype.animate
    Element.prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      noted.call(this, frames, options)
      if ((frames[0] as { transform?: string }).transform !== undefined) eased.push(`${this.id} ${String(options.easing)} ${Number(options.duration)}`)
      const from = String((frames[0] as { transform?: string }).transform)
      const glide = {
        playState: 'running',
        currentTime: 100,
        effect: { getComputedTiming: () => ({ endTime: 100 + left, progress: done + (glide.currentTime - 100) * perMs }) },
        cancel: () => void ended.push(`${this.id} ${from}`),
      }
      return glide as unknown as Animation
    } as never
    return { ended, eased }
  }

  it('a glide for a fold carries on from one the list began on the page\'s end', () => {
    const { ended, eased } = running(0.5, 0.004, 180)
    tops.set('a', 0).set('b', 100).set('after-list', 200).set('footer', 300)
    const { rerender, container } = render(<Page cards={['a', 'b']} options={{ tail: true, enter: false }} />)
    // A card got a line of 80px: the page's end set off from 80px higher.
    tops.set('b', 180).set('after-list', 280).set('footer', 380)
    rerender(<Page cards={['a', 'b']} options={{ tail: true, enter: false }} />)
    moves.length = 0
    // Half way there, a notice above the list folds away, quickly: 20px more to go up.
    glideFrom(container.querySelector<HTMLElement>('#footer')!, 20, true)
    // The list's glide is over, and the new one starts 40px short of the old place less the
    // 20px: never from the 20px alone, with the 40px shown again when it ends.
    expect(ended).toEqual(['footer translateY(-80px)'])
    expect(moves).toEqual([{ id: 'footer', from: 'translateY(-20px)' }])
    // It takes the 180ms the first had left, and begins at its speed (0.32px a millisecond).
    expect(eased.at(-1)).toBe('footer cubic-bezier(.3,0.864,0,1) 180')
  })

  it('a new card that is moved while it still rises: the rise ends, and the glide carries on from where the card is', () => {
    const { ended } = running(0.5, 0.004, 90)
    tops.set('a', 0)
    const { rerender, container } = render(<Page cards={['a']} />)
    tops.set('b', 100)
    rerender(<Page cards={['a', 'b']} />)
    expect(moves).toEqual([{ id: 'b', from: 'translateY(8px)' }])
    moves.length = 0
    // Half way up (4px to go), a part above the list folds away: 20px more for the card to go up.
    glideFrom(container.querySelector<HTMLElement>('#b')!, 20)
    // The rise is over, and one glide takes the card the whole way: never the 20px alone over a
    // rise that still runs under it, with a step of what was left of the rise.
    expect(ended).toEqual(['b translateY(8px)'])
    expect(moves).toEqual([{ id: 'b', from: 'translateY(24px)' }])
  })

  it('a second change of the list ends the glide of the first and carries on at its speed', () => {
    const { ended, eased } = running(0.5, 0.004, 180)
    tops.set('a', 0).set('b', 100)
    const { rerender } = render(<Page cards={['a', 'b']} />)
    tops.set('b', 180)
    rerender(<Page cards={['a', 'b']} />)
    // The card above grows by another 40px while the card below is still 40px short.
    midway.set('b', -40)
    tops.set('b', 220)
    rerender(<Page cards={['a', 'b']} />)
    expect(ended).toEqual(['b translateY(-80px)'])
    expect(moves.at(-1)).toEqual({ id: 'b', from: 'translateY(-80px)' })
    // 0.32px a millisecond over 280ms is 89.6px, 1.12 of the 80px to go.
    expect(eased.at(-1)).toBe('b cubic-bezier(.3,0.336,0,1) 280')
  })
})

describe('a glide that begins inside a part that is on one', () => {
  // Glides on a clock the test moves: each goes its way evenly over its time.
  let clock = 0
  const ended: string[] = []
  const on = new Map<string, () => number>()
  let noted: typeof Element.prototype.animate
  beforeEach(() => {
    clock = 0
    ended.length = 0
    on.clear()
    noted = Element.prototype.animate
    Element.prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      noted.call(this, frames, options)
      // (Only a move is a glide: a fade or a raise is on no clock here.)
      if ((frames[0] as { transform?: string }).transform === undefined) return {} as Animation
      const from = Number.parseFloat(String((frames[0] as { transform?: string }).transform).replace('translateY(', ''))
      const duration = Number(options.duration)
      const born = clock
      let ahead = 0
      let over = false
      const done = () => Math.min(1, (clock - born + ahead) / duration)
      on.set(this.id, () => (over ? 0 : from * (1 - done())))
      const glide = {
        get playState() {
          return over ? 'idle' : done() >= 1 ? 'finished' : 'running'
        },
        get currentTime() {
          return clock - born + ahead
        },
        set currentTime(to: number) {
          ahead = to - (clock - born)
        },
        effect: { getComputedTiming: () => ({ endTime: duration, progress: done() }) },
        cancel: () => {
          over = true
          ended.push(this.id)
        },
      }
      return glide as unknown as Animation
    } as never
  })
  afterEach(() => {
    Element.prototype.animate = noted
  })

  /** How far off its place each element is drawn: its own glide and those of the parts around it. */
  const seen = (el: Element): number => {
    let off = 0
    for (let node: Element | null = el; node; node = node.parentElement) off += on.get(node.id)?.() ?? 0
    return Math.round(off * 100) / 100
  }
  const page = () => {
    document.body.innerHTML = '<main id="sheet"><section id="area"><h2 id="title"></h2><ul id="rows"><li id="r1"></li><li id="r2"></li></ul><p id="note"></p></section><footer id="footer"></footer></main>'
    const el = (id: string) => document.getElementById(id)!
    return { area: el('area'), rows: el('rows'), r1: el('r1'), r2: el('r2'), note: el('note'), title: el('title'), footer: el('footer') }
  }

  it('the part\'s glide ends and goes on, on what is in the part; the row is moved by one glide', () => {
    const { area, r1, r2, note, title } = page()
    // The section moves down 100px for a fold above it.
    glideFrom(area, -100)
    clock = 140
    expect(seen(r2)).toBe(-50)
    moves.length = 0
    // Half way, the row above is taken off: the row has 52px to go up.
    glideFrom(r2, 52)
    expect(ended).toContain('area')
    expect(on.get('area')?.()).toBe(0)
    // Nothing steps: what is in the section is drawn where it was, each on a glide of its own.
    for (const el of [title, r1, note]) expect(seen(el)).toBe(-50)
    expect(seen(r2)).toBe(2)
    expect(moves.filter((m) => m.id === 'rows')).toEqual([])
    // One glide is on the row: from 2px below its place, never 52px below with the section's
    // 50px under it (the two would add up to a row that passes its place and comes back).
    expect(moves.filter((m) => m.id === 'r2').at(-1)).toEqual({ id: 'r2', from: 'translateY(2px)' })
    // The rest goes on for the time the section had left, and so ends with it.
    clock = 280
    for (const el of [title, r1, note]) expect(seen(el)).toBe(0)
    // The row takes the time of a glide from here, towards its place the whole way.
    expect(seen(r2)).toBe(1)
    clock = 420
    expect(seen(r2)).toBe(0)
  })

  it('what follows the part is not touched, and a part with a box of its own keeps its glide', () => {
    const { area, r2, footer } = page()
    glideFrom(area, -100)
    glideFrom(footer, -100)
    clock = 140
    area.style.background = 'white'
    moves.length = 0
    glideFrom(r2, 52)
    // The section draws a ground: it would step if its glide ended, so it goes on as it was.
    expect(ended).toEqual([])
    expect(on.get('area')?.()).toBe(-50)
    expect(moves).toEqual([{ id: 'r2', from: 'translateY(52px)' }])
    expect(seen(footer)).toBe(-50)
  })

  it('a part in between that is on a glide too: both go on, on what is in them', () => {
    const { area, rows, r1, r2, title } = page()
    glideFrom(area, -100)
    glideFrom(rows, 40)
    clock = 140
    expect(seen(r1)).toBe(-30)
    glideFrom(r2, 52)
    expect(ended).toEqual(expect.arrayContaining(['area', 'rows']))
    expect(on.get('area')?.()).toBe(0)
    expect(on.get('rows')?.()).toBe(0)
    expect(seen(title)).toBe(-50)
    expect(seen(r1)).toBe(-30)
    expect(seen(r2)).toBe(22)
  })

  /** A list of rows inside a section, as on a list's page: the section moves for a fold above it. */
  function Rows({ ids }: { ids: string[] }) {
    const list = useRef<HTMLUListElement>(null)
    useListMotion(list, true)
    return (
      <main className="sheet">
        <section id="area">
          <h2 id="title" />
          <ul id="rows" ref={list}>
            {ids.map((id) => (
              <li key={id} id={id} />
            ))}
          </ul>
          <p id="note" />
        </section>
      </main>
    )
  }

  it('a list whose rows move while the part around it is on a glide takes that glide over too', () => {
    document.body.innerHTML = ''
    tops.set('r1', 0).set('r2', 52)
    const { rerender } = render(<Rows ids={['r1', 'r2']} />)
    const el = (id: string) => document.getElementById(id)!
    glideFrom(el('area'), -100)
    clock = 140
    expect(seen(el('r2'))).toBe(-50)
    moves.length = 0
    // Half way, the first row is taken off: the second has 52px to go up.
    tops.set('r2', 0)
    // (Where the row is seen once the section's glide is on the row itself: 50px above its place.)
    midway.set('r2', -50)
    rerender(<Rows ids={['r2']} />)
    expect(ended).toContain('area')
    expect(on.get('area')?.()).toBe(0)
    for (const id of ['title', 'note']) expect(seen(el(id))).toBe(-50)
    // One glide is on the row, from where it is seen: 52px below its new place, less the 50px
    // the section still had to go.
    expect(seen(el('r2'))).toBe(2)
    expect(moves.filter((m) => m.id === 'r2').at(-1)).toEqual({ id: 'r2', from: 'translateY(2px)' })
    clock = 280
    for (const id of ['title', 'note']) expect(seen(el(id))).toBe(0)
  })

  it('a row that comes while the part around its list is on a glide goes on with that glide, and does not rise', () => {
    document.body.innerHTML = ''
    tops.set('r1', 0).set('r2', 52)
    const { rerender } = render(<Rows ids={['r1', 'r2']} />)
    const el = (id: string) => document.getElementById(id)!
    glideFrom(el('area'), -100)
    clock = 140
    moves.length = 0
    tops.set('r3', 104)
    rerender(<Rows ids={['r1', 'r2', 'r3']} />)
    expect(ended).toContain('area')
    // The new row is drawn in step with the rows it came under: it fades in, and is not lifted
    // by a rise of its own on top of the way the section still had to go.
    expect(faded).toEqual(['r3'])
    for (const id of ['r1', 'r2', 'r3', 'title']) expect(seen(el(id))).toBe(-50)
    expect(moves.filter((m) => m.id === 'r3' && m.from === 'translateY(8px)')).toEqual([])
    clock = 280
    expect(seen(el('r3'))).toBe(0)
  })
})

describe('useListMotion with `tail`: the page does not get shorter under the reader', () => {
  // A window 800 high on a page whose length and scroll position the test sets. The browser's
  // part is played here: a window past the end of the page is moved back when the page is laid out.
  let length = 2000
  let hold = () => Number.parseFloat(document.documentElement.style.getPropertyValue('--page-hold')) || 0
  let y = 0
  const scrolls: number[] = []
  const scrollTo = (to: number) => {
    y = to
    window.dispatchEvent(new Event('scroll'))
  }
  beforeEach(() => {
    length = 2000
    y = 0
    scrolls.length = 0
    hold = () => Number.parseFloat(document.documentElement.style.getPropertyValue('--page-hold')) || 0
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800)
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => {
      const whole = length + hold()
      y = Math.min(y, whole - 800)
      return whole
    })
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y)
    window.scrollTo = ((o: ScrollToOptions) => {
      scrolls.push(o.top ?? 0)
      y = o.top ?? 0
    }) as typeof window.scrollTo
  })
  const tail: ListMotionOptions = { tail: true, enter: false }

  it('a card that loses a line at the end of the page: the length is kept and the window stays where it was', () => {
    tops.set('a', 0).set('b', 141).set('after-list', 241)
    const { rerender, unmount } = render(<Page cards={['a', 'b']} options={tail} />)
    scrollTo(1200)
    expect(hold()).toBe(0)
    // "Take back": the first card is 41px shorter, and so is the page.
    length = 1959
    tops.set('b', 100).set('after-list', 200)
    rerender(<Page cards={['a', 'b']} options={tail} />)
    expect(hold()).toBe(41)
    expect(document.documentElement.dataset.pageHold).toBe('')
    expect(scrolls).toEqual([1200])
    expect(y).toBe(1200)
    // What follows the card glides up to it, as in the middle of a page.
    expect(moves).toEqual([
      { id: 'b', from: 'translateY(41px)' },
      { id: 'after-list', from: 'translateY(41px)' },
    ])
    // The card grows again ("I'll get this"): the room is given back to it and the page is as long as before.
    length = 2000
    rerender(<Page cards={['a', 'b']} options={tail} />)
    expect(hold()).toBe(0)
    expect(document.documentElement.dataset.pageHold).toBeUndefined()
    unmount()
  })

  it('a page that is shorter because a part above the window left, with the window gone with it, keeps no room and is not moved back', () => {
    vi.spyOn(window, 'scrollBy').mockImplementation(((o: ScrollToOptions) => void (y += o.top ?? 0)) as never)
    tops.set('a', 0).set('b', 100).set('after-list', 200)
    const { rerender, unmount } = render(<Page cards={['a', 'b']} options={tail} />)
    // The end of the page is in view.
    scrollTo(1200)
    // A notice far above folds away: the window goes up with the page (`holdView`), and the list
    // is rendered again before the browser has reported that scroll.
    holdView(-240)
    length = 1760
    rerender(<Page cards={['a', 'b']} options={tail} />)
    expect(hold()).toBe(0)
    expect(scrolls).toEqual([])
    expect(y).toBe(960)
    unmount()
  })

  it('gives the room back to the reader\'s own scrolling, as it leaves the window, and never moves the page for it', () => {
    tops.set('a', 0).set('b', 141)
    const { rerender, unmount } = render(<Page cards={['a', 'b']} options={tail} />)
    scrollTo(1200)
    length = 1959
    tops.set('b', 100)
    rerender(<Page cards={['a', 'b']} options={tail} />)
    expect(hold()).toBe(41)
    scrolls.length = 0
    // 20px up: 21px of the room is still in the window.
    scrollTo(1180)
    expect(hold()).toBe(21)
    scrollTo(1100)
    expect(hold()).toBe(0)
    expect(scrolls).toEqual([])
    unmount()
  })

  it('in the middle of a page nothing is kept: the page simply got shorter below the window', () => {
    tops.set('a', 0).set('b', 141)
    const { rerender } = render(<Page cards={['a', 'b']} options={tail} />)
    scrollTo(300)
    length = 1959
    tops.set('b', 100)
    rerender(<Page cards={['a', 'b']} options={tail} />)
    expect(hold()).toBe(0)
    expect(scrolls).toEqual([])
  })

  it('keeps only what the window is short of, when the end was partly below it', () => {
    tops.set('a', 0).set('b', 141)
    const { rerender, unmount } = render(<Page cards={['a', 'b']} options={tail} />)
    scrollTo(1180)
    length = 1959
    tops.set('b', 100)
    rerender(<Page cards={['a', 'b']} options={tail} />)
    expect(hold()).toBe(21)
    expect(y).toBe(1180)
    unmount()
  })

  it('another list in its place (fewer wishes) is shown from its end: no room is kept for it', () => {
    tops.set('a', 0).set('b', 100).set('c', 200)
    const { rerender, unmount } = render(<Page cards={['a', 'b', 'c']} options={tail} />)
    scrollTo(1200)
    length = 1500
    rerender(<Page cards={['a']} options={tail} />)
    expect(hold()).toBe(0)
    expect(scrolls).toEqual([])
    unmount()
  })

  it('a part that a press makes shorter at the end of the page keeps the length too, and a render that is not that change does not use it up', async () => {
    function Editor({ stage, other = 'a' }: { stage: string; other?: string }) {
      const first = useRef<HTMLDivElement>(null)
      const area = useRef<HTMLDivElement>(null)
      // A part before the one that changes, rendered in the same commit: it reads its places
      // first, and its stage is the same.
      useFollowMotion(first, other)
      useFollowMotion(area, stage)
      return (
        <div className="sheet">
          <div id="first" ref={first}>
            <p id="one" />
          </div>
          <div id="area" ref={area}>
            <button id="act" />
          </div>
          <section id="manage" />
        </div>
      )
    }
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
      return this === document.body ? null : document.body
    })
    tops.set('first', 0).set('area', 1000).set('act', 0).set('manage', 1200)
    const { rerender, unmount } = render(<Editor stage="published" />)
    scrollTo(1200)
    scrolled = 1200
    // The page's length is noted once the first render is over.
    await frames()
    // "Stop sharing": the link's box is gone, and the page is 110px shorter under a window at its end.
    length = 1890
    tops.set('manage', 1090)
    rerender(<Editor stage="unpublished" />)
    expect(hold()).toBe(110)
    expect(y).toBe(1200)
    expect(moves).toEqual([{ id: 'manage', from: 'translateY(110px)' }])
    unmount()
    expect(hold()).toBe(0)
  })

  it('takes the room away with the list, and keeps none without `tail`', () => {
    tops.set('a', 0).set('b', 141)
    const first = render(<Page cards={['a', 'b']} options={tail} />)
    scrollTo(1200)
    length = 1959
    tops.set('b', 100)
    first.rerender(<Page cards={['a', 'b']} options={tail} />)
    expect(hold()).toBe(41)
    first.unmount()
    expect(hold()).toBe(0)
    expect(document.documentElement.dataset.pageHold).toBeUndefined()

    length = 2000
    tops.set('b', 141)
    const second = render(<Page cards={['a', 'b']} />)
    scrollTo(1200)
    length = 1959
    tops.set('b', 100)
    second.rerender(<Page cards={['a', 'b']} />)
    expect(hold()).toBe(0)
  })
})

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

  it('a change while a glide is under way starts from where the part is seen', () => {
    tops.set('part', 200)
    const { rerender } = render(<Part />)
    // 20px of the 52px glide are left when the line above goes again.
    let ended = 0
    const noted = Element.prototype.animate
    Element.prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      noted.call(this, frames, options)
      return { playState: 'running', currentTime: 150, effect: { getComputedTiming: () => ({ endTime: 280, progress: 32 / 52 }) }, cancel: () => void ended++ } as unknown as Animation
    } as never
    tops.set('part', 252)
    rerender(<Part />)
    tops.set('part', 200)
    rerender(<Part />)
    expect(moves[1]).toEqual({ id: 'part', from: 'translateY(32px)' })
    expect(ended).toBe(1)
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

describe('useFollowMotion', () => {
  /** A part of a sheet whose content a press changes, with something after it on the sheet. */
  function Shared({ stage, link = false, closed = false, manage = false }: { stage: string; link?: boolean; closed?: boolean; manage?: boolean }) {
    const area = useRef<HTMLDivElement>(null)
    useFollowMotion(area, stage)
    return (
      <div className="sheet">
        <section id="share" hidden={closed}>
          <div id="area" ref={area}>
            {link ? <div id="link" /> : null}
            <button id="act" />
            <p id="note" />
            {manage ? <div id="manage" /> : null}
          </div>
        </section>
        <section id="wishes" />
        <dialog id="closed" hidden />
      </div>
    )
  }
  // jsdom lays nothing out: a part counts as laid out unless it is inside something hidden.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
      return this === document.body || this.closest('[hidden]') ? null : document.body
    })
  })

  it('on the render where the stage changes, the part\'s children and what follows it glide from where they were', () => {
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    const { rerender } = render(<Shared stage="draft" />)
    expect(moves).toEqual([])
    // The press: the link's box comes first, and everything else is 120px further down.
    tops.set('link', 0).set('act', 120).set('note', 180).set('wishes', 320)
    rerender(<Shared stage="published" link />)
    // The box is new (it unfolds on its own); a closed dialog has no place to glide from.
    expect(moves).toEqual([
      { id: 'act', from: 'translateY(-120px)' },
      { id: 'note', from: 'translateY(-120px)' },
      { id: 'wishes', from: 'translateY(-120px)' },
    ])
  })

  it('something new below what moves comes with it: it is not drawn at rest while its neighbours glide over it', () => {
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    const { rerender } = render(<Shared stage="draft" />)
    // The press brings the link's box above, and buttons after the note that were not there.
    tops.set('link', 0).set('act', 120).set('note', 180).set('manage', 240).set('wishes', 420)
    rerender(<Shared stage="published" link manage />)
    expect(moves).toEqual([
      { id: 'act', from: 'translateY(-120px)' },
      { id: 'note', from: 'translateY(-120px)' },
      // New: it moves with the note above it, and what follows moves by the room both took.
      { id: 'manage', from: 'translateY(-120px)' },
      { id: 'wishes', from: 'translateY(-220px)' },
    ])
  })

  it('a part that is all above the window: the window goes with the page and nothing glides', () => {
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    // What follows the part reaches into the window.
    heights.set('area', 100).set('wishes', 600)
    scrolled = 400
    const { rerender } = render(<Shared stage="draft" />)
    tops.set('link', 0).set('act', 120).set('note', 180).set('wishes', 320)
    heights.set('area', 220)
    rerender(<Shared stage="published" link />)
    expect(scrolls).toEqual([120])
    expect(moves).toEqual([])
  })

  it('a change that begins above the window and would push what follows into view: the window goes with what was in view, and nothing seen moves', () => {
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    heights.set('act', 40).set('note', 40).set('wishes', 600)
    // The button and the note are above the window; the wishes are 100px into it.
    scrolled = 100
    const { rerender } = render(<Shared stage="draft" />)
    // The link's box comes above the button (120px), and buttons come after the note (100px).
    tops.set('link', 0).set('act', 120).set('note', 180).set('manage', 240).set('wishes', 420)
    rerender(<Shared stage="published" link manage />)
    // The window goes with the wishes, the first part that was in view: all that came is above them.
    expect(scrolls).toEqual([220])
    expect(moves).toEqual([])
  })

  it('a part cut by the window\'s top that is taken away: the window goes with what follows it, which stays where it is seen', () => {
    tops.set('link', 0).set('act', 120).set('note', 180).set('wishes', 320)
    heights.set('link', 100).set('act', 40).set('note', 40).set('wishes', 600)
    // The link's box is above the window and the button under it is cut by the window's top.
    scrolled = 140
    const { rerender } = render(<Shared stage="published" link />)
    // A press takes the box away (as a link's result goes when its link is stopped).
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    rerender(<Shared stage="draft" />)
    expect(scrolls).toEqual([-120])
    expect(moves).toEqual([])
  })

  it('the same part with its top in the window is seen to go: the window stays and what follows glides', () => {
    tops.set('link', 0).set('act', 120).set('note', 180).set('wishes', 320)
    heights.set('link', 100).set('act', 40).set('note', 40).set('wishes', 600)
    const { rerender } = render(<Shared stage="published" link />)
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    rerender(<Shared stage="draft" />)
    expect(scrolls).toEqual([])
    expect(moves).toEqual([
      { id: 'act', from: 'translateY(120px)' },
      { id: 'note', from: 'translateY(120px)' },
      { id: 'wishes', from: 'translateY(120px)' },
    ])
  })

  it('takes the scroll anchoring over before any part of the page reads a place in that commit', () => {
    const read: string[] = []
    // A part inside the one that changes, which reads its own place as it is laid out (a banner
    // that asks whether it is in the window). Its effect runs before the hook's own.
    function Reads() {
      useLayoutEffect(() => {
        read.push(document.documentElement.style.getPropertyValue('overflow-anchor'))
      })
      return <i />
    }
    function Outer({ stage }: { stage: string }) {
      const area = useRef<HTMLDivElement>(null)
      useFollowMotion(area, stage)
      return (
        <div className="sheet">
          <div id="area" ref={area}>
            <button id="act" />
            <Reads />
          </div>
          <section id="wishes" />
        </div>
      )
    }
    tops.set('act', 0).set('wishes', 200)
    const { rerender } = render(<Outer stage="draft" />)
    tops.set('wishes', 320)
    rerender(<Outer stage="published" />)
    expect(read.at(-1)).toBe('none')
  })

  describe('two parts that change in one commit', () => {
    // The window goes where the app scrolls it, so the second part reads where the first left it.
    beforeEach(() => {
      vi.spyOn(window, 'scrollBy').mockImplementation(((to: ScrollToOptions) => {
        scrolls.push(to.top ?? 0)
        scrolled += to.top ?? 0
      }) as never)
    })

    // A link's own part inside the sharing section: its result goes, and the same commit puts
    // one in the section's status line above it. What follows the section has not moved.
    function Own({ stage, result }: { stage: string; result: boolean }) {
      const own = useRef<HTMLDivElement>(null)
      useFollowMotion(own, stage)
      return (
        <div id="own" ref={own}>
          <p id="box" />
          {result ? <p id="result" /> : null}
          <button id="stop" />
        </div>
      )
    }
    function Section({ status }: { status: boolean }) {
      const section = useRef<HTMLElement>(null)
      useFollowMotion(section, status)
      return (
        <div className="sheet">
          <section id="section" ref={section}>
            <h2 id="title" />
            {status ? <p id="status" /> : null}
            <Own stage={status ? 'none' : 'result'} result={!status} />
          </section>
          <form id="form" />
          <section id="wishes" />
        </div>
      )
    }
    const before = () => {
      tops.set('section', 0).set('title', 0).set('own', 100).set('box', 100).set('result', 200).set('stop', 360).set('form', 500).set('wishes', 700)
      heights.set('title', 50).set('own', 360).set('box', 100).set('result', 140).set('stop', 100).set('form', 200).set('wishes', 300)
    }
    const after = () => {
      tops.set('status', 100).set('own', 260).set('box', 260).set('stop', 360)
      heights.set('status', 140).set('own', 200)
    }

    it('one inside the other: a window further down the page is left where it is', () => {
      before()
      scrolled = 600
      const { rerender } = render(<Section status={false} />)
      after()
      rerender(<Section status />)
      // The inner part saw what follows move up, the outer one saw it stay: together, nothing.
      expect(scrolls.reduce((sum, by) => sum + by, 0)).toBe(0)
      expect(moves).toEqual([])
    })

    it('one inside the other: in view, each glides for its own share', () => {
      before()
      const { rerender } = render(<Section status={false} />)
      after()
      rerender(<Section status />)
      expect(scrolls).toEqual([])
      expect(moves).toEqual([
        // The inner part: what is after its result moved up by the result's room.
        { id: 'stop', from: 'translateY(160px)' },
        { id: 'form', from: 'translateY(160px)' },
        { id: 'wishes', from: 'translateY(160px)' },
        // The outer part: the inner one went down by the status line's room, and takes what is
        // in it along. What follows carries on from the glide above, and the two cancel out.
        { id: 'own', from: 'translateY(-160px)' },
        { id: 'form', from: 'translateY(-160px)' },
        { id: 'wishes', from: 'translateY(-160px)' },
      ])
    })

    it('one after the other: what follows both glides once, for the whole change', () => {
      function Both({ line, rows }: { line: boolean; rows: string[] }) {
        const area = useRef<HTMLDivElement>(null)
        const list = useRef<HTMLUListElement>(null)
        useFollowMotion(area, line)
        useFollowMotion(list, rows.join(' '))
        return (
          <div className="sheet">
            <div id="area" ref={area}>
              {line ? <p id="line" /> : null}
              <button id="act" />
            </div>
            <ul id="rows" ref={list}>
              {rows.map((id) => (
                <li key={id} id={id} />
              ))}
            </ul>
            <section id="footer" />
          </div>
        )
      }
      tops.set('area', 0).set('act', 0).set('rows', 100).set('a', 100).set('b', 150).set('c', 200).set('footer', 250)
      heights.set('act', 100).set('rows', 150).set('a', 50).set('b', 50).set('c', 50).set('footer', 100)
      const { rerender } = render(<Both line={false} rows={['a', 'b', 'c']} />)
      // A line comes in the first part (44) as a row is taken off the list after it (50).
      tops.set('line', 0).set('act', 44).set('rows', 144).set('a', 144).set('c', 194).set('footer', 244)
      rerender(<Both line rows={['a', 'c']} />)
      expect(scrolls).toEqual([])
      expect(moves).toEqual([
        { id: 'act', from: 'translateY(-44px)' },
        { id: 'rows', from: 'translateY(-44px)' },
        // Down by the line and up by the row, as the first part saw it.
        { id: 'footer', from: 'translateY(6px)' },
        // The row after the one that went moves in its list; the list's part adds nothing for
        // what follows it, which the first part has moved for both changes.
        { id: 'c', from: 'translateY(50px)' },
      ])
    })

    it('two changes of the same part are one move', () => {
      function Twice({ stage }: { stage: string }) {
        const area = useRef<HTMLDivElement>(null)
        useFollowMotion(area, stage)
        useFollowMotion(area, `also ${stage}`)
        return (
          <div className="sheet">
            <div id="area" ref={area}>
              <button id="act" />
            </div>
            <section id="wishes" />
          </div>
        )
      }
      tops.set('act', 0).set('wishes', 200)
      const { rerender } = render(<Twice stage="draft" />)
      tops.set('wishes', 320)
      rerender(<Twice stage="published" />)
      expect(moves).toEqual([{ id: 'wishes', from: 'translateY(-120px)' }])
      // The next commit starts anew: the same change back is one move again.
      tops.set('wishes', 200)
      rerender(<Twice stage="draft" />)
      expect(moves.slice(1)).toEqual([{ id: 'wishes', from: 'translateY(120px)' }])
    })

    it('a stage that is not there yet (undefined) moves nothing when it comes', () => {
      function Rows({ rows }: { rows: string[] | undefined }) {
        const area = useRef<HTMLDivElement>(null)
        useFollowMotion(area, rows === undefined ? undefined : rows.length === 0)
        return (
          <div className="sheet">
            <div id="area" ref={area}>
              {rows?.map((id) => (
                <p key={id} id={id} />
              ))}
            </div>
            <section id="wishes" />
          </div>
        )
      }
      tops.set('wishes', 48)
      const { rerender } = render(<Rows rows={undefined} />)
      tops.set('a', 0).set('wishes', 100)
      rerender(<Rows rows={['a']} />)
      expect(moves).toEqual([])
      tops.set('wishes', 30)
      rerender(<Rows rows={[]} />)
      expect(moves).toEqual([{ id: 'wishes', from: 'translateY(70px)' }])
    })
  })

  describe('a layout that changed with no render of the part', () => {
    const observers: { run: () => void; watched: Element[]; on: boolean }[] = []
    beforeEach(() => {
      observers.length = 0
      vi.stubGlobal(
        'ResizeObserver',
        class {
          private readonly me: { run: () => void; watched: Element[]; on: boolean }
          constructor(run: () => void) {
            this.me = { run, watched: [], on: true }
            observers.push(this.me)
          }
          observe(el: Element) {
            this.me.watched.push(el)
          }
          disconnect() {
            this.me.on = false
          }
        },
      )
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })
    function Shared({ stage }: { stage: string }) {
      const area = useRef<HTMLDivElement>(null)
      useFollowMotion(area, stage)
      return (
        <div className="sheet" id="sheet">
          <div id="area" ref={area}>
            <button id="act" />
            <details id="more" />
          </div>
          <section id="wishes" />
        </div>
      )
    }

    it('is read again, so the next change glides only for what it moved itself', () => {
      tops.set('act', 0).set('more', 40).set('wishes', 200)
      const { rerender } = render(<Shared stage="sent 1" />)
      // The reader opens "Details": what follows is 150px further down, and nothing rendered.
      tops.set('wishes', 350)
      for (const o of observers) o.run()
      // The next result takes the place of the last one, and is as tall: nothing moves.
      rerender(<Shared stage="sent 2" />)
      expect(moves).toEqual([])
      expect(scrolls).toEqual([])
      // A change that does move what follows glides by that much, from the places read last.
      tops.set('wishes', 300)
      rerender(<Shared stage="sent 3" />)
      expect(moves).toEqual([{ id: 'wishes', from: 'translateY(50px)' }])
    })

    it('watches the part and the sheet it is on, and stops when the part is gone', () => {
      const { unmount } = render(<Shared stage="sent 1" />)
      expect(observers.map((o) => o.watched.map((el) => el.id))).toEqual([['area', 'sheet']])
      unmount()
      expect(observers.map((o) => o.on)).toEqual([false])
    })

    it('a part that only moves its own children watches itself alone', () => {
      function Own({ stage }: { stage: string }) {
        const own = useRef<HTMLDivElement>(null)
        useFollowMotion(own, stage, { tail: false })
        return (
          <div className="sheet" id="sheet">
            <div id="own" ref={own}>
              <button id="act" />
            </div>
          </div>
        )
      }
      render(<Own stage="a" />)
      expect(observers.map((o) => o.watched.map((el) => el.id))).toEqual([['own']])
    })
  })

  it('with `tail: false` only the children glide, and the window is left to the part this one is in', () => {
    function Inner({ stage, stop = true }: { stage: string; stop?: boolean }) {
      const own = useRef<HTMLDivElement>(null)
      useFollowMotion(own, stage, { tail: false })
      return (
        <div className="sheet">
          <div id="own" ref={own}>
            {stop ? <button id="stop" /> : null}
            <button id="new" />
          </div>
          <section id="wishes" />
        </div>
      )
    }
    tops.set('stop', 0).set('new', 76).set('wishes', 200)
    scrolled = 400
    const { rerender } = render(<Inner stage="published" />)
    tops.set('new', 0).set('wishes', 124)
    rerender(<Inner stage="unpublished" stop={false} />)
    expect(scrolls).toEqual([])
    expect(moves).toEqual([{ id: 'new', from: 'translateY(76px)' }])
  })

  it('a change that no press asked for (the stage is the same) moves nothing, and is where the next glide starts from', () => {
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    const { rerender } = render(<Shared stage="published" />)
    // A line came after a wait: the places are noted, nothing glides.
    tops.set('note', 90).set('wishes', 230)
    rerender(<Shared stage="published" />)
    expect(moves).toEqual([])
    tops.set('note', 60).set('wishes', 200)
    rerender(<Shared stage="unpublished" />)
    expect(moves).toEqual([
      { id: 'note', from: 'translateY(30px)' },
      { id: 'wishes', from: 'translateY(30px)' },
    ])
  })

  it('does not glide a part that was not laid out (a closed section), after the window changed width, or with reduced motion', () => {
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    const { rerender } = render(<Shared stage="draft" closed />)
    tops.set('act', 120).set('note', 180).set('wishes', 320)
    rerender(<Shared stage="published" />)
    expect(moves).toEqual([])
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width + 200 })
    tops.set('act', 0).set('note', 60).set('wishes', 200)
    rerender(<Shared stage="draft" />)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    expect(moves).toEqual([])
    const real = window.matchMedia
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce') })) as never
    rerender(<Shared stage="draft" />)
    tops.set('act', 120).set('note', 180).set('wishes', 320)
    rerender(<Shared stage="published" />)
    window.matchMedia = real
    expect(moves).toEqual([])
  })
})

describe('heldBy', () => {
  // Four parts of 80, 20 apart. `top` says where the base is in the window: -150 puts the
  // window's top 150 below it.
  const mk = (id: string) => Object.assign(document.createElement('div'), { id })
  const [a, b, c, d] = [mk('a'), mk('b'), mk('c'), mk('d')] as const
  const all = [a, b, c, d]
  const at = (places: Record<string, number>) => (k: Element) => places[k.id]
  const tall = () => 80

  it('holds nothing for a change that begins in the window: a part cut by its top that grew at its end', () => {
    // b is cut by the window's top (100 to 180, the top at 150) and grew by 40 where it is seen.
    expect(heldBy(all, all, at({ a: 0, b: 100, c: 200, d: 300 }), at({ a: 0, b: 100, c: 240, d: 340 }), tall, -150)).toEqual({ held: 0, from: 0 })
  })

  it('goes with the first part that was in view when the change begins above the window, however far the ones before it moved', () => {
    // The window's top is at 250: a and b were above it and c was cut by it. Something grew by
    // 24 after a, and by 16 more after b; what d moved besides is seen.
    expect(heldBy(all, all, at({ a: 0, b: 100, c: 200, d: 300 }), at({ a: 0, b: 124, c: 240, d: 400 }), tall, -250)).toEqual({ held: 40, from: 2 })
  })

  it('goes with it also when the change reaches into the window: a part cut by the window\'s top that is gone', () => {
    // b (100 to 180) is gone, the window's top at 150: c was in view and stays where it is seen.
    expect(heldBy(all, [a, c, d], at({ a: 0, b: 100, c: 200, d: 300 }), at({ a: 0, c: 100, d: 200 }), tall, -150)).toEqual({ held: -100, from: 1 })
  })

  it('does not go by what is new, and holds nothing for a part at the window\'s own top', () => {
    // b is new, after a, above the window.
    expect(heldBy([a, c, d], all, at({ a: 0, c: 200, d: 300 }), at({ a: 0, b: 100, c: 260, d: 360 }), tall, -250)).toEqual({ held: 60, from: 2 })
    // The base itself is at the window's top, and what moved did so from there.
    expect(heldBy([a, b], [a, b], at({ a: 0, b: 100 }), at({ a: 50, b: 150 }), tall, 0)).toEqual({ held: 0, from: 0 })
  })

  it('does not go with a part that is leaving: the window goes with the first part that stays', () => {
    // b (cut by the window's top) grew by 136 where it is not seen. c was in view and is folding
    // away (it is `inert`, and has moved 296 to where it is wiped out); d stays, 136 further down.
    c.setAttribute('inert', '')
    try {
      expect(heldBy(all, all, at({ a: 0, b: 100, c: 200, d: 300 }), at({ a: 136, b: 236, c: 496, d: 436 }), tall, -250)).toEqual({ held: 136, from: 3 })
    } finally {
      c.removeAttribute('inert')
    }
  })

  it('holds nothing when nothing moved, or when nothing that was in view is still there', () => {
    expect(heldBy(all, all, at({ a: 0, b: 100 }), at({ a: 0, b: 100 }), tall, -150)).toEqual({ held: 0, from: 0 })
    // a grew above the window; b, the only part below it, is gone.
    expect(heldBy([a, b], [a], at({ a: 0, b: 300 }), at({ a: 0 }), () => 80, -250)).toEqual({ held: 0, from: 0 })
  })
})

describe('glideFollowers', () => {
  /** A part of a sheet and what follows it, which is 120px higher while the part is taken out. */
  function stage(bare: () => void = () => undefined) {
    const sheet = document.createElement('div')
    sheet.className = 'sheet'
    sheet.innerHTML = '<div id="part"></div><p id="next"></p>'
    document.body.append(sheet)
    const part = sheet.querySelector<HTMLElement>('#part')!
    tops.set('part', 100)
    heights.set('part', 120)
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.id === 'next' && part.style.display === 'none') bare()
      if (this.id === 'next') return part.style.display === 'none' ? 100 : 220
      return tops.get(this.id) ?? 0
    })
    return part
  }
  afterEach(() => document.body.replaceChildren())

  it('glides what follows a part that comes into view or leaves it, and says how much room the part takes', () => {
    const part = stage()
    expect(glideFollowers(part, 'in')).toBe(120)
    expect(glideFollowers(part, 'out')).toBe(120)
    expect(moves).toEqual([
      { id: 'next', from: 'translateY(-120px)' },
      { id: 'next', from: 'translateY(120px)' },
    ])
    expect(scrolls).toEqual([])
    expect(part.style.display).toBe('')
  })

  it('a part whose place is above the window comes and goes with the window: what is in view does not move', () => {
    const part = stage()
    // Coming in: its top is above the window's, so the room it takes is added above what is read.
    scrolled = 150
    expect(glideFollowers(part, 'in')).toBe(120)
    expect(scrolls).toEqual([120])
    // Going out while its end is still in view is seen: what follows glides up.
    expect(glideFollowers(part, 'out')).toBe(120)
    expect(scrolls).toEqual([120])
    expect(moves).toEqual([{ id: 'next', from: 'translateY(120px)' }])
    // Going out with all of it above the window: the window gives the room back.
    scrolled = 300
    expect(glideFollowers(part, 'out')).toBe(120)
    expect(scrolls).toEqual([120, -120])
    expect(moves).toHaveLength(1)
  })

  it('measuring without the part does not leave the window moved: at the end of the page it is put back where it was', () => {
    let y = 300
    // The browser's part: while the part is out the page is shorter, and a window past its end is moved to it.
    const part = stage(() => void (y = 180))
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y)
    const back: number[] = []
    vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
      back.push(to.top ?? 0)
      y = to.top ?? 0
    }) as never)
    glideFollowers(part, 'out')
    expect(back).toEqual([300])
    expect(y).toBe(300)
  })
})
