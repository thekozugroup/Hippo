import { describe, expect, it } from 'vitest'
import { calendarEvent, calendarFileName, canAddToCalendar } from './calendar.ts'
import { daysUntil, eventCountdown, eventShort, formatEventWhen } from './format.ts'

const NOW = new Date(2026, 11, 10, 15, 0).getTime()

describe('list date countdown', () => {
  it('counts whole local days', () => {
    expect(daysUntil('2026-12-10', NOW)).toBe(0)
    expect(daysUntil('2026-12-11', NOW)).toBe(1)
    expect(daysUntil('2026-12-09', NOW)).toBe(-1)
    expect(daysUntil('2027-01-01', NOW)).toBe(22)
    expect(daysUntil('nope', NOW)).toBeUndefined()
  })

  it('says how long until a coming date, and nothing once it has passed', () => {
    expect(eventCountdown('2026-12-10', NOW, 'en')).toBe('today')
    expect(eventCountdown('2026-12-11', NOW, 'en')).toBe('tomorrow')
    expect(eventCountdown('2026-12-15', NOW, 'en')).toBe('in 5 days')
    expect(eventCountdown('2026-12-31', NOW, 'en')).toBe('in 3 weeks')
    expect(eventCountdown('2027-04-10', NOW, 'en')).toBe('in 4 months')
    expect(eventCountdown('2026-12-01', NOW, 'en')).toBeUndefined()
    expect(eventCountdown('2028-12-01', NOW, 'en')).toBeUndefined()
  })

  it('puts the countdown after the date in headings, and alone in rows', () => {
    expect(formatEventWhen('2026-12-24', NOW, 'en-GB')).toBe('Thu, 24 Dec 2026 · in 2 weeks')
    expect(formatEventWhen('2026-12-01', NOW, 'en-GB')).toBe('Tue, 1 Dec 2026')
    expect(eventShort('2026-12-24', NOW, 'en-GB')).toBe('in 2 weeks')
    expect(eventShort('2026-12-01', NOW, 'en-GB')).toBe('Tue, 1 Dec 2026')
  })
})

describe('add to calendar', () => {
  it('writes a one-day event with the name and date only', () => {
    const text = calendarEvent({ title: 'Mia, 30; party\\fun', date: '2026-12-31', uid: 'abc', now: Date.UTC(2026, 11, 10, 9, 5, 7) })
    expect(text).toContain('DTSTART;VALUE=DATE:20261231\r\n')
    expect(text).toContain('DTEND;VALUE=DATE:20270101\r\n')
    expect(text).toContain('DTSTAMP:20261210T090507Z\r\n')
    expect(text).toContain('SUMMARY:Mia\\, 30\\; party\\\\fun\r\n')
    expect(text).not.toMatch(/https?:/)
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true)
  })

  it('keeps a hostile name on one line: bare carriage returns become escaped breaks, other control characters go', () => {
    const text = calendarEvent({ title: 'Gift\rATTENDEE:evil\u0007', date: '2026-12-31', uid: 'abc', now: 0 })
    expect(text).toContain('SUMMARY:Gift\\nATTENDEE:evil\r\n')
    expect(text).not.toMatch(/\rATTENDEE/)
  })

  it('folds long lines at 75 bytes', () => {
    const text = calendarEvent({ title: 'é'.repeat(80), date: '2026-12-31', uid: 'abc', now: 0 })
    for (const line of text.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75)
    expect(text).toContain('\r\n é')
  })

  it('names the file after the list and offers it only for coming dates', () => {
    expect(calendarFileName('Mia’s 30th!')).toBe('mia-s-30th.ics')
    expect(calendarFileName('🎁')).toBe('hippo-list.ics')
    expect(canAddToCalendar('2026-12-10', NOW)).toBe(true)
    expect(canAddToCalendar('2026-12-09', NOW)).toBe(false)
    expect(canAddToCalendar(undefined, NOW)).toBe(false)
  })
})
