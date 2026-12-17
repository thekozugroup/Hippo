// The toast keeps clear of the control whose press it answers.
import { act, fireEvent, render } from '@testing-library/react'
import { Toast } from './Toast.tsx'

/** Where things are drawn (jsdom draws nothing): the toast's place at rest, and the pressed row. */
function drawn(row: { top: number; bottom: number; target?: { top: number; bottom: number } }, nav?: number) {
  const box = (top: number, bottom: number) => new DOMRect(16, top, 358, bottom - top)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('toast-region')) {
      // (As the browser reports it: lifted by what it is lifted by now.)
      const lift = Number.parseFloat((this as HTMLElement).style.getPropertyValue('--toast-lift')) || 0
      return box(668 - lift, 732 - lift)
    }
    if (this.tagName === 'LABEL') return box(row.top, row.bottom)
    // (The part of the row that is pressed: the switch itself.)
    if (this.hasAttribute('data-press-target')) return row.target ? box(row.target.top, row.target.bottom) : box(0, 0)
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
          <input type="checkbox" role="switch" /> Show prices <span data-press-target="" />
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
function pressAt(row: { top: number; bottom: number; target?: { top: number; bottom: number } }, nav?: number): string {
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
    // 732 - (100 - 8): the toast ends 8 above the row, at 28 to 92. (What is fixed under the
    // toast leaves no room under the row.)
    expect(pressAt({ top: 100, bottom: 700 }, 740)).toBe('640px')
  })

  it('takes the nearer of the two places that are clear of the row: 40 px lower, not 640 px higher', () => {
    // Under the row: 708 to 772, in a window of 800 with nothing fixed under the toast.
    expect(pressAt({ top: 100, bottom: 700 })).toBe('-40px')
    // A row that ends just above the toast (within the room kept): 4 px lower.
    expect(pressAt({ top: 100, bottom: 664 })).toBe('-4px')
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

  it('keeps clear of the switch itself where the row is so tall that no place is clear of all of it', () => {
    // The row (40 to 760) leaves no room above it or under it. Its switch is at 640 to 700,
    // under the toast's own place (668 to 732): the toast ends 8 above the switch, at 568 to 632.
    expect(pressAt({ top: 40, bottom: 760, target: { top: 640, bottom: 700 } }, 740)).toBe('100px')
    // (Or 8 under it, where that is nearer and nothing fixed is in the way.)
    expect(pressAt({ top: 40, bottom: 760, target: { top: 640, bottom: 700 } }, 0)).toBe('-40px')
    // Above the switch where that is the nearer of the two: 50 px higher, not 60 px lower.
    expect(pressAt({ top: 40, bottom: 760, target: { top: 690, bottom: 720 } }, 0)).toBe('50px')
    // The switch is clear of the toast's own place: the toast stays there.
    expect(pressAt({ top: 40, bottom: 760, target: { top: 300, bottom: 360 } }, 0)).toBe('')
    // A row with no part of its own to press, or one that is not drawn: the toast stays.
    expect(pressAt({ top: 40, bottom: 760 }, 0)).toBe('')
    expect(pressAt({ top: 40, bottom: 760, target: { top: 700, bottom: 700 } }, 0)).toBe('')
    // Where the whole row can be cleared, that is done, and the switch is not asked.
    expect(pressAt({ top: 100, bottom: 700, target: { top: 660, bottom: 690 } }, 740)).toBe('640px')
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

  let timings: KeyframeAnimationOptions[] = []
  // Whether the animations that are started are still running when they are asked, and which were cancelled.
  let running = true
  let cancelled: string[] = []
  // The animations that were held, and at which time of theirs.
  let heldAt: number[] = []
  // How far the stylesheet's way in of a toast is, in ms (none where the page has no such animation).
  let firstWayIn: number | null = null
  beforeEach(() => {
    timings = []
    running = true
    cancelled = []
    heldAt = []
    firstWayIn = null
  })
  afterEach(() => {
    delete (Element.prototype as { getAnimations?: unknown }).getAnimations
  })
  /** What is animated from here on: the element's class and its keyframes. */
  function animations(): [string, Keyframe[]][] {
    const seen: [string, Keyframe[]][] = []
    Element.prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      seen.push([this.className, frames])
      timings.push(options)
      const name = this.className
      return {
        finished: new Promise(() => undefined),
        get playState() {
          return running ? 'running' : 'finished'
        },
        cancel: () => cancelled.push(name),
        pause: () => undefined,
        set currentTime(at: number) {
          heldAt.push(at)
        },
      } as never
    } as never
    Element.prototype.getAnimations = function (this: Element) {
      return this.classList.contains('toast') && firstWayIn !== null
        ? [
            {
              animationName: 'toast-in',
              get currentTime() {
                return firstWayIn
              },
            },
          ]
        : []
    } as never
    window.matchMedia = ((q: string) => ({ matches: false, media: q })) as never
    return seen
  }
  const ENTRANCE = [
    { opacity: 0, transform: 'translateY(8px)' },
    { opacity: 1, transform: 'translateY(0)' },
  ]
  const copies = () => Array.from(document.querySelectorAll<HTMLElement>('.toast-gone')).map((c) => [c.textContent, c.style.transform])

  it('a toast that is showing and has to be elsewhere does not travel: a copy leaves where it was, and the toast comes in at its new place', () => {
    vi.useFakeTimers()
    try {
      const seen = animations()
      drawn({ top: 675, bottom: 719 })
      const { container, rerender } = render(<Page words="" open={false} />)
      fireEvent.pointerDown(container.querySelector('#row input')!)
      rerender(<Page words="Prices are hidden." />)
      // One that comes is drawn in its place, with the entrance every toast has.
      expect(lift()).toBe('117px')
      expect(seen).toEqual([])
      expect(copies()).toEqual([])
      // The next press is far from the toast, which still shows: it is at its own place again.
      fireEvent.pointerDown(container.querySelector('#far')!)
      rerender(<Page words="Link copied." />)
      expect(lift()).toBe('0px')
      // Nothing glides across the page: the region is not animated. The old words are where
      // they were (117 above the toast's place now), leaving, and cannot be used or read.
      expect(seen).toEqual([['toast', ENTRANCE]])
      expect(copies()).toEqual([['Prices are hidden.', 'translateY(-117px)']])
      const copy = document.querySelector('.toast-gone')!
      expect(copy.classList.contains('toast-gone--stays')).toBe(false)
      expect(copy.hasAttribute('inert')).toBe(true)
      expect(copy.getAttribute('aria-hidden')).toBe('true')
      expect(copy.querySelector('.toast')!.classList.contains('is-leaving')).toBe(true)
      expect(copy.querySelector('button')).toBeNull()
      // The toast that shows is the first one in the page, with the new words.
      expect(document.querySelector('.toast')!.textContent).toBe('Link copied.')
      expect(document.querySelectorAll('.toast:not(.is-leaving)')).toHaveLength(1)
      act(() => vi.advanceTimersByTime(300))
      expect(copies()).toHaveLength(1)
      act(() => vi.advanceTimersByTime(200))
      expect(copies()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('other words in the same place are not swapped in one frame either: the old words leave and the new ones come in', () => {
    const seen = animations()
    drawn({ top: 100, bottom: 144 })
    const { rerender } = render(<Page words="Deleted Kites. Wishes stay in your wishlist." />)
    rerender(<Page words="Deleted Kites. Its link has not stopped yet. Hippo keeps trying." />)
    expect(copies()).toEqual([['Deleted Kites. Wishes stay in your wishlist.', 'translateY(0px)']])
    // In the same place nothing rises or sinks: the new words come in over the old ones,
    // which fade under them, and the dark surface is whole throughout.
    expect(seen).toEqual([['toast', [{ opacity: 0 }, { opacity: 1 }]]])
    expect(timings[0]?.delay).toBeUndefined()
    expect(document.querySelector('.toast-gone')!.classList.contains('toast-gone--stays')).toBe(true)
    // A third message within the fade: both copies leave, each where it was.
    rerender(<Page words="Link copied." />)
    expect(copies().map((c) => c[0])).toEqual(['Deleted Kites. Wishes stay in your wishlist.', 'Deleted Kites. Its link has not stopped yet. Hippo keeps trying.'])
  })

  it('a toast that is put a few px lower, still on the place it had, changes as in the same place: nothing rises or sinks through the old words', () => {
    const seen = animations()
    // The row ends 4 px above the toast's own place: its nearest clear place is 4 px lower.
    drawn({ top: 100, bottom: 664 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#far')!)
    rerender(<Page words="Link copied." />)
    expect(lift()).toBe('')
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Prices are hidden." />)
    expect(lift()).toBe('-4px')
    expect(copies()).toEqual([['Link copied.', 'translateY(-4px)']])
    expect(document.querySelector('.toast-gone')!.classList.contains('toast-gone--stays')).toBe(true)
    expect(seen).toEqual([['toast', [{ opacity: 0 }, { opacity: 1 }]]])
  })

  it('copies that are leaving stay where they were when the toast is put elsewhere again', () => {
    animations()
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Prices are hidden." />)
    fireEvent.pointerDown(container.querySelector('#far')!)
    rerender(<Page words="Link copied." />)
    expect(copies()).toEqual([['Prices are hidden.', 'translateY(-117px)']])
    // The toast goes back up while the first copy is still leaving: that copy is where the
    // toast is now, and the second one 117 under it.
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Prices are shown." />)
    expect(lift()).toBe('117px')
    expect(copies()).toEqual([
      ['Prices are hidden.', 'translateY(0px)'],
      ['Link copied.', 'translateY(117px)'],
    ])
  })

  it('a toast that is dismissed while it is still coming in after a change leaves from where it is', () => {
    const seen = animations()
    drawn({ top: 100, bottom: 144 })
    const { rerender } = render(<Page words="Link copied." />)
    rerender(<Page words="Prices are hidden." />)
    expect(seen).toHaveLength(1)
    // Half way in, the toast is dismissed.
    const pill = document.querySelector<HTMLElement>('.toast')!
    pill.style.opacity = '0.4'
    rerender(<Page words="Prices are hidden." open={false} />)
    expect(pill.classList.contains('is-leaving')).toBe(true)
    // Its way in is ended, and it goes out from the strength it had: not to the end of the way in first.
    expect(cancelled).toEqual(['toast'])
    expect(seen[1]).toEqual(['toast is-leaving', [{ opacity: '0.4', transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(8px)' }]])
    expect(timings[1]).toMatchObject({ fill: 'forwards' })
  })

  it('a toast that is dismissed at rest, or after its way in is over, leaves as every toast does', () => {
    const seen = animations()
    drawn({ top: 100, bottom: 144 })
    // (Its first way in, the stylesheet's, takes 180 ms: it is at its end.)
    firstWayIn = 180
    const { rerender } = render(<Page words="Link copied." />)
    rerender(<Page words="Link copied." open={false} />)
    expect(seen).toEqual([])
    rerender(<Page words="Link copied." />)
    rerender(<Page words="Prices are hidden." />)
    running = false
    const before = seen.length
    rerender(<Page words="Prices are hidden." open={false} />)
    expect(seen).toHaveLength(before)
    expect(cancelled).toEqual([])
  })

  it('a toast that is dismissed in its first way in leaves from where that had got to, not from full strength', () => {
    const seen = animations()
    drawn({ top: 100, bottom: 144 })
    // (50 ms of its way in were drawn when it is dismissed.)
    firstWayIn = 50
    const { rerender } = render(<Page words="Link copied." />)
    expect(seen).toEqual([])
    const pill = document.querySelector<HTMLElement>('.toast')!
    // (What the page shows of the way in at that time: read while the same animation is held there.)
    pill.style.opacity = '0.3'
    pill.style.transform = 'matrix(1, 0, 0, 1, 0, 5)'
    running = false
    rerender(<Page words="Link copied." open={false} />)
    expect(pill.classList.contains('is-leaving')).toBe(true)
    expect(seen).toEqual([
      ['toast is-leaving', ENTRANCE],
      ['toast is-leaving', [{ opacity: '0.3', transform: 'matrix(1, 0, 0, 1, 0, 5)' }, { opacity: 0, transform: 'translateY(8px)' }]],
    ])
    // The way in is held at the time it was at, and is not left running.
    expect(timings[0]).toMatchObject({ duration: 180 })
    expect(heldAt).toEqual([50])
    expect(cancelled).toEqual(['toast is-leaving'])
    expect(timings[1]).toMatchObject({ duration: 160, fill: 'forwards' })
  })

  it('a message that comes while the toast before it is leaving: the old words go on leaving in a copy, and are not gone in one frame', async () => {
    animations()
    drawn({ top: 100, bottom: 144 })
    const { rerender } = render(<Page words="Link copied." />)
    rerender(<Page words="Link copied." open={false} />)
    await new Promise((resolve) => setTimeout(resolve, 40))
    rerender(<Page words="Prices are hidden." />)
    expect(document.querySelector('.toast')!.textContent).toBe('Prices are hidden.')
    expect(document.querySelector('.toast')!.classList.contains('is-leaving')).toBe(false)
    expect(copies()).toEqual([['Link copied.', 'translateY(0px)']])
    const copy = document.querySelector<HTMLElement>('.toast-gone')!
    expect(copy.classList.contains('toast-gone--stays')).toBe(false)
    // It goes on from where it had got to (40 ms or more into its 160).
    const delay = Number.parseFloat(copy.querySelector<HTMLElement>('.toast')!.style.animationDelay)
    expect(delay).toBeLessThanOrEqual(-35)
    expect(delay).toBeGreaterThan(-160)
    // One that comes when the toast before it has gone has nothing to copy.
    rerender(<Page words="Prices are hidden." open={false} />)
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(copies()).toEqual([])
    rerender(<Page words="Link copied." />)
    expect(copies()).toEqual([])
  })

  it('a message that comes elsewhere while the toast before it is leaving: the copies that were leaving already stay where they were, and the old words leave where they were', () => {
    animations()
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#far')!)
    rerender(<Page words="Link copied." />)
    rerender(<Page words="Notes are hidden." />)
    expect(lift()).toBe('')
    expect(copies()).toEqual([['Link copied.', 'translateY(0px)']])
    rerender(<Page words="Notes are hidden." open={false} />)
    // The next press is on the row that lies where the toast was: its toast is put clear of it.
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Prices are hidden." />)
    const moved = Number.parseFloat(lift())
    expect(Math.abs(moved)).toBeGreaterThan(40)
    expect(copies()).toEqual([
      ['Link copied.', `translateY(${moved}px)`],
      ['Notes are hidden.', `translateY(${moved}px)`],
    ])
  })

  it('with reduced motion a toast that is dismissed is gone at once, and the next message has no copy of it', () => {
    animations()
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as never
    drawn({ top: 100, bottom: 144 })
    const { rerender } = render(<Page words="Link copied." />)
    rerender(<Page words="Link copied." open={false} />)
    expect(document.querySelector('.toast')).toBeNull()
    rerender(<Page words="Prices are hidden." />)
    expect(document.querySelector('.toast')!.textContent).toBe('Prices are hidden.')
    expect(copies()).toEqual([])
  })

  it('the same words again in the same place: the pill pulses once, and no copy is made', () => {
    const seen = animations()
    drawn({ top: 100, bottom: 144 })
    const view = (again: number) => <Toast open message="Link copied." again={again} onDismiss={() => undefined} />
    const { rerender } = render(view(0))
    rerender(view(1))
    expect(copies()).toEqual([])
    expect(seen).toEqual([['toast', [{ transform: 'scale(1)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }]]])
  })

  it('with reduced motion nothing leaves or comes in: the new words dim and come back', () => {
    const seen = animations()
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as never
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Prices are hidden." />)
    fireEvent.pointerDown(container.querySelector('#far')!)
    rerender(<Page words="Link copied." />)
    expect(lift()).toBe('0px')
    expect(copies()).toEqual([])
    expect(seen).toEqual([['toast__message', [{ opacity: 0.35 }, { opacity: 1 }]]])
  })

  it('is not moved for a press on the toast itself', () => {
    drawn({ top: 675, bottom: 719 })
    const { container, rerender } = render(<Page words="Prices are hidden." />)
    fireEvent.pointerDown(container.querySelector('.toast__close')!)
    rerender(<Page words="Link copied." />)
    expect(lift()).toBe('')
  })
})
