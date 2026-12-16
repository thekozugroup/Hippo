import { markFresh, takeFresh } from './fresh-item.ts'

describe('the wish saved a moment ago', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is given once, to the first screen that asks', () => {
    markFresh('abc')
    expect(takeFresh()).toBe('abc')
    expect(takeFresh()).toBeUndefined()
  })

  it('is forgotten after five seconds, so a later visit to the wishlist points nothing out', () => {
    markFresh('abc')
    vi.advanceTimersByTime(4999)
    markFresh('def')
    vi.advanceTimersByTime(4999)
    // The newer one counts from its own save.
    expect(takeFresh()).toBe('def')
    markFresh('ghi')
    vi.advanceTimersByTime(5000)
    expect(takeFresh()).toBeUndefined()
    // Asking once it is too old still uses it up.
    expect(takeFresh()).toBeUndefined()
  })

  it('gives nothing when no wish was saved', () => {
    expect(takeFresh()).toBeUndefined()
  })
})
