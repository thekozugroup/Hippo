import { useEffect, useRef, useState, type RefObject } from 'react'
import { act, render } from '@testing-library/react'
import { expectReplacement, focusPutOnPage, replacementExpected } from '../../../ui/focusExpected.ts'
import { FocusKeeper } from '../../layout/FocusKeeper.tsx'
import { useFocusAfterShare } from './useFocusAfterShare.ts'

type State = 'draft' | 'sending' | 'shared-sending' | 'waiting' | 'shared'

/** How the share that was pressed ends: set by a test before the page comes up (a share that goes on by default). */
let shareEnds: () => Promise<void> = () => new Promise(() => undefined)

function Link({ state, press = true, note = '' }: { state: State; press?: boolean; note?: string }) {
  const area = useRef<HTMLDivElement>(null)
  const arm = useFocusAfterShare(area, state === 'sending' || state === 'shared-sending' ? 'publish' : null, state === 'waiting' || state === 'shared' || state === 'shared-sending', state === 'waiting')
  // (The share is pressed as the page comes up.)
  const armed = useRef(false)
  useEffect(() => {
    if (!press || armed.current) return
    armed.current = true
    arm(shareEnds).catch(() => undefined)
  })
  return (
    <main>
      <h1 tabIndex={-1}>Kites</h1>
      <input id="name" />
      <p>{note}</p>
      <div ref={area}>
        {state === 'draft' || state === 'sending' ? (
          <button key="share" id="share">
            Share
          </button>
        ) : state === 'waiting' ? (
          <button key="retry" id="retry" data-share-retry="">
            Try again
          </button>
        ) : (
          <button key="copy" id="copy" data-share-copy="">
            Copy link
          </button>
        )}
      </div>
    </main>
  )
}

const frames = () => new Promise((resolve) => setTimeout(resolve, 60))
const focused = () => document.activeElement?.id || document.activeElement?.tagName
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  expectReplacement(0)
  focusPutOnPage(false)
})

/** The link's own part of the page, which shows the link a moment after the list is shared, by itself. */
let showLink = () => {}
function LinkPart() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    showLink = () => setShown(true)
  }, [])
  // (Keys: another element takes the button's place, as on the page.)
  return shown ? (
    <button key="copy" id="copy" data-share-copy="">
      Copy link
    </button>
  ) : (
    <button key="share" id="share">
      Share
    </button>
  )
}
function PageWithPart({ shared }: { shared: boolean }) {
  const area = useRef<HTMLDivElement>(null)
  const arm = useFocusAfterShare(area as RefObject<HTMLElement | null>, null, shared, false)
  const armed = useRef(false)
  useEffect(() => {
    if (armed.current) return
    armed.current = true
    void arm(() => new Promise(() => undefined))
  })
  return (
    <main>
      <h1 tabIndex={-1}>Kites</h1>
      <div ref={area}>
        <LinkPart />
      </div>
    </main>
  )
}

describe('useFocusAfterShare', () => {
  it('the link\'s part can take the button away by itself, with no render of the page: focus is taken as the page changes, before a frame', async () => {
    const { rerender, container } = render(<PageWithPart shared={false} />)
    container.querySelector<HTMLElement>('#share')!.focus()
    rerender(<PageWithPart shared />)
    expect(focused()).toBe('share')
    act(() => showLink())
    await Promise.resolve()
    expect(focused()).toBe('copy')
  })

  it('puts focus on "Copy link" in the commit that takes the share button away, and tells the heading to wait for it', () => {
    const { rerender, container } = render(<Link state="draft" />)
    container.querySelector<HTMLElement>('#share')!.focus()
    rerender(<Link state="sending" />)
    expect(replacementExpected()).toBe(0)
    expect(focused()).toBe('share')
    rerender(<Link state="shared" />)
    // Before a frame is drawn: focus was on nothing for no frame, and the heading does not take it.
    expect(focused()).toBe('copy')
    expect(replacementExpected()).toBeGreaterThan(0)
  })

  it('the button can go before the send is marked as over (the list is shared on this device first): focus is taken in that commit', () => {
    const { rerender, container } = render(<Link state="draft" />)
    container.querySelector<HTMLElement>('#share')!.focus()
    rerender(<Link state="sending" />)
    rerender(<Link state="shared-sending" />)
    expect(focused()).toBe('copy')
    expect(replacementExpected()).toBeGreaterThan(0)
    rerender(<Link state="shared" />)
    expect(focused()).toBe('copy')
  })

  it('puts focus on "Try again" where no server took the link', () => {
    const { rerender, container } = render(<Link state="draft" />)
    container.querySelector<HTMLElement>('#share')!.focus()
    rerender(<Link state="sending" />)
    rerender(<Link state="waiting" />)
    expect(focused()).toBe('retry')
    expect(replacementExpected()).toBeGreaterThan(0)
  })

  it('does nothing for a share that was not pressed on this page', async () => {
    const { rerender } = render(<Link state="draft" press={false} />)
    rerender(<Link state="shared" press={false} />)
    await frames()
    expect(focused()).toBe('BODY')
    expect(replacementExpected()).toBe(0)
  })

  it('a share that fails before the list is shared is not watched for any longer: a share made elsewhere later takes no focus', async () => {
    shareEnds = () => Promise.reject(new Error('not saved'))
    try {
      const { rerender } = render(<Link state="draft" />)
      rerender(<Link state="sending" />)
      rerender(<Link state="draft" />)
      await wait(20)
      // The list is shared from another device a while later.
      rerender(<Link state="shared" />)
      await wait(60)
      expect(focused()).toBe('BODY')
    } finally {
      shareEnds = () => new Promise(() => undefined)
    }
  })

  it('leaves focus that the person has put on a field', async () => {
    const { rerender, container } = render(<Link state="draft" />)
    rerender(<Link state="sending" />)
    container.querySelector<HTMLElement>('#name')!.focus()
    rerender(<Link state="shared" />)
    await frames()
    expect(focused()).toBe('name')
  })

  it('leaves focus that the person put on the page while the share was still being sent, however the share ends', async () => {
    for (const end of ['shared', 'waiting', 'shared-sending'] as const) {
      const { rerender, container, unmount } = render(
        <>
          <FocusKeeper />
          <Link state="draft" />
        </>,
      )
      const share = container.querySelector<HTMLElement>('#share')!
      share.focus()
      rerender(
        <>
          <FocusKeeper />
          <Link state="sending" />
        </>,
      )
      // A click on the page's text: focus leaves the busy button, which is still there.
      share.blur()
      await wait(20)
      rerender(
        <>
          <FocusKeeper />
          <Link state={end} />
        </>,
      )
      expect(focused()).toBe('BODY')
      await frames()
      expect(focused()).toBe('BODY')
      unmount()
    }
  })

  it('leaves focus that a click put on the page\'s heading while the share was still being sent; focus the app parked there is taken', async () => {
    for (const by of ['the person', 'the app'] as const) {
      const { rerender, container, unmount } = render(
        <>
          <FocusKeeper />
          <Link state="draft" />
        </>,
      )
      container.querySelector<HTMLElement>('#share')!.focus()
      rerender(
        <>
          <FocusKeeper />
          <Link state="sending" />
        </>,
      )
      const heading = container.querySelector<HTMLElement>('h1')!
      // A click on the heading gives it focus (it takes focus from a press, and from the app).
      if (by === 'the person') heading.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      heading.focus()
      rerender(
        <>
          <FocusKeeper />
          <Link state="shared" />
        </>,
      )
      await frames()
      expect(focused()).toBe(by === 'the person' ? 'H1' : 'copy')
      unmount()
    }
  })

  it('and takes it as before where the person pressed nothing meanwhile, with the app\'s shell on the page', async () => {
    const { rerender, container } = render(
      <>
        <FocusKeeper />
        <Link state="draft" />
      </>,
    )
    container.querySelector<HTMLElement>('#share')!.focus()
    rerender(
      <>
        <FocusKeeper />
        <Link state="sending" />
      </>,
    )
    await wait(20)
    rerender(
      <>
        <FocusKeeper />
        <Link state="shared" />
      </>,
    )
    expect(focused()).toBe('copy')
    await frames()
    expect(focused()).toBe('copy')
  })

  it('is over once the control has focus: focus the person then puts on the page is not taken back, by a later render or by the link coming', async () => {
    const { rerender, container } = render(<Link state="draft" />)
    container.querySelector<HTMLElement>('#share')!.focus()
    rerender(<Link state="sending" />)
    rerender(<Link state="waiting" />)
    await frames()
    expect(focused()).toBe('retry')
    // A click on the page's text: focus is on the page.
    container.querySelector<HTMLElement>('#retry')!.blur()
    expect(focused()).toBe('BODY')
    // Something else on the page changes while "Not shared yet" stands.
    rerender(<Link state="waiting" note="Saved." />)
    await frames()
    expect(focused()).toBe('BODY')
    // The link goes out by itself.
    rerender(<Link state="shared" note="Saved." />)
    await frames()
    expect(focused()).toBe('BODY')
  })
})
