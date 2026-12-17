import { render } from '@testing-library/react'
import { expectReplacement, focusIsPutOnPage, focusPutOnPage } from '../../ui/focusExpected.ts'
import { FocusKeeper } from './FocusKeeper.tsx'

function Page({ pressed, replaced = false }: { pressed: boolean; replaced?: boolean }) {
  return (
    <main>
      <FocusKeeper />
      <h1 tabIndex={-1}>Kites</h1>
      {pressed ? null : <button id="stop">Stop sharing</button>}
      {replaced ? <button id="again">Share again</button> : null}
      <input id="name" />
    </main>
  )
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const focused = () => document.activeElement?.id || document.activeElement?.tagName

afterEach(() => {
  // No replacement is expected by the next test.
  expectReplacement(0)
  focusPutOnPage(false)
})

describe('FocusKeeper', () => {
  it('parks focus on the heading when the focused control leaves the page', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('H1')
  })

  it('leaves focus that the person has put somewhere', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    container.querySelector<HTMLElement>('#name')!.focus()
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('name')
  })

  it('leaves focus that the person has put on the page: the control they left goes later, and nothing moves', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    // A click on the page's text: focus leaves the button for nothing, and the button stays.
    stop.blur()
    await wait(20)
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('BODY')
  })

  it('tells the screens that focus on the page is the person\'s own, until an element takes focus', async () => {
    const { container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    expect(focusIsPutOnPage()).toBe(false)
    stop.blur()
    await wait(20)
    expect(focusIsPutOnPage()).toBe(true)
    container.querySelector<HTMLElement>('#name')!.focus()
    expect(focusIsPutOnPage()).toBe(false)
    // (Not told again by that field leaving the page's focus for a press on a control, below.)
  })

  it('and no longer than the app is there to see it end', async () => {
    const { container, unmount } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    stop.blur()
    await wait(20)
    expect(focusIsPutOnPage()).toBe(true)
    unmount()
    expect(focusIsPutOnPage()).toBe(false)
  })

  it('a press on a control ends that, also in a browser that gives the pressed button no focus', async () => {
    const { container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    stop.blur()
    await wait(20)
    expect(focusIsPutOnPage()).toBe(true)
    // A press on the page's text changes nothing.
    const main = container.querySelector('main')!
    main.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    main.dispatchEvent(new Event('click', { bubbles: true }))
    expect(focusIsPutOnPage()).toBe(true)
    // Nor does a finger that goes down on a control and scrolls the page from there: nothing is pressed.
    stop.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(focusIsPutOnPage()).toBe(true)
    stop.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    stop.dispatchEvent(new Event('click', { bubbles: true }))
    expect(focusIsPutOnPage()).toBe(false)
  })

  it('focus that a press put on the heading is the person\'s own; focus the app parked there is not', async () => {
    const { container, rerender } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    const heading = container.querySelector<HTMLElement>('h1')!
    stop.focus()
    // A click on the heading: the press, and the focus it gives.
    heading.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    heading.focus()
    heading.dispatchEvent(new Event('click', { bubbles: true }))
    expect(focused()).toBe('H1')
    expect(focusIsPutOnPage()).toBe(true)
    // A second click on it changes nothing (no element takes focus then).
    heading.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    heading.dispatchEvent(new Event('click', { bubbles: true }))
    expect(focusIsPutOnPage()).toBe(true)
    // Over with the next element that takes focus.
    stop.focus()
    expect(focusIsPutOnPage()).toBe(false)
    // The control leaves with focus on it and the app parks focus on the heading: not the
    // person's own, although the last press was on the heading.
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('H1')
    expect(focusIsPutOnPage()).toBe(false)
    // Nor is focus that goes to the heading after a press on something else (a route's own focus).
    container.querySelector<HTMLElement>('#name')!.focus()
    container.querySelector('#name')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    heading.focus()
    expect(focusIsPutOnPage()).toBe(false)
  })

  it('a press gives focus at once: focus that comes to the heading 700 ms after a press on it, or later, is not the person\'s own', () => {
    const { container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    const heading = container.querySelector<HTMLElement>('h1')!
    const now = vi.spyOn(performance, 'now')
    try {
      for (const [after, own] of [
        [699, true],
        [700, false],
        [5000, false],
      ] as const) {
        stop.focus()
        now.mockReturnValue(10_000)
        heading.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        now.mockReturnValue(10_000 + after)
        heading.focus()
        expect(focused()).toBe('H1')
        expect([after, focusIsPutOnPage()]).toEqual([after, own])
      }
    } finally {
      now.mockRestore()
    }
  })

  it('a field that loses focus to a press on a button (a browser that gives the button none) is not focus put on the page', async () => {
    const { container } = render(<Page pressed={false} />)
    const name = container.querySelector<HTMLElement>('#name')!
    name.focus()
    container.querySelector('#stop')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    name.blur()
    await wait(20)
    expect(focusIsPutOnPage()).toBe(false)
    // The next press on the page's text is one again.
    name.focus()
    container.querySelector('main')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    name.blur()
    await wait(20)
    expect(focusIsPutOnPage()).toBe(true)
  })

  it('focus that falls to the page from a sheet that closed is not the person\'s own either', async () => {
    const { container } = render(
      <main>
        <FocusKeeper />
        <h1 tabIndex={-1}>Kites</h1>
        <dialog open>
          <button id="yes">Stop sharing</button>
        </dialog>
      </main>,
    )
    const yes = container.querySelector<HTMLElement>('#yes')!
    yes.focus()
    // The sheet closes, and its button loses focus with it (the button that opened it is gone).
    container.querySelector('dialog')!.removeAttribute('open')
    yes.blur()
    await wait(20)
    expect(focused()).toBe('BODY')
    expect(focusIsPutOnPage()).toBe(false)
  })

  it('focus on the page because the control left is not the person\'s own', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    expectReplacement(200)
    rerender(<Page pressed />)
    await wait(20)
    expect(focused()).toBe('BODY')
    expect(focusIsPutOnPage()).toBe(false)
  })

  it('still parks focus on the heading for a control that kept focus while the window had none, and then left', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    // The window is left for another: the control is told that it lost focus, and is still
    // the page's focused element.
    stop.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    await wait(20)
    expect(focused()).toBe('stop')
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('H1')
  })

  it('still parks focus on the heading where the browser reports the loss of focus of a control as it is taken away', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    stop.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('H1')
  })

  it('still parks focus on the heading where a control lost focus because it was turned off, and then left', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLButtonElement>('#stop')!
    stop.focus()
    // (The browser takes focus from a control that is turned off or in a part that is going.)
    stop.disabled = true
    stop.blur()
    await wait(20)
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('H1')
  })

  it('and where it lost focus because its part of the page was going', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    container.querySelector('main')!.setAttribute('inert', '')
    stop.blur()
    await wait(20)
    container.querySelector('main')!.removeAttribute('inert')
    rerender(<Page pressed />)
    await wait(80)
    expect(focused()).toBe('H1')
  })

  it('does not take focus to the heading while a screen is about to focus what replaced the control', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    expectReplacement(300)
    rerender(<Page pressed />)
    // The heading never has focus on the way: looked at on every change of focus.
    const onHeading = vi.fn()
    container.querySelector('h1')!.addEventListener('focus', onHeading)
    await wait(150)
    expect(focused()).toBe('BODY')
    // The control that took the place comes, and the screen puts focus on it.
    rerender(<Page pressed replaced />)
    container.querySelector<HTMLElement>('#again')!.focus()
    await wait(400)
    expect(focused()).toBe('again')
    expect(onHeading).not.toHaveBeenCalled()
  })

  it('looks again when that time is over, and parks focus if nothing took it', async () => {
    const { rerender, container } = render(<Page pressed={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    expectReplacement(200)
    rerender(<Page pressed />)
    await wait(100)
    expect(focused()).toBe('BODY')
    await wait(300)
    expect(focused()).toBe('H1')
  })
})
