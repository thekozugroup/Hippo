import { glideFrom } from './motion.ts'

type Call = { from: string; easing: string; duration: number; cancelled: boolean }

/**
 * A stand-in for `animate` that notes each glide and lets one be ended. A glide is `done` of its
 * way when the next one comes, goes `perMs` of its way in a millisecond, and has `left` ms to go.
 */
function watched(el: HTMLElement, { done = 0, perMs = 0, left = 0 } = {}): Call[] {
  const calls: Call[] = []
  el.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) => {
    const call: Call = { from: String(frames[0]?.transform), easing: String(options.easing), duration: Number(options.duration), cancelled: false }
    calls.push(call)
    const glide = {
      startTime: null as number | null,
      playState: 'running',
      currentTime: 100,
      effect: { getComputedTiming: () => ({ endTime: 100 + left, progress: done + (glide.currentTime - 100) * perMs }) },
      cancel: () => void (call.cancelled = true),
    }
    started.push(glide)
    return glide as unknown as Animation
  }) as never
  return calls
}
/** The glides `watched` has handed out, in order. */
const started: { startTime: number | null }[] = []

beforeEach(() => {
  started.length = 0
  Object.defineProperty(document, 'timeline', { configurable: true, value: { currentTime: 5000 } })
})
afterEach(() => {
  delete (document as { timeline?: unknown }).timeline
})

const MOVE = 'ease-out'

describe('glideFrom', () => {
  it('glides from where it is told, on the curve for a move', () => {
    const el = document.createElement('div')
    const calls = watched(el)
    glideFrom(el, 212)
    expect(calls).toEqual([{ from: 'translateY(212px)', easing: MOVE, duration: 280, cancelled: false }])
  })

  it('a glide that is under way ends, and the next carries on from where the part is, at its speed', () => {
    const el = document.createElement('div')
    // Half of the 372px are done, 1.86px are covered each millisecond, and 180ms are left.
    const calls = watched(el, { done: 0.5, perMs: 0.005, left: 180 })
    glideFrom(el, 372)
    // (Frames have been drawn since: the browser gave the glide its start.)
    started[0]!.startTime = 4900
    // A line of 160px came under the part that closed: 186px were left, and 26px are now.
    glideFrom(el, -160)
    expect(calls[0]?.cancelled).toBe(true)
    expect(calls[1]).toMatchObject({ from: 'translateY(26px)', duration: 280, cancelled: false })
    // 1.86px a millisecond is 20 times the 26px over the 280ms: a curve that begins that steep.
    expect(calls[1]?.easing).toBe('cubic-bezier(0.050,1,0,1)')
    // The first began with the next frame, as any animation does. The second began at the time
    // the first was read at: when the next frame is drawn it is a frame into its way, and the
    // part has not stood still for one.
    expect(started.map((g) => g.startTime)).toEqual([4900, 5000])
  })

  it('a glide taken over in the commit that began it starts with the next frame, as that one would have', () => {
    const el = document.createElement('div')
    // Two parts of one commit move the same element: no frame has shown the first glide.
    const calls = watched(el, { done: 0, perMs: 0, left: 280 })
    glideFrom(el, 100)
    glideFrom(el, 60)
    expect(calls[0]?.cancelled).toBe(true)
    expect(calls[1]).toMatchObject({ from: 'translateY(160px)', easing: MOVE, duration: 280 })
    // Begun a frame early, it would be a frame ahead of what glides beside it from rest.
    expect(started.map((g) => g.startTime)).toEqual([null, null])
  })

  it('begins less steep for a part that is moving slowly', () => {
    const el = document.createElement('div')
    const calls = watched(el, { done: 0.5, perMs: 0.001, left: 180 })
    glideFrom(el, 200)
    glideFrom(el, 40)
    // 0.2px a millisecond over 280ms is 56px, 0.4 of the 140px to go.
    expect(calls[1]).toMatchObject({ from: 'translateY(140px)', easing: 'cubic-bezier(.3,0.120,0,1)' })
  })

  it('a part that has to turn back begins at rest', () => {
    const el = document.createElement('div')
    const calls = watched(el, { done: 0.9, perMs: 0.002, left: 60 })
    glideFrom(el, 372)
    glideFrom(el, -160)
    // 37.2px were left of the way up, and the line takes it 122.8px back down.
    expect(calls[1]).toMatchObject({ from: 'translateY(-122.8px)', easing: MOVE, duration: 280 })
  })

  it('takes at least the time the glide under way had left', () => {
    const el = document.createElement('div')
    const calls = watched(el, { done: 0.1, perMs: 0, left: 250 })
    glideFrom(el, 100)
    glideFrom(el, 20, true)
    expect(calls[1]).toMatchObject({ from: 'translateY(110px)', duration: 250, easing: MOVE })
  })
})
