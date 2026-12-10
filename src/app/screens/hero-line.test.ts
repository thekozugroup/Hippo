import { describe, expect, it } from 'vitest'
import { heroLine } from './hero-line.ts'

describe('home headline', () => {
  const base = { empty: false, signedIn: false, syncOn: false, shared: false }
  it('says where the wishlist is in each state', () => {
    expect(heroLine({ ...base, empty: true }).bright).toBe('share it with family and friends')
    expect(heroLine(base)).toEqual({ muted: 'Your wishlist,', bright: 'saved on this device only' })
    expect(heroLine({ ...base, shared: true })).toEqual({ muted: 'Your wishlist is on this device,', bright: 'shared lists are encrypted' })
    expect(heroLine({ ...base, signedIn: true, syncOn: true, shared: true }).bright).toBe('synced and encrypted')
    expect(heroLine({ ...base, signedIn: true }).bright).toBe('not syncing on this device')
  })

  it('says nothing about where the wishlist is until the account state has loaded', () => {
    expect(heroLine({ ...base, known: false, signedIn: true, syncOn: true })).toEqual({ muted: 'Your', bright: 'wishlist' })
  })
})
