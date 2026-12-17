import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentPropsWithoutRef, CSSProperties, FocusEvent, ReactNode } from 'react'
import { X } from 'lucide-react'
import { cx } from '../cx.ts'
import { durationToken, easingToken, motionOff } from '../motion.ts'
import { lastInput, lastPressed } from '../lastInput.ts'
import './Toast.css'

export interface ToastProps extends Omit<ComponentPropsWithoutRef<'div'>, 'children' | 'role'> {
  /** Whether the toast is visible. The live region itself is always mounted. */
  open: boolean
  /** Message text. */
  message: ReactNode
  /** Called when the toast times out or is dismissed. */
  onDismiss: () => void
  /**
   * A count that goes up each time the message is shown. The same words shown again are a new
   * message: their time starts again, they are said again, and the toast gives a small pulse,
   * so the press that brought them is seen to be answered.
   */
  again?: number
  /** Milliseconds before auto-dismiss; 0 keeps it until dismissed. Default 8000 (WCAG 2.2.1: long enough to read; hover and focus pause it). */
  duration?: number
  /** Label for the dismiss button. */
  dismissLabel?: string
  /** Render in the normal flow instead of fixed to the viewport (for previews). */
  inline?: boolean
}

/** A press is answered within this long: a toast that comes later is not about that control. */
const PRESS_MS = 10_000
/** Past the end of a leaving copy's fade, for where its end is not reported. */
const GONE_SPARE_MS = 60
/** Room kept between the toast and what it keeps clear of. */
const CLEAR_PX = 8
/** How a toast comes (as `toast-in` in Toast.css): it rises by the room it keeps, and fades in. */
const COMES: Keyframe[] = [
  { opacity: 0, transform: `translateY(${CLEAR_PX}px)` },
  { opacity: 1, transform: 'translateY(0)' },
]

/**
 * How far the toast is lifted from its place (lowered, where the number is below 0) so that it
 * does not lie over the control that was just pressed: the person may want to press the same
 * control again while the toast shows. `region` is the toast's place, `lift` how far it is
 * lifted now. 0 where the press is not near the toast's place.
 *
 * The nearest place that is clear, in this order: its own place where that is clear of the
 * control and of the one above it and the one below it (taken to be as tall as it is); above
 * those three; then, where a tall row in a short window leaves no room above the three (large
 * text), a place clear of the control itself: its own, or the nearer of above the control and
 * under it (under: as far as what is fixed under the toast allows). Where the row is so tall that no place is clear
 * of all of it (a switch with its words at 200% text in a small window), the same three
 * places are tried for the part of the row that is pressed (the switch itself,
 * `data-press-target`), so that a second press still lands on it. Never out of the window.
 * Where none of these is free the toast stays where it is.
 */
function liftClearOf(region: HTMLElement, lift: number): number {
  const control = lastPressed(PRESS_MS)
  if (!control || control.closest('.toast, dialog')) return 0
  const box = control.getBoundingClientRect()
  const band = region.getBoundingClientRect()
  if (box.width <= 0 || box.height <= 0 || band.height <= 0) return 0
  const top = band.top + lift
  const bottom = band.bottom + lift
  const room = Math.max(44, box.height) + CLEAR_PX
  const meets = (from: number, to: number) => bottom > from && top < to
  /** The lift that ends the toast `CLEAR_PX` above `edge`, if it is in the window then. */
  const above = (edge: number): number | null => {
    const by = bottom - (edge - CLEAR_PX)
    return top - by >= CLEAR_PX ? by : null
  }
  /**
   * The lift that keeps the toast clear of `of`: at its own place, or above it, or under it,
   * whichever of the two is nearer to its own place (a toast 4 px under a row is put 4 px
   * lower, not a window's height higher).
   *
   * The other switches on the page are kept clear too, where a place allows it (the next
   * press is often on the switch beside the one just pressed, and a toast over it takes the
   * tap): the nearest place that is clear of `of` and of every one of them, which may be
   * right above or under one of them. Where there is none, they do not count.
   */
  const clearOf = (of: DOMRect): number | null => {
    const on = (o: DOMRect, by: number) => bottom - by > o.top - CLEAR_PX && top - by < o.bottom + CLEAR_PX
    const beside = (o: DOMRect): number[] => {
      const by = top - (o.bottom + CLEAR_PX)
      const under = bottom - by <= floorUnder(bottom) - CLEAR_PX ? by : null
      return [above(o.top), under].filter((x) => x !== null)
    }
    // (In this order: of two places as near, the one above.)
    const nearest = (places: number[]) => places.reduce<number | null>((a, b) => (a === null || Math.abs(b) < Math.abs(a) ? b : a), null)
    const own = [0, ...beside(of)].filter((by) => !on(of, by))
    // (A switch that is scrolled out of the window has no place beside it.)
    const within = (by: number) => top - by >= CLEAR_PX && bottom - by <= floorUnder(bottom) - CLEAR_PX
    const free = [...own, ...others.flatMap(beside).filter(within)].filter((by) => !on(of, by) && others.every((o) => !on(o, by)))
    return nearest(free) ?? nearest(own)
  }
  // The parts of rows that are pressed (their switches), where they are drawn. (The pressed
  // row's own is among them: a place that is clear of the row is clear of it. One that is not
  // drawn has an empty box at the window's corner: the place under it is the top of the
  // window, which is free only where a nearer place above is.)
  const others = [...document.querySelectorAll('[data-press-target]')].filter((el) => el.closest('.toast, dialog') === null).map((el) => el.getBoundingClientRect())
  if (!meets(box.top - room, box.bottom + room)) return 0
  const overThree = above(box.top - room)
  if (overThree !== null) return overThree
  const ofRow = clearOf(box)
  if (ofRow !== null) return ofRow
  const target = control.querySelector('[data-press-target]')?.getBoundingClientRect()
  return (target && target.height > 0 ? clearOf(target) : null) ?? 0
}

/**
 * How far down the toast may go: to the bottom navigation where that is under it, else to the
 * window's end. Not at all on a screen with a floating action, which is right under the toast.
 */
function floorUnder(bottom: number): number {
  if (document.documentElement.hasAttribute('data-fab')) return bottom
  const nav = document.querySelector('.bottom-nav')?.getBoundingClientRect()
  return nav && nav.height > 0 && nav.top >= bottom ? nav.top : window.innerHeight
}

/** A message that was showing when the next one came: its words, and where it was (from the toast's place now). */
interface Gone {
  key: number
  message: ReactNode
  offset: number
  /** The next one came in the same place, or still on it: this one fades under it, and does not sink. */
  stays: boolean
  /** It was already leaving when the next one came: how long it had been, in milliseconds. */
  since?: number
  /**
   * It was leaving from part of the way in (dismissed while it came in): what it had got to
   * when the next one came. It goes on from there, for the rest of the exit's time.
   */
  from?: { opacity: string; transform: string }
  /**
   * The next one came a few px from it, still on its place: it is under that one (`offset` 0),
   * and comes with it from this far off (px, where it was seen), as one surface.
   */
  glide?: number
}

/**
 * How a toast that is put a few px from where it was gets there: it glides, with the copy of
 * the old words under it, so the words dissolve in one place and the page never shows between
 * the two. Added to what else moves it (its entrance, when that is still running).
 */
function glides(el: HTMLElement | null, from: number): void {
  el?.animate([{ transform: `translateY(${from}px)` }, { transform: 'translateY(0px)' }], { duration: durationToken('--dur', 180), easing: easingToken('--ease-move', 'ease-out'), composite: 'add' })
}

/** A copy of a toast that was showing when the next one came (`Gone`). */
function GoneCopy({ g }: { g: Gone }) {
  const el = useRef<HTMLDivElement>(null)
  const from = useRef(g.glide)
  useLayoutEffect(() => {
    if (from.current !== undefined) glides(el.current, from.current)
  }, [])
  return (
    <div ref={el} className={cx('toast-gone', g.stays && 'toast-gone--stays')} inert aria-hidden="true" style={{ transform: `translateY(${g.offset}px)` }}>
      <div className="toast is-leaving" style={leavingFrom(g)}>
        <span className="toast__message">{g.message}</span>
        <span className="toast__close">
          <X aria-hidden="true" />
        </span>
      </div>
    </div>
  )
}

/**
 * How a copy of a toast that was already leaving goes on (the stylesheet's exit, `toast-out`,
 * which has no first keyframe of its own): one that left from full strength, as if it had begun
 * when the toast was dismissed; one that left from part of the way in, from what it had got to
 * and for the time that was left.
 */
function leavingFrom(g: Gone): CSSProperties | undefined {
  if (g.since === undefined) return undefined
  if (g.from === undefined) return { animationDelay: `${-Math.round(g.since)}ms` }
  return { opacity: g.from.opacity, transform: g.from.transform, animationDuration: `${Math.max(1, Math.round(durationToken('--dur-exit', 160) - g.since))}ms` }
}

/** Pill-shaped status message. Auto-dismisses, pauses on hover and focus, and can be dismissed by keyboard. */
export function Toast({ open, message, onDismiss, again = 0, duration = 8000, dismissLabel = 'Dismiss', inline = false, className, ...rest }: ToastProps) {
  const [paused, setPaused] = useState(false)
  // Stays on screen while it leaves (sinks and fades), then unmounts.
  const [present, setPresent] = useState(open)
  const [leaving, setLeaving] = useState(false)
  const [lastMessage, setLastMessage] = useState<ReactNode>(message)
  if (open && message !== lastMessage) setLastMessage(message)
  // (While it leaves it keeps the node it had: nothing in it is new.)
  const [lastAgain, setLastAgain] = useState(again)
  if (open && again !== lastAgain) setLastAgain(again)
  if (open && (!present || leaving)) {
    setPresent(true)
    setLeaving(false)
  } else if (!open && present && !leaving) {
    if (motionOff()) setPresent(false)
    else setLeaving(true)
  }
  useEffect(() => {
    if (!leaving) return
    const id = window.setTimeout(() => {
      setPresent(false)
      setLeaving(false)
    }, durationToken('--dur-exit', 160))
    return () => window.clearTimeout(id)
  }, [leaving])
  const dismiss = useRef(onDismiss)
  useEffect(() => {
    dismiss.current = onDismiss
  })

  useEffect(() => {
    if (!open || paused || duration <= 0) return
    const id = window.setTimeout(() => dismiss.current(), duration)
    return () => window.clearTimeout(id)
  }, [open, paused, duration, message, again])

  // A toast that is showing and gets other words, or has to be in another place for the next
  // press, is not changed in one frame and does not travel: a copy of it stays where it was and
  // leaves (`--dur-exit`), under the toast, which comes in at its place with the new words. Nothing crosses the page, so the toast is never
  // over the row that was just pressed on its way, and the pill's size never steps under words
  // that are being read. The copy cannot be used or read.
  const [gone, setGone] = useState<readonly Gone[]>([])
  const goneKey = useRef(0)
  useEffect(() => {
    if (gone.length === 0) return
    // (A copy that stays under the next one waits for it before it fades: Toast.css.)
    const id = window.setTimeout(() => setGone((g) => (g === gone ? [] : g)), durationToken('--dur', 180) + durationToken('--dur-exit', 160) + GONE_SPARE_MS)
    return () => window.clearTimeout(id)
  }, [gone])

  // The toast keeps clear of the control whose press it answers (`liftClearOf`).
  const pill = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLSpanElement>(null)
  const region = useRef<HTMLDivElement>(null)
  const lifted = useRef(0)
  const shown = useRef<{ open: boolean; message: ReactNode; again: number }>({ open: false, message, again })
  // The toast's own script animation (it comes in after a change, or pulses), while it runs.
  const coming = useRef<Animation | null>(null)
  // When the toast was last closed, and with which words.
  const closed = useRef<{ at: number; message: ReactNode } | null>(null)
  // Where a toast that left from part of the way in (the script exit below) had got to when it
  // was opened again.
  const leftAt = useRef<{ opacity: string; transform: string } | null>(null)
  const cameFrom = useRef<HTMLElement | null>(null)
  // How tall the toast was when it was last put in its place: the toast before this one.
  const tall = useRef(0)
  useLayoutEffect(() => {
    const el = region.current
    const before = shown.current
    shown.current = { open, message, again }
    if (!open && before.open) closed.current = { at: performance.now(), message: before.message }
    if (!el || !open) return
    const was = lifted.current
    const lift = inline ? 0 : liftClearOf(el, was)
    const moves = Math.abs(lift - was) >= 0.5
    const height = el.getBoundingClientRect().height
    const heightBefore = tall.current > 0 ? tall.current : height
    tall.current = height
    const partWay = leftAt.current
    leftAt.current = null
    if (moves) {
      lifted.current = lift
      el.style.setProperty('--toast-lift', `${lift}px`)
    }
    if (!before.open) {
      // A toast that comes has its entrance from the stylesheet (`toast-in`), and the same
      // again as a script animation over it: where that has got to can be read at any moment,
      // so a toast that is dismissed on its way in leaves from there (the stylesheet's own is
      // ended by the class that makes the toast leave, and cannot be asked then).
      if (!motionOff()) coming.current = pill.current?.animate(COMES, { duration: durationToken('--dur', 180), easing: easingToken('--ease-sheet', 'ease-out') }) ?? null
      // A toast that comes is drawn in its place, and has its own entrance. Where the one
      // before it was still leaving, the pill is the same one and starts anew: a copy goes on
      // leaving in its stead, from where it had got to, so the old words are not gone in one frame.
      const left = closed.current
      const since = left === null ? Infinity : performance.now() - left.at
      if (left !== null && since < durationToken('--dur-exit', 160) && !motionOff()) {
        const key = (goneKey.current += 1)
        setGone((g) => [...g.map((x) => ({ ...x, offset: x.offset + lift - was })), { key, message: left.message, offset: lift - was, stays: false, since, ...(partWay ? { from: partWay } : {}) }])
      }
      return
    }
    if (before.again === again && before.message === message) return
    const other = before.message !== message
    if (motionOff()) {
      // With reduced motion nothing moves: the words dim and come back, a change of opacity
      // only, as a sheet's fade is.
      if (typeof words.current?.animate === 'function') words.current.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: durationToken('--dur', 180), easing: 'ease-out' })
      return
    }
    if (!other && !moves) {
      // The same words again, in the same place: the pill pulses once (a toast that just stays
      // would look as if the press had done nothing).
      coming.current = pill.current?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }], { duration: durationToken('--dur-page', 280), easing: easingToken('--ease-move', 'ease-out') }) ?? null
      return
    }
    // Another place is one where the toast no longer lies on the place it had. A toast that
    // is put a few px lower to clear a row is still on it: there the old words would be read
    // through the new ones if each came and went as a toast does. (Toasts stand on their lower
    // edge. One that is put lower is clear of the old one by its own height; one that is put
    // higher, by the height of the old one, which may have been taller.)
    const apart = moves && Math.abs(lift - was) >= (lift > was ? heightBefore : height)
    const key = (goneKey.current += 1)
    // (Still on its place, a few px off: the copy is under the toast, and the two glide there
    // together. The copies that were leaving before stay where they were.)
    const near = moves && !apart
    setGone((g) => [...g.map((x) => ({ ...x, offset: x.offset + lift - was })), { key, message: before.message, offset: near ? 0 : lift - was, stays: !apart, ...(near ? { glide: lift - was } : {}) }])
    // In the same place the dark surface stays and the words dissolve: the toast comes in over
    // the copy at once (opacity only), and covers it as it does. In another place it comes in
    // as a toast does, while the copy leaves as one.
    coming.current = pill.current?.animate(
      apart ? COMES : [{ opacity: 0 }, { opacity: 1 }],
      { duration: durationToken('--dur', 180), easing: easingToken(apart ? '--ease-sheet' : '--ease', 'ease-out') },
    ) ?? null
    if (near) glides(pill.current, lift - was)
  }, [open, message, again, inline])

  // A toast that is dismissed while it is still coming in leaves from where it is: its script
  // animation (its entrance, or its pulse) would otherwise go on over the exit (a script
  // animation is above the stylesheet's), and the toast would come in to the end and then
  // drop. It is ended at the frame it is at, and the exit starts from what that frame shows.
  // A toast that is dismissed before a frame of it was drawn leaves from nothing, and is never seen.
  useLayoutEffect(() => {
    const el = pill.current
    if (!leaving || !el) return
    const was = coming.current
    coming.current = null
    if (was === null || was.playState !== 'running') return
    const seen = () => {
      const now = getComputedStyle(el)
      return { opacity: now.opacity, transform: now.transform === 'none' ? 'translateY(0)' : now.transform }
    }
    const from = seen()
    was.cancel()
    const out = el.animate([from, { opacity: 0, transform: `translateY(${CLEAR_PX}px)` }], { duration: durationToken('--dur-exit', 160), easing: easingToken('--ease-in', 'ease-in'), fill: 'forwards' })
    // Opened again while it leaves: the pill starts anew (this exit would hold it at nothing),
    // and the copy that goes on leaving in its stead starts from what this exit had got to.
    return () => {
      leftAt.current = seen()
      out.cancel()
    }
  }, [leaving])

  // Where focus was before it came to the toast: dismissed with focus on its button, the toast
  // gives focus back there, so someone using the keyboard keeps their place on the page (the
  // button goes with the toast, and focus on nothing would be parked on the page's heading).
  // Brought into view only for the keyboard: a click on the button scrolls nothing.
  const focused = (e: FocusEvent<HTMLElement>) => {
    setPaused(true)
    const from = e.relatedTarget
    if (from instanceof HTMLElement && !e.currentTarget.contains(from)) cameFrom.current = from
  }
  const dismissed = () => {
    const from = cameFrom.current
    cameFrom.current = null
    // (What has left the page, is turned off or is inert takes no focus: nothing happens then.)
    if (from !== null && pill.current?.contains(document.activeElement)) from.focus({ preventScroll: lastInput() !== 'keyboard' })
    onDismiss()
  }

  return (
    <div {...rest} ref={region} className={cx('toast-region', inline && 'toast-region--inline', className)} role="status">
      {present ? (
        <div ref={pill} className={cx('toast', leaving && 'is-leaving')} aria-hidden={leaving || undefined} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={focused} onBlur={() => setPaused(false)}>
          {/* (A new node each time the message is shown, so that the same words are said again: `again`.) */}
          <span key={open ? again : lastAgain} ref={words} className="toast__message">
            {open ? message : lastMessage}
          </span>
          <button type="button" className="toast__close" aria-label={dismissLabel} onClick={dismissed} tabIndex={leaving ? -1 : undefined}>
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {/* (After the toast in the page, so that the first toast found there is the one that shows.) */}
      {gone.map((g) => (
        <GoneCopy key={g.key} g={g} />
      ))}
    </div>
  )
}
