import { act, renderHook } from '@testing-library/react'
import { askedToKeep, forgetAsked, offlineFact, useKeptOffline } from './kept-offline.ts'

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

  describe('where no worker was registered: never "still being saved" for good, and never "does not keep" early', () => {
    let clock = 0
    const refusedWorkers = () => workers({ controller: null, ready: new Promise(() => undefined), getRegistration: () => Promise.resolve(undefined) })
    const pass = async (ms: number) => {
      clock += ms
      await act(() => vi.advanceTimersByTimeAsync(ms))
    }
    beforeEach(() => {
      vi.useFakeTimers()
      clock = 4_000
      vi.spyOn(performance, 'now').mockImplementation(() => clock)
      forgetAsked()
    })
    afterEach(() => {
      vi.restoreAllMocks()
      vi.useRealTimers()
      forgetAsked()
    })

    it('says no ten seconds after the browser was asked and registered nothing', async () => {
      refusedWorkers()
      askedToKeep()
      const { result } = renderHook(() => useKeptOffline(false))
      expect(result.current).toBe('soon')
      await pass(9_999)
      expect(result.current).toBe('soon')
      await pass(1)
      expect(result.current).toBe('no')
    })

    it('counts from when the browser was asked, not from when the page began to load', async () => {
      refusedWorkers()
      const { result } = renderHook(() => useKeptOffline(false))
      // A slow first load: the code that asks arrives 20 seconds in.
      await pass(20_000)
      expect(result.current).toBe('soon')
      act(() => askedToKeep())
      await pass(9_999)
      expect(result.current).toBe('soon')
      await pass(1)
      expect(result.current).toBe('no')
    })

    it('says no at once when the browser refuses', async () => {
      refusedWorkers()
      askedToKeep()
      const { result } = renderHook(() => useKeptOffline(false))
      await pass(500)
      expect(result.current).toBe('soon')
      act(() => askedToKeep(true))
      await pass(0)
      expect(result.current).toBe('no')
    })

    it('waits for the page to load: the browser registers nothing before that', async () => {
      refusedWorkers()
      const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading')
      askedToKeep()
      const { result } = renderHook(() => useKeptOffline(false))
      await pass(120_000)
      expect(result.current).toBe('soon')
      // The page finishes loading only now: the ten seconds count from here.
      state.mockReturnValue('complete')
      vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ loadEventStart: clock } as PerformanceNavigationTiming])
      act(() => void window.dispatchEvent(new Event('load')))
      await pass(9_999)
      expect(result.current).toBe('soon')
      await pass(1)
      expect(result.current).toBe('no')
    })

    it('says no a minute after the page loaded when the question was never asked (its code did not load)', async () => {
      refusedWorkers()
      clock = 0
      const { result } = renderHook(() => useKeptOffline(false))
      await pass(59_999)
      expect(result.current).toBe('soon')
      await pass(1)
      expect(result.current).toBe('no')
    })

    it('keeps "still being saved" while a worker is installing, and a registration that comes late still counts', async () => {
      workers({ controller: null, ready: new Promise(() => undefined) })
      askedToKeep()
      const saving = renderHook(() => useKeptOffline(false))
      await pass(20_000)
      expect(saving.result.current).toBe('soon')
      saving.unmount()

      let saved!: () => void
      workers({ controller: null, ready: new Promise<void>((resolve) => (saved = resolve)), getRegistration: () => Promise.resolve(undefined) })
      const late = renderHook(() => useKeptOffline(false))
      await pass(10_000)
      expect(late.result.current).toBe('no')
      await act(async () => saved())
      expect(late.result.current).toBe('yes')
    })

    it('stops its timer and its listener with the screen', async () => {
      refusedWorkers()
      askedToKeep()
      const off = vi.spyOn(window, 'removeEventListener')
      const { result, unmount } = renderHook(() => useKeptOffline(false))
      unmount()
      expect(off).toHaveBeenCalledWith('load', expect.any(Function))
      expect(vi.getTimerCount()).toBe(0)
      expect(result.current).toBe('soon')
    })
  })
})

describe('offlineFact', () => {
  it('promises working offline only where the app is kept', () => {
    expect(offlineFact('yes')).toMatch(/^Hippo opens and works without a connection\./)
    expect(offlineFact('soon')).toMatch(/still being saved/)
    expect(offlineFact('no')).toMatch(/needs a connection to open/)
  })
})
