import type { ReactNode } from 'react'
import type { Wear } from '../occasion.ts'

/**
 * What the hippo wears for an occasion, drawn in the glyph's own 48 by 48 box (some of it above
 * the box: the glyph's SVG lets it show). Colours come from classes in Logo.css. `under` is drawn
 * behind the glyph, `over` in front of it.
 */
export const WEAR: Record<Wear, { under?: ReactNode; over?: ReactNode }> = {
  'santa-hat': {
    over: (
      <>
        <path className="logo__w--red" d="M21.5 9.6C22 .6 30-5.6 39.5-4.6 43-4.1 45.3-1 45.6 3 43.5 1 41 .6 39 1.6 40 3.6 40.5 5.6 40.5 7.6Z"/>
        <path className="logo__w-line logo__w-line--white" strokeWidth="4.6" d="M20.6 10.7 40.6 7.8"/>
        <circle className="logo__w--white" cx="45.6" cy="4.6" r="2.7"/>
      </>
    ),
  },
  'party-hat': {
    over: (
      <>
        <path className="logo__w--gold" d="M14.8 10.6 22-8.5 30.2 8.4Z"/>
        <path className="logo__w-line logo__w-line--red" strokeWidth="1.8" d="M19.6-2.2 26.8 1.4M17.4 3.6 28.8 6.4"/>
        <circle className="logo__w--red" cx="22" cy="-8.8" r="2.4"/>
      </>
    ),
  },
  'party-popper': {
    over: (
      <>
        <path className="logo__w--gold" d="M32.5 47.5 40 33.5 46.5 40Z"/>
        <path className="logo__w-line logo__w-line--red" strokeWidth="1.6" d="M36.6 39.8 40.6 43.8"/>
        <path className="logo__w-line logo__w-line--red" strokeWidth="1.5" d="M44.5 31.5c2-2.4.4-4.4 1.8-6.6"/>
        <path className="logo__w-line logo__w-line--green" strokeWidth="1.5" d="M47.5 36.5c2.6-.6 3.2-2.6 5.4-2.6"/>
        <circle className="logo__w--gold" cx="49.5" cy="29" r="1.3"/>
        <circle className="logo__w--white" cx="41.6" cy="27.2" r="1.1"/>
        <circle className="logo__w--green" cx="46.2" cy="21.6" r="1.2"/>
        <circle className="logo__w--red" cx="51.8" cy="39.4" r="1.1"/>
      </>
    ),
  },
  'lantern': {
    over: (
      <>
        <path className="logo__w-line logo__w-line--gold" strokeWidth="1.2" d="M40-9v3.5M40 9.2v4.6"/>
        <ellipse className="logo__w--red" cx="40" cy="2" rx="5" ry="5.6"/>
        <path className="logo__w--gold" d="M37.2-5.6h5.6v2h-5.6zM37.2 7.6h5.6v2h-5.6z"/>
        <path className="logo__w-line logo__w-line--gold" strokeWidth=".9" d="M40-3.2v10.4M37.4-2.6c-1 3-1 6.2 0 9.2M42.6-2.6c1 3 1 6.2 0 9.2"/>
      </>
    ),
  },
  'witch-hat': {
    over: (
      <>
        <path className="logo__w--ink" d="M16 8.2C18.5 1.4 22.4-6.2 30.6-9.8 28.6-4.4 30.6 2 32.4 7.4Z"/>
        <ellipse className="logo__w--ink" cx="24" cy="8.8" rx="13.2" ry="2.7" transform="rotate(-4 24 8.8)"/>
        <path className="logo__w-line logo__w-line--gold" strokeWidth="2.2" d="M17.6 5.2 31.4 4.2"/>
      </>
    ),
  },
  'heart': {
    over: (
      <>
        <path className="logo__w--red" d="M39.5 9.3C32.7 4 34.4-1 37.6-1c1.2 0 1.9.9 1.9 1.8 0-.9.7-1.8 1.9-1.8 3.2 0 4.9 5-1.9 10.3Z"/>
        <path className="logo__w--pink" d="M46-1.9C42.6-4.6 43.4-7 45-7c.6 0 1 .4 1 .9 0-.5.4-.9 1-.9 1.6 0 2.4 2.4-1 5.1Z"/>
      </>
    ),
  },
  'bunny-ears': {
    under: (
      <>
        <ellipse className="logo__w--body" cx="15" cy=".5" rx="3.7" ry="9.4" transform="rotate(-9 15 .5)"/>
        <ellipse className="logo__w--pink" cx="15" cy=".8" rx="1.6" ry="6.2" transform="rotate(-9 15 .8)"/>
        <ellipse className="logo__w--body" cx="33" cy=".5" rx="3.7" ry="9.4" transform="rotate(9 33 .5)"/>
        <ellipse className="logo__w--pink" cx="33" cy=".8" rx="1.6" ry="6.2" transform="rotate(9 33 .8)"/>
      </>
    ),
  },
  'mortarboard': {
    over: (
      <>
        <path className="logo__w--ink" d="M15.5 4.5v5.2c5 2.6 12 2.6 17 0V4.5Z"/>
        <path className="logo__w--ink" d="M24-4.2 40 2.2 24 8.6 8 2.2Z"/>
        <path className="logo__w-line logo__w-line--gold" strokeWidth="1.3" d="M24 2.2 37.4 3.4v6.4"/>
        <circle className="logo__w--gold" cx="37.4" cy="10.6" r="1.5"/>
      </>
    ),
  },
  'bow-tie': {
    over: (
      <>
        <path className="logo__w--ink" d="M24 44.6 16.2 40.4v8.4ZM24 44.6l7.8-4.2v8.4Z"/>
        <circle className="logo__w--ink" cx="24" cy="44.6" r="2"/>
      </>
    ),
  },
  'diya': {
    over: (
      <>
        <path className="logo__w--gold" d="M40-6.4c2.8 3.2 2.4 6.6 0 7.8-2.4-1.2-2.8-4.6 0-7.8Z"/>
        <path className="logo__w--red" d="M33.6 3.4h12.8c0 4-2.9 6.4-6.4 6.4s-6.4-2.4-6.4-6.4Z"/>
        <path className="logo__w-line logo__w-line--gold" strokeWidth="1.1" d="M35.4 5.6h9.2"/>
      </>
    ),
  },
  'dreidel': {
    over: (
      <>
        <path className="logo__w-line logo__w-line--white" strokeWidth="1.6" d="M40-6.6v4.4"/>
        <path className="logo__w--gold" d="M35.4-2.2h9.2v6.4L40 9.6l-4.6-5.4Z"/>
        <path className="logo__w-line logo__w-line--ink" strokeWidth="1.2" d="M38.2.6h3.6v3"/>
      </>
    ),
  },
  'crescent': {
    over: (
      <>
        <path className="logo__w--gold" d="M40.6-5.4a6.6 6.6 0 1 0 4.9 10.6A5.4 5.4 0 0 1 40.6-5.4Z"/>
        <path className="logo__w--white" d="M46.4-6.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z"/>
      </>
    ),
  },
}
