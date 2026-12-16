// Motion helpers for components that animate with the Web Animations API.
// Timings come from the motion tokens in styles/tokens.css, read at run time,
// so CSS and script never drift apart.

import { useLayoutEffect, useRef, type RefObject } from 'react'

const cache = new Map<string, number>()

/** A duration token (`--dur-page`) in milliseconds; `fallback` when it cannot be read. */
export function durationToken(name: string, fallback: number): number {
  const hit = cache.get(name)
  if (hit !== undefined) return hit
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const ms = raw.endsWith('ms') ? parseFloat(raw) : raw.endsWith('s') ? parseFloat(raw) * 1000 : NaN
  const value = Number.isFinite(ms) ? ms : fallback
  if (Number.isFinite(ms)) cache.set(name, value)
  return value
}

/** An easing token (`--ease-move`); `fallback` when it cannot be read. */
export function easingToken(name: string, fallback: string): string {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

/** True when animation should be skipped: reduced motion, or no Web Animations support. */
export function motionOff(): boolean {
  if (typeof window === 'undefined' || typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return true
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** What follows `el` on its sheet: its later siblings, and those of each ancestor up to the sheet. */
function following(el: Element): Element[] {
  const out: Element[] = []
  for (let node: Element | null = el; node && !node.classList.contains('sheet'); node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) out.push(next)
  }
  return out
}

/**
 * Where an element is laid out on the page, leaving out transforms: a glide that is still playing
 * must not count as a move when the next render measures (a second glide would start from it).
 */
function layoutTop(el: HTMLElement): number {
  let top = 0
  for (let node: Element | null = el; node instanceof HTMLElement; node = node.offsetParent) top += node.offsetTop
  return top
}

/** Where a list's children are (and, with `tail`, what follows the list), from the list's own top. */
function places(el: HTMLElement, tail: boolean): { next: WeakMap<Element, number>; kids: HTMLElement[]; after: HTMLElement[] } {
  const base = layoutTop(el)
  const next = new WeakMap<Element, number>()
  const laidOut = (k: Element): k is HTMLElement => k instanceof HTMLElement
  const kids = Array.from(el.children).filter(laidOut)
  const after = tail ? following(el).filter(laidOut) : []
  for (const k of kids) next.set(k, layoutTop(k) - base)
  for (const k of after) {
    // Something that takes no room (a closed dialog) has no place to glide from.
    if (k.offsetWidth > 0 || k.offsetHeight > 0) next.set(k, layoutTop(k) - base)
  }
  return { next, kids, after }
}

/**
 * Room kept at the end of the page (a hook of `Screen`, Screen.css: `--page-hold` with
 * `data-page-hold` on the root) so the page does not get shorter under the reader.
 *
 * A card that loses a line while the end of the page is in view makes the page shorter than the
 * window's place in it. The browser then moves the whole page down by that much in one frame.
 * `settle` is called once per render of the list with the page laid out: when the page got
 * shorter than the window needs, the missing length is kept as empty room after the sheet's last
 * part and the window is put back where it was, so what follows the card glides up as it does in
 * the middle of a page and nothing above it moves. The room is given back without anything
 * moving: to a list that grows again, and to the reader's own scrolling, as it leaves the window.
 */
function pageHold() {
  const root = document.documentElement
  let room = 0
  let length: number | null = null
  let scrolled = window.scrollY
  const set = (px: number) => {
    room = Math.max(0, Math.ceil(px - 0.01))
    if (room > 0) {
      root.style.setProperty('--page-hold', `${room}px`)
      root.dataset.pageHold = ''
    } else {
      root.style.removeProperty('--page-hold')
      delete root.dataset.pageHold
    }
  }
  const onScroll = () => {
    scrolled = window.scrollY
    if (room === 0) return
    // The part of the room that the window still shows; the rest can go unseen.
    const seen = scrolled + window.innerHeight - (root.scrollHeight - room)
    if (seen < room - 0.5) set(seen)
  }
  window.addEventListener('scroll', onScroll, { passive: true })
  return {
    /** `keep`: the change is one to hold the page's length for (a part of the list changed height). */
    settle(keep: boolean) {
      // Reading the length lays the page out, which is when the browser moves a window that is
      // past the new end; `scrolled` is where the window was before that.
      const now = root.scrollHeight - room
      const before = length
      length = now
      if (before !== null && !keep) set(0)
      else if (before !== null && now > before + 0.5 && room > 0) set(room - (now - before))
      else if (before !== null && now < before - 0.5) {
        const short = scrolled + window.innerHeight - (now + room)
        if (short > 0.5) {
          set(room + Math.min(short, before - now))
          window.scrollTo({ top: scrolled, behavior: 'instant' })
        }
      }
      scrolled = window.scrollY
    },
    stop() {
      window.removeEventListener('scroll', onScroll)
      set(0)
    },
  }
}

export interface ListMotionOptions {
  /** New children rise in. Default true; false for a list whose new children arrive with a motion of their own. */
  enter?: boolean
  /**
   * Also glide what follows the list on its sheet when the list changes height (a card that
   * grows by a line), so the rest of the page moves with the list and nothing jumps. A list that
   * gets shorter at the end of the page keeps the page's length (see `pageHold`), for the same reason.
   */
  tail?: boolean
}

/**
 * FLIP for a list: children that moved since the last render glide from their old place, and
 * children that are new rise in. Positions are layout positions relative to the container, so
 * neither scrolling between renders nor a glide still under way counts as a move. Nothing
 * animates on the first render. Children are tracked by element identity (React keeps keyed
 * elements), so no keys are needed here.
 */
export function useListMotion(ref: RefObject<HTMLElement | null>, enabled = true, { enter = true, tail = false }: ListMotionOptions = {}): void {
  const last = useRef<WeakMap<Element, number> | null>(null)
  const hold = useRef<ReturnType<typeof pageHold> | null>(null)
  const count = useRef(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    const { next, kids, after } = places(el, tail)
    const prev = last.current
    last.current = next
    // The same children as before, so what changed is a child's own height (a card's line), not
    // which children there are: a list that was swapped for a shorter one is shown from its end.
    if (tail) (hold.current ??= pageHold()).settle(prev !== null && kids.length === count.current && kids.every((k) => prev.has(k)))
    count.current = kids.length
    if (!prev || motionOff()) return
    const dur = durationToken('--dur-page', 280)
    const ease = easingToken('--ease-move', 'ease-out')
    // A glide starts where the element is seen at this moment: its old place, plus what is left
    // of a glide that a second change interrupts (two changes a moment apart never jump).
    const seenTop = el.getBoundingClientRect().top
    const from = new Map<HTMLElement, number>()
    const glide = (k: HTMLElement, before: number, now: number) => {
      const midway = k.getBoundingClientRect().top - seenTop - now
      const start = Math.round((before - now + midway) * 100) / 100
      from.set(k, start)
      k.animate([{ transform: `translateY(${start}px)` }, { transform: 'none' }], { duration: dur, easing: ease })
    }
    let entering = 0
    for (const [i, k] of kids.entries()) {
      const now = next.get(k) ?? 0
      const before = prev.get(k)
      // A child that grew is drawn over the one that slides out from under it for as long as
      // that takes (children of a flex or grid list), so their outlines never cross.
      const above = kids[i - 1]
      if (before !== undefined && above && before - now < -0.5 && (from.get(above) ?? 0) > before - now) {
        above.animate([{ zIndex: 1 }, { zIndex: 1 }], { duration: dur })
      }
      if (before === undefined) {
        if (!enter) continue
        k.animate(
          [
            { opacity: 0, transform: 'translateY(8px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: durationToken('--dur', 180), delay: Math.min(entering++, 5) * durationToken('--stagger', 18), easing: ease, fill: 'backwards' },
        )
      } else if (Math.abs(before - now) > 0.5) glide(k, before, now)
    }
    for (const k of after) {
      const now = next.get(k)
      const before = prev.get(k)
      if (now !== undefined && before !== undefined && Math.abs(before - now) > 0.5) glide(k, before, now)
    }
  })
  // A layout that changed with no render (a phone turned, the font arriving, a new text size) is
  // not a move: the places are read again then, so the next render does not glide from old ones.
  // The list may come later than the component (a screen that loads first), so the element being
  // watched is checked on every render.
  const watch = useRef<{ el: HTMLElement; observer: ResizeObserver } | null>(null)
  useLayoutEffect(() => {
    const el = enabled ? ref.current : null
    if ((watch.current?.el ?? null) === el) return
    watch.current?.observer.disconnect()
    watch.current = null
    if (!el || typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(() => {
      if (last.current) last.current = places(el, tail).next
    })
    observer.observe(el)
    watch.current = { el, observer }
  })
  useLayoutEffect(
    () => () => {
      watch.current?.observer.disconnect()
      watch.current = null
      hold.current?.stop()
      hold.current = null
    },
    [],
  )
}

/**
 * FLIP for one part of a page: when what is above it grows or shrinks between renders (a line of
 * chips that comes or goes), the part glides to its new place and does not jump. Its place is its
 * layout offset, so scrolling and its own transforms do not count; a window that changed width
 * since the last render has laid everything out again, and that is not a move either. A change
 * that interrupts a glide carries on from where the part is. While `enabled` is false nothing is
 * remembered, so the first render after loading never animates.
 */
export function useShiftMotion(ref: RefObject<HTMLElement | null>, enabled = true): void {
  const last = useRef<{ top: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !enabled) {
      last.current = null
      return
    }
    const now = { top: el.offsetTop, width: window.innerWidth }
    const before = last.current
    last.current = now
    if (!before || before.width !== now.width || Math.abs(before.top - now.top) <= 0.5 || motionOff()) return
    glideFrom(el, before.top - now.top)
  })
}

/** Glides `el` to its place from `by` pixels off it, carrying on from a glide that is under way. */
function glideFrom(el: HTMLElement, by: number): void {
  // What is left of a glide still under way (the sixth number of its matrix) is where this one starts.
  const midway = Number.parseFloat(getComputedStyle(el).transform.split(',')[5] ?? '') || 0
  el.animate([{ transform: `translateY(${by + midway}px)` }, { transform: 'none' }], {
    duration: durationToken('--dur-page', 280),
    easing: easingToken('--ease-move', 'ease-out'),
  })
}

/**
 * FLIP for a part of a page whose content changes because of a press (a button that becomes a
 * link's box, a result that appears under it): on the render where `stage` changes, the part's
 * own children and what follows it on its sheet glide from where they were at the render before,
 * in step with the content that unfolds (`.motion-unfold`, the same time and curve). On every
 * other render the places are only noted: a change that was not asked for by the press (a line
 * that comes after a wait, a section opened elsewhere) moves nothing here. A part that is not
 * laid out (inside a closed section) has no places, and the next change does not glide.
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
    for (const k of [...kids, ...after]) {
      const was = before.tops.get(k)
      const now = next.get(k)
      if (was !== undefined && now !== undefined && Math.abs(was - now) > 0.5) glideFrom(k, was - now)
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
 * it on its sheet glides between where it is with the part and where it is without. Nothing is
 * remembered between renders: both places are measured now, with the part taken out for a
 * moment (no frame is drawn in between). Returns how far the first of them moves, which is the
 * room the part takes.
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
    glideFrom(k, direction === 'in' ? bare - there : there - bare)
  }
  return room ?? el.offsetHeight
}
