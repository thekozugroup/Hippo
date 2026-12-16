// Hash routing with route transitions. A drop-in for wouter's hash location
// hook: it follows `#/path` changes from links, navigate() and browser
// history, works out whether the change is a push, a Back or a Forward (each
// history entry carries an index in history.state), and renders the change
// inside `document.startViewTransition` so the CSS in ui/styles/motion.css
// can move the page in the right direction.
//
// Rules it keeps:
// - The URL is the source of truth: the screen always ends on the latest
//   address, however fast people tap or go back (a newer transition skips
//   the running one, whose update still runs and renders the latest path).
// - Nothing waits on the animation: the new screen is live and takes input
//   at once (::view-transition has pointer-events: none).
// - No transition for redirects (replace), when the browser lacks the API,
//   when the tab is hidden, or under prefers-reduced-motion.

import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { directionFor, type NavDirection, type NavKind } from './routeMotion.ts'

const IDX = 'hippoIdx'
/** Longest wait for a lazy screen's code before the transition goes ahead anyway. */
const PRELOAD_WAIT_MS = 250
/** If a transition's update never runs (it always should), render anyway after this long. */
const STUCK_MS = 1500

type Listener = () => void
const listeners = new Set<Listener>()

let started = false
let index = 0
/** The address last seen, with its `?query` (dedupes repeated events). */
let seen = '/'
/** While a transition captures the old screen, the snapshot to keep rendering; null otherwise. */
let held: string | null = null
/**
 * Bumped when a quick A -> B -> A lands back on the screen still on display before B ever
 * rendered: the screen is then mounted afresh, as if B had been shown (no stale form state).
 */
let epoch = 0
let committed = '/'
let navigatedSinceCommit = false
let token = 0
let pending: { idx: number; path: string } | null = null
let preload: (path: string) => Promise<unknown> | undefined = () => undefined
/** The transition on screen, if any. */
let running: ViewTransition | null = null
/** Where each history entry was scrolled to when it was left, so Back and Forward return there. */
const scrollByIdx = new Map<number, number>()
/** A scroll position waiting to be restored for the entry just shown (Back or Forward only). */
let restoreScroll: number | undefined

function rememberScroll(): void {
  scrollByIdx.set(index, window.scrollY)
  // Only the last few hundred entries matter.
  if (scrollByIdx.size > 200) scrollByIdx.delete(scrollByIdx.keys().next().value ?? 0)
}

const INTERACTIVE = 'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"]'

/**
 * While a transition plays, the browser hit-tests its snapshot layer, so a tap lands on <html>
 * and would be lost. Such a tap ends the transition at once and is replayed on the real control
 * under the finger, so motion never swallows input (a second tap on the navigation, say).
 */
function replayTapDuringTransition(e: MouseEvent): void {
  const t = running
  if (!t || e.target !== document.documentElement || !e.isTrusted) return
  e.preventDefault()
  e.stopPropagation()
  const { clientX: x, clientY: y } = e
  t.skipTransition()
  const replay = () =>
    window.requestAnimationFrame(() => {
      const hit = document.elementFromPoint(x, y)
      const control = hit instanceof Element ? hit.closest<HTMLElement>(INTERACTIVE) : null
      if (!control) return
      if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) {
        control.focus()
        if (control instanceof HTMLInputElement && (control.type === 'radio' || control.type === 'checkbox')) control.click()
      } else control.click()
    })
  t.finished.then(replay, replay)
}

/**
 * The shared element of a route transition (motion.css, `hippo-object`): a list's name travels
 * from the row that was tapped to the title of the list's page, so the eye keeps hold of it. Only
 * on the way in: on the way back the rows are not on screen yet when the transition is captured.
 */
const OBJECT = 'hippo-object'
const LIST_PAGE = /^\/list\/(?!new$|main$)[^/]+$/
/** The link to a list's page tapped last, and when. */
let lastTap: { link: HTMLAnchorElement; at: number } | null = null
/** Titles seen on the way to a page, shown there until the page has loaded its own. */
const titles = new Map<string, string>()
/** The elements that carry the shared name now. A name may be on one element at a time, or the browser drops the transition. */
const named = new Set<HTMLElement>()

/** How much line there is per letter height: an element's height over its font size (single line). */
function lineShare(el: HTMLElement): number {
  const size = parseFloat(getComputedStyle(el).fontSize)
  const height = el.getBoundingClientRect().height
  return size > 0 && height > 0 ? height / size : 0
}

/** How wide an element's text is for its letter height: the width of what it holds over its font size. Zero: not known. */
function textShare(el: HTMLElement): number {
  const size = parseFloat(getComputedStyle(el).fontSize)
  const range = document.createRange()
  range.selectNodeContents(el)
  const width = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect().width : 0
  return size > 0 && width > 0 ? width / size : 0
}

/** The most the row's letters are widened or narrowed to lie on the title's (`--object-old-stretch`). */
const STRETCH_MOST = 0.1

/**
 * The share of the move's time after which the name's middle has left the sheet (its edge is at
 * `edge`) on the way from `from` to `to`, read off the move's own curve (`--ease-move`). Until
 * then the name is over the sheet, in the row's dark letters (motion.css). Null: not known.
 */
function clearOfSheet(from: DOMRect, to: DOMRect, edge: number): number | null {
  const curve = getComputedStyle(document.documentElement).getPropertyValue('--ease-move').match(/-?[\d.]+/g)?.map(Number)
  const mid = (r: DOMRect) => r.top + r.height / 2
  const share = (mid(from) - edge) / (mid(from) - mid(to))
  if (curve?.length !== 4 || !(share > 0 && share < 1)) return null
  const [x1, y1, x2, y2] = curve as [number, number, number, number]
  const at = (a: number, b: number, s: number) => 3 * s * (1 - s) * ((1 - s) * a + s * b) + s * s * s
  let lo = 0
  let hi = 1
  for (let i = 0; i < 16; i++) {
    const s = (lo + hi) / 2
    if (at(y1, y2, s) < share) lo = s
    else hi = s
  }
  return at(x1, x2, lo)
}

function giveName(el: HTMLElement): void {
  el.style.setProperty('view-transition-name', OBJECT)
  named.add(el)
}

function takeName(el: HTMLElement | null): void {
  if (!el) return
  el.style.removeProperty('view-transition-name')
  named.delete(el)
}

function noteTap(e: MouseEvent): void {
  const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href^="#/list/"]') : null
  lastTap = link ? { link, at: Date.now() } : null
}

/** The title a page was opened with (the text of the row that led to it), for its first frame. */
export function rememberedTitle(path: string): string | undefined {
  return titles.get(path)
}

/** The tapped row's title, when this transition goes from that row to its list's page. */
function objectSource(to: string, dir: NavDirection): HTMLElement | null {
  const path = pathOnly(to)
  if (dir !== 'forward' || !LIST_PAGE.test(path) || !lastTap || Date.now() - lastTap.at > 1000) return null
  if (lastTap.link.getAttribute('href') !== '#' + path) return null
  const el = lastTap.link.querySelector<HTMLElement>('.list-row__title')
  const text = el?.textContent
  if (!el || !text) return null
  titles.clear()
  titles.set(path, text)
  return el
}

function hashPath(): string {
  return '/' + window.location.hash.replace(/^#?\/?/, '')
}

function pathOnly(p: string): string {
  return p.split('?')[0] ?? '/'
}

function readIdx(state: unknown): number | undefined {
  if (typeof state !== 'object' || state === null) return undefined
  const v = (state as Record<string, unknown>)[IDX]
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined
}

function withIdx(state: unknown, idx: number): Record<string, unknown> {
  return { ...(typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {}), [IDX]: idx }
}

function emit(): void {
  for (const l of listeners) l()
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function canTransition(): boolean {
  return typeof document.startViewTransition === 'function' && document.visibilityState === 'visible' && !reducedMotion()
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function snapshotFor(path: string): string {
  return `${epoch}|${path}`
}

/** Renders the latest address. */
function commit(): void {
  const path = hashPath()
  if (navigatedSinceCommit && path === committed) epoch += 1
  committed = path
  navigatedSinceCommit = false
  held = null
  emit()
}

/** No transition is on its way any more: the direction it was styled by goes too. */
function clearDirection(): void {
  document.documentElement.style.removeProperty('--object-old-scale')
  document.documentElement.style.removeProperty('--object-old-stretch')
  document.documentElement.style.removeProperty('--object-clear')
  delete document.documentElement.dataset.navObject
  delete document.documentElement.dataset.navDir
  delete document.documentElement.dataset.navScrolled
  delete document.documentElement.dataset.navCovered
}

/** Whether the sheet has slid up over the hero title (the hero stays put while the page scrolls). */
function sheetCoversHeadline(): boolean {
  const headline = document.querySelector('.screen:not(.screen--contained) .screen__headline')
  const sheet = document.querySelector('.screen:not(.screen--contained) > .screen__body .screen__sheet')
  if (!headline || !sheet) return false
  return sheet.getBoundingClientRect().top < headline.getBoundingClientRect().bottom - 8
}

function render(shownBefore: string, to: string, dir: NavDirection): void {
  navigatedSinceCommit = true
  if (dir === 'none' || !canTransition()) {
    token += 1
    // A transition still playing (Forward straight after Back, onto the screen it still shows) is
    // overtaken: the latest address shows at once, and its direction must not stay behind on <html>.
    running?.skipTransition()
    clearDirection()
    commit()
    return
  }
  const my = ++token
  held ??= snapshotFor(shownBefore)
  const root = document.documentElement
  root.dataset.navDir = dir
  if (window.scrollY > 40) root.dataset.navScrolled = ''
  else delete root.dataset.navScrolled
  // The old title is behind the sheet: it must not be lifted over it for the transition.
  if (sheetCoversHeadline()) root.dataset.navCovered = ''
  else delete root.dataset.navCovered

  // A transition this one overtakes may still hold the shared name: it gives it up first.
  for (const el of [...named]) takeName(el)
  delete root.dataset.navObject
  const objectFrom = objectSource(to, dir)
  let objectTo: HTMLElement | null = null
  // Measured while the row is still on screen, for the size of its image (below).
  const fromShare = objectFrom ? lineShare(objectFrom) : 0
  const fromText = objectFrom ? textShare(objectFrom) : 0
  const fromBox = objectFrom?.getBoundingClientRect()
  root.style.removeProperty('--object-old-scale')
  root.style.removeProperty('--object-old-stretch')
  root.style.removeProperty('--object-clear')
  if (objectFrom) giveName(objectFrom)

  let updated = false
  const update = async () => {
    // Give a lazy screen a moment to load so the transition lands on it, not on a placeholder.
    const loading = preload(pathOnly(to))
    if (loading) await Promise.race([loading.catch(() => undefined), delay(PRELOAD_WAIT_MS)])
    updated = true
    // A newer transition (a quick second tap, Back mid-transition) renders the latest address.
    if (my !== token) return
    flushSync(commit)
    if (objectFrom) {
      // The row may still be in the document (the page did not change after all): it gives the name up.
      takeName(objectFrom)
      const title = document.querySelector<HTMLElement>('.screen:not(.screen--contained) .app-hero__title')
      if (title && title.textContent === objectFrom.textContent) {
        giveName(title)
        objectTo = title
        // The two images are scaled to one height. The row's line is taller for its letters than
        // the title's, so its image is enlarged by that ratio and the letters match (motion.css).
        const toShare = lineShare(title)
        if (fromShare > 0 && toShare > 0) root.style.setProperty('--object-old-scale', String(Math.round((fromShare / toShare) * 1000) / 1000))
        // The same letters at one height are not one width in the two places (the title is
        // heavier and set tighter): the row's image is widened or narrowed by that little, so
        // the two names lie on each other to the last letter while they cross-fade. A name that
        // wraps differently in the two places differs by more, and is left as it is (see below).
        const stretch = fromText > 0 ? textShare(title) / fromText : 0
        const alike = stretch > 0 && Math.abs(stretch - 1) <= STRETCH_MOST
        if (alike) root.style.setProperty('--object-old-stretch', String(Math.round(stretch * 1000) / 1000))
        // How long the name is over the sheet depends on how far down its row was and how tall
        // the hero is (a wide window's is short): the letters change, and the page comes, once
        // it has left the sheet. Never before the first 30% of the move, and in time to finish.
        const sheet = document.querySelector('.screen:not(.screen--contained) > .screen__body .screen__sheet')
        const clear = sheet && fromBox ? clearOfSheet(fromBox, title.getBoundingClientRect(), sheet.getBoundingClientRect().top) : null
        if (clear !== null) root.style.setProperty('--object-clear', String(Math.round(Math.min(0.6, Math.max(0.3, clear)) * 1000) / 1000))
        // The page's content waits a moment, so the name is clear of it before it appears (motion.css).
        // Two names that cannot be laid on each other (their widths were measured and differ:
        // one of them wraps) are not shown at once: the one goes, then the other comes.
        root.dataset.navObject = stretch > 0 && !alike ? 'unlike' : ''
      }
    }
  }
  const transition = document.startViewTransition(update)
  running = transition
  const settle = () => {
    takeName(objectFrom)
    takeName(objectTo)
    if (running === transition) running = null
    if (my !== token) return
    clearDirection()
  }
  transition.finished.then(settle, settle)
  transition.ready.catch(() => undefined)
  transition.updateCallbackDone.catch(() => undefined)
  setTimeout(() => {
    if (!updated && my === token) commit()
  }, STUCK_MS)
}

function handle(from: string, to: string, kind: NavKind, force?: NavDirection): void {
  const shownBefore = held === null ? from : held.slice(held.indexOf('|') + 1)
  render(shownBefore, to, force ?? directionFor(pathOnly(shownBefore), pathOnly(to), kind))
}

function onHistoryChange(): void {
  const to = hashPath()
  const state = window.history.state
  const idx = readIdx(state)
  if (pending && idx === pending.idx) {
    // Arrived back at the entry a flow started from: swap it for the destination.
    const target = pending.path
    pending = null
    const from = seen
    window.history.replaceState(withIdx(state, idx), '', urlFor(target))
    index = idx
    seen = hashPath()
    handle(from, seen, 'push', 'forward')
    return
  }
  if (to === seen) {
    // The same address opened again in this tab (typed into the address bar, or a link to the
    // screen on display from outside Hippo): the browser adds an entry with no state and sends only
    // popstate. Number it, so Back and Forward through it keep their direction and scroll position.
    if (idx === undefined) {
      rememberScroll()
      index += 1
      window.history.replaceState(withIdx(state, index), '')
    }
    return
  }
  const from = seen
  seen = to
  rememberScroll()
  let kind: NavKind
  if (idx === undefined) {
    index += 1
    window.history.replaceState(withIdx(state, index), '')
    kind = 'push'
    restoreScroll = undefined
  } else {
    kind = idx < index ? 'pop-back' : idx > index ? 'pop-forward' : 'replace'
    index = idx
    restoreScroll = kind === 'replace' ? undefined : scrollByIdx.get(idx)
  }
  handle(from, to, kind)
}

function ensureStarted(): void {
  if (started || typeof window === 'undefined') return
  started = true
  const idx = readIdx(window.history.state)
  if (idx === undefined) window.history.replaceState(withIdx(window.history.state, 0), '')
  index = idx ?? 0
  seen = hashPath()
  // Back and Forward return to where the page was scrolled (RouteFocus applies it once the screen
  // has rendered), so the browser must not jump on its own first.
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'
  committed = seen
  window.addEventListener('hashchange', onHistoryChange)
  window.addEventListener('popstate', onHistoryChange)
  window.addEventListener('click', replayTapDuringTransition, true)
  window.addEventListener('click', noteTap, true)
}

function urlFor(to: string): string {
  const url = new URL(window.location.href)
  url.hash = '/' + to.replace(/^#?\/?/, '')
  return url.href
}

/** Goes to `to` (a path such as `/wishlist`), as a new history entry or replacing this one. */
export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  ensureStarted()
  const href = urlFor(to)
  const from = seen
  restoreScroll = undefined
  if (!opts.replace) rememberScroll()
  if (opts.replace) {
    window.history.replaceState(withIdx(window.history.state, index), '', href)
  } else {
    if (href === window.location.href) return
    index += 1
    window.history.pushState(withIdx(null, index), '', href)
  }
  seen = hashPath()
  handle(from, seen, opts.replace ? 'replace' : 'push')
}

/** Index of the current history entry (0 for the first entry this app saw in this tab). */
export function historyIndex(): number {
  ensureStarted()
  return index
}

/**
 * Leaves a flow: goes back through history to entry `idx` (where the flow
 * started) and replaces it with `path`, so Back afterwards does not return
 * into the flow. Falls back to replacing the current entry.
 */
export function returnTo(idx: number, path: string): void {
  ensureStarted()
  if (idx >= index || idx < 0) {
    navigate(path, { replace: true })
    return
  }
  pending = { idx, path }
  window.history.go(idx - index)
  setTimeout(() => {
    if (pending && pending.idx === idx) {
      pending = null
      navigate(path, { replace: true })
    }
  }, 1000)
}

/**
 * The scroll position to return to on the screen just shown, when it was reached with Back or
 * Forward and had been scrolled; undefined after a push or a redirect. Reading it uses it up.
 */
export function takeRestoredScroll(): number | undefined {
  const y = restoreScroll
  restoreScroll = undefined
  return y
}

/** Lets the app load a lazy screen's code before a transition shows it. */
export function setRoutePreloader(fn: (path: string) => Promise<unknown> | undefined): void {
  preload = fn
}

function subscribe(listener: Listener): () => void {
  ensureStarted()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function snapshot(): string {
  return held ?? snapshotFor(hashPath())
}

function useSnapshot(): string {
  return useSyncExternalStore(subscribe, snapshot, () => '0|/')
}

/** wouter location hook: the current path (a `?query` inside the fragment is ignored) and navigate. */
export function useMotionLocation(): [string, (to: string, opts?: { replace?: boolean }) => void] {
  const snap = useSnapshot()
  return [pathOnly(snap.slice(snap.indexOf('|') + 1)), navigate]
}

/** Changes when the screen on display must be mounted afresh (see `epoch`); use as the routes' key. */
export function useRouteEpoch(): number {
  const snap = useSnapshot()
  return Number(snap.slice(0, snap.indexOf('|')))
}
useMotionLocation.hrefs = (href: string): string => '#' + href
