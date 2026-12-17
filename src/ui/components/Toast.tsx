import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { X } from 'lucide-react'
import { cx } from '../cx.ts'
import { durationToken, easingToken, motionOff } from '../motion.ts'
import { lastPressed } from '../lastInput.ts'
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
/** Room kept between the toast and what it keeps clear of. */
const CLEAR_PX = 8

/**
 * How far the toast is lifted from its place (lowered, where the number is below 0) so that it
 * does not lie over the control that was just pressed: the person may want to press the same
 * control again while the toast shows. `region` is the toast's place, `lift` how far it is
 * lifted now. 0 where the press is not near the toast's place.
 *
 * The nearest place that is clear, in this order: its own place where that is clear of the
 * control and of the one above it and the one below it (taken to be as tall as it is); above
 * those three; then, where a tall row in a short window leaves no room above the three (large
 * text), its own place where that is clear of the control itself; above the control; under it,
 * as far as what is fixed under the toast allows. Never out of the window. Where none of these
 * is free the toast stays where it is.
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
  if (!meets(box.top - room, box.bottom + room)) return 0
  const overThree = above(box.top - room)
  if (overThree !== null) return overThree
  if (!meets(box.top - CLEAR_PX, box.bottom + CLEAR_PX)) return 0
  const over = above(box.top)
  if (over !== null) return over
  const by = top - (box.bottom + CLEAR_PX)
  return bottom - by <= floorUnder(bottom) - CLEAR_PX ? by : 0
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

  // The same words again: the pill pulses once (a toast that just stays would look as if the
  // press had done nothing). With reduced motion nothing grows or moves: the words dim and come
  // back, a change of opacity only, as a sheet's fade is.
  const pill = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLSpanElement>(null)
  const shown = useRef({ message, again })
  useEffect(() => {
    const before = shown.current
    shown.current = { message, again }
    if (!open || before.again === again || before.message !== message) return
    if (motionOff()) {
      if (typeof words.current?.animate === 'function') words.current.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: durationToken('--dur', 180), easing: 'ease-out' })
      return
    }
    pill.current?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }], { duration: durationToken('--dur-page', 280), easing: easingToken('--ease-move', 'ease-out') })
  }, [open, message, again])

  // The toast keeps clear of the control whose press it answers (`liftClearOf`). A toast that is
  // showing and has to move for the next press glides there; one that comes is drawn in its place.
  const region = useRef<HTMLDivElement>(null)
  const lifted = useRef(0)
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    const el = region.current
    const showing = wasOpen.current
    wasOpen.current = open
    if (!el || inline || !open) return
    const before = lifted.current
    const lift = liftClearOf(el, before)
    if (Math.abs(lift - before) < 0.5) return
    lifted.current = lift
    el.style.setProperty('--toast-lift', `${lift}px`)
    if (showing && !motionOff()) el.animate([{ transform: `translateY(${-before}px)` }, { transform: `translateY(${-lift}px)` }], { duration: durationToken('--dur', 180), easing: easingToken('--ease-move', 'ease-out') })
  }, [open, message, again, inline])

  return (
    <div {...rest} ref={region} className={cx('toast-region', inline && 'toast-region--inline', className)} role="status">
      {present ? (
        <div ref={pill} className={cx('toast', leaving && 'is-leaving')} aria-hidden={leaving || undefined} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
          {/* (A new node each time the message is shown, so that the same words are said again: `again`.) */}
          <span key={open ? again : lastAgain} ref={words} className="toast__message">
            {open ? message : lastMessage}
          </span>
          <button type="button" className="toast__close" aria-label={dismissLabel} onClick={onDismiss} tabIndex={leaving ? -1 : undefined}>
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  )
}
