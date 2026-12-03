/**
 * Occasions Hippo recognises in a list's name. When a list is named for one of them, the hippo
 * wears something for it (Logo's `wear`). Decorative only: nothing else depends on it.
 */
export type Wear =
  | 'santa-hat'
  | 'party-popper'
  | 'lantern'
  | 'party-hat'
  | 'witch-hat'
  | 'heart'
  | 'bunny-ears'
  | 'mortarboard'
  | 'bow-tie'
  | 'diya'
  | 'candles'
  | 'crescent'

/** Checked in order, so "Lunar New Year" is found before "New Year". Patterns run on lower-case text without accents. */
const OCCASIONS: ReadonlyArray<readonly [RegExp, Wear]> = [
  [/\b(lunar new year|chinese new year|spring festival|tet|seollal)\b/, 'lantern'],
  [/\b(christmas|xmas|x-mas|noel|navidad|natale|weihnacht\w*|yule\w*|santa|advent)\b/, 'santa-hat'],
  [/\b(new year\w*|new year's|nye|hogmanay|silvester|ano nuevo|nouvel an)\b/, 'party-popper'],
  [/\b(birthday|bday|b-day|cumpleanos|anniversaire|geburtstag|compleanno|\d+(st|nd|rd|th))\b/, 'party-hat'],
  [/\b(halloween|hallowe'en|spooky)\b/, 'witch-hat'],
  [/\b(valentine\w*|galentine\w*)/, 'heart'],
  [/\b(easter|ostern|pascua|paques)\b/, 'bunny-ears'],
  [/\b(graduation|graduate|grad|commencement)\b/, 'mortarboard'],
  [/\b(wedding|anniversary|engagement|bridal|honeymoon)\b/, 'bow-tie'],
  [/\b(diwali|deepavali|divali)\b/, 'diya'],
  [/\b(hanukkah|chanukah|hanukah|chanukkah)\b/, 'candles'],
  [/\b(eid|ramadan)\b/, 'crescent'],
]

/** What the hippo wears for a list with this name, if the name mentions an occasion Hippo knows. */
export function wearFor(name: string | undefined): Wear | undefined {
  if (!name) return undefined
  const text = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'")
    .toLowerCase()
  for (const [pattern, wear] of OCCASIONS) if (pattern.test(text)) return wear
  return undefined
}
