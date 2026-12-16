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
})
