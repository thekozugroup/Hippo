// Where a giver view sits (PRD FR-32): on its own, opened from a link (back to the lists shared with
// me), or on an owned site's front page, where it is the page itself (no back link, and nothing to
// remove: the front page brings it back) or one of several lists (back to the site's lists).

import { createContext, useContext, type ReactNode } from 'react'
import { useSiteRole } from '../../owner/site-owner.ts'

export interface GiverPlace {
  back?: { href: string; label: string }
  /** "Remove from this device" is offered. */
  canRemove: boolean
  /** Shown at the end of the list's footer (the front page's owner sign-in and notes). */
  footer?: ReactNode
}

export const GiverPlaceContext = createContext<GiverPlace | null>(null)

export function useGiverPlace(): GiverPlace {
  const set = useContext(GiverPlaceContext)
  const role = useSiteRole()
  if (set) return set
  // A visitor on an owned site has no Lists screen: back goes to the site's front page.
  if (role === 'visitor') return { back: { href: '#/', label: 'Lists on this site' }, canRemove: true }
  return { back: { href: '#/lists', label: 'Lists shared with me' }, canRemove: true }
}
