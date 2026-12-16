import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type FocusEvent, type ReactNode } from 'react'
import { appScrolls, scrolledByApp } from '../appScroll.ts'
import { cx } from '../cx.ts'
import { HeroBackground } from './HeroBackground.tsx'
import { Sheet } from './Sheet.tsx'
import './Screen.css'

export interface ScreenProps extends Omit<ComponentPropsWithRef<'div'>, 'children'> {
  /** Top bar and any hero content; sits on the hero. */
  hero?: ReactNode
  /** Optional hero headline (use `TwoTone`); any length is safe: the hero gradient's light end sits below the text zone. */
  headline?: ReactNode
  /** Sheet content. */
  children?: ReactNode
  /** Floating navigation, pinned to the bottom of the column (compact windows only). */
  nav?: ReactNode
  /** One main action floating above the navigation, at the inline end (compact windows only, with `nav`). */
  fab?: ReactNode
  /** Side navigation at the inline start (`SideNav`), shown on medium and expanded windows only. */
  rail?: ReactNode
  /** Hero field variant. */
  variant?: 'blue' | 'dark'
  /** Render the sheet as `main` (default) or a plain `div`. */
  sheetAs?: 'main' | 'div' | 'section'
  /** Fit its content instead of filling the viewport (used for previews). */
  contained?: boolean
  /** Where the hero field's light leans, -1 to 1 (HeroBackground). */
  lean?: number | undefined
}

/** The hero stays put only while it leaves this share of the window's height to the sheet. */
const PIN_MAX_SHARE = 0.7

/** How far the page must scroll (px) before the floating action reacts: a finger resting on the screen is not a scroll. */
const FAB_SCROLL_MIN = 8

/**
 * Whether the hero may stay put while the page scrolls: only while it fits in the window with room
 * for the sheet. A hero taller than that (very large text, a long title) scrolls away as a plain
 * page would, so none of it is ever out of reach behind the sheet.
 */
function usePinnedHero(enabled: boolean) {
  const top = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(enabled)
  useLayoutEffect(() => {
    const el = top.current
    if (!enabled || !el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const fits = el.offsetHeight <= window.innerHeight * PIN_MAX_SHARE
      setPinned(fits)
      // The side navigation's head row takes the band's height, so its panel starts level with
      // the sheet (Screen.css). A band too tall to pin scrolls away; the default height serves then.
      const screen = el.parentElement
      if (fits) screen?.style.setProperty('--band-h', `${el.offsetHeight}px`)
      else screen?.style.removeProperty('--band-h')
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [enabled])
  return { top, pinned: enabled && pinned }
}

/** A hero control reached with the keyboard while the sheet covers it: show it by going to the top. */
function revealHero(e: FocusEvent<HTMLDivElement>) {
  const target = e.target
  if (window.scrollY <= 0 || !(target instanceof HTMLElement) || !target.matches('a[href], button, input, select')) return
  let byKeyboard = false
  try {
    byKeyboard = target.matches(':focus-visible')
  } catch {
    // Older engines: leave the page where it is.
  }
  if (!byKeyboard) return
  appScrolls()
  window.scrollTo({ top: 0 })
}

/**
 * Page layout: hero area on top, sheet rising over it, optional floating nav. The hero stays put
 * while the page scrolls: the sheet slides up over it, fills the window, then its content scrolls
 * on. On medium and expanded windows (src/ui/layout.ts) the hero becomes a band across the top of
 * the content area holding the title and its actions, the sheet fills the content area under it,
 * and `rail` replaces `nav`.
 */
export function Screen({
  hero,
  headline,
  children,
  nav,
  fab,
  rail,
  variant = 'blue',
  sheetAs = 'main',
  contained = false,
  lean,
  className,
  ...rest
}: ScreenProps) {
  const { top, pinned } = usePinnedHero(!contained)
  // Parts outside the screen (the app's messages) make room for the floating action. A flag on the
  // root says it is there, so their styles need no `:has()` over the whole document.
  const floating = Boolean(nav && fab) && !contained
  useLayoutEffect(() => {
    if (!floating) return
    const root = document.documentElement
    root.dataset.fab = ''
    return () => {
      delete root.dataset.fab
    }
  }, [floating])
  // While the person scrolls down, the floating action steps aside, so it is never on a row that
  // is being read. It is back on the way up, at the top, and at the end of the page, where the last
  // row is clear of it (Screen.css). A scroll the app makes itself (to a wish that was just added)
  // is not reading: the action stays where the next press expects it.
  useEffect(() => {
    if (!floating) return
    const root = document.documentElement
    let last = window.scrollY
    const onScroll = () => {
      const y = window.scrollY
      if (scrolledByApp()) {
        last = y
        return
      }
      const moved = y - last
      if (Math.abs(moved) < FAB_SCROLL_MIN) return
      last = y
      const atEnd = y + window.innerHeight >= root.scrollHeight - FAB_SCROLL_MIN
      if (moved > 0 && y > 0 && !atEnd) root.dataset.fabAway = ''
      else delete root.dataset.fabAway
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      delete root.dataset.fabAway
    }
  }, [floating])
  return (
    <div
      {...rest}
      className={cx(
        'screen',
        contained && 'screen--contained',
        pinned && 'screen--pinned',
        variant === 'dark' && 'screen--dark',
        nav ? 'screen--has-nav' : false,
        nav && fab ? 'screen--has-fab' : false,
        rail ? 'screen--has-rail' : false,
        className,
      )}
    >
      {rail ? <div className="screen__rail">{rail}</div> : null}
      <div className="screen__top" ref={top} onFocus={pinned ? revealHero : undefined}>
        <HeroBackground variant={variant} lean={lean} />
        <div className="screen__col screen__hero">
          <div className="screen__hero-inner">
            {hero}
            {headline ? <div className="screen__headline">{headline}</div> : null}
          </div>
        </div>
      </div>
      <div className="screen__body">
        <div className="screen__col">
          <Sheet as={sheetAs} className="screen__sheet">
            {children}
          </Sheet>
          {nav ? (
            <div className="screen__nav">
              {fab ? <div className="screen__fab">{fab}</div> : null}
              <div className="screen__nav-inner">{nav}</div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
