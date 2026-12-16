import { afterEach, describe, expect, it, vi } from 'vitest'
import { continueFrom, shownAwayFrom } from './continueFrom.ts'

afterEach(() => vi.restoreAllMocks())

/** An element with one animation whose opacity at a time is `show(time / duration)`. */
function animated(show: (part: number) => number, duration = 160) {
  const el = document.createElement('span')
  const animation = { currentTime: 40, effect: { getComputedTiming: () => ({ duration }) } }
  el.getAnimations = () => [animation as unknown as Animation]
  vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ opacity: String(show(Number(animation.currentTime) / duration)) }) as CSSStyleDeclaration)
  return { el, animation }
}

describe('continueFrom', () => {
  it('moves an animation that fades in to the moment at which it shows what was seen', () => {
    // Eased, so the moment is not the same share of the time.
    const { el, animation } = animated((p) => 1 - (1 - p) ** 3)
    continueFrom(el, 0.8)
    const p = Number(animation.currentTime) / 160
    expect(1 - (1 - p) ** 3).toBeCloseTo(0.8, 2)
  })

  it('does the same for one that fades out', () => {
    const { el, animation } = animated((p) => 1 - p ** 2)
    continueFrom(el, 0.85)
    const p = Number(animation.currentTime) / 160
    expect(1 - p ** 2).toBeCloseTo(0.85, 2)
  })

  it('leaves the animation unfinished whatever was seen', () => {
    const { el, animation } = animated((p) => p)
    continueFrom(el, 1)
    expect(Number(animation.currentTime)).toBeLessThan(160)
  })

  it('does nothing where there is no animation', () => {
    const el = document.createElement('span')
    el.getAnimations = () => []
    expect(() => continueFrom(el, 0.5)).not.toThrow()
    const none = document.createElement('span')
    ;(none as { getAnimations?: unknown }).getAnimations = undefined
    expect(() => continueFrom(none, 0.5)).not.toThrow()
  })
})

describe('shownAwayFrom', () => {
  it('says what an element shows when the animation to come does not begin there', () => {
    const el = document.createElement('span')
    const style = vi.spyOn(window, 'getComputedStyle')
    style.mockReturnValue({ opacity: '0.4' } as CSSStyleDeclaration)
    expect(shownAwayFrom(el, 0)).toBe(0.4)
    expect(shownAwayFrom(el, 1)).toBe(0.4)
    // Only just begun to leave, and wanted again: it goes on from 1, and is not brought in from nothing.
    style.mockReturnValue({ opacity: '0.998' } as CSSStyleDeclaration)
    expect(shownAwayFrom(el, 0)).toBe(0.998)
    expect(shownAwayFrom(el, 1)).toBeUndefined()
    // Only just begun to come, and has to go: it goes on from nothing, and is not shown whole first.
    style.mockReturnValue({ opacity: '0' } as CSSStyleDeclaration)
    expect(shownAwayFrom(el, 1)).toBe(0)
    expect(shownAwayFrom(el, 0)).toBeUndefined()
    expect(shownAwayFrom(null, 0)).toBeUndefined()
  })
})
