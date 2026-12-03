import { useEffect, useId, useState } from 'react'
import type { ComponentPropsWithRef } from 'react'
import { cx } from '../cx.ts'
import type { Wear } from '../occasion.ts'
import './Logo.css'

export interface LogoProps extends Omit<ComponentPropsWithRef<'span'>, 'children'> {
  /** Glyph size in px; the wordmark scales with it. */
  size?: number
  /** Show only the glyph. */
  markOnly?: boolean
  /** Accessible name; the glyph is decorative when the wordmark is shown. */
  label?: string
  /**
   * Plays the blink once: the eyes close and open twice with an uneven rhythm (`--dur-blink`). It
   * is decorative, needs motion to be allowed (reduced motion shows the still glyph) and does not
   * change the layout. Set it for as long as the blink should run; `LogoIntro` does that.
   */
  blink?: boolean
  /** Something the hippo wears for an occasion (src/ui/occasion.ts). Decorative. */
  wear?: Wear | undefined
}

type WearMap = typeof import('./LogoWear.tsx').WEAR

// The drawings are only needed on a list named for an occasion, so they load when first asked for
// and are kept for every later Logo.
let wearMap: WearMap | undefined

function useWorn(wear: Wear | undefined) {
  const [map, setMap] = useState(wearMap)
  useEffect(() => {
    if (!wear || map) return
    let live = true
    void import('./LogoWear.tsx').then(
      (m) => {
        wearMap = m.WEAR
        if (live) setMap(m.WEAR)
      },
      () => undefined, // offline before the drawings were ever fetched: the hippo stays as it is
    )
    return () => {
      live = false
    }
  }, [wear, map])
  return wear && map ? map[wear] : undefined
}

/**
 * Hippo glyph (inline SVG, `currentColor`) with an optional wordmark. The eyes are separate shapes
 * so they can blink. With `wear` the hippo has something on for an occasion; it is part of the same
 * picture and changes neither the glyph's box nor its name.
 */
export function Logo({ size = 28, markOnly = false, label = 'Hippo', blink = false, wear, className, style, ...rest }: LogoProps) {
  const id = useId()
  const worn = useWorn(wear)
  return (
    <span {...rest} className={cx('logo', blink && 'logo--blink', worn && 'logo--wearing', className)} style={{ fontSize: size * 0.82, ...style }}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        {...(markOnly ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      >
        <defs>
          <mask id={`${id}-m`}>
            <rect width="48" height="48" style={{ fill: 'var(--white)' }} />
            <circle className="logo__eye" cx="15.5" cy="14.5" r="2.4" style={{ fill: 'var(--black)' }} />
            <circle className="logo__eye" cx="32.5" cy="14.5" r="2.4" style={{ fill: 'var(--black)' }} />
            <ellipse cx="17.5" cy="31" rx="2.6" ry="3.2" style={{ fill: 'var(--black)' }} />
            <ellipse cx="30.5" cy="31" rx="2.6" ry="3.2" style={{ fill: 'var(--black)' }} />
          </mask>
        </defs>
        {worn?.under ? <g className="logo__wear">{worn.under}</g> : null}
        <g mask={`url(#${id}-m)`} fill="currentColor">
          <circle cx="5.5" cy="19" r="3.6" />
          <circle cx="42.5" cy="19" r="3.6" />
          <circle cx="15.5" cy="14.5" r="6.2" />
          <circle cx="32.5" cy="14.5" r="6.2" />
          <path d="M5 28c0-8 8-14 19-14s19 6 19 14v4c0 7-8 11-19 11S5 39 5 32z" />
        </g>
        {worn?.over ? <g className="logo__wear">{worn.over}</g> : null}
      </svg>
      {markOnly ? null : <span className="logo__word">Hippo</span>}
    </span>
  )
}
