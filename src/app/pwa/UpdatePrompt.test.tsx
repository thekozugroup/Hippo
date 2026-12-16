import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NotifyProvider } from '../core/NotifyProvider.tsx'
import { forgetAsked, useKeptOffline } from './kept-offline.ts'
import UpdatePrompt, { UPDATE_CHECK_MS } from './UpdatePrompt.tsx'

// The plugin's hook, driven by the test: the options it was given, the update call, and a way to say a new version waits.
const sw = vi.hoisted(() => ({
  options: undefined as undefined | { onRegisteredSW?: (url: string, r: ServiceWorkerRegistration | undefined) => void; onRegisterError?: (error: unknown) => void },
  update: vi.fn<(reload?: boolean) => Promise<void>>(),
  setNeedRefresh: (() => undefined) as (value: boolean) => void,
}))

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (options: typeof sw.options) => {
    sw.options = options
    const need = useState(false)
    const offline = useState(false)
    sw.setNeedRefresh = need[1]
    return { needRefresh: need, offlineReady: offline, updateServiceWorker: sw.update }
  },
}))

function renderPrompt() {
  return render(
    <NotifyProvider>
      <UpdatePrompt />
    </NotifyProvider>,
  )
}

describe('UpdatePrompt', () => {
  afterEach(() => {
    vi.useRealTimers()
    sw.update.mockReset()
  })

  it('shows the banner inside a polite live region that was there before it', () => {
    const { container } = renderPrompt()
    const live = container.querySelector('[aria-live="polite"]')
    expect(live).not.toBeNull()
    expect(live).toBeEmptyDOMElement()
    act(() => sw.setNeedRefresh(true))
    const banner = screen.getByRole('region', { name: 'Update available' })
    expect(live).toContainElement(banner)
    expect(banner).toHaveTextContent('A new version of Hippo is ready.')
  })

  it('tells the person to reload when the new version does not load', async () => {
    sw.update.mockRejectedValue(new Error('no worker'))
    renderPrompt()
    act(() => sw.setNeedRefresh(true))
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(sw.update).toHaveBeenCalledWith(true)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('The new version did not load. Reload the page to get it.'))
  })

  it('checks for a new version every hour, and stops when it unmounts', () => {
    vi.useFakeTimers()
    const registration = { update: vi.fn(() => Promise.resolve()) } as unknown as ServiceWorkerRegistration
    const view = renderPrompt()
    act(() => sw.options?.onRegisteredSW?.('sw.js', registration))
    act(() => vi.advanceTimersByTime(UPDATE_CHECK_MS))
    expect(registration.update).toHaveBeenCalledTimes(1)
    view.unmount()
    act(() => vi.advanceTimersByTime(3 * UPDATE_CHECK_MS))
    expect(registration.update).toHaveBeenCalledTimes(1)
    // A registration that answers after the prompt is gone starts no timer.
    act(() => sw.options?.onRegisteredSW?.('sw.js', registration))
    act(() => vi.advanceTimersByTime(3 * UPDATE_CHECK_MS))
    expect(registration.update).toHaveBeenCalledTimes(1)
  })

  it('tells "Your data" that the browser was asked to keep the app, and at once when it refuses', async () => {
    forgetAsked()
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: null, ready: new Promise(() => undefined), getRegistration: () => Promise.resolve(undefined) } })
    try {
      const Line = () => <p data-testid="kept">{useKeptOffline(false)}</p>
      render(
        <NotifyProvider>
          <UpdatePrompt />
          <Line />
        </NotifyProvider>,
      )
      expect(screen.getByTestId('kept')).toHaveTextContent('soon')
      act(() => sw.options?.onRegisterError?.(new Error('refused')))
      await waitFor(() => expect(screen.getByTestId('kept')).toHaveTextContent('no'))
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker
      forgetAsked()
    }
  })
})
