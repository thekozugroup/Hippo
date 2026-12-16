/**
 * Motion for what follows a part that a press changes: kept apart from `motion.ts`, which the
 * first screen loads, because only screens that load later use it. Import it by path.
 */
import { useInsertionEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { browserAnchoring, following, glideFrom, givePageHold, heldBy, holdView, layoutTop, motionOff, ownAnchoring, places, takePageHold, useOwnAnchoring } from './motion.ts'

/**
 * What the parts of the commit under way have measured so far, by element: how far it moved
 * (`by`) as seen from the part `from`. Two parts can change in one commit (a result that goes
 * from under a link to the page's status line, a row that is taken off as a line comes further
 * up), and what follows both is measured by both. A part measures everything that changed
 * between its own top and the element, so of two parts the one that is first in the page has
 * measured the most: a part that comes after it in the page adds nothing for that element, and
 * one that comes before it adds only what the other had not seen. Each part moves the window
 * and starts glides for its own share, and the shares add up (a glide carries on from one that
 * is under way). Emptied as each commit begins.
 */
let measured: Map<Element, { by: number; from: HTMLElement }> | null = null

/** A part's own share of how far each of `all` moved (see `measured`). */
function ownShares(el: HTMLElement, all: readonly Element[], was: (k: Element) => number | undefined, now: (k: Element) => number | undefined): Map<Element, number> {
  const seen = (measured ??= new Map())
  const own = new Map<Element, number>()
  for (const k of all) {
    const a = was(k)
    const b = now(k)
    if (a === undefined || b === undefined) continue
    const before = seen.get(k)
    // (A part inside this one comes after it in the page as well.)
    const widest = !before || before.from === el || (el.compareDocumentPosition(before.from) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    own.set(k, widest ? b - a - (before?.by ?? 0) : 0)
    if (widest) seen.set(k, { by: b - a, from: el })
  }
  return own
}

/**
 * FLIP for a part of a page whose content changes with its state (a button that becomes a
 * link's box, a result that appears under it): on the render where `stage` changes, the part's
 * own children and what follows it on its sheet glide from where they were at the render before,
 * in step with the content that unfolds (`.motion-unfold`, the same time and curve). A child or
 * follower that is new with the change moves with the one before it. The caller
 * says in `stage` which changes those are: mostly ones a press asked for, and also the same
 * change when it comes later by itself (a send that is tried again and gets through). On every
 * other render the places are only noted: a change that is not in `stage` (a section opened
 * elsewhere, text that wraps differently) moves nothing here. A part that is not laid out
 * (inside a closed section) has no places, and the next change does not glide.
 *
 * A change that begins above the window moves nothing in view: the window goes with it
 * (`heldBy`), and only what is seen to move glides. A page that gets shorter at its end keeps its length
 * (`pageHold`), so the window is not pushed and what follows glides up as in the middle of a page.
 *
 * Parts that change in one commit, one inside the other or one after the other, each move the
 * window and what follows for their own share of the change (`measured`).
 *
 * `tail: false`: only the part's own children. For a part inside one that glides already (its
 * followers are that one's, and are moved once; so is the window).
 *
 * A `stage` of `undefined` is no stage yet (the part's data is still being read): the change to
 * or from it moves nothing.
 */
export function useFollowMotion(ref: RefObject<HTMLElement | null>, stage: unknown, { tail = true }: { tail?: boolean } = {}): void {
  const last = useRef<{ stage: unknown; width: number; tops: WeakMap<Element, number>; tall: WeakMap<Element, number>; all: readonly Element[] } | null>(null)
  const hold = useRef<ReturnType<typeof takePageHold> | null>(null)
  // Before any part of the page reads a place in this commit (see `ownAnchoring`).
  useOwnAnchoring()
  // (Before any part measures in this commit: what the last commit's parts measured is over.)
  useInsertionEffect(() => {
    measured = null
  })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || el.offsetParent === null) {
      last.current = null
      browserAnchoring()
      return
    }
    const before = last.current
    const moving = before !== null && before.stage !== undefined && stage !== undefined && !Object.is(before.stage, stage) && before.width === window.innerWidth
    if (tail) {
      hold.current ??= takePageHold()
      if (moving) hold.current.settle(true)
      else hold.current.noteSoon()
    }
    const { next, tall, kids, after } = places(el, tail)
    const all = [...kids, ...after]
    last.current = { stage, width: window.innerWidth, tops: next, tall, all }
    if (!moving) {
      browserAnchoring()
      return
    }
    // Where each element was, for this part's share of the change: another part that changed in
    // this commit has moved the window and started glides for its own (`measured`).
    const own = ownShares(el, all, (k) => before.tops.get(k), (k) => next.get(k))
    const was = (k: Element) => {
      const share = own.get(k)
      const now = next.get(k)
      return share === undefined || now === undefined ? before.tops.get(k) : now - share
    }
    const { held, from } = tail ? heldBy(before.all, all, was, (k) => next.get(k), (k) => before.tall.get(k), el.getBoundingClientRect().top) : { held: 0, from: 0 }
    if (Math.abs(held) > 0.5) holdView(held)
    if (motionOff()) return
    // In the order of the page. Something that was not there before (buttons that a share
    // brings) has no place to come from: it moves with what is above it, so it is never drawn at
    // rest while its neighbours glide over it. It reveals itself (`.motion-unfold`).
    let shift = 0
    for (const k of all.slice(from)) {
      const share = own.get(k)
      if (next.get(k) === undefined) continue
      if (share !== undefined) shift = held - share
      if (Math.abs(shift) > 0.5) glideFrom(k, shift)
    }
  })
  // A layout that changed with no render of this part is not a move: a line that another part
  // of the page shows after a wait, "Details" that the reader opened, a new text size. The
  // places are read again then, so the next change of `stage` does not glide from old ones. The
  // part's own size tells of a change inside it, the sheet's of one that moved what follows.
  // (The part may come later than the component, so what is watched is checked on every render.)
  const watch = useRef<{ el: HTMLElement; observer: ResizeObserver } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if ((watch.current?.el ?? null) === el) return
    watch.current?.observer.disconnect()
    watch.current = null
    if (!el || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => {
      const noted = last.current
      if (!noted || el.offsetParent === null) return
      const { next, tall, kids, after } = places(el, tail)
      last.current = { stage: noted.stage, width: window.innerWidth, tops: next, tall, all: [...kids, ...after] }
    })
    observer.observe(el)
    const sheet = tail ? el.closest('.sheet') : null
    if (sheet && sheet !== el) observer.observe(sheet)
    watch.current = { el, observer }
  })
  useLayoutEffect(
    () => () => {
      watch.current?.observer.disconnect()
      watch.current = null
      if (hold.current) givePageHold()
      hold.current = null
    },
    [],
  )
}

/** Where what follows `el` on its sheet is laid out. */
function followerTops(el: HTMLElement): Map<HTMLElement, number> {
  const tops = new Map<HTMLElement, number>()
  for (const k of following(el)) if (k instanceof HTMLElement && (k.offsetWidth > 0 || k.offsetHeight > 0)) tops.set(k, layoutTop(k))
  return tops
}

/**
 * Where what follows `el` on its sheet is with the part and without it, measured now with the
 * part taken out for a moment (no frame is drawn in between), and the room the part takes: how
 * far the first of them moves.
 */
function measureRoom(el: HTMLElement): { withIt: Map<HTMLElement, number>; without: Map<HTMLElement, number>; room: number | null } {
  const withIt = followerTops(el)
  // Measured without the part, the page is shorter for a moment. A window near the page's end
  // is past that end, and the browser moves it there at once: it is put back where it was.
  const scrolled = window.scrollY
  const display = el.style.display
  el.style.display = 'none'
  const without = followerTops(el)
  el.style.display = display
  if (window.scrollY !== scrolled) {
    void el.offsetHeight
    window.scrollTo({ top: scrolled, behavior: 'instant' })
  }
  let room: number | null = null
  for (const [k, there] of withIt) {
    const bare = without.get(k)
    if (bare === undefined) continue
    room = there - bare
    break
  }
  return { withIt, without, room }
}

/**
 * For a part that has just come into the page, or is about to leave it (`Unfold`): what follows
 * it on its sheet glides between where it is with the part and where it is without, for as long
 * as the part takes and on the same curve: `--dur-page` coming in, `--dur-exit` going out.
 * Nothing is remembered between renders: both places are measured now (`measureRoom`). Returns
 * the room the part takes.
 */
export function glideFollowers(el: HTMLElement, direction: 'in' | 'out'): number {
  ownAnchoring()
  const box = el.getBoundingClientRect()
  const { withIt, without, room } = measureRoom(el)
  // Its place is above the window (coming in), or all of it is (going out): what is in view is
  // what follows it, and that stays where it is.
  const unseen = box.height > 0 && (direction === 'in' ? box.top < 0 : box.bottom <= 0)
  if (unseen && room !== null) {
    if (Math.abs(room) > 0.5) holdView(direction === 'in' ? room : -room)
    return room
  }
  if (motionOff()) return room ?? el.offsetHeight
  for (const [k, there] of withIt) {
    const bare = without.get(k)
    if (bare === undefined || Math.abs(there - bare) <= 0.5) continue
    if (direction === 'in') glideFrom(k, bare - there)
    else glideFrom(k, there - bare, true)
  }
  return room ?? el.offsetHeight
}
