import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusReplacement } from './focusReplacement.ts'

function page(): { heading: HTMLElement; other: HTMLButtonElement; target: HTMLButtonElement } {
  document.body.innerHTML = '<h1 tabindex="-1">Kites</h1><button id="other">Other</button><button id="target">Copy link</button>'
  return {
    heading: document.querySelector('h1') as HTMLElement,
    other: document.querySelector('#other') as HTMLButtonElement,
    target: document.querySelector('#target') as HTMLButtonElement,
  }
}

function outside(target: HTMLElement): ReturnType<typeof vi.fn> {
  const scroll = vi.fn()
  target.scrollIntoView = scroll
  target.getBoundingClientRect = () => ({ top: 2000, bottom: 2048 }) as DOMRect
  return scroll
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('focusReplacement', () => {
  it('moves focus from the page and from the heading', () => {
    const { heading, target } = page()
    expect(focusReplacement(target)).toBe(true)
    expect(document.activeElement).toBe(target)
    heading.focus()
    expect(focusReplacement(target)).toBe(true)
    expect(document.activeElement).toBe(target)
  })

  it('leaves focus where the person put it', () => {
    const { other, target } = page()
    other.focus()
    expect(focusReplacement(target)).toBe(false)
    expect(document.activeElement).toBe(other)
  })

  it('takes focus from a control the caller names as its own', () => {
    const { other, target } = page()
    other.focus()
    expect(focusReplacement(target, (el) => el.id === 'other')).toBe(true)
    expect(document.activeElement).toBe(target)
  })

  it('says focus was free when there is nothing to focus yet', () => {
    page()
    expect(focusReplacement(null)).toBe(true)
    expect(document.activeElement).toBe(document.body)
  })

  it('brings a target outside the window into view for the keyboard, not for a pointer', () => {
    const { target } = page()
    const scroll = outside(target)
    document.dispatchEvent(new Event('pointerdown'))
    focusReplacement(target)
    expect(scroll).not.toHaveBeenCalled()
    target.blur()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    focusReplacement(target)
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })
})
