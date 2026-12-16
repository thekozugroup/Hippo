import { act, renderHook } from '@testing-library/react'
import { useHeld } from './useHeld.ts'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('useHeld', () => {
  it('is true only once the condition has held for the whole wait, and starts over after a break', () => {
    const hook = renderHook(({ on }: { on: boolean }) => useHeld(on, 2000), { initialProps: { on: false } })
    expect(hook.result.current).toBe(false)
    hook.rerender({ on: true })
    act(() => vi.advanceTimersByTime(1999))
    expect(hook.result.current).toBe(false)
    act(() => vi.advanceTimersByTime(1))
    expect(hook.result.current).toBe(true)
    // Over: false at once, and the next time it has to hold again.
    hook.rerender({ on: false })
    expect(hook.result.current).toBe(false)
    hook.rerender({ on: true })
    expect(hook.result.current).toBe(false)
    act(() => vi.advanceTimersByTime(1500))
    hook.rerender({ on: false })
    hook.rerender({ on: true })
    act(() => vi.advanceTimersByTime(1500))
    expect(hook.result.current).toBe(false)
    act(() => vi.advanceTimersByTime(500))
    expect(hook.result.current).toBe(true)
  })
})
