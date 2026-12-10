// "Add to calendar" for a list's date: a one-day iCalendar event (RFC 5545) saved as a file that
// any calendar app opens. It holds only the list's name and date, never its link, because the link
// carries the key and calendars sync to other services.

import { daysUntil } from './format.ts'

function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n')
    // RFC 5545 allows no control characters in TEXT except tab: a list name from a link may hold any.
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
}

/** Lines longer than 75 bytes are folded (RFC 5545 section 3.1). */
function fold(line: string): string {
  const out: string[] = []
  let current = ''
  let bytes = 0
  for (const ch of line) {
    const size = new TextEncoder().encode(ch).length
    if (bytes + size > (out.length === 0 ? 75 : 74)) {
      out.push(current)
      current = ''
      bytes = 0
    }
    current += ch
    bytes += size
  }
  out.push(current)
  return out.join('\r\n ')
}

function compactDate(date: string): string {
  return date.replace(/-/g, '')
}

function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const next = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, (d ?? 1) + 1))
  return next.toISOString().slice(0, 10)
}

/** The iCalendar text for a one-day event. `uid` and `now` are passed in so tests are stable. */
export function calendarEvent(input: { title: string; date: string; uid: string; now: number }): string {
  const stamp = new Date(input.now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Hippo//Wishlist//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${input.uid}@hippo`,
    `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${compactDate(input.date)}`,
    `DTEND;VALUE=DATE:${compactDate(nextDay(input.date))}`,
    `SUMMARY:${escapeText(input.title)}`,
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}

/** A file name from the list's name: letters and digits only. */
export function calendarFileName(title: string): string {
  const base = title
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .toLowerCase()
  return `${base || 'hippo-list'}.ics`
}

/** Offered only for a coming date (today included). */
export function canAddToCalendar(date: string | undefined, now = Date.now()): date is string {
  if (!date) return false
  const days = daysUntil(date, now)
  return days !== undefined && days >= 0
}

/** Downloads the event on the website. The Android app does not offer it (a WebView cannot download a blob). */
export function downloadCalendarEvent(title: string, date: string, now = Date.now()): void {
  const uid = `${date}-${Math.random().toString(36).slice(2, 10)}`
  const blob = new Blob([calendarEvent({ title, date, uid, now })], { type: 'text/calendar' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = calendarFileName(title)
  document.body.append(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
