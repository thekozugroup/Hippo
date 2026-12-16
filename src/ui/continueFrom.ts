/**
 * An element whose animation was turned round half way (a line that was leaving comes back, or
 * one that was coming in leaves) goes on from where it was seen, and does not start again from
 * the far end of the new animation.
 *
 * `opacity` is what the element showed before the change. The animation now on it is moved to
 * the moment at which it shows the same, so the next frame continues the last one and the way
 * left is as much shorter. Both of an element's animations here move it by the same amount as
 * they fade it (a rise of `--shift-enter` in, the same sink out), so its place agrees too.
 *
 * Nothing is done where there is no animation to move (reduced motion, a browser without the
 * Web Animations API).
 */
export function continueFrom(el: HTMLElement, opacity: number): void {
  if (typeof el.getAnimations !== 'function') return
  const animation = el.getAnimations()[0]
  const duration = Number(animation?.effect?.getComputedTiming().duration)
  if (!animation || !Number.isFinite(duration) || duration <= 0) return
  const at = (time: number) => {
    animation.currentTime = time
    return Number(getComputedStyle(el).opacity)
  }
  // Just short of its end, so the animation is at no moment a finished one.
  const end = duration - 0.01
  const rising = at(0) < at(end)
  let from = 0
  let to = end
  // Its opacity only rises or only falls: the moment is found by halving, to well under a frame.
  for (let i = 0; i < 12; i += 1) {
    const mid = (from + to) / 2
    if (at(mid) < opacity === rising) from = mid
    else to = mid
  }
  animation.currentTime = (from + to) / 2
}

/**
 * The opacity an element shows now, when the animation that is about to start on it would not
 * begin there. `starts`: where that animation begins (0 for one that brings the element in, 1
 * for one that takes it out). Undefined when the animation begins where the element is, and has
 * nothing to go on from.
 *
 * An element that had only just begun to leave (still at 1) and is wanted again is away from
 * where the animation that brings it in begins: it goes on from 1, which is that animation's
 * end, and is not brought in again from nothing. The same, turned round, for one that had only
 * just begun to come.
 */
export function shownAwayFrom(el: Element | null, starts: 0 | 1): number | undefined {
  if (!el) return undefined
  const opacity = Number(getComputedStyle(el).opacity)
  return Math.abs(opacity - starts) > 0.01 ? opacity : undefined
}
