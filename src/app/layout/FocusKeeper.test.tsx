import { render } from '@testing-library/react'
import { expectReplacement } from '../../ui/focusExpected.ts'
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
