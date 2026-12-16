import { act, renderHook } from '@testing-library/react'
import { offlineFact, useKeptOffline } from './kept-offline.ts'

/** The browser's service worker container, as far as the hook reads it. */
function workers(value: { controller: object | null; ready: Promise<unknown>; getRegistration?: () => Promise<unknown> } | undefined) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: value && { getRegistration: () => Promise.resolve({ installing: {}, waiting: null, active: null }), ...value },
  })
}

afterEach(() => {
  delete (navigator as { serviceWorker?: unknown }).serviceWorker
})

describe('useKeptOffline', () => {
  it('says no where the browser keeps nothing, and yes in the Android app', () => {
    expect(renderHook(() => useKeptOffline(false)).result.current).toBe('no')
    expect(renderHook(() => useKeptOffline(true)).result.current).toBe('yes')
  })

  it('says yes at once when this page is already served from the device', () => {
    workers({ controller: {}, ready: new Promise(() => undefined) })
    expect(renderHook(() => useKeptOffline(false)).result.current).toBe('yes')
  })

  it('says soon on a first visit, and yes once the app has been saved', async () => {
    let saved!: () => void
    workers({ controller: null, ready: new Promise<void>((resolve) => (saved = resolve)) })
    const { result } = renderHook(() => useKeptOffline(false))
    expect(result.current).toBe('soon')
    await act(async () => saved())
    expect(result.current).toBe('yes')
  })

  it('says no once it is clear that the browser registered nothing, and never "still being saved" for good', async () => {
    vi.useFakeTimers()
    vi.spyOn(performance, 'now').mockReturnValue(4_000)
    try {
      // Registering was refused: `ready` never settles, and there is no registration.
      workers({ controller: null, ready: new Promise(() => undefined), getRegistration: () => Promise.resolve(undefined) })
      const refused = renderHook(() => useKeptOffline(false))
      expect(refused.result.current).toBe('soon')
      // The page loaded four seconds ago: the browser has until ten.
      await act(() => vi.advanceTimersByTimeAsync(5_999))
      expect(refused.result.current).toBe('soon')
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(refused.result.current).toBe('no')
      refused.unmount()

      // A registration whose worker is still installing is being saved: the line stays.
      workers({ controller: null, ready: new Promise(() => undefined) })
      const saving = renderHook(() => useKeptOffline(false))
      await act(() => vi.advanceTimersByTimeAsync(20_000))
      expect(saving.result.current).toBe('soon')
      saving.unmount()

      // A registration that came late still counts once the app is saved.
      let saved!: () => void
      workers({ controller: null, ready: new Promise<void>((resolve) => (saved = resolve)), getRegistration: () => Promise.resolve(undefined) })
      const late = renderHook(() => useKeptOffline(false))
      await act(() => vi.advanceTimersByTimeAsync(6_000))
      expect(late.result.current).toBe('no')
      await act(async () => saved())
      expect(late.result.current).toBe('yes')
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })
})

describe('offlineFact', () => {
  it('promises working offline only where the app is kept', () => {
    expect(offlineFact('yes')).toMatch(/^Hippo opens and works without a connection\./)
    expect(offlineFact('soon')).toMatch(/still being saved/)
    expect(offlineFact('no')).toMatch(/needs a connection to open/)
  })
})
