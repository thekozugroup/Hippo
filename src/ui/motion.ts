// Motion helpers for components that animate with the Web Animations API.
// Timings come from the motion tokens in styles/tokens.css, read at run time,
// so CSS and script never drift apart.

import { useInsertionEffect, useLayoutEffect, useRef, type RefObject } from 'react'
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
    // (Not what is fixed to the window, an open sheet: it is no part of the page's flow.)
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) if (getComputedStyle(next).position !== 'fixed') out.push(next)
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
 * are read: reading them lays the page out, and that is when the browser moves the window. Any
 * part of the page may read a place in the same commit (a ref, a child's layout effect), so the
 * hooks here call it before all of them, as React changes the page (`useOwnAnchoring`).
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

/**
 * Taking the element with the focus away makes the browser lay the page out then and there
 * (Chromium, as it moves the focus), in the middle of React's changes: what was taken away
 * before that element is gone, what comes in its place is not there yet, and no hook of this
 * commit has run. Left on, the anchoring would move the window for that half-made page (a share
 * that is pressed with its button cut by the window's top: the note above the button goes
 * first). So it is taken over as the focus goes nowhere, which is before that layout, and comes
 * back as after any other take.
 */
if (typeof document !== 'undefined') {
  document.addEventListener(
    'focusout',
    (e) => {
      if (e.relatedTarget === null) ownAnchoring()
    },
    true,
  )
}

/** Gives the caller's own take back at once: the layout it read moved nothing. */
export function browserAnchoring(): void {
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
  const from = window.scrollY
  const to = from + by
  window.scrollBy({ top: by, behavior: 'instant' })
  // The page ends before the window is there: a part further down got shorter in the same
  // change (a link that is stopped takes a button away under "Manage"). The length that is
  // missing is kept as room at the page's end (`pageHold`), as for a page that only got shorter.
  const short = to - window.scrollY
  if (short > 0.5 && shared) {
    shared.hold.keep(short)
    window.scrollTo({ top: to, behavior: 'instant' })
  }
  // (Where the window was before this commit, as the page is now: a part that measures after
  // this one does not take the move for the browser's.)
  if (scrollAtRender !== null) scrollAtRender += window.scrollY - from
  for (const told of viewHeld) told()
}

/**
 * Takes the scroll anchoring over (`ownAnchoring`) on every render where `on()` holds, before any
 * layout effect or ref of that commit can read a place. The caller's layout effect gives it back
 * (`browserAnchoring`) when it finds that nothing moved.
 */
export function useOwnAnchoring(on: () => boolean = () => true): void {
  // Read as the part renders, which is before React changes the page. (Not in the effect below:
  // a part's insertion effect runs once what is inside it has been taken away already.)
  noteScroll()
  useInsertionEffect(() => {
    if (on()) ownAnchoring()
  })
}

/**
 * Where the window was before React changed the page for the commit under way (noted by every
 * part that measures, `useOwnAnchoring`). A window that is further up when the parts measure
 * was moved by the browser in between, for a page that was shorter half-way through.
 */
let scrollAtRender: number | null = null
function noteScroll(): void {
  scrollAtRender = typeof window === 'undefined' ? null : window.scrollY
}

/**
 * How far the window goes with a change of layout, so that what is being read stays where it is.
 * `old` and `els` are the elements before and after, in the order of the page; `was` and `now`
 * their tops from one base, `tall` their heights before, and `top` where that base is in the
 * window.
 *
 * Where the change begins is read off the old layout: at the first element that is gone, or at
 * the end of the last one that kept its place when the next has moved (it grew or shrank, or
 * something came in after it). A change that begins in the window, or below it, is seen: the
 * window stays and everything that moved glides (`held` 0). One that begins above the window's
 * top is not: the window goes with the first element that was in view or cut by the window's top
 * and is still there, and not leaving (`held`: how far it moved), so nothing that is seen moves for it, whether
 * the change ends above the window or reaches into it. What is before that element (index
 * `from` in `els`) was out of view and starts no glide; what is after it moves by the rest.
 */
export function heldBy(
  old: readonly Element[],
  els: readonly Element[],
  was: (k: Element) => number | undefined,
  now: (k: Element) => number | undefined,
  tall: (k: Element) => number | undefined,
  top: number,
): { held: number; from: number } {
  let begins: number | null = null
  let end = 0
  for (const k of old) {
    const a = was(k)
    if (a === undefined) continue
    const b = now(k)
    if (b === undefined) {
      begins = a
      break
    }
    if (Math.abs(b - a) > 0.5) {
      begins = end
      break
    }
    end = a + (tall(k) ?? 0)
  }
  if (begins === null || top + begins > -0.5) return { held: 0, from: 0 }
  for (const [i, k] of els.entries()) {
    const a = was(k)
    const b = now(k)
    if (a === undefined || b === undefined) continue
    // All of it was above the window.
    if (top + a + (tall(k) ?? 0) <= 0.5) continue
    // A part that is leaving (a fold that closes: `inert`) is not what is being read, and it
    // does not keep its place: what the window goes with is the first part that stays.
    if (k.hasAttribute('inert')) continue
    return { held: b - a, from: i }
  }
  return { held: 0, from: 0 }
}

/** Told when `holdView` has moved the window (its scroll event comes a frame later). */
const viewHeld = new Set<() => void>()

/** Where a list's children are (and, with `tail`, what follows the list), from the list's own top. */
export function places(el: HTMLElement, tail: boolean): { next: WeakMap<Element, number>; tall: WeakMap<Element, number>; kids: HTMLElement[]; after: HTMLElement[] } {
  const base = layoutTop(el)
  const next = new WeakMap<Element, number>()
  const tall = new WeakMap<Element, number>()
  const laidOut = (k: Element): k is HTMLElement => k instanceof HTMLElement
  const kids = Array.from(el.children).filter(laidOut)
  const after = tail ? following(el).filter(laidOut) : []
  const note = (k: HTMLElement) => {
    next.set(k, layoutTop(k) - base)
    tall.set(k, k.offsetHeight)
  }
  // A child that is not laid out (a part that is folded away) has no place either: when it
  // comes, it is new.
  for (const k of kids) if (k.offsetParent !== null || k.offsetWidth > 0 || k.offsetHeight > 0) note(k)
  for (const k of after) {
    // Something that takes no room (a closed dialog) has no place to glide from.
    if (k.offsetWidth > 0 || k.offsetHeight > 0) note(k)
  }
  return { next, tall, kids, after }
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
  let noting = 0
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
  // that is shorter for that change is not one to keep the length of, or to put the window back
  // for, and room that the window has left with it goes, as with the reader's own scrolling.
  viewHeld.add(onScroll)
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
      // The page can be shorter for a moment within one change, and longer at its end (the
      // browser lays the page out as a focused control is taken away, with half of the change
      // made): a window at the page's end was moved up to that shorter end then, and is put back
      // where it was before the change. (Not where the last scroll event left it: the app
      // may have moved the window since, to bring the focus into view.)
      if (before !== null && keep && scrollAtRender !== null && window.scrollY < scrollAtRender - 0.5) window.scrollTo({ top: scrollAtRender, behavior: 'instant' })
      scrolled = window.scrollY
    },
    /** Keeps `px` more room at the page's end, for a window that has to be further down than the page reaches (`holdView`). */
    keep(px: number) {
      set(room + px)
    },
    /**
     * Notes the page's length once this commit is over, for a render that is not a change to
     * hold the page for. (Not now: a part further on in the same commit may be one, and reading
     * the length here would take its change for one already seen.)
     */
    noteSoon() {
      window.cancelAnimationFrame(noting)
      noting = window.requestAnimationFrame(() => {
        length = root.scrollHeight - room
      })
    },
    stop() {
      window.cancelAnimationFrame(noting)
      window.removeEventListener('scroll', onScroll)
      viewHeld.delete(onScroll)
      set(0)
    },
  }
}

type PageHold = ReturnType<typeof pageHold>
let shared: { hold: PageHold; users: number } | null = null

/** The page's one hold (`pageHold`), for as long as a part of the page uses it. Give it back with `givePageHold`. */
export function takePageHold(): PageHold {
  shared ??= { hold: pageHold(), users: 0 }
  shared.users += 1
  return shared.hold
}

export function givePageHold(): void {
  if (!shared) return
  shared.users -= 1
  if (shared.users > 0) return
  shared.hold.stop()
  shared = null
}

/** How far below its place a new child of a list begins (px). */
const ENTRY_RISE = 8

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
  const last = useRef<{ tops: WeakMap<Element, number>; tall: WeakMap<Element, number>; all: readonly Element[] } | null>(null)
  const hold = useRef<PageHold | null>(null)
  const count = useRef(0)
  const took = useRef(false)
  // The list's places are read below, and a child may read its own before that (a ref, a layout
  // effect of its own): the browser must not have moved the window for the change by then.
  useOwnAnchoring(() => (took.current = enabled && last.current !== null))
  useLayoutEffect(() => {
    const el = ref.current
    const taken = took.current
    took.current = false
    if (!el || !enabled) {
      if (taken) browserAnchoring()
      return
    }
    const before = last.current
    const prev = before?.tops ?? null
    const { next, tall, kids, after } = places(el, tail)
    const all = [...kids, ...after]
    last.current = { tops: next, tall, all }
    // The same children as before, so what changed is a child's own height (a card's line), not
    // which children there are: a list that was swapped for a shorter one is shown from its end.
    if (tail) (hold.current ??= takePageHold()).settle(prev !== null && kids.length === count.current && kids.every((k) => prev.has(k)))
    count.current = kids.length
    if (!before || !prev) return
    const moved = (k: HTMLElement) => Math.abs((prev.get(k) ?? Number.NaN) - (next.get(k) ?? Number.NaN)) > 0.5
    const first = all.findIndex(moved)
    if (first < 0) {
      if (taken) browserAnchoring()
      if (!enter || kids.every((k) => prev.has(k))) return
    }
    // What changed above the window (a card far up that got a line, or that was taken away) moves
    // nothing in view: the window goes with it (`heldBy`), and what is in view moves by the rest.
    const { held, from: seenFrom } = first < 0 ? { held: 0, from: 0 } : heldBy(before.all, all, (k) => prev.get(k), (k) => next.get(k), (k) => before.tall.get(k), el.getBoundingClientRect().top)
    if (Math.abs(held) > 0.5) holdView(held)
    if (motionOff()) return
    const dur = durationToken('--dur-page', 280)
    const ease = easingToken('--ease-move', 'ease-out')
    // A glide starts where the element is seen at this moment: its old place, plus what is left
    // of a glide that a second change interrupts (two changes a moment apart never jump). That
    // glide ends, and this one carries on at its speed (`startGlide`): one glide at a time is on
    // an element, whichever hook began it (the page's end is moved by this list and by a notice
    // that folds above it).
    // (So does one on a part around the list, before anything is read: `handDown`.)
    handDown(kids[0] ?? el)
    const seenTop = el.getBoundingClientRect().top
    const from = new Map<HTMLElement, number>()
    // The window went with the change above it (`held`): what is before `seenFrom` is above the
    // window and starts no glide, and what is after it is seen to move by the rest.
    const unseen = (i: number) => i < seenFrom
    const glide = (k: HTMLElement, before: number, now: number, held: number) => {
      const midway = k.getBoundingClientRect().top - seenTop - now
      const start = Math.round((before - now + held + midway) * 100) / 100
      from.set(k, start)
      startGlide(k, start, dur, endGlide(k))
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
        const timing = { duration: durationToken('--dur', 180), delay: Math.min(entering++, 5) * durationToken('--stagger', 18), easing: ease, fill: 'backwards' } as const
        k.animate([{ opacity: 0 }, { opacity: 1 }], timing)
        // The rise is the glide this child is on, like any other: a change that moves the child
        // while it still rises ends it and carries on from where the child is (`endGlide`), so
        // the child never steps by what was left of the rise.
        // A new child that moves with a part around the list (`handDown`) goes on with it.
        const under = endGlide(k)
        if (under && Math.abs(under.off) > 0.5) {
          startGlide(k, under.off, under.left, under)
          continue
        }
        const rise = k.animate([{ transform: `translateY(${ENTRY_RISE}px)` }, { transform: 'none' }], timing)
        if (rise && typeof rise.cancel === 'function') glides.set(k, { glide: rise, from: ENTRY_RISE })
      } else if (!pushed && !unseen(i) && Math.abs(before - now + held) > 0.5) glide(k, before, now, held)
    }
    for (const [i, k] of after.entries()) {
      const now = next.get(k)
      const before = prev.get(k)
      if (!pushed && !unseen(kids.length + i) && now !== undefined && before !== undefined && Math.abs(before - now + held) > 0.5) glide(k, before, now, held)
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
      if (!last.current) return
      const { next, tall, kids, after } = places(el, tail)
      last.current = { tops: next, tall, all: [...kids, ...after] }
    })
    observer.observe(el)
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

/** The glide each part is on, and how far off its place that one began: the next carries on from it. */
const glides = new WeakMap<HTMLElement, { glide: Animation; from: number }>()

/** A glide that was under way when the next began: how far off its place the part was, how fast it was moving (px per ms, towards its place) and how long the glide had left. */
interface Underway {
  off: number
  speed: number
  left: number
  /** It began in this same commit and has not been drawn yet: the browser starts it with the next frame. */
  fresh: boolean
}

/** Ends the glide `el` is on, if one is under way, and tells where it was (`Underway`). */
function endGlide(el: HTMLElement): Underway | null {
  const before = glides.get(el)
  if (!before) return null
  glides.delete(el)
  const { glide, from } = before
  if (glide.playState === 'finished' || glide.playState === 'idle') return null
  const at = Number(glide.currentTime ?? 0)
  const timing = () => glide.effect?.getComputedTiming()
  const done = () => Number(timing()?.progress ?? 1)
  const here = done()
  // How far it goes in the next millisecond.
  glide.currentTime = at + 1
  const speed = from * (done() - here)
  const left = Math.max(0, Number(timing()?.endTime ?? 0) - at)
  const fresh = glide.startTime === null
  glide.cancel()
  return { off: from * (1 - here), speed, left, fresh }
}

/**
 * Starts a glide of `el` to its place from `from` pixels off it, as the one the part is on.
 * `under`: the glide it takes over from. The new one begins at the speed the part has: its
 * curve begins as steep as the part is moving (a curve that began at rest would hold the part
 * for a moment in the middle of its way, each time a line comes or goes under what it is
 * gliding for). Only a part that has to turn back begins at rest. It takes at least the time
 * the first had left: left running under a quicker one, that one would show again with what
 * remained of it when the quick one was over.
 */
function startGlide(el: HTMLElement, from: number, ms: number, under: Underway | null): void {
  const duration = Math.max(ms, under?.left ?? 0)
  let easing = easingToken('--ease-move', 'ease-out')
  // The curve's first slope, as a share of the new way per share of the new time.
  const slope = under && Math.abs(from) > 0.5 ? Math.min((under.speed * duration) / from, 40) : 0
  if (slope > 0) easing = slope > 10 / 3 ? `cubic-bezier(${(1 / slope).toFixed(3)},1,0,1)` : `cubic-bezier(.3,${(0.3 * slope).toFixed(3)},0,1)`
  const glide = el.animate([{ transform: `translateY(${from}px)` }, { transform: 'none' }], { duration, easing })
  // (A test's stand-in for `animate` may return nothing to keep.)
  if (!glide || typeof glide.cancel !== 'function') return
  // A new animation begins with the next frame, and draws its first place there: the place the
  // part had at the last frame, so it would stand still for one. One that carries on begins at
  // the time the first was read at, and is a frame into its way when that frame is drawn. (A
  // glide from rest keeps the browser's start, in step with a part that unfolds in the same
  // commit; so does one that takes over from a glide of this same commit, which no frame has shown.)
  const now = under && !under.fresh ? document.timeline?.currentTime : null
  if (now !== null && now !== undefined) glide.startTime = now
  glides.set(el, { glide, from })
}

/** Whether `el` is on a glide that is under way. */
function gliding(el: HTMLElement): boolean {
  const state = glides.get(el)?.glide.playState
  return state !== undefined && state !== 'finished' && state !== 'idle'
}

/** Whether `el` draws a box of its own (a ground, a border, a shadow) or clips what is in it. */
function drawsBox(el: Element): boolean {
  const s = getComputedStyle(el)
  const clear = /^transparent$|[,/] *0\)$/.test(s.backgroundColor)
  const edged = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].some((w) => parseFloat(w) > 0)
  return !clear || s.backgroundImage !== 'none' || !s.boxShadow.endsWith('none') || s.overflowY !== 'visible' || edged
}

/**
 * For a glide that is about to begin on `el` while a part around it is on one (a section that
 * still moves for a fold above it when a row in it is taken off). Two glides, one inside the
 * other, add up, each on its own curve: the row would pass its place and come back. So the
 * part's glide ends here and goes on, from where it is and at its speed, on what is in the
 * part: `el`, its siblings, and the siblings of each part in between. One glide at a time
 * moves an element, whatever is around it. Not for a part that draws a box of its own or
 * clips: its box would step to its place.
 */
function handDown(el: HTMLElement): void {
  for (;;) {
    const path = [el]
    let outer = el.parentElement
    while (outer && !gliding(outer)) {
      path.push(outer)
      outer = outer.parentElement
    }
    if (!outer) return
    path.push(outer)
    if (path.slice(1).some(drawsBox)) return
    const under = endGlide(outer)
    if (!under || Math.abs(under.off) <= 0.5) continue
    for (let i = path.length - 1; i > 0; i--) {
      for (const k of path[i]!.children) {
        if (!(k instanceof HTMLElement) || (k === path[i - 1] && i > 1)) continue
        const own = endGlide(k)
        const both = own ? { off: under.off + own.off, speed: under.speed + own.speed, left: Math.max(under.left, own.left), fresh: under.fresh && own.fresh } : under
        startGlide(k, Math.round(both.off * 100) / 100, both.left, both)
      }
    }
  }
}

/**
 * Glides `el` to its place from `by` pixels off it. `quick`: over the time a part takes to leave
 * (`--dur-exit`), for what moves into its place. A glide that is under way on it ends here,
 * whichever hook began it (a list's own motion, a part's followers, a fold), and this one
 * carries on from where the part is (`startGlide`). So does one that is under way on a part
 * around it (`handDown`).
 */
export function glideFrom(el: HTMLElement, by: number, quick = false): void {
  handDown(el)
  const under = endGlide(el)
  startGlide(el, Math.round((by + (under?.off ?? 0)) * 100) / 100, quick ? durationToken('--dur-exit', 160) : durationToken('--dur-page', 280), under)
}
