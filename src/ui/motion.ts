// Motion helpers for components that animate with the Web Animations API.
// Timings come from the motion tokens in styles/tokens.css, read at run time,
// so CSS and script never drift apart.

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { appScrolls } from './appScroll.ts'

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
export function following(el: Element): Element[] {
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
export function layoutTop(el: HTMLElement): number {
  let top = 0
  for (let node: Element | null = el; node instanceof HTMLElement; node = node.offsetParent) top += node.offsetTop
  return top
}

let anchoringBack = 0
/** How many callers have taken the anchoring over and not given it back (`ownAnchoring`). */
let anchoringHeld = 0

/**
 * The app moves what a change of layout pushes by itself (the glides below, `holdView`), so the
 * browser's own scroll anchoring is off for that one layout: left on, it moves the window for the
 * same change, and what is in view jumps one way and then glides back. Call it before the places
 * are read: reading them lays the page out, and that is when the browser moves the window.
 *
 * It stays off until two frames have been drawn, or until every caller that took it has given it
 * back (`browserAnchoring`), whichever is first: several parts may take it in one commit (a
 * notice that unfolds, and the list under it), and one that found nothing moved must not end it
 * for another that did.
 */
export function ownAnchoring(): void {
  const root = document.documentElement
  anchoringHeld += 1
  root.style.setProperty('overflow-anchor', 'none')
  window.cancelAnimationFrame(anchoringBack)
  anchoringBack = window.requestAnimationFrame(() => {
    anchoringBack = window.requestAnimationFrame(() => {
      anchoringHeld = 0
      root.style.removeProperty('overflow-anchor')
    })
  })
}

/** Gives the caller's own take back at once: the layout it read moved nothing. */
function browserAnchoring(): void {
  if (anchoringHeld === 0) return
  anchoringHeld -= 1
  if (anchoringHeld > 0) return
  window.cancelAnimationFrame(anchoringBack)
  document.documentElement.style.removeProperty('overflow-anchor')
}

/**
 * A part that is wholly above the window changed its height (`by`: the room it gained). Nothing
 * in view moves for it: the window goes with the page. Browsers that anchor the scroll do this
 * by themselves and Safari does not; done here (after `ownAnchoring`), it is the same in all of
 * them, and no glide is started for a change nobody sees.
 */
export function holdView(by: number): void {
  appScrolls()
  window.scrollBy({ top: by, behavior: 'instant' })
  for (const told of viewHeld) told()
}

/** Told when `holdView` has moved the window (its scroll event comes a frame later). */
const viewHeld = new Set<() => void>()

/** Whether all of `el` is above the window. An element with no box (not laid out) is not. */
export function aboveWindow(el: Element): boolean {
  const box = el.getBoundingClientRect()
  return box.height > 0 && box.bottom <= 0
}

/** Where a list's children are (and, with `tail`, what follows the list), from the list's own top. */
export function places(el: HTMLElement, tail: boolean): { next: WeakMap<Element, number>; kids: HTMLElement[]; after: HTMLElement[] } {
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
  // The window that went with a change above it (`holdView`) is where it should be: the page
  // that is shorter for that change is not one to keep the length of, or to put the window back for.
  const onHeld = () => {
    scrolled = window.scrollY
  }
  viewHeld.add(onHeld)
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
      viewHeld.delete(onHeld)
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
    const prev = last.current
    if (prev) ownAnchoring()
    const { next, kids, after } = places(el, tail)
    last.current = next
    // The same children as before, so what changed is a child's own height (a card's line), not
    // which children there are: a list that was swapped for a shorter one is shown from its end.
    if (tail) (hold.current ??= pageHold()).settle(prev !== null && kids.length === count.current && kids.every((k) => prev.has(k)))
    count.current = kids.length
    if (!prev) return
    // The first one that has moved, in the order of the page: what changed is before it, so it
    // ends where that one begins, before the change and after it. When both of those places are
    // above the window (a card far up that got a line, or that was taken away), all of the change
    // is, and what is in view stays where it is.
    const all = [...kids, ...after]
    const moved = (k: HTMLElement) => Math.abs((prev.get(k) ?? Number.NaN) - (next.get(k) ?? Number.NaN)) > 0.5
    const first = all.findIndex(moved)
    if (first < 0) {
      browserAnchoring()
      if (!enter || kids.every((k) => prev.has(k))) return
    }
    let held = 0
    const firstMoved = all[first]
    if (firstMoved) {
      const was = prev.get(firstMoved) ?? 0
      const now = next.get(firstMoved) ?? 0
      if (el.getBoundingClientRect().top + Math.max(was, now) <= 0.5) {
        held = now - was
        holdView(held)
      }
    }
    if (motionOff()) return
    const dur = durationToken('--dur-page', 280)
    const ease = easingToken('--ease-move', 'ease-out')
    // A glide starts where the element is seen at this moment: its old place, plus what is left
    // of a glide that a second change interrupts (two changes a moment apart never jump).
    const seenTop = el.getBoundingClientRect().top
    const from = new Map<HTMLElement, number>()
    // The window went with what moved (`held`): seen from it, those are where they were, and
    // what is before them (all of it above the window) has not moved either.
    const heldAt = (i: number) => (i >= first ? held : 0)
    const glide = (k: HTMLElement, before: number, now: number, held: number) => {
      const midway = k.getBoundingClientRect().top - seenTop - now
      const start = Math.round((before - now + held + midway) * 100) / 100
      from.set(k, start)
      k.animate([{ transform: `translateY(${start}px)` }, { transform: 'none' }], { duration: dur, easing: ease })
    }
    let entering = 0
    // A new child that has no entry of its own here (`enter: false`) is drawn in its place at
    // once. What comes after it does not glide from where it was: it would pass over the new
    // one on the way (a list whose cards arrive a few at a time, in between those already there).
    let pushed = false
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
        if (!enter) {
          pushed = true
          continue
        }
        k.animate(
          [
            { opacity: 0, transform: 'translateY(8px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: durationToken('--dur', 180), delay: Math.min(entering++, 5) * durationToken('--stagger', 18), easing: ease, fill: 'backwards' },
        )
      } else if (!pushed && Math.abs(before - now + heldAt(i)) > 0.5) glide(k, before, now, heldAt(i))
    }
    for (const [i, k] of after.entries()) {
      const now = next.get(k)
      const before = prev.get(k)
      const h = heldAt(kids.length + i)
      if (!pushed && now !== undefined && before !== undefined && Math.abs(before - now + h) > 0.5) glide(k, before, now, h)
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

/**
 * Glides `el` to its place from `by` pixels off it, carrying on from a glide that is under way.
 * `quick`: over the time a part takes to leave (`--dur-exit`), for what moves into its place.
 */
export function glideFrom(el: HTMLElement, by: number, quick = false): void {
  // What is left of a glide still under way (the sixth number of its matrix) is where this one starts.
  const midway = Number.parseFloat(getComputedStyle(el).transform.split(',')[5] ?? '') || 0
  el.animate([{ transform: `translateY(${by + midway}px)` }, { transform: 'none' }], {
    duration: quick ? durationToken('--dur-exit', 160) : durationToken('--dur-page', 280),
    easing: easingToken('--ease-move', 'ease-out'),
  })
}
