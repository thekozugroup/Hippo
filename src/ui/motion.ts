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

export interface ListMotionOptions {
  /** New children rise in. Default true; false for a list whose new children arrive with a motion of their own. */
  enter?: boolean
  /**
   * Also glide what follows the list on its sheet when the list changes height (a card that
   * grows by a line), so the rest of the page moves with the list and nothing jumps.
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
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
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
    const prev = last.current
    last.current = next
    if (!prev || motionOff()) return
    const dur = durationToken('--dur-page', 280)
    const ease = easingToken('--ease-move', 'ease-out')
    // A glide starts where the element is seen at this moment: its old place, plus what is left
    // of a glide that a second change interrupts (two changes a moment apart never jump).
    const seenTop = el.getBoundingClientRect().top
    const glide = (k: HTMLElement, before: number, now: number) => {
      const midway = k.getBoundingClientRect().top - seenTop - now
      k.animate([{ transform: `translateY(${Math.round((before - now + midway) * 100) / 100}px)` }, { transform: 'none' }], { duration: dur, easing: ease })
    }
    let entering = 0
    for (const k of kids) {
      const now = next.get(k) ?? 0
      const before = prev.get(k)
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
}

/**
 * FLIP for one part of a page: when what is above it grows or shrinks between renders (a line of
 * chips that comes or goes), the part glides to its new place and does not jump. Its place is its
 * layout offset, so scrolling and its own transforms do not count; a window that changed width
 * since the last render has laid everything out again, and that is not a move either. While
 * `enabled` is false nothing is remembered, so the first render after loading never animates.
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
    el.animate([{ transform: `translateY(${before.top - now.top}px)` }, { transform: 'none' }], {
      duration: durationToken('--dur-page', 280),
      easing: easingToken('--ease-move', 'ease-out'),
    })
  })
}
