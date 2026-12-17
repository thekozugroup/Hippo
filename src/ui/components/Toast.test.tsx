// The toast keeps clear of the control whose press it answers.
import { act, fireEvent, render } from '@testing-library/react'
import { Toast } from './Toast.tsx'

/** How tall the toast is drawn (its words on two lines; more of them make it taller). */
let toastTall = 64
/** Where the switches of the other rows are drawn (up to two), if anywhere. */
let neighbours: { top: number; bottom: number }[] = []

/** Where things are drawn (jsdom draws nothing): the toast's place at rest, and the pressed row. */
function drawn(row: { top: number; bottom: number; target?: { top: number; bottom: number } }, nav?: number) {
  const box = (top: number, bottom: number) => new DOMRect(16, top, 358, bottom - top)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('toast-region')) {
      // (As the browser reports it: lifted by what it is lifted by now.)
      const lift = Number.parseFloat((this as HTMLElement).style.getPropertyValue('--toast-lift')) || 0
      return box(732 - toastTall - lift, 732 - lift)
    }
    const other = this.closest('.next')
    if (other) {
      const at = neighbours[[...document.querySelectorAll('.next')].indexOf(other)]
      return at && this.hasAttribute('data-press-target') ? box(at.top, at.bottom) : box(0, 0)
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
      <label className="next">
        <input type="checkbox" role="switch" /> Show notes <span data-press-target="" />
      </label>
      <label className="next">
        <input type="checkbox" role="switch" /> Show on your wishlist <span data-press-target="" />
      </label>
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

beforeEach(() => {
  toastTall = 64
  neighbours = []
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
})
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

  // Large text on a small phone: the place that is clear of the pressed row is on the next switch.
  it('keeps clear of the other switches too where a place allows it: the next tap is often on the switch beside the pressed one', () => {
    toastTall = 184
    // The toast's own place is 548 to 732. The pressed row is at 100 to 560, with no room
    // above it. Under it (568 to 752) the toast lies on the next row's switch, at 600 to 632.
    expect(pressAt({ top: 100, bottom: 560 })).toBe('-20px')
    neighbours = [{ top: 600, bottom: 632 }]
    // Under that switch, 640 to 824, is out of the window (800): the switch does not count.
    expect(pressAt({ top: 100, bottom: 560 })).toBe('-20px')
    // With a taller window it fits there.
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 840 })
    expect(pressAt({ top: 100, bottom: 560 })).toBe('-92px')
    // Not past what is fixed under the toast.
    expect(pressAt({ top: 100, bottom: 560 }, 790)).toBe('-20px')
    // A switch that the place under the row is clear of changes nothing.
    neighbours = [{ top: 770, bottom: 802 }]
    expect(pressAt({ top: 100, bottom: 560 })).toBe('-20px')
    // The toast's own place (668 to 732) is clear of the row and on another switch: the nearest
    // place that is clear of both, 8 above that switch (618 to 682)
    toastTall = 64
    neighbours = [{ top: 690, bottom: 722 }]
    expect(pressAt({ top: 200, bottom: 560 })).toBe('50px')
    // or, where the row reaches too far down for that, 8 under it (730 to 794).
    expect(pressAt({ top: 200, bottom: 640 })).toBe('-62px')
    // The same where only the pressed switch itself can be cleared (a row taller than the
    // window): 8 under it (708 to 772) is on the next switch, and 8 under that one is free.
    neighbours = [{ top: 716, bottom: 748 }]
    expect(pressAt({ top: 40, bottom: 900, target: { top: 640, bottom: 700 } }, 0)).toBe('-88px')
    neighbours = []
    expect(pressAt({ top: 40, bottom: 900, target: { top: 640, bottom: 700 } }, 0)).toBe('-40px')
    // A switch that is scrolled out of the window has no place beside it: with the next switch
    // in the way of the place under the row (568 to 752) and no room under that one, the toast
    // is not put under a switch far above the window, or above one far under it. No place is
    // clear of both, and the next switch does not count.
    toastTall = 184
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    neighbours = [{ top: 600, bottom: 632 }, { top: -900, bottom: -868 }]
    expect(pressAt({ top: 100, bottom: 560 })).toBe('-20px')
    neighbours = [{ top: 600, bottom: 632 }, { top: 1500, bottom: 1532 }]
    expect(pressAt({ top: 100, bottom: 560 })).toBe('-20px')
  })

  it('of two places as near, above the row and under it, takes the one above', () => {
    // A toast of 440 px at 292 to 732 lies on the row at 492 to 532, and there is no room above
    // the three rows. Above the row (44 to 484) and under it (540 to 980) are both 248 px off.
    toastTall = 440
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1000 })
    expect(pressAt({ top: 492, bottom: 532 })).toBe('248px')
    // One px nearer under it: there.
    expect(pressAt({ top: 491, bottom: 531 })).toBe('-247px')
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
  beforeEach(() => {
    timings = []
    running = true
    cancelled = []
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
        // (What an animation showed is gone with it: the tests put it on the element's style.)
        cancel: () => {
          cancelled.push(name)
          if (this instanceof HTMLElement && this.classList.contains('toast')) {
            this.style.opacity = ''
            this.style.transform = ''
          }
        },
      } as never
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
      expect(seen).toEqual([['toast', ENTRANCE]])
      expect(copies()).toEqual([])
      // The next press is far from the toast, which still shows: it is at its own place again.
      fireEvent.pointerDown(container.querySelector('#far')!)
      rerender(<Page words="Link copied." />)
      expect(lift()).toBe('0px')
      // Nothing glides across the page: the region is not animated. The old words are where
      // they were (117 above the toast's place now), leaving, and cannot be used or read.
      expect(seen).toEqual([
        ['toast', ENTRANCE],
        ['toast', ENTRANCE],
      ])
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
    expect(seen).toEqual([
      ['toast', ENTRANCE],
      ['toast', [{ opacity: 0 }, { opacity: 1 }]],
    ])
    expect(timings[1]?.delay).toBeUndefined()
    expect(document.querySelector('.toast-gone')!.classList.contains('toast-gone--stays')).toBe(true)
    // A third message within the fade: both copies leave, each where it was.
    rerender(<Page words="Link copied." />)
    expect(copies().map((c) => c[0])).toEqual(['Deleted Kites. Wishes stay in your wishlist.', 'Deleted Kites. Its link has not stopped yet. Hippo keeps trying.'])
  })

  it('a toast that is put a few px lower, still on the place it had, changes as in the same place, and glides there with the old words under it: the two are one surface', () => {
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
    // The copy is under the toast, not 4 px above it: the old words and the new ones are in
    // one place, and no strip of the page shows between two surfaces.
    expect(copies()).toEqual([['Link copied.', 'translateY(0px)']])
    expect(document.querySelector('.toast-gone')!.classList.contains('toast-gone--stays')).toBe(true)
    // Both come from where the toast was (4 px higher), in the same time and on the same curve.
    const glide = [{ transform: 'translateY(-4px)' }, { transform: 'translateY(0px)' }]
    expect(seen).toEqual([
      ['toast', ENTRANCE],
      ['toast', [{ opacity: 0 }, { opacity: 1 }]],
      ['toast', glide],
      ['toast-gone toast-gone--stays', glide],
    ])
    expect(timings[2]).toEqual(timings[3])
    // (Added to what else moves them: an entrance that is still running, the place a copy has.)
    expect(timings[2]).toMatchObject({ duration: 180, composite: 'add' })
    expect(timings[2]?.fill).toBeUndefined()
    // The next message is in the same place: the copy that came with the toast stays where it
    // is, and nothing glides again.
    rerender(<Page words="Notes are hidden." />)
    expect(copies()).toEqual([
      ['Link copied.', 'translateY(0px)'],
      ['Prices are hidden.', 'translateY(0px)'],
    ])
    expect(seen).toHaveLength(5)
    expect(seen[4]).toEqual(['toast', [{ opacity: 0 }, { opacity: 1 }]])
  })

  it('a copy that was leaving already stays where it was when the toast is put a few px lower: only the newest goes with the toast', () => {
    const seen = animations()
    drawn({ top: 100, bottom: 664 })
    const { container, rerender } = render(<Page words="" open={false} />)
    fireEvent.pointerDown(container.querySelector('#far')!)
    rerender(<Page words="Link copied." />)
    rerender(<Page words="Notes are hidden." />)
    expect(copies()).toEqual([['Link copied.', 'translateY(0px)']])
    fireEvent.pointerDown(container.querySelector('#row input')!)
    rerender(<Page words="Prices are hidden." />)
    expect(lift()).toBe('-4px')
    // (The toast's place is 4 px lower now: the older copy is 4 px above it, where it was.)
    expect(copies()).toEqual([
      ['Link copied.', 'translateY(-4px)'],
      ['Notes are hidden.', 'translateY(0px)'],
    ])
    expect(seen.filter(([name]) => name.startsWith('toast-gone'))).toHaveLength(1)
  })

  it('the line between the same place and another is the toast\'s own height: a move by less still lies on the old toast, a move by it does not', () => {
    for (const [top, apart] of [
      [729, false],
      [728, true],
    ] as const) {
      const seen = animations()
      drawn({ top: 100, bottom: 144 })
      const { container, rerender, unmount } = render(<Page words="" open={false} />)
      fireEvent.pointerDown(container.querySelector('#far')!)
      rerender(<Page words="Link copied." />)
      expect(lift()).toBe('')
      // The next press is on a row that lies on the toast's place: the toast is put above it.
      drawn({ top, bottom: top + 44 })
      fireEvent.pointerDown(container.querySelector('#row input')!)
      rerender(<Page words="Prices are hidden." />)
      // (The toast is 64 px tall.)
      expect(lift()).toBe(apart ? '64px' : '63px')
      expect(document.querySelector('.toast-gone')!.classList.contains('toast-gone--stays')).toBe(!apart)
      // (Clear of the old one it comes as a toast does, and nothing glides: the copy leaves
      // where it was. Still on it, the two glide to the new place together.)
      const glide = [{ transform: 'translateY(63px)' }, { transform: 'translateY(0px)' }]
      expect(copies()).toEqual([['Link copied.', apart ? 'translateY(64px)' : 'translateY(0px)']])
      expect(seen).toEqual(
        apart
          ? [
              ['toast', ENTRANCE],
              ['toast', ENTRANCE],
            ]
          : [
              ['toast', ENTRANCE],
              ['toast', [{ opacity: 0 }, { opacity: 1 }]],
              ['toast', glide],
              ['toast-gone toast-gone--stays', glide],
            ],
      )
      unmount()
    }
  })

  it('a toast that is put higher is clear of the old one by the old one\'s height: a short toast above a tall one that it still lies on changes as in the same place', () => {
    const moved = (before: number, after: number, down = false) => {
      const seen = animations()
      // The first toast answers a press far from it (or, for a move down, on a row at its place),
      // the second a press on a row at its place (or far from it).
      const far = () => fireEvent.pointerDown(container.querySelector('#far')!)
      const onRow = () => fireEvent.pointerDown(container.querySelector('#row input')!)
      drawn({ top: 712, bottom: 756 })
      toastTall = before
      const { container, rerender, unmount } = render(<Page words="" open={false} />)
      if (down) onRow()
      else far()
      rerender(<Page words="Prices are hidden. Not sent to friends yet. Hippo keeps trying." />)
      const first = Number.parseFloat(lift() || '0')
      toastTall = after
      if (down) far()
      else onRow()
      rerender(<Page words="Link copied." />)
      const by = Number.parseFloat(lift() || '0') - first
      const stays = document.querySelector('.toast-gone')!.classList.contains('toast-gone--stays')
      unmount()
      return { by, stays, entrance: seen[1]![1] }
    }
    // A toast of 120 px, then one of 44 px put 80 px higher: it lies on the place the tall one has.
    const onIt = moved(120, 44)
    expect(onIt.by).toBe(80)
    expect(onIt.stays).toBe(true)
    expect(onIt.entrance).toEqual([{ opacity: 0 }, { opacity: 1 }])
    // The other way round, by the same 80 px: the tall one is clear of the short one's place.
    const clear = moved(44, 120)
    expect(clear.by).toBe(80)
    expect(clear.stays).toBe(false)
    expect(clear.entrance).toEqual(ENTRANCE)
    // A toast that is put lower reaches up by its own height: a tall one 80 px lower lies on the
    // short one's place, a short one 80 px lower is clear of the tall one's.
    const under = moved(44, 120, true)
    expect(under.by).toBe(-80)
    expect(under.stays).toBe(true)
    const below = moved(120, 44, true)
    expect(below.by).toBe(-80)
    expect(below.stays).toBe(false)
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
    expect(seen).toHaveLength(2)
    // Half way in, the toast is dismissed.
    const pill = document.querySelector<HTMLElement>('.toast')!
    pill.style.opacity = '0.4'
    rerender(<Page words="Prices are hidden." open={false} />)
    expect(pill.classList.contains('is-leaving')).toBe(true)
    // Its way in is ended, and it goes out from the strength it had: not to the end of the way in first.
    expect(cancelled).toEqual(['toast'])
    expect(seen[2]).toEqual(['toast is-leaving', [{ opacity: '0.4', transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(8px)' }]])
    expect(timings[2]).toMatchObject({ fill: 'forwards' })
  })

  it('a toast that is dismissed while it comes in, and a message right after: its exit is ended, and the copy of it goes on from what the exit had got to', () => {
    animations()
    drawn({ top: 100, bottom: 144 })
    const { rerender } = render(<Page words="Link copied." />)
    rerender(<Page words="Prices are hidden." />)
    const pill = document.querySelector<HTMLElement>('.toast')!
    pill.style.opacity = '0.4'
    const now = vi.spyOn(performance, 'now').mockReturnValue(50_000)
    rerender(<Page words="Prices are hidden." open={false} />)
    expect(cancelled).toEqual(['toast'])
    // The exit has got to a quarter of full strength, 3 px down, when the next message comes
    // 60 ms later.
    pill.style.opacity = '0.25'
    pill.style.transform = 'matrix(1, 0, 0, 1, 0, 3)'
    now.mockReturnValue(50_060)
    rerender(<Page words="Notes are shown." />)
    now.mockRestore()
    // The exit is ended (it would hold the toast at nothing), and the toast comes as one that comes.
    expect(cancelled).toEqual(['toast', 'toast is-leaving'])
    expect(document.querySelector('.toast')).toBe(pill)
    expect(pill.classList.contains('is-leaving')).toBe(false)
    const copy = Array.from(document.querySelectorAll<HTMLElement>('.toast-gone')).find((c) => c.textContent === 'Prices are hidden.')!.querySelector<HTMLElement>('.toast')!
    // Not from full strength again: from what was seen of it, for the time that is left of the 160 ms.
    expect(copy.style.opacity).toBe('0.25')
    expect(copy.style.transform).toBe('matrix(1, 0, 0, 1, 0, 3)')
    expect(copy.style.animationDelay).toBe('')
    expect(copy.style.animationDuration).toBe('100ms')
    // That was of that exit alone: the next toast, dismissed at rest and followed by a message
    // while it leaves, has a copy that goes on with the exit every toast has.
    pill.style.opacity = ''
    pill.style.transform = ''
    running = false
    rerender(<Page words="Notes are shown." open={false} />)
    rerender(<Page words="Link copied." />)
    const next = Array.from(document.querySelectorAll<HTMLElement>('.toast-gone')).find((c) => c.textContent === 'Notes are shown.')!.querySelector<HTMLElement>('.toast')!
    expect(next.style.opacity).toBe('')
    expect(next.style.animationDuration).toBe('')
    expect(Number.parseFloat(next.style.animationDelay)).toBeLessThanOrEqual(0)
  })

  it('dismissed with focus on its button, the toast gives focus back to where it came from; where that is gone or was nothing, focus is left alone', () => {
    const { container, rerender } = render(<Page words="Link copied." />)
    const far = container.querySelector<HTMLElement>('#far')!
    const close = document.querySelector<HTMLElement>('.toast__close')!
    const enter = (from: HTMLElement | null) => {
      // (Focus comes to the button from `from`, or from nothing.)
      if (from === null) (document.activeElement as HTMLElement | null)?.blur()
      else from.focus()
      close.focus()
    }
    far.focus()
    enter(far)
    fireEvent.click(close)
    expect(document.activeElement).toBe(far)
    // Focus that moves within the toast came from the same place still.
    enter(far)
    fireEvent.focusIn(close, { relatedTarget: document.querySelector('.toast__message') })
    fireEvent.click(close)
    expect(document.activeElement).toBe(far)
    // A click on the button in a browser that gives it no focus: focus is where it is, and stays.
    const field = container.querySelector<HTMLElement>('#row input')!
    enter(far)
    close.blur()
    field.focus()
    fireEvent.click(close)
    expect(document.activeElement).toBe(field)
    // Once only: the next dismissal, with focus that came from nothing, moves nothing.
    enter(null)
    fireEvent.click(close)
    expect(document.activeElement).toBe(close)
    // The control it came from has left the page.
    enter(field)
    rerender(<Page words="Link copied." row={false} />)
    fireEvent.click(close)
    expect(document.activeElement).toBe(close)
  })

  it('focus that is given back is brought into view for someone using the keyboard, and scrolls nothing after a click', () => {
    const { container } = render(<Page words="Link copied." />)
    const far = container.querySelector<HTMLElement>('#far')!
    const close = document.querySelector<HTMLElement>('.toast__close')!
    const asked: (FocusOptions | undefined)[] = []
    const focus = far.focus.bind(far)
    far.focus = (options?: FocusOptions) => {
      asked.push(options)
      focus(options)
    }
    fireEvent.keyDown(far, { key: 'Tab' })
    focus()
    close.focus()
    fireEvent.keyDown(close, { key: 'Enter' })
    fireEvent.click(close)
    expect(document.activeElement).toBe(far)
    expect(asked).toEqual([{ preventScroll: false }])
    focus()
    close.focus()
    fireEvent.pointerDown(close)
    fireEvent.click(close)
    expect(document.activeElement).toBe(far)
    expect(asked).toEqual([{ preventScroll: false }, { preventScroll: true }])
  })

  it('a toast that is dismissed at rest, or after its way in is over, leaves as every toast does', () => {
    const seen = animations()
    drawn({ top: 100, bottom: 144 })
    const { rerender } = render(<Page words="Link copied." />)
    expect(seen).toEqual([['toast', ENTRANCE]])
    // (Its first way in is over.)
    running = false
    rerender(<Page words="Link copied." open={false} />)
    expect(seen).toHaveLength(1)
    running = true
    rerender(<Page words="Link copied." />)
    rerender(<Page words="Prices are hidden." />)
    running = false
    const before = seen.length
    rerender(<Page words="Prices are hidden." open={false} />)
    expect(seen).toHaveLength(before)
    expect(cancelled).toEqual([])
  })

  it('a toast comes in the same way the first time as after a change, and one that is dismissed in its first way in leaves from where that had got to, not from full strength', () => {
    for (const [opacity, transform] of [
      // (50 ms of its way in were drawn when it is dismissed.)
      ['0.3', 'matrix(1, 0, 0, 1, 0, 5)'],
      // (Dismissed before its first frame: nothing of it was drawn, and nothing of it is shown.)
      ['0', 'matrix(1, 0, 0, 1, 0, 8)'],
    ] as const) {
      const seen = animations()
      timings = []
      cancelled = []
      drawn({ top: 100, bottom: 144 })
      const { rerender, unmount } = render(<Page words="Link copied." />)
      // The way in is run by the page, with the time and the curve the stylesheet has for it:
      // one that can be asked where it is, whenever the toast is dismissed.
      expect(seen).toEqual([['toast', ENTRANCE]])
      expect(timings[0]).toMatchObject({ duration: 180 })
      expect(timings[0]?.fill).toBeUndefined()
      const pill = document.querySelector<HTMLElement>('.toast')!
      pill.style.opacity = opacity
      pill.style.transform = transform
      rerender(<Page words="Link copied." open={false} />)
      expect(pill.classList.contains('is-leaving')).toBe(true)
      // The way in is ended, and the toast goes out from what was seen of it.
      expect(cancelled).toEqual(['toast'])
      expect(seen).toEqual([
        ['toast', ENTRANCE],
        ['toast is-leaving', [{ opacity, transform }, { opacity: 0, transform: 'translateY(8px)' }]],
      ])
      expect(timings[1]).toMatchObject({ duration: 160, fill: 'forwards' })
      unmount()
    }
  })

  it('with reduced motion a toast has no way in of its own', () => {
    const seen = animations()
    window.matchMedia = ((q: string) => ({ matches: true, media: q })) as never
    drawn({ top: 100, bottom: 144 })
    render(<Page words="Link copied." />)
    expect(seen).toEqual([])
  })

  it('a message that comes while the toast before it is leaving: the old words go on leaving in a copy, and are not gone in one frame', async () => {
    animations()
    drawn({ top: 100, bottom: 144 })
    const { rerender } = render(<Page words="Link copied." />)
    // (The toast is at rest: its way in is over.)
    running = false
    rerender(<Page words="Link copied." open={false} />)
    await new Promise((resolve) => setTimeout(resolve, 40))
    rerender(<Page words="Prices are hidden." />)
    expect(document.querySelector('.toast')!.textContent).toBe('Prices are hidden.')
    expect(document.querySelector('.toast')!.classList.contains('is-leaving')).toBe(false)
    expect(copies()).toEqual([['Link copied.', 'translateY(0px)']])
    const copy = document.querySelector<HTMLElement>('.toast-gone')!
    expect(copy.classList.contains('toast-gone--stays')).toBe(false)
    // It goes on from where it had got to (40 ms or more into its 160).
    expect(copy.querySelector<HTMLElement>('.toast')!.style.opacity).toBe('')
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
    expect(seen).toEqual([
      ['toast', ENTRANCE],
      ['toast', [{ transform: 'scale(1)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }]],
    ])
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
