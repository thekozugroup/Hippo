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

  it('says when the browser is offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    render(<SendingNote waiting />)
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.getByRole('status')).toHaveTextContent('You are offline. Your gifts are sent when you are back online.')
    vi.restoreAllMocks()
  })
})
