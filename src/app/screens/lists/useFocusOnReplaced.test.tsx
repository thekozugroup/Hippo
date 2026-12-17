import { useEffect, useRef, useState } from 'react'
import { act, render } from '@testing-library/react'
import { expectReplacement, focusPutOnPage, replacementExpected } from '../../../ui/focusExpected.ts'
import { FocusKeeper } from '../../layout/FocusKeeper.tsx'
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
  focusPutOnPage(false)
})

/** The page as it is: the pressed button is outside the link's part, and busy until its send is over. */
function Page({ stopped, sending }: { stopped: boolean; sending: boolean }) {
  const area = useRef<HTMLDivElement>(null)
  useFocusOnReplaced(area, stopped, '[data-share-again]')
  return (
    <main>
      <h1 tabIndex={-1}>Kites</h1>
      <div ref={area}>
        {stopped ? (
          <button id="again" data-share-again>
            Share again
          </button>
        ) : (
          <input id="link" readOnly />
        )}
      </div>
      {!stopped || sending ? <button id="stop">Stop sharing</button> : null}
    </main>
  )
}

/** The pressed button in a part of its own, which takes it away by itself (no render of the link's part). */
let endSend = () => {}
function Manage() {
  const [sending, setSending] = useState(true)
  useEffect(() => {
    endSend = () => setSending(false)
  }, [])
  return sending ? <button id="stop">Stop sharing</button> : null
}
function LinkPart({ stopped }: { stopped: boolean }) {
  const area = useRef<HTMLDivElement>(null)
  useFocusOnReplaced(area, stopped, '[data-share-again]')
  return (
    <div ref={area}>
      {stopped ? (
        <button id="again" data-share-again>
          Share again
        </button>
      ) : (
        <input id="link" readOnly />
      )}
    </div>
  )
}
function Parts({ stopped }: { stopped: boolean }) {
  return (
    <>
      <LinkPart stopped={stopped} />
      <Manage />
    </>
  )
}

describe('useFocusOnReplaced', () => {
  it('a pressed button that another part of the page takes away later: focus is taken as the page changes, before a frame', async () => {
    const { rerender, container } = render(<Parts stopped={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    rerender(<Parts stopped />)
    expect(focused()).toBe('stop')
    act(() => endSend())
    // (No frame has passed: only what was queued by the change itself has run.)
    await Promise.resolve()
    expect(focused()).toBe('again')
  })

  it('a pressed button whose part of the page folds away (it cannot be used, and is taken out later): focus is taken with that commit', () => {
    function Folding({ stopped }: { stopped: boolean }) {
      return (
        <>
          <LinkPart stopped={stopped} />
          <div inert={stopped}>
            <button id="stop">Stop sharing</button>
          </div>
        </>
      )
    }
    const { rerender, container } = render(<Folding stopped={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    rerender(<Folding stopped />)
    expect(focused()).toBe('again')
  })

  it('a change elsewhere on the page after the time the hand-over is watched for takes no focus', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    try {
      const { rerender } = render(<Parts stopped={false} />)
      rerender(<Parts stopped />)
      // (Focus was on the page as a whole, and the person has left it there.)
      document.querySelector<HTMLElement>('#again')!.blur()
      vi.advanceTimersByTime(1500)
      act(() => endSend())
      await Promise.resolve()
      expect(focused()).toBe('BODY')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a change elsewhere on the page takes no focus that the person has put somewhere', async () => {
    const { rerender, container } = render(
      <>
        <input id="name" />
        <Parts stopped={false} />
      </>,
    )
    container.querySelector<HTMLElement>('#name')!.focus()
    rerender(
      <>
        <input id="name" />
        <Parts stopped />
      </>,
    )
    act(() => endSend())
    await Promise.resolve()
    expect(focused()).toBe('name')
  })

  it('a change elsewhere on the page while the sheet that asked is still open takes no focus from it', async () => {
    const { rerender } = render(
      <>
        <Parts stopped={false} />
        <dialog open />
      </>,
    )
    rerender(
      <>
        <Parts stopped />
        <dialog open />
      </>,
    )
    expect(focused()).toBe('BODY')
    act(() => endSend())
    await Promise.resolve()
    expect(focused()).toBe('BODY')
  })

  it('a pressed button that goes a commit after the change: focus is taken in that commit, not a frame later', () => {
    const { rerender, container } = render(<Page stopped={false} sending={false} />)
    container.querySelector<HTMLElement>('#stop')!.focus()
    // Sharing is stopped on this device; the button is busy until the servers have answered.
    rerender(<Page stopped sending />)
    expect(focused()).toBe('stop')
    // The send is over: the button goes.
    rerender(<Page stopped sending={false} />)
    expect(focused()).toBe('again')
  })

  it('that is over after the time the hand-over is watched for: focus on the page is then the person\'s', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    try {
      const { rerender, container } = render(<Page stopped={false} sending={false} />)
      container.querySelector<HTMLElement>('#stop')!.focus()
      rerender(<Page stopped sending />)
      vi.advanceTimersByTime(1500)
      rerender(<Page stopped sending={false} />)
      expect(focused()).toBe('BODY')
    } finally {
      vi.useRealTimers()
    }
  })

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

  it('leaves focus that the person put on the page while the stop was still being sent', async () => {
    const { rerender, container } = render(
      <>
        <FocusKeeper />
        <Link stopped={false} />
      </>,
    )
    const stop = container.querySelector<HTMLElement>('#stop')!
    stop.focus()
    // A click on the page's text while the button is busy: focus leaves it, and it is still there.
    stop.blur()
    await wait(20)
    rerender(
      <>
        <FocusKeeper />
        <Link stopped />
      </>,
    )
    expect(focused()).toBe('BODY')
    await wait(150)
    expect(focused()).toBe('BODY')
    // The heading was not given it either.
    await wait(1100)
    expect(focused()).toBe('BODY')
  })

  it('and takes it as before where the person pressed nothing meanwhile, with the app\'s shell on the page', async () => {
    const { rerender, container } = render(
      <>
        <FocusKeeper />
        <Link stopped={false} />
      </>,
    )
    container.querySelector<HTMLElement>('#stop')!.focus()
    await wait(20)
    rerender(
      <>
        <FocusKeeper />
        <Link stopped />
      </>,
    )
    expect(focused()).toBe('again')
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
