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
