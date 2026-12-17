/**
 * A part that is replaced in one commit (a link's box by a button) leaves a copy of itself where
 * it was seen, fading out over what took its place: the change is a cross-fade, and nothing that
 * was being read is gone in one frame. Only screens that load after the first one use it: import
 * it by path.
 */
import { durationToken, easingToken, motionOff } from './motion.ts'
import './ghost.css'

/** Past the end of the fade, for where its end is not reported. */
const SPARE_MS = 100

/**
 * Call while `el` is still in the page and laid out as it was seen (the cleanup of a layout
 * effect of the component that owns it: React ends those before it takes the element out).
 *
 * The copy is fixed to the window where the part was, so it stays there whatever the page does
 * next (what follows gliding up, the window going with a change above it). It cannot be used or
 * read, and none of the part's own animations run in it. Nothing is left where motion is off.
 */
export function leaveGhost(el: HTMLElement): void {
  if (motionOff()) return
  const seen = el.getBoundingClientRect()
  if (seen.width <= 0 || seen.height <= 0 || seen.bottom <= 0 || seen.top >= window.innerHeight) return
  const ghost = el.cloneNode(true)
  if (!(ghost instanceof HTMLElement)) return
  ghost.classList.add('ghost')
  ghost.setAttribute('inert', '')
  ghost.setAttribute('aria-hidden', 'true')
  // (No second element with an id, or a field with a name, for the moment the copy is there.)
  for (const part of ghost.querySelectorAll('[id], [name], [for], [role="status"], [aria-live]')) {
    for (const name of ['id', 'name', 'for', 'role', 'aria-live']) part.removeAttribute(name)
  }
  ghost.removeAttribute('id')
  const place = (top: number, left: number) => {
    ghost.style.top = `${top}px`
    ghost.style.left = `${left}px`
  }
  ghost.style.width = `${seen.width}px`
  ghost.style.height = `${seen.height}px`
  place(seen.top, seen.left)
  // Among the sheet's own parts: it has the sheet's text and colours, and no part of the page
  // that moves its children takes it for one of them.
  ;(el.closest('.sheet') ?? document.body).append(ghost)
  // Where something above it in the page makes "fixed" start from another corner than the
  // window's (a transform), it is put where the part was all the same.
  const drawn = ghost.getBoundingClientRect()
  if (Math.abs(drawn.top - seen.top) > 0.5 || Math.abs(drawn.left - seen.left) > 0.5) place(2 * seen.top - drawn.top, 2 * seen.left - drawn.left)
  const gone = () => ghost.remove()
  const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: durationToken('--dur-exit', 160), easing: easingToken('--ease-in', 'ease-in'), fill: 'forwards' })
  fade.finished.then(gone, gone)
  window.setTimeout(gone, durationToken('--dur-exit', 160) + SPARE_MS)
}
