import { useLayoutEffect, useState } from 'react'

/** The share of an element that has to be in the window for it to count as seen when it arrives. */
const SEEN_SHARE = 0.5
/**
 * After that it is seen from this share on and out of view under the lower one, and between the
 * two it stays what it was: scrolling back and forth over its half does not change the answer
 * with every pixel.
 */
const SEEN_FROM = 0.6
const UNSEEN_UNDER = 0.4

/**
 * Whether the element the returned ref is given to is in the window: at least half of it as it
 * arrives, and from then on with a margin either way (`SEEN_FROM`, `UNSEEN_UNDER`).
 * True while there is no element, and where the browser cannot tell.
 *
 * The first answer is read once the element has arrived and the parts inside this one have made
 * their own layout changes for it (a layout effect here runs after theirs), the later ones are
 * the browser's. The page is held where it is for a part that
 * comes in above the window (`holdView`, in `Unfold`), which takes the part out of the window
 * before a frame is drawn: read here after that, it is not seen. It is not read as the element arrives (in the ref): a layout
 * forced at that moment, before `Unfold` has taken the scroll anchoring over, lets the browser
 * move the window for the same change, and the window then moves twice.
 */
export function useInWindow(): [(el: HTMLElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [seen, setSeen] = useState<{ of: HTMLElement; seen: boolean } | null>(null)
  useLayoutEffect(() => {
    if (!el || typeof IntersectionObserver !== 'function') return
    const say = (now: boolean) => setSeen((was) => (was?.of === el && was.seen === now ? was : { of: el, seen: now }))
    const box = el.getBoundingClientRect()
    const shown = Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0)
    say(box.height > 0 && shown >= box.height * SEEN_SHARE)
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1)
        if (!entry) return
        if (entry.intersectionRatio >= SEEN_FROM) say(true)
        else if (entry.intersectionRatio < UNSEEN_UNDER) say(false)
      },
      { threshold: [UNSEEN_UNDER, SEEN_FROM] },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  // What was said of an element that has gone says nothing of the next one.
  return [setEl, el === null || seen?.of !== el || seen.seen]
}
