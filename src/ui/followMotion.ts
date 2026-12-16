/**
 * Motion for what follows a part that a press changes: kept apart from `motion.ts`, which the
 * first screen loads, because only screens that load later use it. Import it by path.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { following, glideFrom, layoutTop, motionOff, places } from './motion.ts'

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
 */
export function useFollowMotion(ref: RefObject<HTMLElement | null>, stage: unknown): void {
  const last = useRef<{ stage: unknown; width: number; tops: WeakMap<Element, number> } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || el.offsetParent === null) {
      last.current = null
      return
    }
    const { next, kids, after } = places(el, true)
    const before = last.current
    last.current = { stage, width: window.innerWidth, tops: next }
    if (!before || Object.is(before.stage, stage) || before.width !== window.innerWidth || motionOff()) return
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
  const withIt = followerTops(el)
  const display = el.style.display
  el.style.display = 'none'
  const without = followerTops(el)
  el.style.display = display
  let room: number | null = null
  for (const [k, there] of withIt) {
    const bare = without.get(k)
    if (bare === undefined) continue
    room ??= there - bare
    if (Math.abs(there - bare) <= 0.5 || motionOff()) continue
    if (direction === 'in') glideFrom(k, bare - there)
    else glideFrom(k, there - bare, true)
  }
  return room ?? el.offsetHeight
}
