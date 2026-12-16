// What a list's page says when a warning about a link ("Not shared yet", "New link not sent
// yet", "Sharing not stopped yet") stops being true because the retry in the background got the
// send through: the words for screen readers, and where focus goes that was on "Try again".
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { SharedList } from '../../../core/index.ts'
import type { NotifyOptions } from '../../core/notify.ts'
import { focusReplacement } from '../../../ui/focusReplacement.ts'

/** How long the words about a new link that went out by itself wait for the old link's end. */
export const OLD_LINK_WORDS_MS = 3000

/** What a link's part waits for, when a warning stands in its place. */
export type Waits = 'share' | 'new-link' | 'stop' | null

export const LINK_WORDS = {
  shared: 'Shared. Copy the link and send it.',
  stopped: 'Sharing stopped.',
  newLink: 'New link ready. The old link no longer works.',
  newLinkOldOn: 'New link ready. The old link stops working once the sync servers have it.',
  oldOff: 'The old link no longer works.',
} as const

/**
 * What is shown, and said, of a send that no server took: the reason is the browser being
 * offline, or the servers. `online`: as `useOnlineWords` (shown) or the browser (said) has it.
 */
export function notSentWords(online: boolean): string {
  return online ? 'Not sent yet. Hippo keeps trying.' : 'Not sent yet. You are offline. Hippo sends it when you are back online.'
}

export interface LinkWordsInput {
  /** The part of the page the link's state is shown in. */
  area: RefObject<HTMLElement | null>
  /** The warning that stands in the link's place, if any. */
  waits: Waits
  /** The list's state as the page shows it. */
  status: SharedList['status']
  /** The old link of a list that got a new one still opens the list. */
  oldOn: boolean
  /** A send from this page is under way, or has just answered for this link: it says its own words. */
  silent: boolean
  /** A send of this link from this page is under way: what was still to be said of the last one is over. */
  sending: boolean
  /** Says words on this page (`useNotify`). */
  say: (words: string, options?: NotifyOptions) => void
  /** Says words that were still waiting when this part of the page went away. */
  sayGone: (words: string) => void
}

/** The handlers for a "Try again" button, so that focus on it is handed on when it goes away. */
export interface RetryFocus {
  onFocus: () => void
  onBlur: (e: { currentTarget: HTMLElement }) => void
}

/**
 * Says what a warning turned into, once, when it goes by itself: the link's box (or "Share
 * again", for a stop) takes its place, a toast that still says "not sent" goes, and focus that
 * was on "Try again" goes to what stands there now. (A send from this page says its own words:
 * "Try again" that finds the list sent meanwhile answers for itself.)
 *
 * A new link that went out while the old one is still on: the event that ends the old link
 * usually follows within a moment (the same pass sends it), so what is said of the old link
 * waits `OLD_LINK_WORDS_MS` for that, and "stops working once…" is not said of a link that is cut
 * off a blink later. Those words are over when a send of this link starts from the page, and are
 * handed to `sayGone` when the page is left while they wait.
 */
export function useLinkWords({ area, waits, status, oldOn, silent, sending, say, sayGone }: LinkWordsInput): RetryFocus {
  const waited = useRef(waits)
  const waitedFocus = useRef(waits)
  const retryHadFocus = useRef(false)
  const focusFrame = useRef(0)
  // What is still to be said of the old link after a new one went out by itself.
  const pending = useRef<{ state: 'no' | 'waiting' | 'on'; timer: number }>({ state: 'no', timer: 0 })
  const gone = useRef(sayGone)
  useEffect(() => {
    gone.current = sayGone
  })

  // (Declared first: in the render in which a send starts, what waited is dropped before anything else.)
  useEffect(() => {
    const n = pending.current
    if (!sending || n.state === 'no') return
    window.clearTimeout(n.timer)
    n.state = 'no'
  }, [sending])

  // Focus that was on "Try again" goes to what stands in its place in the commit that takes the
  // button away, while focus is on nothing: a frame later the app has parked it on the page's
  // heading (`FocusKeeper`), and a screen reader starts to read that. Bringing the control into
  // the window for someone using the keyboard waits a frame, for the page's parts to settle.
  useLayoutEffect(() => {
    const was = waitedFocus.current
    waitedFocus.current = waits
    if (was === null || waits !== null || status !== (was === 'stop' ? 'unpublished' : 'published')) return
    if (!retryHadFocus.current) return
    retryHadFocus.current = false
    const target = () => area.current?.querySelector<HTMLElement>(was === 'stop' ? '[data-share-start]' : '[data-share-copy]')
    const active = document.activeElement
    if (!active || active === document.body) target()?.focus({ preventScroll: true })
    window.cancelAnimationFrame(focusFrame.current)
    focusFrame.current = window.requestAnimationFrame(() => {
      const now = target()
      focusReplacement(now, (el) => el === now)
    })
  }, [waits, status, area])

  useEffect(() => {
    const was = waited.current
    waited.current = waits
    if (was === null || waits !== null || status !== (was === 'stop' ? 'unpublished' : 'published')) return
    if (silent) return
    if (was === 'new-link' && oldOn) {
      const n = pending.current
      window.clearTimeout(n.timer)
      say('', { quiet: true, replace: true })
      n.state = 'waiting'
      n.timer = window.setTimeout(() => {
        n.state = 'on'
        say(LINK_WORDS.newLinkOldOn, { quiet: true })
      }, OLD_LINK_WORDS_MS)
      return
    }
    say(was === 'stop' ? LINK_WORDS.stopped : was === 'share' ? LINK_WORDS.shared : LINK_WORDS.newLink, { quiet: true, replace: true })
  }, [waits, status, silent, oldOn, say, area])

  useEffect(() => {
    const n = pending.current
    if (n.state === 'no' || oldOn) return
    window.clearTimeout(n.timer)
    say(n.state === 'waiting' ? LINK_WORDS.newLink : LINK_WORDS.oldOff, { quiet: true })
    n.state = 'no'
  }, [oldOn, say])

  useEffect(() => {
    const n = pending.current
    return () => {
      window.clearTimeout(n.timer)
      window.cancelAnimationFrame(focusFrame.current)
      // The new link is out and nothing was said of it yet. (Once "stops working once…" was
      // said, that stays true, and when the old link ends is not known from elsewhere.)
      if (n.state === 'waiting') gone.current(LINK_WORDS.newLinkOldOn)
      n.state = 'no'
    }
  }, [])

  return {
    onFocus: () => {
      retryHadFocus.current = true
    },
    // (Not when the button goes away with focus on it, or the window loses focus.)
    onBlur: (e) => {
      if (e.currentTarget.isConnected && document.hasFocus()) retryHadFocus.current = false
    },
  }
}
