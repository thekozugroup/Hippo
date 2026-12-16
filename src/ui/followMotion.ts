/**
 * Motion for what follows a part that a press changes: kept apart from `motion.ts`, which the
 * first screen loads, because only screens that load later use it. Import it by path.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { aboveWindow, following, glideFrom, holdView, layoutTop, motionOff, ownAnchoring, places } from './motion.ts'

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
 * `tail: false`: only the part's own children. For a part inside one that glides already (its
 * followers are that one's, and are moved once).
 */
export function useFollowMotion(ref: RefObject<HTMLElement | null>, stage: unknown, { tail = true }: { tail?: boolean } = {}): void {
  const last = useRef<{ stage: unknown; width: number; tops: WeakMap<Element, number> } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || el.offsetParent === null) {
      last.current = null
      return
    }
    const before = last.current
    const moving = before !== null && !Object.is(before.stage, stage) && before.width === window.innerWidth
    if (moving) ownAnchoring()
    const { next, kids, after } = places(el, tail)
    last.current = { stage, width: window.innerWidth, tops: next }
    if (!moving) return
    // The whole part is above the window: what is in view is what follows it, and that stays.
    if (aboveWindow(el)) {
      for (const k of after) {
        const was = before.tops.get(k)
        const now = next.get(k)
        if (was === undefined || now === undefined) continue
        if (Math.abs(was - now) > 0.5) holdView(now - was)
        break
      }
      return
    }
    if (motionOff()) return
    // In the order of the page. Something that was not there before (buttons that a share
    // brings) has no place to come from: it moves with what is above it, so it is never drawn at
    // rest while its neighbours glide over it. It reveals itself (`.motion-unfold`).
    let shift = 0
    for (const k of [...kids, ...after]) {
      const was = before.tops.get(k)
      const now = next.get(k)
      if (now === undefined) continue
      if (was !== undefined) shift = was - now
      if (Math.abs(shift) > 0.5) glideFrom(k, shift)
    }
  })
}

/** Where what follows `el` on its sheet is laid out. */
function followerTops(el: HTMLElement): Map<HTMLElement, number> {
  const tops = new Map<HTMLElement, number>()
  for (const k of following(el)) if (k instanceof HTMLElement && (k.offsetWidth > 0 || k.offsetHeight > 0)) tops.set(k, layoutTop(k))
  return tops
}

/**
 * For a part that has just come into the page, or is about to leave it (`Unfold`): what follows
 * it on its sheet glides between where it is with the part and where it is without, for as long
 * as the part takes and on the same curve: `--dur-page` coming in, `--dur-exit` going out.
 * Nothing is remembered between renders: both places are measured now, with the part taken out
 * for a moment (no frame is drawn in between). Returns how far the first of them moves, which
 * is the room the part takes.
 */
export function glideFollowers(el: HTMLElement, direction: 'in' | 'out'): number {
  ownAnchoring()
  const withIt = followerTops(el)
  const box = el.getBoundingClientRect()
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
