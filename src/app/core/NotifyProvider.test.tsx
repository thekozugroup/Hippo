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

  it('a newer message replaces the one showing; a low-priority one waits until the toast is free', () => {
    vi.useFakeTimers()
    let notify: Notify = () => undefined
    render(
      <NotifyProvider>
        <Grab onReady={(n) => (notify = n)} />
      </NotifyProvider>,
    )
    act(() => notify('Imported 3 wishes.'))
    expect(screen.getByRole('status')).toHaveTextContent('Imported 3 wishes.')
    act(() => notify('Hippo is ready to work offline.', { whenFree: true }))
    expect(screen.getByRole('status')).toHaveTextContent('Imported 3 wishes.')
    act(() => vi.advanceTimersByTime(8000))
    expect(screen.getByRole('status')).toHaveTextContent('Hippo is ready to work offline.')
    act(() => notify('Link copied.'))
    expect(screen.getByRole('status')).toHaveTextContent('Link copied.')
    act(() => vi.advanceTimersByTime(8000))
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('status')).toHaveTextContent('')
    // With nothing showing, it shows at once.
    act(() => notify('Hippo is ready to work offline.', { whenFree: true }))
    expect(screen.getByRole('status')).toHaveTextContent('Hippo is ready to work offline.')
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
})
