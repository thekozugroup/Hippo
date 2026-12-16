import { pendingWatch, startSyncRetry, WATCH_AGAIN_MS, watchPending } from './sync-retry.ts'

function fakeEnv() {
  const target = new EventTarget()
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState })
  return { target, doc }
}

describe('background sync retry', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs at start, then backs off while something is pending, and stops when all is sent', async () => {
    const { target, doc } = fakeEnv()
    const results = [true, true, true, false]
    const run = vi.fn(async () => ({ pending: results.shift() ?? false }))
    const r = startSyncRetry(run, { baseMs: 1000, maxMs: 10_000, target, doc })
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2000) // doubled
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(4000)
    expect(run).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).toHaveBeenCalledTimes(4) // nothing pending: no more timers
    r.stop()
  })

  it('sends at once when the browser comes back online, however short a while ago a pass began offline', async () => {
    const { target, doc } = fakeEnv()
    let online = false
    let end: (() => void) | null = null
    const run = vi.fn(() => new Promise<{ pending: boolean }>((resolve) => (end = () => resolve({ pending: !online }))))
    const r = startSyncRetry(run, { minGapMs: 3000, baseMs: 60_000, target, doc, online: () => online })
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    // Back online while that pass is still under way: it is run again as soon as it ends.
    online = true
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(1)
    end!()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    end!()
    await vi.advanceTimersByTimeAsync(0)
    // Offline and back within the gap, after a pass that began online: folded as before.
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    // A pass that began offline and has ended: the browser coming back sends at once.
    online = false
    await vi.advanceTimersByTimeAsync(3000)
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(3)
    end!()
    await vi.advanceTimersByTimeAsync(100)
    online = true
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(4)
    r.stop()
  })

  it('retries when the browser comes online or the page becomes visible, but not in bursts', async () => {
    const { target, doc } = fakeEnv()
    const run = vi.fn(async () => ({ pending: false }))
    const r = startSyncRetry(run, { minGapMs: 3000, target, doc })
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1) // too soon after the start pass
    await vi.advanceTimersByTimeAsync(3000)
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3000)
    doc.visibilityState = 'hidden'
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(3)
    r.stop()
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('while someone is watching what waits, passes follow at a steady short delay, and the backoff carries on from where it was after', async () => {
    const { target, doc } = fakeEnv()
    const run = vi.fn(async () => ({ pending: true }))
    const r = startSyncRetry(run, { baseMs: 8000, maxMs: 300_000, quickMs: 5000, target, doc })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(8000)
    await vi.advanceTimersByTimeAsync(16_000)
    expect(run).toHaveBeenCalledTimes(3)
    // The next pass is 32 s away. The page of the waiting link is opened 2 s into that.
    await vi.advanceTimersByTimeAsync(2000)
    const done = r.hurry()
    await vi.advanceTimersByTimeAsync(4999)
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(4)
    // And every 5 s after that, for as long as the page is open.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(run).toHaveBeenCalledTimes(8)
    // Two pages watching, one of them left: still at the short delay.
    const other = r.hurry()
    done()
    done()
    await vi.advanceTimersByTimeAsync(5000)
    expect(run).toHaveBeenCalledTimes(9)
    // Nobody watching: the wait that is under way ends, and the backoff goes on (the 32 s wait
    // was the one cut short, so the next is 64 s).
    other()
    await vi.advanceTimersByTimeAsync(5000)
    expect(run).toHaveBeenCalledTimes(10)
    await vi.advanceTimersByTimeAsync(63_999)
    expect(run).toHaveBeenCalledTimes(10)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(11)
    r.stop()
  })

  it('a wait that has less left than the short delay is not made longer by someone starting to watch', async () => {
    const { target, doc } = fakeEnv()
    const run = vi.fn(async () => ({ pending: true }))
    const r = startSyncRetry(run, { baseMs: 8000, maxMs: 300_000, quickMs: 5000, target, doc })
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    // The next pass is 8 s away. The page is opened 7 s into that: 1 s is left, and stays.
    await vi.advanceTimersByTimeAsync(7000)
    const done = r.hurry()
    await vi.advanceTimersByTimeAsync(999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    // From then on at the short delay.
    await vi.advanceTimersByTimeAsync(5000)
    expect(run).toHaveBeenCalledTimes(3)
    // A second page that opens 4 s into a 5 s wait changes nothing either.
    await vi.advanceTimersByTimeAsync(4000)
    const other = r.hurry()
    await vi.advanceTimersByTimeAsync(1000)
    expect(run).toHaveBeenCalledTimes(4)
    done()
    other()
    r.stop()
  })

  it('never runs two passes at once, and a nudge waits for the base delay', async () => {
    const { target, doc } = fakeEnv()
    let release: () => void = () => undefined
    const run = vi.fn(
      () =>
        new Promise<{ pending: boolean }>((resolve) => {
          release = () => resolve({ pending: false })
        }),
    )
    const r = startSyncRetry(run, { baseMs: 500, minGapMs: 0, target, doc })
    await vi.advanceTimersByTimeAsync(0)
    target.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2) // the folded trigger runs after the first pass
    release()
    await vi.advanceTimersByTimeAsync(0)
    r.nudge()
    await vi.advanceTimersByTimeAsync(499)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(3)
    release()
    r.stop()
  })

  it('a list that newly waits gets a pass a moment later, one for changes a moment apart, and keeps its place in the backoff', async () => {
    const { target, doc } = fakeEnv()
    let pending = false
    const run = vi.fn(async () => ({ pending }))
    const r = startSyncRetry(run, { baseMs: 8000, changeMs: 2000, target, doc })
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
    r.changed()
    await vi.advanceTimersByTimeAsync(1000)
    r.changed()
    await vi.advanceTimersByTimeAsync(999)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).toHaveBeenCalledTimes(2) // whoever made the change sent it: nothing more to do

    // Still waiting after that pass: the usual backoff takes over.
    pending = true
    r.changed()
    await vi.advanceTimersByTimeAsync(2000)
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(7999)
    expect(run).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(4)
    r.stop()
    r.changed()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(run).toHaveBeenCalledTimes(4)
  })
})

describe('pendingWatch: a list that starts waiting', () => {
  it('is news once, and what waits at start or goes on waiting is not', () => {
    const changed = vi.fn()
    const see = pendingWatch(changed)
    // Where things stand at start: the first pass sends it.
    see([{ id: 'a', syncPending: true }, { id: 'b' }])
    expect(changed).not.toHaveBeenCalled()
    // Still waiting (a send that failed), and any other change to the lists: not news.
    see([{ id: 'a', syncPending: true }, { id: 'b' }])
    see([{ id: 'a', syncPending: true }, { id: 'b' }, { id: 'c' }])
    expect(changed).not.toHaveBeenCalled()
    // Another list starts waiting.
    see([{ id: 'a', syncPending: true }, { id: 'b', syncPending: true }, { id: 'c' }])
    expect(changed).toHaveBeenCalledTimes(1)
    // Sent, then waiting again: news again.
    see([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    expect(changed).toHaveBeenCalledTimes(1)
    see([{ id: 'a', syncPending: true }, { id: 'b' }, { id: 'c' }])
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('with nothing waiting at start, the first list that waits is news', () => {
    const changed = vi.fn()
    const see = pendingWatch(changed)
    see([])
    see([{ id: 'new', syncPending: true }])
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('goes by which lists wait, not by how many: one sent and another waiting in the same change is news', () => {
    const changed = vi.fn()
    const see = pendingWatch(changed)
    see([{ id: 'a', syncPending: true }, { id: 'b' }])
    see([{ id: 'a' }, { id: 'b', syncPending: true }])
    expect(changed).toHaveBeenCalledTimes(1)
  })
})

describe('watchPending: the live query behind it', () => {
  type Observer = Parameters<Parameters<typeof watchPending>[0]>[0]
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('watches again 30 seconds after the query failed, once, and remembers what waited before', () => {
    const observers: Observer[] = []
    const changed = vi.fn()
    watchPending((o) => observers.push(o), changed)
    expect(observers).toHaveLength(1)
    observers[0]?.next([{ id: 'a' }])
    observers[0]?.error()
    vi.advanceTimersByTime(WATCH_AGAIN_MS - 1)
    expect(observers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(observers).toHaveLength(2)
    // A list that started waiting while nothing watched: the new query's first answer says so.
    observers[1]?.next([{ id: 'a', syncPending: true }])
    expect(changed).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10 * WATCH_AGAIN_MS)
    expect(observers).toHaveLength(2)
    // Every failure is followed by one new query.
    observers[1]?.error()
    vi.advanceTimersByTime(WATCH_AGAIN_MS)
    expect(observers).toHaveLength(3)
  })
})
