import { useEffect, useId, useRef } from 'react'
import type { ComponentPropsWithRef, MouseEvent, PointerEvent, ReactNode, SyntheticEvent } from 'react'
import { X } from 'lucide-react'
import { cx } from '../cx.ts'
import { mergeRefs } from '../refs.ts'
import { IconButton } from './IconButton.tsx'
import './BottomSheet.css'

export interface BottomSheetProps extends Omit<ComponentPropsWithRef<'dialog'>, 'title' | 'children' | 'open' | 'onClose' | 'onCancel'> {
  /** Whether the sheet is open. */
  open: boolean
  /** Called when the user dismisses the sheet: Escape, close button, backdrop, or the browser closing the dialog. */
  onClose: () => void
  /** Title, used as the dialog's accessible name. */
  title: string
  /** Optional description under the title. */
  description?: string
  /** A picture of what the sheet is about (a wish's thumbnail), shown before the title so the object stays in view. Decorative. */
  media?: ReactNode
  /** Sheet content. */
  children?: ReactNode
  /** Label for the close button. */
  closeLabel?: string
}

/** How far a pull upward moves the sheet: less and less, never past this many pixels. */
const STRETCH_MAX = 48
/** A pull upward of `d` pixels moves the sheet by this much (resistance grows with distance). */
function stretch(d: number): number {
  return (1 - 1 / ((d * 0.55) / STRETCH_MAX + 1)) * STRETCH_MAX
}
/** A release this far down (a share of the sheet's height, capped) or this fast (pixels per millisecond) dismisses. */
const AWAY_SHARE = 0.25
const AWAY_MAX = 160
const AWAY_SPEED = 0.5
/** A flick counts only once the sheet has moved this far, so a twitch on release does not dismiss. */
const FLICK_MIN = 24
/** Movement under this many pixels is a tap, not a drag. */
const DRAG_START = 4
/** A finger that has rested this long (milliseconds) before letting go is not flicking, however fast it moved earlier. */
const FLICK_REST = 80

interface Drag {
  id: number
  /** The header that holds the pointer. */
  el: HTMLElement
  startY: number
  lastY: number
  lastT: number
  speed: number
  height: number
  moved: boolean
}

/** Dragging applies to the phone layout only (the sheet is a centred dialog on wide windows) and never under reduced motion. */
function canDrag(): boolean {
  if (typeof window.matchMedia !== 'function') return false
  return !window.matchMedia('(min-width: 640px)').matches && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
/** Fields a person types into. */
const TEXT_ENTRY = 'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"])'

/**
 * The last way the person acted on the page: with a pointer (a finger, a mouse, a pen) or with
 * the keyboard. Nothing until the first input.
 */
let lastInput: 'pointer' | 'keyboard' | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => (lastInput = 'pointer'), true)
  document.addEventListener(
    'keydown',
    (e) => {
      // A shortcut held for something else is not a way of using the page.
      if (!e.metaKey && !e.ctrlKey && !e.altKey) lastInput = 'keyboard'
    },
    true,
  )
}

/**
 * Whether the control that opened the sheet was pressed and not used from the keyboard. The last
 * input says so. Before any input (a sheet opened by the app itself), a control that holds focus
 * without a focus ring was pressed; with no such control, or no way to tell, the keyboard is assumed.
 */
function openedByPress(opener: HTMLElement | null): boolean {
  if (lastInput !== null) return lastInput === 'pointer'
  if (!opener || opener === document.body) return false
  try {
    return !opener.matches(':focus-visible')
  } catch {
    return false
  }
}

/** Drops what a drag left on the dialog, at once (the dialog's own transition takes it from there). */
function clearDrag(dialog: HTMLDialogElement) {
  delete dialog.dataset.dragging
  dialog.style.removeProperty('transform')
  dialog.style.removeProperty('--sheet-scrim')
}

/** Ends a pull that is still under way when the sheet closes, so later moves of that finger do nothing. */
function dropDrag(drag: { current: Drag | null }) {
  const d = drag.current
  drag.current = null
  if (!d) return
  try {
    if (typeof d.el.releasePointerCapture === 'function') d.el.releasePointerCapture(d.id)
  } catch {
    // The pointer is already gone.
  }
}

/** Lets a dragged sheet spring back to its place. */
function settle(dialog: HTMLDialogElement) {
  dialog.dataset.settling = ''
  clearDrag(dialog)
  window.setTimeout(() => delete dialog.dataset.settling, 400)
}

/**
 * Modal dialog that slides up on phones and centres on wide screens. Uses `<dialog>`, so focus is
 * contained and the page behind is inert; background scroll is locked in CSS. React state stays
 * the source of truth: if the browser closes the dialog on its own, `onClose` is called.
 *
 * On phones the sheet can be pulled by its header: down, it follows the finger and a release past
 * a quarter of its height (or a quick flick) dismisses it; up, it gives a little with growing
 * resistance. Released anywhere else it springs back. The close button and Escape work as before.
 */
export function BottomSheet({ open, onClose, title, description, media, children, closeLabel = 'Close', className, ref, ...rest }: BottomSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const returnTo = useRef<HTMLElement | null>(null)
  const openRef = useRef(open)
  const pressedBackdrop = useRef(false)
  const closedByProp = useRef(false)
  const drag = useRef<Drag | null>(null)
  const titleId = useId()
  const descId = useId()

  useEffect(() => {
    openRef.current = open
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) {
      returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      // Read before the dialog opens: opening moves focus into it, and the opener then says nothing.
      const pressed = openedByPress(returnTo.current)
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
      // Land on the first control in the body, falling back to the close button. Opened by a
      // press and not from the keyboard, a ring around that control would point at something the
      // person did not do, so focus lands on the title; a text field still takes it (the caret
      // belongs there, and typing can start).
      const body = dialog.querySelector<HTMLElement>('.bottom-sheet__body')
      const first = body?.querySelector<HTMLElement>(FOCUSABLE) ?? dialog.querySelector<HTMLElement>(FOCUSABLE)
      const title = dialog.querySelector<HTMLElement>('.bottom-sheet__title')
      const target = pressed && title && !first?.matches(TEXT_ENTRY) ? title : first
      target?.focus()
    } else if (!open && dialog.open) {
      closedByProp.current = true
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
      // A sheet dragged away leaves from where the finger let go of it.
      dropDrag(drag)
      clearDrag(dialog)
      returnTo.current?.focus()
      returnTo.current = null
    }
  }, [open])

  // Unmounting while open must not leave the page modal.
  useEffect(() => {
    const dialog = dialogRef.current
    return () => {
      if (dialog?.open && typeof dialog.close === 'function') dialog.close()
    }
  }, [])

  // The browser can close the dialog without React (a second Escape, form method=dialog, the
  // back gesture). Tell the owner so `open` does not stay true over a closed dialog.
  const handleNativeClose = () => {
    if (closedByProp.current) {
      // The close event for a close this component caused itself.
      closedByProp.current = false
      return
    }
    if (openRef.current) {
      dropDrag(drag)
      if (dialogRef.current) clearDrag(dialogRef.current)
      returnTo.current?.focus()
      returnTo.current = null
      onClose()
    }
  }

  const handleCancel = (e: SyntheticEvent<HTMLDialogElement>) => {
    // Escape: let React state own the open flag.
    e.preventDefault()
    onClose()
  }

  // Close on a backdrop click only when the press also started on the backdrop, so selecting text
  // or dragging inside the sheet and releasing outside does not dismiss it.
  const handlePointerDown = (e: PointerEvent<HTMLDialogElement>) => {
    pressedBackdrop.current = e.target === e.currentTarget
  }
  const handleBackdrop = (e: MouseEvent<HTMLDialogElement>) => {
    const started = pressedBackdrop.current
    pressedBackdrop.current = false
    if (started && e.target === e.currentTarget) onClose()
  }

  const handleHeadDown = (e: PointerEvent<HTMLElement>) => {
    const dialog = dialogRef.current
    if (!dialog || !e.isPrimary || e.button !== 0 || !canDrag()) return
    if (e.target instanceof Element && e.target.closest('button, a')) return
    drag.current = {
      id: e.pointerId,
      el: e.currentTarget,
      startY: e.clientY,
      lastY: e.clientY,
      lastT: e.timeStamp,
      speed: 0,
      height: dialog.offsetHeight,
      moved: false,
    }
    if (typeof e.currentTarget.setPointerCapture === 'function') e.currentTarget.setPointerCapture(e.pointerId)
  }
  const handleHeadMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current
    const dialog = dialogRef.current
    if (!d || !dialog || e.pointerId !== d.id) return
    const dy = e.clientY - d.startY
    if (!d.moved && Math.abs(dy) < DRAG_START) return
    d.moved = true
    const dt = e.timeStamp - d.lastT
    if (dt > 0) d.speed = (e.clientY - d.lastY) / dt
    d.lastY = e.clientY
    d.lastT = e.timeStamp
    dialog.dataset.dragging = ''
    delete dialog.dataset.settling
    dialog.style.transform = `translateY(${dy >= 0 ? dy : -stretch(-dy)}px)`
    // The scrim clears as the sheet leaves.
    dialog.style.setProperty('--sheet-scrim', String(1 - Math.min(1, Math.max(0, dy) / Math.max(1, d.height)) * 0.7))
  }
  const handleHeadUp = (e: PointerEvent<HTMLElement>, cancelled: boolean) => {
    const d = drag.current
    const dialog = dialogRef.current
    if (!d || e.pointerId !== d.id) return
    drag.current = null
    if (!dialog || !d.moved) return
    delete dialog.dataset.dragging
    const dy = e.clientY - d.startY
    const speed = e.timeStamp - d.lastT > FLICK_REST ? 0 : d.speed
    if (!cancelled && dy > 0 && (dy > Math.min(d.height * AWAY_SHARE, AWAY_MAX) || (dy > FLICK_MIN && speed > AWAY_SPEED))) {
      // The sheet keeps its place until the owner closes it (the effect above), then leaves from there.
      onClose()
      window.setTimeout(() => {
        if (openRef.current) settle(dialog)
      }, 80)
    } else {
      settle(dialog)
    }
  }

  return (
    <dialog
      {...rest}
      ref={mergeRefs(dialogRef, ref)}
      className={cx('bottom-sheet', 'frost-backdrop', className)}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={handleCancel}
      onClose={handleNativeClose}
      onPointerDown={handlePointerDown}
      onClick={handleBackdrop}
    >
      <div className="bottom-sheet__panel">
        <header
          className="bottom-sheet__head"
          onPointerDown={handleHeadDown}
          onPointerMove={handleHeadMove}
          onPointerUp={(e) => handleHeadUp(e, false)}
          onPointerCancel={(e) => handleHeadUp(e, true)}
          onLostPointerCapture={(e) => handleHeadUp(e, true)}
        >
          <span className="bottom-sheet__grab" aria-hidden="true" />
          {media ? (
            <span className="bottom-sheet__media" aria-hidden="true">
              {media}
            </span>
          ) : null}
          <div className="bottom-sheet__heading">
            <h2 className="bottom-sheet__title" id={titleId} tabIndex={-1}>
              {title}
            </h2>
            {description ? (
              <p className="bottom-sheet__desc" id={descId}>
                {description}
              </p>
            ) : null}
          </div>
          <IconButton aria-label={closeLabel} icon={<X strokeWidth={1.75} />} onClick={onClose} />
        </header>
        <div className="bottom-sheet__body">{children}</div>
      </div>
    </dialog>
  )
}
