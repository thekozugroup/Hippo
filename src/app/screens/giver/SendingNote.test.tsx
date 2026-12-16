import { act, render, screen } from '@testing-library/react'
import { SendingNote } from './GiverScreen.tsx'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('SendingNote: gifts waiting for the sync servers', () => {
  it('shows nothing for a send that ends quickly', () => {
    const { rerender } = render(<SendingNote waiting />)
    act(() => vi.advanceTimersByTime(1500))
    rerender(<SendingNote waiting={false} />)
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('appears once a gift has waited a while, in a live region that was there all along, and goes when it is sent', () => {
    const { rerender } = render(<SendingNote waiting={false} />)
    const region = screen.getByRole('status')
    rerender(<SendingNote waiting />)
    expect(region).toBeEmptyDOMElement()
    act(() => vi.advanceTimersByTime(3000))
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent('Your gifts are not sent yet. Hippo keeps trying.')
    rerender(<SendingNote waiting={false} />)
    // It leaves as a toast does, over the exit time, and is nothing to a screen reader meanwhile.
    const leaving = region.querySelector('.giver-sending__line')
    expect(leaving).toHaveClass('is-leaving')
    expect(leaving).not.toHaveClass('is-swapped')
    expect(leaving).toHaveAttribute('aria-hidden', 'true')
    act(() => vi.advanceTimersByTime(160))
    expect(region).toBeEmptyDOMElement()
    // Waiting again starts from nothing: no flash for the next quick send.
    rerender(<SendingNote waiting />)
    expect(region).toBeEmptyDOMElement()
  })

  it('once the gifts are sent, says "Sent." in the same place for a moment, and makes way for a gift that waits', () => {
    const { rerender } = render(<SendingNote waiting sent={0} />)
    const region = screen.getByRole('status')
    act(() => vi.advanceTimersByTime(3000))
    expect(region).toHaveTextContent('Your gifts are not sent yet.')
    const waited = region.querySelector('.giver-sending__line')
    rerender(<SendingNote waiting={false} sent={1} />)
    // The two lines cross-fade in one place: the wait fades out (and is not read again), "Sent." fades in.
    expect(waited).toHaveClass('is-leaving', 'is-swapped')
    expect(waited).toHaveAttribute('aria-hidden', 'true')
    const sent = region.querySelector('.giver-sending__line--sent')
    expect(sent).toHaveClass('is-swap')
    expect(sent).not.toHaveClass('motion-enter')
    expect(sent).toHaveTextContent(/^Sent\.$/)
    expect(sent?.querySelector('.success-check')).not.toBeNull()
    act(() => vi.advanceTimersByTime(160))
    expect(region).toHaveTextContent(/^Sent\.$/)
    // The same element all along, so the check is drawn once and the line does not come in twice.
    expect(region.querySelector('.giver-sending__line--sent')).toBe(sent)
    expect(sent).toHaveClass('is-swap')
    act(() => vi.advanceTimersByTime(2239))
    expect(region).toHaveTextContent(/^Sent\.$/)
    act(() => vi.advanceTimersByTime(1))
    // "Sent." sinks out with the check it has; nothing is drawn again.
    expect(region.querySelector('.giver-sending__line--sent')).toBe(sent)
    expect(sent).toHaveClass('is-leaving')
    expect(sent).not.toHaveClass('is-swapped')
    act(() => vi.advanceTimersByTime(160))
    expect(region).toBeEmptyDOMElement()

    // A gift that waits is the news then: the line says that, and "Sent." does not come back after it.
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    rerender(<SendingNote waiting sent={1} />)
    expect(region).toHaveTextContent('You are offline.')
    act(() => vi.advanceTimersByTime(3000))
    rerender(<SendingNote waiting={false} sent={1} />)
    act(() => vi.advanceTimersByTime(160))
    expect(region).toBeEmptyDOMElement()
    vi.restoreAllMocks()
  })

  it('says "Sent." only as the end of a wait it said: gifts that went out before the line showed get none', () => {
    const { rerender } = render(<SendingNote waiting sent={0} />)
    const region = screen.getByRole('status')
    // Refused once, sent with the first retry: the line never showed.
    act(() => vi.advanceTimersByTime(2400))
    rerender(<SendingNote waiting={false} sent={1} />)
    expect(region).toBeEmptyDOMElement()
    act(() => vi.advanceTimersByTime(5000))
    expect(region).toBeEmptyDOMElement()
    // And with nothing waiting at all.
    rerender(<SendingNote waiting={false} sent={2} />)
    expect(region).toBeEmptyDOMElement()
  })

  it('takes "Sent." back at once when the gifts turn out not to count', () => {
    const { rerender } = render(<SendingNote waiting sent={0} unsent={0} />)
    const region = screen.getByRole('status')
    act(() => vi.advanceTimersByTime(3000))
    rerender(<SendingNote waiting={false} sent={1} unsent={0} />)
    act(() => vi.advanceTimersByTime(300))
    expect(region).toHaveTextContent(/^Sent\.$/)
    rerender(<SendingNote waiting={false} sent={1} unsent={1} />)
    expect(region.querySelector('.giver-sending__line')).toHaveClass('is-leaving')
    act(() => vi.advanceTimersByTime(160))
    expect(region).toBeEmptyDOMElement()
    act(() => vi.advanceTimersByTime(5000))
    expect(region).toBeEmptyDOMElement()
  })

  it('tells the screen when the wait is first said, once per wait', () => {
    const onShown = vi.fn()
    const { rerender } = render(<SendingNote waiting onShown={onShown} />)
    act(() => vi.advanceTimersByTime(2999))
    expect(onShown).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(onShown).toHaveBeenCalledTimes(1)
    rerender(<SendingNote waiting onShown={onShown} />)
    expect(onShown).toHaveBeenCalledTimes(1)
  })

  it('says when the browser is offline, at once: nothing is on its way that could still arrive', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    render(<SendingNote waiting />)
    expect(screen.getByRole('status')).toHaveTextContent('You are offline. Your gifts are sent when you are back online.')
    vi.restoreAllMocks()
  })

  it('back online, it does not switch to "not sent yet" for the moment the gifts take to go out', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { rerender } = render(<SendingNote waiting />)
    act(() => vi.advanceTimersByTime(3000))
    const region = screen.getByRole('status')
    expect(region).toHaveTextContent('You are offline.')
    onLine.mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    // Still the same words while the gifts are being sent.
    act(() => vi.advanceTimersByTime(500))
    expect(region).toHaveTextContent('You are offline.')
    // They went out: the line goes, and "not sent yet" was never said.
    rerender(<SendingNote waiting={false} />)
    expect(region).not.toHaveTextContent('not sent yet')
    act(() => vi.advanceTimersByTime(160))
    expect(region).toBeEmptyDOMElement()
    vi.restoreAllMocks()
  })

  it('back online and still not sent after a while: then it says so', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    render(<SendingNote waiting />)
    act(() => vi.advanceTimersByTime(3000))
    onLine.mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    act(() => vi.advanceTimersByTime(3000))
    expect(screen.getByRole('status')).toHaveTextContent('Your gifts are not sent yet. Hippo keeps trying.')
    vi.restoreAllMocks()
  })

  it('is outside the page, so it moves nothing when it comes or goes', () => {
    const { container } = render(
      <main>
        <SendingNote waiting />
      </main>,
    )
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(screen.getByRole('status').parentElement).toBe(document.body)
  })

  it('gives the page room for it, keeps that room when it goes, and takes it away with the list', () => {
    const root = document.documentElement
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 55.5 } as DOMRect)
    const { rerender, unmount } = render(<SendingNote waiting />)
    expect(root.dataset.endRoom).toBeUndefined()
    act(() => vi.advanceTimersByTime(3000))
    // The line's height, rounded up: the end of the page and a focused control stay clear of it.
    expect(root.dataset.endRoom).toBe('')
    expect(root.style.getPropertyValue('--end-room')).toBe('56px')
    // The gifts went out. The room stays, so the page does not move under someone at its end.
    rerender(<SendingNote waiting={false} />)
    act(() => vi.advanceTimersByTime(160))
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(root.style.getPropertyValue('--end-room')).toBe('56px')
    unmount()
    expect(root.dataset.endRoom).toBeUndefined()
    expect(root.style.getPropertyValue('--end-room')).toBe('')
    vi.restoreAllMocks()
  })
})
