// Small pure helpers shared by the screens.

import { currencyDigits, isSafeHttpUrl, parsePrice } from '../../core/index.ts'
import type { Importance, ItemSort, Money, PublishResult, SharedList, SyncReport } from '../../core/index.ts'

export const IMPORTANCE_LABEL: Record<Importance, string> = {
  nice: 'Nice to have',
  want: 'Want',
  love: 'Would love',
}

/** The orders a wishlist can be shown in, in the order they are offered. The first is the one the screen opens with. */
export const SORT_LABEL: Record<ItemSort, string> = {
  importance: 'Most wanted first',
  newest: 'Newest first',
  oldest: 'Oldest first',
  'price-asc': 'Price: low to high',
  'price-desc': 'Price: high to low',
}

export function importanceLevel(i: Importance): 1 | 2 | 3 {
  return i === 'nice' ? 1 : i === 'want' ? 2 : 3
}

/** Currencies offered in the item editor; others still display fine. */
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'JPY', 'INR'] as const

/** "Sat, 24 Dec 2026" for a YYYY-MM-DD date, without time-zone drift. */
export function formatEventDate(date: string, locale?: string): string {
  const [y, m, d] = date.split('-').map(Number)
  if (!y || !m || !d) return date
  return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  )
}

/** Whole days from today (local) to a YYYY-MM-DD date; negative when it has passed. */
export function daysUntil(date: string, now = Date.now()): number | undefined {
  const [y, m, d] = date.split('-').map(Number)
  if (!y || !m || !d) return undefined
  const today = new Date(now)
  const from = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.round((Date.UTC(y, m - 1, d) - from) / (24 * 60 * 60 * 1000))
}

/** "today", "tomorrow", "in 5 days", "in 3 weeks", "in 4 months" for a coming date; nothing once it has passed or when it is over a year away. */
export function eventCountdown(date: string, now = Date.now(), locale?: string): string | undefined {
  const days = daysUntil(date, now)
  if (days === undefined || days < 0 || days > 366) return undefined
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (days < 14) return rtf.format(days, 'day')
  if (days < 60) return rtf.format(Math.round(days / 7), 'week')
  return rtf.format(Math.round(days / 30.44), 'month')
}

/** A list's date for a heading: "Sat, 24 Dec 2026 · in 2 weeks", or the date alone once it has passed. */
export function formatEventWhen(date: string, now = Date.now(), locale?: string): string {
  const countdown = eventCountdown(date, now, locale)
  return countdown ? `${formatEventDate(date, locale)} · ${countdown}` : formatEventDate(date, locale)
}

/** A list's date for a row: the countdown while it is coming, else the date. */
export function eventShort(date: string, now = Date.now(), locale?: string): string {
  return eventCountdown(date, now, locale) ?? formatEventDate(date, locale)
}

/** "today", "yesterday", "3 days ago" for a timestamp. */
export function formatAdded(ts: number, now = Date.now(), locale?: string): string {
  const day = 24 * 60 * 60 * 1000
  const days = Math.floor((startOfDay(now) - startOfDay(ts)) / day)
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (days < 7) return rtf.format(-days, 'day')
  if (days < 60) return rtf.format(-Math.floor(days / 7), 'week')
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(ts)
}

function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Formats money as plain text, for sentences and accessible values. */
export function moneyText(money: Money, locale?: string): string {
  const digits = currencyDigits(money.currency) ?? 2
  return new Intl.NumberFormat(locale, { style: 'currency', currency: money.currency }).format(money.amount / 10 ** digits)
}

/**
 * An example amount in the shape a currency is written: "24.99" for USD, "2499" for JPY (no minor
 * units), "24.990" for KWD (three). Used in hints and validation messages.
 */
export function priceExample(currency: string): string {
  const digits = currencyDigits(currency) ?? 2
  return digits === 0 ? '2499' : `24.${'99'.padEnd(digits, '0').slice(0, digits)}`
}

/** The editable text for an amount, e.g. 2490 USD -> "24.90". */
export function moneyInputValue(money: Money | undefined): string {
  if (!money) return ''
  const digits = currencyDigits(money.currency) ?? 2
  const s = String(money.amount).padStart(digits + 1, '0')
  return digits === 0 ? s : `${s.slice(0, -digits)}.${s.slice(-digits)}`
}

/**
 * Parses what someone typed into a money field. Empty input is `null`;
 * anything that is not a clear positive amount is `undefined`.
 */
export function parseMoneyInput(input: string, currency: string): Money | null | undefined {
  const s = input.trim()
  if (s === '') return null
  const m = parsePrice(s, currency)
  if (!m || m.currency !== currency || m.amount <= 0) return undefined
  return m
}

/** An http(s) URL that may be used as a link or image source, else undefined. */
export function safeUrl(url: string | undefined | null): string | undefined {
  return url && isSafeHttpUrl(url) ? url : undefined
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export interface ServerResult {
  relay: string
  ok: boolean
  message?: string
}

export interface SyncSummary {
  /** Servers that accepted every event that was sent. */
  accepted: number
  total: number
  servers: ServerResult[]
  /** Nothing needed sending. */
  empty: boolean
}

/** Per-server outcome across one or more sync reports. */
export function summariseSync(reports: ReadonlyArray<SyncReport | { events: ReadonlyArray<{ result: PublishResult }> }>): SyncSummary {
  const byRelay = new Map<string, ServerResult>()
  let events = 0
  for (const r of reports) {
    for (const e of r.events) {
      events++
      for (const rr of e.result.relays) {
        const prev = byRelay.get(rr.relay)
        if (!prev) {
          const entry: ServerResult = { relay: rr.relay, ok: rr.ok }
          if (!rr.ok && rr.message) entry.message = rr.message
          byRelay.set(rr.relay, entry)
        } else if (!rr.ok && prev.ok) {
          prev.ok = false
          if (rr.message) prev.message = rr.message
        }
      }
    }
  }
  const servers = [...byRelay.values()]
  return { accepted: servers.filter((s) => s.ok).length, total: servers.length, servers, empty: events === 0 }
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** Plain words for an owned list's sharing state. A published list no relay has accepted yet is not shared yet. */
export function listStatusLabel(list: Pick<SharedList, 'status' | 'linkPending'>): string {
  if (list.status === 'published') return list.linkPending ? 'Not shared yet' : 'Shared'
  if (list.status === 'draft') return 'Not shared yet'
  return 'Sharing stopped'
}

/**
 * Where friends can see a list I made: on the wishlist (`mainShared`: the wishlist is shared and a
 * sync server has it), through its own link, or nowhere yet.
 */
export function listPlaceLabel(list: Pick<SharedList, 'status' | 'linkPending' | 'inWishlist'>, mainShared: boolean): string {
  const ownLink = list.status === 'published' && !list.linkPending
  if (list.inWishlist && mainShared) return ownLink ? 'On your wishlist and its own link' : 'On your wishlist'
  // On the wishlist that is not shared: only its own link, if it has one, reaches friends.
  if (ownLink) return 'Shared on its own'
  if (list.inWishlist) return 'On your wishlist, not shared'
  return 'Not shared'
}

/** "Ann's", for "Ann's list". Names are shown as the person typed them. */
export function possessive(name: string): string {
  return `${name}’s`
}

/** "12 wishes and 2 lists": what a backup or a transfer brought. */
export function cameIn(items: number, lists: number): string {
  if (lists === 0) return plural(items, 'wish', 'wishes')
  if (items === 0) return plural(lists, 'list', 'lists')
  return `${plural(items, 'wish', 'wishes')} and ${plural(lists, 'list', 'lists')}`
}
