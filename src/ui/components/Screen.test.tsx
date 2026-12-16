import { act, render } from '@testing-library/react'
import { Screen } from './Screen.tsx'
import { appScrolls } from '../appScroll.ts'

const root = document.documentElement

/** A page 3000px long in an 800px window, scrolled to `y`. */
function scrollTo(y: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
  act(() => {
    window.dispatchEvent(new Event('scroll'))
  })
}

beforeEach(() => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 3000 })
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
})

const page = (fab: boolean) => (
  <Screen hero={<h1>Wishlist</h1>} nav={<nav />} fab={fab ? <button type="button">Add a wish</button> : undefined}>
    <p>Rows</p>
  </Screen>
)

describe('Screen: the floating action steps aside while the page scrolls down', () => {
  it('is away on the way down, and back on the way up', () => {
    render(page(true))
    expect(root.dataset.fab).toBe('')
    expect(root.dataset.fabAway).toBeUndefined()
    scrollTo(200)
    expect(root.dataset.fabAway).toBe('')
    scrollTo(400)
    expect(root.dataset.fabAway).toBe('')
    scrollTo(380)
    expect(root.dataset.fabAway).toBeUndefined()
  })

  it('a few pixels are not a scroll', () => {
    render(page(true))
    scrollTo(5)
    expect(root.dataset.fabAway).toBeUndefined()
    scrollTo(200)
    scrollTo(196)
    expect(root.dataset.fabAway).toBe('')
  })

  it('is back at the end of the page, where the last row is clear of it, and at the top', () => {
    render(page(true))
    scrollTo(1000)
    expect(root.dataset.fabAway).toBe('')
    // 2200 + 800 = 3000: the end.
    scrollTo(2200)
    expect(root.dataset.fabAway).toBeUndefined()
    scrollTo(1000)
    scrollTo(1500)
    expect(root.dataset.fabAway).toBe('')
    scrollTo(0)
    expect(root.dataset.fabAway).toBeUndefined()
  })

  it('a scroll the app makes itself is not reading: the action stays, and the person\'s next scroll counts from there', () => {
    // A second ago, so that nothing of this is left for the next test.
    const t = performance.now() - 1000
    const now = vi.spyOn(performance, 'now').mockReturnValue(t)
    render(page(true))
    // A wish was just added, and its row is brought into view.
    appScrolls()
    scrollTo(24)
    expect(root.dataset.fabAway).toBeUndefined()
    now.mockReturnValue(t + 250)
    scrollTo(60)
    expect(root.dataset.fabAway).toBeUndefined()
    // A moment later the person scrolls on: that is reading, measured from where the app left the page.
    now.mockReturnValue(t + 400)
    scrollTo(66)
    expect(root.dataset.fabAway).toBeUndefined()
    scrollTo(200)
    expect(root.dataset.fabAway).toBe('')
    now.mockRestore()
  })

  it('leaves nothing behind when the screen goes, and a screen with no floating action never sets it', () => {
    const first = render(page(true))
    scrollTo(300)
    expect(root.dataset.fabAway).toBe('')
    first.unmount()
    expect(root.dataset.fabAway).toBeUndefined()
    expect(root.dataset.fab).toBeUndefined()
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
    render(page(false))
    scrollTo(300)
    expect(root.dataset.fabAway).toBeUndefined()
  })
})
