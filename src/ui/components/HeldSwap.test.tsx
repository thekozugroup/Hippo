import { act, render } from '@testing-library/react'
import { HeldSwap } from './HeldSwap.tsx'

let heights: Record<string, number> = {}

beforeEach(() => {
  vi.useFakeTimers()
  heights = {}
  // jsdom lays nothing out: the place is as tall as the test says its content is.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    const shown = this.querySelector('.held-swap__part:not(.is-leaving) [data-h]')
    return shown instanceof HTMLElement ? Number(shown.dataset.h) : (heights[this.id] ?? 0)
  })
  Element.prototype.animate = (() => ({})) as never
  window.matchMedia = ((q: string) => ({ matches: false, media: q })) as never
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (Element.prototype as { animate?: unknown }).animate
  delete (window as { matchMedia?: unknown }).matchMedia
})

const Result = ({ words, h }: { words: string; h: number }) => (
  <p data-h={h} data-result="">
    {words}
  </p>
)

describe('HeldSwap', () => {
  it('what was shown stays for the fade, over the place, and cannot be used or read; then it is gone', () => {
    const view = (stage: string, words: string) => (
      <HeldSwap stage={stage}>
        <Result words={words} h={140} />
      </HeldSwap>
    )
    const { container, rerender } = render(view('sent', 'Sent.'))
    const parts = () => Array.from(container.querySelectorAll<HTMLElement>('.held-swap__part'))
    // What is there when the screen arrives does not fade in.
    expect(parts()).toHaveLength(1)
    expect(parts()[0]).not.toHaveClass('is-in')
    const first = container.querySelector('[data-result]')

    rerender(view('stopped', 'Sharing stopped.'))
    expect(parts()).toHaveLength(2)
    const [going, coming] = parts()
    expect(going).toHaveClass('is-leaving')
    expect(going).toHaveTextContent('Sent.')
    expect(going?.hasAttribute('inert')).toBe(true)
    expect(going).toHaveAttribute('aria-hidden', 'true')
    // The same node as before (what is inside keeps its state while it fades).
    expect(going?.querySelector('[data-result]')).toBe(first)
    expect(coming).toHaveClass('is-in')
    expect(coming).toHaveTextContent('Sharing stopped.')

    act(() => vi.advanceTimersByTime(300))
    expect(parts()).toHaveLength(1)
    expect(parts()[0]).toHaveTextContent('Sharing stopped.')
  })

  it('new words in the same stage are a change of the content, not a swap', () => {
    const view = (words: string) => (
      <HeldSwap stage="sending">
        <Result words={words} h={24} />
      </HeldSwap>
    )
    const { container, rerender } = render(view('Sending the new link…'))
    rerender(view('Still sending the new link…'))
    expect(container.querySelectorAll('.held-swap__part')).toHaveLength(1)
    expect(container).toHaveTextContent('Still sending the new link…')
  })

  it('with `hold` the place keeps the height it had, and takes its content\'s height again after', () => {
    const view = (stage: string, hold: boolean, h: number) => (
      <HeldSwap stage={stage} hold={hold}>
        <Result words={stage} h={h} />
      </HeldSwap>
    )
    const { container, rerender } = render(view('sent', false, 140))
    const place = container.querySelector<HTMLElement>('.held-swap')!
    expect(place.style.minBlockSize).toBe('')
    rerender(view('sending', true, 24))
    expect(place.style.minBlockSize).toBe('140px')
    // (Still held while the words change.)
    rerender(view('sending', true, 24))
    expect(place.style.minBlockSize).toBe('140px')
    rerender(view('rotated', false, 160))
    expect(place.style.minBlockSize).toBe('')
    // The next hold is by the height of what was last shown at rest.
    rerender(view('sending', true, 24))
    expect(place.style.minBlockSize).toBe('160px')
  })

  it('a place that comes with `hold` (nothing was shown before) holds nothing', () => {
    const { container } = render(
      <HeldSwap stage="sending" hold>
        <Result words="Sending the new link…" h={24} />
      </HeldSwap>,
    )
    expect(container.querySelector<HTMLElement>('.held-swap')!.style.minBlockSize).toBe('')
  })

  it('with motion off nothing is held: the new content is there alone', () => {
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as never
    const view = (stage: string) => (
      <HeldSwap stage={stage}>
        <Result words={stage} h={140} />
      </HeldSwap>
    )
    const { container, rerender } = render(view('sent'))
    rerender(view('stopped'))
    expect(container.querySelectorAll('.held-swap__part')).toHaveLength(1)
    expect(container).toHaveTextContent('stopped')
  })
})
