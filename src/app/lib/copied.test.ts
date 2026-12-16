import { act, renderHook } from '@testing-library/react'
import { useCopied } from './copied.ts'

describe('useCopied', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows the confirmation for two seconds', () => {
    const { result } = renderHook(() => useCopied())
    expect(result.current[0]).toBe(0)
    act(() => result.current[1]())
    expect(result.current[0]).toBe(1)
    act(() => vi.advanceTimersByTime(1999))
    expect(result.current[0]).toBe(1)
    act(() => vi.advanceTimersByTime(1))
    expect(result.current[0]).toBe(0)
  })

  it('a second copy within that time counts up (the check plays again) and starts the time over', () => {
    const { result } = renderHook(() => useCopied())
    act(() => result.current[1]())
    act(() => vi.advanceTimersByTime(1500))
    act(() => result.current[1]())
    expect(result.current[0]).toBe(2)
    // The first copy's time is up here; the confirmation of the second one stays.
    act(() => vi.advanceTimersByTime(1500))
    expect(result.current[0]).toBe(2)
    act(() => vi.advanceTimersByTime(500))
    expect(result.current[0]).toBe(0)
  })

  it('leaves no timer behind when the screen goes away', () => {
    const { result, unmount } = renderHook(() => useCopied())
    act(() => result.current[1]())
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
