import { act, renderHook } from '@testing-library/react'
import { offlineFact, useKeptOffline } from './kept-offline.ts'

/** The browser's service worker container, as far as the hook reads it. */
function workers(value: { controller: object | null; ready: Promise<unknown> } | undefined) {
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value })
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
})

describe('offlineFact', () => {
  it('promises working offline only where the app is kept', () => {
    expect(offlineFact('yes')).toMatch(/^Hippo opens and works without a connection\./)
    expect(offlineFact('soon')).toMatch(/still being saved/)
    expect(offlineFact('no')).toMatch(/needs a connection to open/)
  })
})
