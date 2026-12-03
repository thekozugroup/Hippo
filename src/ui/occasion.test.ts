import { describe, expect, it } from 'vitest'
import { wearFor } from './occasion.ts'

describe('wearFor', () => {
  it.each([
    ['Christmas 2026', 'santa-hat'],
    ['christmas', 'santa-hat'],
    ['Xmas with the family', 'santa-hat'],
    ['Noël', 'santa-hat'],
    ['Secret Santa at work', 'santa-hat'],
    ['New Year', 'party-popper'],
    ["New Year's Eve", 'party-popper'],
    ['New Year’s 2027', 'party-popper'],
    ['NYE party', 'party-popper'],
    ['Lunar New Year', 'lantern'],
    ['Chinese New Year 2027', 'lantern'],
    ["Mum's birthday", 'party-hat'],
    ['My 40th Birthday', 'party-hat'],
    ['Cumpleaños', 'party-hat'],
    ['Halloween', 'witch-hat'],
    ["Valentine's Day", 'heart'],
    ['Valentines', 'heart'],
    ['Easter', 'bunny-ears'],
    ['Graduation', 'mortarboard'],
    ['Our wedding', 'bow-tie'],
    ['10th anniversary', 'bow-tie'],
    ['Diwali', 'diya'],
    ['Hanukkah', 'dreidel'],
    ['Eid', 'crescent'],
  ] as const)('%s', (name, wear) => {
    expect(wearFor(name)).toBe(wear)
  })

  it.each(['Wishlist', 'Housewarming', 'Kitchen', 'Santander trip', 'Eastern Europe trip', 'Graduated cylinders', '', undefined])(
    'nothing for %s',
    (name) => {
      expect(wearFor(name)).toBeUndefined()
    },
  )
})
