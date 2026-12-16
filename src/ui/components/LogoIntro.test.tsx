import { act, fireEvent, render, screen } from '@testing-library/react'
import { LogoIntro } from './LogoIntro.tsx'
import { INTRO_DEADLINE_MS, INTRO_HOLD_ATTR, INTRO_START_WAIT_MS, introCanStart } from './introGate.ts'

type Animate = typeof Element.prototype.animate

function stubMotion(reduce: boolean) {
  // Present so motion counts as supported; the intro never depends on it.
  const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null, oncancel: null }) as unknown as Animation)
  Element.prototype.animate = animate as unknown as Animate
  Element.prototype.getBoundingClientRect = () => ({ x: 24, y: 22, left: 24, top: 22, right: 124, bottom: 50, width: 100, height: 28, toJSON: () => ({}) })
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
  return { animate }
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

const logoOf = (c: HTMLElement) => c.querySelector<HTMLElement>('.logo')!

describe('LogoIntro', () => {
  const original = Element.prototype.animate
  const originalMatch = window.matchMedia
  const originalRect = Element.prototype.getBoundingClientRect
  beforeEach(() => {
    vi.useFakeTimers()
    setVisibility('visible')
  })
  afterEach(() => {
    vi.useRealTimers()
    Element.prototype.getBoundingClientRect = originalRect
    Element.prototype.animate = original
    window.matchMedia = originalMatch
    document.documentElement.removeAttribute(INTRO_HOLD_ATTR)
    setVisibility('visible')
  })

  it('stays still and reports itself played when motion is reduced', () => {
    stubMotion(true)
    const onPlay = vi.fn()
    const { container } = render(<LogoIntro play onPlay={onPlay} />)
    expect(container.querySelector('.logo--intro, .logo--blink')).toBeNull()
    expect(logoOf(container).style.transform).toBe('')
    expect(onPlay).toHaveBeenCalledTimes(1)
  })

  it('does nothing when it is not asked to play (for example on a return to step 1)', () => {
    stubMotion(false)
    const onPlay = vi.fn()
    const { container } = render(<LogoIntro onPlay={onPlay} />)
    expect(logoOf(container).style.transform).toBe('')
    expect(container.querySelector('.logo--intro')).toBeNull()
    expect(onPlay).not.toHaveBeenCalled()
  })

  it('is large with the blink on from the first frame, travels on its own clock, and rests with no inline transform', () => {
    stubMotion(false)
    const onPlay = vi.fn()
    const { container } = render(<LogoIntro play onPlay={onPlay} />)
    const logo = logoOf(container)
    expect(onPlay).toHaveBeenCalledTimes(1)
    expect(logo).toHaveClass('logo--intro', 'logo--blink')
    expect(logo.style.transform).toMatch(/scale\(/)
    expect(screen.getAllByText('Hippo')).toHaveLength(1)
    act(() => void vi.advanceTimersByTime(1450))
    expect(logo.dataset.intro).toBe('travel')
    expect(logo).not.toHaveClass('logo--blink')
    // No animation event ever fires here: the clock alone lands it.
    act(() => void vi.advanceTimersByTime(700))
    expect(logo.style.transform).toBe('')
    expect(logo).not.toHaveClass('logo--intro')
  })

  it('lands at once on a key press, a press or a scroll', () => {
    stubMotion(false)
    for (const fire of [() => fireEvent.keyDown(window, { key: 'a' }), () => fireEvent.pointerDown(window), () => fireEvent.scroll(window)]) {
      const { container, unmount } = render(<LogoIntro play />)
      expect(logoOf(container).style.transform).not.toBe('')
      act(() => void fire())
      expect(logoOf(container).style.transform).toBe('')
      expect(container.querySelector('.logo--intro')).toBeNull()
      unmount()
    }
  })

  it('the deadline lands it even when the travel timer is stalled', () => {
    stubMotion(false)
    const { container } = render(<LogoIntro play />)
    const logo = logoOf(container)
    // Whatever the phases do, by the deadline the logo is at rest.
    act(() => void vi.advanceTimersByTime(INTRO_DEADLINE_MS))
    expect(logo.style.transform).toBe('')
    expect(logo.dataset.intro).toBeUndefined()
  })

  it('waits while the page is hidden and starts when it becomes visible', () => {
    stubMotion(false)
    setVisibility('hidden')
    const onPlay = vi.fn()
    const { container } = render(<LogoIntro play onPlay={onPlay} />)
    const logo = logoOf(container)
    expect(logo.style.transform).toBe('')
    expect(onPlay).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(1000))
    act(() => setVisibility('visible'))
    expect(onPlay).toHaveBeenCalledTimes(1)
    expect(logo.style.transform).toMatch(/scale\(/)
    act(() => void vi.advanceTimersByTime(INTRO_DEADLINE_MS))
    expect(logo.style.transform).toBe('')
  })

  it('waits for the app splash to go, and does not play at all if it never goes', () => {
    stubMotion(false)
    document.documentElement.setAttribute(INTRO_HOLD_ATTR, '')
    expect(introCanStart(document)).toBe(false)
    const onPlay = vi.fn()
    const { container } = render(<LogoIntro play onPlay={onPlay} />)
    act(() => void vi.advanceTimersByTime(INTRO_START_WAIT_MS + 10))
    expect(onPlay).not.toHaveBeenCalled()
    expect(logoOf(container).style.transform).toBe('')
    document.documentElement.removeAttribute(INTRO_HOLD_ATTR)
  })

  it('starts as soon as the splash goes', async () => {
    stubMotion(false)
    document.documentElement.setAttribute(INTRO_HOLD_ATTR, '')
    const onPlay = vi.fn()
    const { container } = render(<LogoIntro play onPlay={onPlay} />)
    await act(async () => {
      document.documentElement.removeAttribute(INTRO_HOLD_ATTR)
      await Promise.resolve()
    })
    expect(onPlay).toHaveBeenCalledTimes(1)
    expect(logoOf(container).style.transform).toMatch(/scale\(/)
  })

  describe('with text under it (a step\'s title)', () => {
    // The logo rests at 22 to 50 (28 high); large it would be 3.5 times that, from 16% of the window (about 123).
    const titleAt = (top: number) => () => ({ getBoundingClientRect: () => ({ top, height: 40 }) }) as unknown as Element
    const placed = (logo: HTMLElement) => {
      // The style comes back in its shortest form: a move of 0 down is left out.
      const m = /translate\(([-\d.]+)px(?:, ([-\d.]+)px)?\) scale\(([\d.]+)\)/.exec(logo.style.transform)
      const down = Number(m?.[2] ?? 0)
      return m ? { top: 22 + down, bottom: 22 + down + 28 * Number(m[3]), scale: Number(m[3]) } : null
    }

    it('is where it always is when the text starts well below it', () => {
      stubMotion(false)
      const { container } = render(<LogoIntro play clearOf={titleAt(300)} />)
      const at = placed(logoOf(container))
      expect(at?.scale).toBe(3.5)
      expect(at?.top).toBeCloseTo(window.innerHeight * 0.16)
    })

    it('moves up to end above text that starts higher (large text, a long title)', () => {
      stubMotion(false)
      const { container } = render(<LogoIntro play clearOf={titleAt(150)} />)
      const at = placed(logoOf(container))
      expect(at?.scale).toBe(3.5)
      expect(at?.bottom).toBeCloseTo(150 - 16)
    })

    it('is smaller when even from its own place it would reach the text', () => {
      stubMotion(false)
      const { container } = render(<LogoIntro play clearOf={titleAt(100)} />)
      const at = placed(logoOf(container))
      expect(at?.top).toBeCloseTo(22)
      expect(at?.bottom).toBeCloseTo(100 - 16)
      expect(at?.scale).toBeGreaterThan(1.5)
      expect(at?.scale).toBeLessThan(3.5)
    })

    it('does not play when there is no room to be noticeably larger: it is never drawn over the words', () => {
      stubMotion(false)
      const onPlay = vi.fn()
      const { container } = render(<LogoIntro play onPlay={onPlay} clearOf={titleAt(70)} />)
      expect(logoOf(container).style.transform).toBe('')
      expect(container.querySelector('.logo--intro, .logo--blink')).toBeNull()
      // Still counted as played, so it does not try again on every visit.
      expect(onPlay).toHaveBeenCalledTimes(1)
      act(() => void vi.advanceTimersByTime(INTRO_DEADLINE_MS))
      expect(logoOf(container).style.transform).toBe('')
    })
  })
})
