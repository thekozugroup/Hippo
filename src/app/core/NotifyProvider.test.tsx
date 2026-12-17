import { useEffect } from 'react'
import { act, render, screen } from '@testing-library/react'
import { NotifyProvider } from './NotifyProvider.tsx'
import { useNotify, type Notify } from './notify.ts'

function Grab({ onReady }: { onReady: (notify: Notify) => void }) {
  const notify = useNotify()
  useEffect(() => onReady(notify), [notify, onReady])
  return null
}

describe('NotifyProvider', () => {
  afterEach(() => vi.useRealTimers())

  it('a newer message replaces the one showing, and the toast empties when it has had its time', () => {
    vi.useFakeTimers()
    let notify: Notify = () => undefined
    render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    act(() => notify('Imported 3 wishes.'))
    expect(screen.getByRole('status')).toHaveTextContent('Imported 3 wishes.')
    act(() => notify('Link copied.'))
    expect(screen.getByRole('status')).toHaveTextContent('Link copied.')
    act(() => vi.advanceTimersByTime(8000))
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('status')).toHaveTextContent('')
  })

  it('the same words shown again are a new message: their time starts again, they are said again, and the toast pulses once', () => {
    vi.useFakeTimers()
    const animate = vi.fn(() => ({ cancel: () => undefined, finished: new Promise(() => undefined) }))
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate })
    try {
      let notify: Notify = () => undefined
      render(
        <NotifyProvider>
          <Grab onReady={(n) => (notify = n)} />
        </NotifyProvider>,
      )
      const words = () => screen.getByRole('status').querySelector('.toast__message')
      act(() => notify('Prices are hidden.'))
      const first = words()
      expect(first?.textContent).toBe('Prices are hidden.')
      // (Its way in, and nothing else.)
      expect(animate).toHaveBeenCalledTimes(1)
      act(() => vi.advanceTimersByTime(6000))
      act(() => notify('Prices are hidden.'))
      // The words are put into the live region anew (a new node), so they are read out again.
      expect(words()).not.toBe(first)
      expect(first?.isConnected).toBe(false)
      expect(words()?.textContent).toBe('Prices are hidden.')
      expect(animate).toHaveBeenCalledTimes(2)
      expect((animate.mock.contexts[1] as Element).className).toContain('toast')
      expect((animate.mock.calls[1] as unknown as [Keyframe[]])[0]).toEqual([{ transform: 'scale(1)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }])
      // Six seconds after the second time it still shows; eight after it, it has gone.
      act(() => vi.advanceTimersByTime(6000))
      expect(screen.getByRole('status')).toHaveTextContent('Prices are hidden.')
      expect(document.querySelector('.toast.is-leaving')).toBeNull()
      // Other words give no pulse. They are not put into the toast in one frame either: the
      // old words leave in a copy that cannot be read, and the toast comes in over it (in the
      // same place: opacity only).
      act(() => notify('Link copied.'))
      expect(animate).toHaveBeenCalledTimes(3)
      expect((animate.mock.calls[2] as unknown as [Keyframe[]])[0]).toEqual([{ opacity: 0 }, { opacity: 1 }])
      expect(document.querySelector('.toast-gone')?.textContent).toBe('Prices are hidden.')
      expect(document.querySelector('.toast-gone')?.getAttribute('aria-hidden')).toBe('true')
      expect(words()?.textContent).toBe('Link copied.')
      act(() => vi.advanceTimersByTime(500))
      expect(document.querySelector('.toast-gone')).toBeNull()
      // While the toast leaves, its words stay the node they were: nothing new is put there.
      const last = words()
      act(() => vi.advanceTimersByTime(8000))
      expect(document.querySelector('.toast.is-leaving .toast__message')).toBe(last)
      act(() => vi.advanceTimersByTime(1000))
      expect(screen.getByRole('status')).toHaveTextContent('')
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'animate', had)
      else delete (Element.prototype as { animate?: unknown }).animate
    }
  })

  it('with reduced motion the same words shown again dim and come back: nothing grows or moves', () => {
    const animate = vi.fn((_frames: Keyframe[]) => ({ cancel: () => undefined, finished: new Promise(() => undefined) }))
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
    Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate })
    try {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }))
      let notify: Notify = () => undefined
      render(
        <NotifyProvider>
          <Grab onReady={(n) => (notify = n)} />
        </NotifyProvider>,
      )
      act(() => notify('Prices are hidden.'))
      expect(animate).not.toHaveBeenCalled()
      act(() => notify('Prices are hidden.'))
      expect(animate).toHaveBeenCalledTimes(1)
      // The words (the new node), not the pill; opacity only.
      expect(animate.mock.contexts[0]).toBe(screen.getByRole('status').querySelector('.toast__message'))
      expect(animate.mock.calls[0]?.[0].every((frame) => Object.keys(frame).join() === 'opacity')).toBe(true)
      // Other words: the same, and no copy of the old ones is kept.
      act(() => notify('Link copied.'))
      expect(animate).toHaveBeenCalledTimes(2)
      expect(animate.mock.contexts[1]).toBe(screen.getByRole('status').querySelector('.toast__message'))
      expect(animate.mock.calls[1]?.[0].every((frame) => Object.keys(frame).join() === 'opacity')).toBe(true)
      expect(document.querySelector('.toast-gone')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
      if (had) Object.defineProperty(Element.prototype, 'animate', had)
      else delete (Element.prototype as { animate?: unknown }).animate
    }
  })

  it('a quiet message is said in its own live region and never shown in the toast', () => {
    vi.useFakeTimers()
    let notify: Notify = () => undefined
    const { container } = render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    const quiet = container.ownerDocument.querySelector('[data-notify-quiet]')!
    expect(quiet).toHaveAttribute('aria-live', 'polite')
    expect(quiet).toHaveClass('sr-only')
    act(() => notify('Wish saved.'))
    act(() => notify('Link copied.', { quiet: true }))
    // The toast keeps what it was showing.
    expect(screen.getByRole('status')).toHaveTextContent('Wish saved.')
    expect(quiet).toHaveTextContent('Link copied.')
    // The same words again are a change, so they are said again.
    const first = quiet.textContent
    act(() => notify('Link copied.', { quiet: true }))
    expect(quiet.textContent).not.toBe(first)
    expect(quiet).toHaveTextContent('Link copied.')
    // It does not stay in the page.
    act(() => vi.advanceTimersByTime(3000))
    expect(quiet.textContent).toBe('')
  })

  it('words said as the time of the words before runs out are not taken away with them', () => {
    let notify: Notify = () => undefined
    const { container } = render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    const quiet = container.ownerDocument.querySelector('[data-notify-quiet]')!
    // The timers that take said words away again, as they are set.
    const takeAway: (() => void)[] = []
    const set = window.setTimeout
    const timers = vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 3000) takeAway.push(fn)
      return set(fn, ms, ...rest)
    }) as typeof window.setTimeout)
    try {
      act(() => notify('On your wishlist.', { quiet: true }))
      expect(takeAway).toHaveLength(1)
      act(() => notify('Off your wishlist. Not sent to friends yet.', { quiet: true }))
      // The first words' timer fires in the moment before it is cleared (the browser ran it
      // between the render with the new words and the clean-up after it).
      act(() => takeAway[0]!())
      expect(quiet).toHaveTextContent('Off your wishlist. Not sent to friends yet.')
    } finally {
      timers.mockRestore()
    }
  })

  it('quiet messages that come within a moment of each other are said together; later ones are said in their place', () => {
    vi.useFakeTimers()
    let notify: Notify = () => undefined
    const { container } = render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    const quiet = container.ownerDocument.querySelector('[data-notify-quiet]')!
    const said = () => quiet.textContent?.replace('\u00a0', '')
    act(() => notify('Prices are hidden. Friends will see the update.', { quiet: true }))
    act(() => vi.advanceTimersByTime(26))
    act(() => notify('Kite taken off the list.', { quiet: true }))
    expect(said()).toBe('Prices are hidden. Friends will see the update. Kite taken off the list.')
    // Words that are among them already, said again: the others are kept, and the region changes
    // so that a screen reader says them all.
    const before = quiet.textContent
    act(() => notify('Prices are hidden. Friends will see the update.', { quiet: true }))
    expect(said()).toBe('Prices are hidden. Friends will see the update. Kite taken off the list.')
    expect(quiet.textContent).not.toBe(before)
    // The moment counts from the first: words that come after it stand alone.
    act(() => vi.advanceTimersByTime(480))
    act(() => notify('Link copied.', { quiet: true }))
    expect(said()).toBe('Link copied.')
    // Never more than three at once (the oldest goes), and the whole goes after its time.
    for (const words of ['One.', 'Two.', 'Three.']) act(() => notify(words, { quiet: true }))
    expect(said()).toBe('One. Two. Three.')
    act(() => vi.advanceTimersByTime(3000))
    expect(said()).toBe('')
  })

  it('a quiet message that answers a press takes away a toast about what was there before', () => {
    let notify: Notify = () => undefined
    const { container } = render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    act(() => notify('Sharing stopped.'))
    expect(screen.getByRole('status')).toHaveTextContent('Sharing stopped.')
    act(() => notify('Shared. Copy the link and send it.', { quiet: true, replace: true }))
    expect(screen.getByRole('status')).toHaveTextContent('')
    expect(container.ownerDocument.querySelector('[data-notify-quiet]')).toHaveTextContent('Shared. Copy the link and send it.')
  })

  it('with no words, "replace" takes the toast away and says nothing', () => {
    let notify: Notify = () => undefined
    const { container } = render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    const quiet = () => container.ownerDocument.querySelector('[data-notify-quiet]')
    act(() => notify('Link copied.', { quiet: true }))
    act(() => notify('Sharing stopped.'))
    act(() => notify('', { quiet: true, replace: true }))
    expect(screen.getByRole('status')).toHaveTextContent('')
    // What was being said is not cut off by an empty message.
    expect(quiet()).toHaveTextContent('Link copied.')
  })
  it('words that overtake others said a moment ago are said in their place; later, they are said after them', () => {
    vi.useFakeTimers()
    let notify: Notify = () => undefined
    const { container } = render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    const quiet = container.ownerDocument.querySelector('[data-notify-quiet]')!
    act(() => notify('Mug taken off the list. Not sent to friends yet.', { quiet: true }))
    act(() => vi.advanceTimersByTime(200))
    act(() => notify('Mug taken off the list. Friends will see the update.', { quiet: true, unsay: 'Mug taken off the list. Not sent to friends yet.' }))
    expect(quiet.textContent?.trim()).toBe('Mug taken off the list. Friends will see the update.')
    // Words a screen reader has begun on are not taken back: the new ones take the region.
    act(() => vi.advanceTimersByTime(800))
    act(() => notify('Sent.', { quiet: true, unsay: 'Mug taken off the list. Friends will see the update.' }))
    expect(quiet.textContent?.trim()).toBe('Sent.')
    // Other words said in the same moment stay.
    act(() => vi.advanceTimersByTime(800))
    act(() => notify('One.', { quiet: true }))
    act(() => notify('Two.', { quiet: true }))
    act(() => notify('Three.', { quiet: true, unsay: 'Two.' }))
    expect(quiet.textContent?.trim()).toBe('One. Three.')
  })
})
