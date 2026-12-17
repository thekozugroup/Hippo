import { useRef } from 'react'
import { render } from '@testing-library/react'
import { expectReplacement, replacementExpected } from '../../../ui/focusExpected.ts'
import { useFocusOnReplaced } from './useFocusOnReplaced.ts'

function Link({ stopped, sheet = false }: { stopped: boolean; sheet?: boolean }) {
  const area = useRef<HTMLDivElement>(null)
  useFocusOnReplaced(area, stopped, '[data-share-again]')
  return (
    <main>
      <h1 tabIndex={-1}>Kites</h1>
      <input id="name" />
      <div ref={area}>
        {stopped ? (
          <button key="again" id="again" data-share-again>
            Share again
          </button>
        ) : (
          // (Keys: another element takes the button's place, as on the page.)
          <button key="stop" id="stop">
            Stop sharing
          </button>
        )}
      </div>
      {sheet ? <dialog open id="sheet" /> : null}
    </main>
  )
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const focused = () => document.activeElement?.id || document.activeElement?.tagName

afterEach(() => {
  expectReplacement(0)
})

describe('useFocusOnReplaced', () => {
  it('puts focus on what took the pressed button\'s place in the same commit, before a frame is drawn', () => {
    const { rerender, container } = render(<Link stopped={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    const onHeading = vi.fn()
    container.querySelector('h1')!.addEventListener('focus', onHeading)
    rerender(<Link stopped />)
    // (No wait: a frame in between is one in which the heading could be read out.)
    expect(focused()).toBe('again')
    expect(onHeading).not.toHaveBeenCalled()
    // And the app's shell is told not to park focus on the heading meanwhile.
    expect(replacementExpected()).toBeGreaterThan(500)
  })

  it('leaves focus that the person has put somewhere else', async () => {
    const { rerender, container } = render(<Link stopped={false} />)
    container.querySelector<HTMLElement>('#name')!.focus()
    rerender(<Link stopped />)
    expect(focused()).toBe('name')
    await wait(100)
    expect(focused()).toBe('name')
  })

  it('waits for the sheet that asked first to close, and takes focus from the page then', async () => {
    const { rerender, container } = render(<Link stopped={false} sheet />)
    rerender(<Link stopped sheet />)
    expect(focused()).toBe('BODY')
    await wait(60)
    expect(focused()).toBe('BODY')
    rerender(<Link stopped />)
    await wait(80)
    expect(focused()).toBe('again')
    // Once it has settled there, focus the person moves is theirs.
    container.querySelector<HTMLElement>('#name')!.focus()
    await wait(80)
    expect(focused()).toBe('name')
  })

  it('does nothing for a page that opens with the button already gone', async () => {
    render(<Link stopped />)
    await wait(60)
    expect(focused()).toBe('BODY')
    expect(replacementExpected()).toBe(0)
  })
})
