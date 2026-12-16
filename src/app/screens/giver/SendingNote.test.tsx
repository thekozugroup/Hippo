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
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.getByRole('status')).toBe(region)
    expect(region).toHaveTextContent('Your gifts are not sent yet. Hippo keeps trying.')
    rerender(<SendingNote waiting={false} />)
    expect(region).toBeEmptyDOMElement()
    // Waiting again starts from nothing: no flash for the next quick send.
    rerender(<SendingNote waiting />)
    expect(region).toBeEmptyDOMElement()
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
    act(() => vi.advanceTimersByTime(2000))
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
    expect(region).toBeEmptyDOMElement()
    vi.restoreAllMocks()
  })

  it('back online and still not sent after a while: then it says so', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    render(<SendingNote waiting />)
    act(() => vi.advanceTimersByTime(2000))
    onLine.mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    act(() => vi.advanceTimersByTime(2000))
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
    expect(root.dataset.waiting).toBeUndefined()
    act(() => vi.advanceTimersByTime(2000))
    // The line's height, rounded up: the end of the page and a focused control stay clear of it.
    expect(root.dataset.waiting).toBe('')
    expect(root.style.getPropertyValue('--waiting-room')).toBe('56px')
    // The gifts went out. The room stays, so the page does not move under someone at its end.
    rerender(<SendingNote waiting={false} />)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(root.style.getPropertyValue('--waiting-room')).toBe('56px')
    unmount()
    expect(root.dataset.waiting).toBeUndefined()
    expect(root.style.getPropertyValue('--waiting-room')).toBe('')
    vi.restoreAllMocks()
  })
})
