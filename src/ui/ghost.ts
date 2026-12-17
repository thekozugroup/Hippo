/**
 * A part that is replaced in one commit (a link's box by a button) leaves a copy of itself where
 * it was seen, fading out, and what takes its place comes in after it: nothing that was being
 * read is gone in one frame, and the two are never both strong enough to be read through each
 * other. Only screens that load after the first one use it: import it by path.
 */
import { durationToken, easingToken, motionOff } from './motion.ts'
import './ghost.css'

/** Past the end of the fade, for where its end is not reported. */
const SPARE_MS = 100

/** The parts that are being held back for a copy: two copies of one commit hold a part back once. */
const held = new WeakSet<Element>()

/**
 * Call while `el` is still in the page and laid out as it was seen (the cleanup of a layout
 * effect of the component that owns it: React ends those before it takes the element out).
 * Where a part before it among its siblings is taken out in the same commit, it has moved up by
 * then: `at` is where its top was seen, in the window.
 *
 * The copy is fixed to the window where the part was, so it stays there whatever the page does
 * next (what follows gliding up, the window going with a change above it). It cannot be used or
 * read, and none of the part's own animations run in it. It fades fast at first (`--ease` over
 * `--dur-exit`). What comes beside it in the same commit (the parts next to it that were not
 * shown before) is held back for half that time, while the copy goes below half strength, and
 * fades in then over `--dur`. Where those begin lower than the part did (the page came down in
 * the window with the commit), the copy is drawn only from there on. Nothing is left, and nothing
 * is held back, where motion is off.
 */
export function leaveGhost(el: HTMLElement, at?: { top: number }): void {
  if (motionOff()) return
  const now = el.getBoundingClientRect()
  const seen = at === undefined ? now : new DOMRect(now.left, at.top, now.width, now.height)
  if (seen.width <= 0 || seen.height <= 0 || seen.bottom <= 0 || seen.top >= window.innerHeight) return
  const ghost = el.cloneNode(true)
  if (!(ghost instanceof HTMLElement)) return
  const exit = durationToken('--dur-exit', 160)
  // What takes the part's place is put into the page after this call, in the same commit:
  // looked for when the commit is over, before a frame is drawn.
  const among = el.parentElement
  const before = new Set(among ? Array.from(among.children).filter(shown) : [])
  queueMicrotask(() => {
    let begins = Infinity
    for (const part of among?.children ?? []) {
      if (before.has(part) || part === ghost || !shown(part) || part.closest('[inert]') !== null) continue
      begins = Math.min(begins, part.getBoundingClientRect().top)
      if (held.has(part)) continue
      held.add(part)
      const free = () => held.delete(part)
      part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: durationToken('--dur', 180), delay: exit / 2, easing: easingToken('--ease', 'ease-out'), fill: 'backwards' }).finished.then(free, free)
    }
    // A page at its end that is made shorter comes down in the window: what was above the part
    // is then where the part's top was. The copy is cut off above where its replacement begins,
    // so that nothing that was there all along is drawn through it.
    const cut = Math.round(begins - seen.top)
    if (Number.isFinite(cut) && cut >= 1 && cut < seen.height) ghost.style.setProperty('clip-path', `inset(${cut}px 0 0 0)`)
  })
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
  const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: exit, easing: easingToken('--ease', 'ease-out'), fill: 'forwards' })
  fade.finished.then(gone, gone)
  window.setTimeout(gone, exit + SPARE_MS)
}

/** Whether a part is drawn (not `hidden`, not `display: none`). */
function shown(el: Element): boolean {
  return el.getClientRects().length > 0
}
