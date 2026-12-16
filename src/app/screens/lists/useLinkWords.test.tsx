// What is said when a warning about a link goes by itself, and where focus goes.
import { renderHook } from '@testing-library/react'
import { LINK_WORDS, OLD_LINK_WORDS_MS, useLinkWords, type LinkWordsInput } from './useLinkWords.ts'

type Given = Pick<LinkWordsInput, 'waits' | 'status' | 'oldOn' | 'silent' | 'sending'>

const QUIET = { quiet: true }
const ANSWER = { quiet: true, replace: true }

function setup(first: Partial<Given> = {}) {
  const say = vi.fn()
  const sayGone = vi.fn()
  const el = document.createElement('div')
  el.innerHTML = '<button data-share-retry>Try again</button><button data-share-copy>Copy</button><button data-share-start>Share again</button>'
  document.body.append(el)
  const area = { current: el }
  const base: Given = { waits: null, status: 'published', oldOn: false, silent: false, sending: false }
  let now: Given = { ...base, ...first }
  const hook = renderHook((p: Given) => useLinkWords({ ...p, area, say, sayGone }), { initialProps: now })
  return {
    say,
    sayGone,
    el,
    focus: () => hook.result.current,
    set: (next: Partial<Given>) => {
      now = { ...now, ...next }
      hook.rerender(now)
    },
    leave: () => hook.unmount(),
  }
}

describe('what is said when a warning about a link goes by itself', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    document.body.replaceChildren()
  })

  it('a share, a stop and a new link that went out are each said once, as the answer that takes a toast away', () => {
    const share = setup({ waits: 'share' })
    share.set({ waits: null })
    expect(share.say.mock.calls).toEqual([[LINK_WORDS.shared, ANSWER]])
    share.set({ oldOn: false, silent: false })
    expect(share.say).toHaveBeenCalledTimes(1)

    const stop = setup({ waits: 'stop', status: 'unpublished' })
    stop.set({ waits: null })
    expect(stop.say.mock.calls).toEqual([[LINK_WORDS.stopped, ANSWER]])

    const fresh = setup({ waits: 'new-link', oldOn: false })
    fresh.set({ waits: null })
    expect(fresh.say.mock.calls).toEqual([[LINK_WORDS.newLink, ANSWER]])
  })

  it('says nothing where the warning went because the list changed its state, or while a send from the page speaks for itself', () => {
    // "Not shared yet" goes because sharing was stopped: that is not a share that got through.
    const stopped = setup({ waits: 'share' })
    stopped.set({ waits: null, status: 'unpublished' })
    expect(stopped.say).not.toHaveBeenCalled()
    // "Sharing not stopped yet" goes because the list is shared again.
    const again = setup({ waits: 'stop', status: 'unpublished' })
    again.set({ waits: null, status: 'published' })
    expect(again.say).not.toHaveBeenCalled()
    // "Try again" from this page found the list sent: it answers for itself.
    const pressed = setup({ waits: 'share', silent: true })
    pressed.set({ waits: null })
    expect(pressed.say).not.toHaveBeenCalled()
    // A warning that comes says nothing here either.
    const comes = setup()
    comes.set({ waits: 'share' })
    expect(comes.say).not.toHaveBeenCalled()
  })

  it('a new link that is out while the old one is on: the old link ends within the wait, and one sentence says both', () => {
    const h = setup({ waits: 'new-link', oldOn: true })
    h.set({ waits: null })
    // The toast that said "not sent" goes at once; nothing is said yet.
    expect(h.say.mock.calls).toEqual([['', ANSWER]])
    vi.advanceTimersByTime(OLD_LINK_WORDS_MS - 1)
    h.set({ oldOn: false })
    expect(h.say.mock.calls.slice(1)).toEqual([[LINK_WORDS.newLink, QUIET]])
    vi.advanceTimersByTime(OLD_LINK_WORDS_MS * 2)
    expect(h.say).toHaveBeenCalledTimes(2)
    h.leave()
    expect(h.sayGone).not.toHaveBeenCalled()
  })

  it('the old link is still on after the wait: that is said, and its end is said when it comes', () => {
    const h = setup({ waits: 'new-link', oldOn: true })
    h.set({ waits: null })
    vi.advanceTimersByTime(OLD_LINK_WORDS_MS - 1)
    expect(h.say).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(h.say.mock.calls.slice(1)).toEqual([[LINK_WORDS.newLinkOldOn, QUIET]])
    vi.advanceTimersByTime(60_000)
    expect(h.say).toHaveBeenCalledTimes(2)
    h.set({ oldOn: false })
    expect(h.say.mock.calls.slice(2)).toEqual([[LINK_WORDS.oldOff, QUIET]])
    // Nothing is left to say: not on a later change, and not on leaving.
    h.set({ oldOn: true })
    h.set({ oldOn: false })
    h.leave()
    expect(h.say).toHaveBeenCalledTimes(3)
    expect(h.sayGone).not.toHaveBeenCalled()
  })

  it('a send of this link that starts within the wait ends what was to be said of the last one', () => {
    const h = setup({ waits: 'new-link', oldOn: true })
    h.set({ waits: null })
    vi.advanceTimersByTime(1000)
    // "Make a new link" is pressed again: the page says "Sending the new link…".
    h.set({ silent: true, sending: true })
    vi.advanceTimersByTime(OLD_LINK_WORDS_MS * 2)
    h.set({ oldOn: false })
    h.set({ silent: false, sending: false })
    expect(h.say.mock.calls).toEqual([['', ANSWER]])
    h.leave()
    expect(h.sayGone).not.toHaveBeenCalled()
  })

  it('a send of the other link on the page leaves the words of this one to be said', () => {
    const h = setup({ waits: 'new-link', oldOn: true })
    h.set({ waits: null })
    h.set({ silent: true })
    vi.advanceTimersByTime(OLD_LINK_WORDS_MS)
    expect(h.say.mock.calls.slice(1)).toEqual([[LINK_WORDS.newLinkOldOn, QUIET]])
  })

  it('the page is left within the wait: the words are handed on, once; after they were said, nothing is', () => {
    const early = setup({ waits: 'new-link', oldOn: true })
    early.set({ waits: null })
    vi.advanceTimersByTime(1000)
    early.leave()
    expect(early.sayGone.mock.calls).toEqual([[LINK_WORDS.newLinkOldOn]])
    vi.advanceTimersByTime(OLD_LINK_WORDS_MS * 2)
    expect(early.say).toHaveBeenCalledTimes(1)

    const late = setup({ waits: 'new-link', oldOn: true })
    late.set({ waits: null })
    vi.advanceTimersByTime(OLD_LINK_WORDS_MS)
    late.leave()
    expect(late.sayGone).not.toHaveBeenCalled()

    const none = setup({ waits: 'share' })
    none.leave()
    expect(none.sayGone).not.toHaveBeenCalled()
  })

  it('focus that was on "Try again" goes to what stands in its place, also when a send from the page speaks', () => {
    const h = setup({ waits: 'share', silent: true })
    const retry = h.el.querySelector<HTMLElement>('[data-share-retry]')!
    retry.focus()
    h.focus().onFocus()
    // The button goes away with the warning (focus falls to the page).
    retry.remove()
    h.focus().onBlur({ currentTarget: retry })
    h.set({ waits: null })
    vi.advanceTimersByTime(50)
    expect(h.el.querySelector('[data-share-copy]')).toHaveFocus()
    expect(h.say).not.toHaveBeenCalled()
  })

  it('after a stop that went out, focus that was on "Try again" goes to "Share again"', () => {
    const stop = setup({ waits: 'stop', status: 'unpublished' })
    stop.focus().onFocus()
    stop.set({ waits: null })
    vi.advanceTimersByTime(50)
    expect(stop.el.querySelector('[data-share-start]')).toHaveFocus()
  })

  it('focus that the person moved off "Try again" is left where they put it', () => {
    const h = setup({ waits: 'share' })
    const retry = h.el.querySelector<HTMLElement>('[data-share-retry]')!
    const other = document.createElement('button')
    document.body.append(other)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    h.focus().onFocus()
    other.focus()
    h.focus().onBlur({ currentTarget: retry })
    h.set({ waits: null })
    vi.advanceTimersByTime(50)
    expect(other).toHaveFocus()
    vi.restoreAllMocks()
  })
})
