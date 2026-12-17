import { renderHook } from '@testing-library/react'
import type { Core } from '../../../core/index.ts'
import type { NotifyOptions } from '../../core/notify.ts'
import { useUnsentAnswer, waitingLineSeen } from './useUnsentAnswer.ts'

/** Puts a line about changes that wait on the page for a list, at `top` in a window 800 high. */
function line(listId: string, top: number, height = 24): HTMLElement {
  const el = document.createElement('p')
  el.dataset.waitingLine = listId
  el.getBoundingClientRect = () => new DOMRect(0, top, 300, height)
  document.body.append(el)
  return el
}

/** A device on which these lists wait to be sent. */
const deviceWith = (waiting: () => readonly string[]) =>
  ({ sharedLists: { bulkGet: async (ids: string[]) => ids.map((id) => (waiting().includes(id) ? { id, syncPending: true } : { id })) } }) as unknown as Core['db']

beforeEach(() => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
})
afterEach(() => {
  document.body.replaceChildren()
})

describe('waitingLineSeen', () => {
  it('is the line of the list that was changed, whole in the window', async () => {
    line('kites', 300)
    expect(await waitingLineSeen(['kites'])).toBe(true)
  })

  it('is not the line of another list on the same page', async () => {
    // The wishlist's link is in view with its line; the list's own link is further down.
    line('wishlist', 300)
    line('kites', 1200)
    expect(await waitingLineSeen(['kites'])).toBe(false)
    expect(await waitingLineSeen(['wishlist'])).toBe(true)
    expect(await waitingLineSeen(['kites', 'wishlist'])).toBe(true)
  })

  it('is not a line that the window cuts, or one that is not laid out', async () => {
    line('kites', 790)
    expect(await waitingLineSeen(['kites'])).toBe(false)
    document.body.replaceChildren()
    line('kites', -10)
    expect(await waitingLineSeen(['kites'])).toBe(false)
    document.body.replaceChildren()
    line('kites', 300, 0)
    expect(await waitingLineSeen(['kites'])).toBe(false)
  })

  it('is not a line inside a part that is folding away: nothing there will be read', async () => {
    // The wishlist's part of a list's page, closed by its switch: it holds its line while it leaves.
    const part = document.createElement('div')
    part.setAttribute('inert', '')
    document.body.append(part)
    part.append(line('wishlist', 300))
    expect(await waitingLineSeen(['wishlist'])).toBe(false)
    part.removeAttribute('inert')
    expect(await waitingLineSeen(['wishlist'])).toBe(true)
    part.hidden = true
    expect(await waitingLineSeen(['wishlist'])).toBe(false)
  })

  it('waits a moment for a line that the page has yet to draw, and no longer', async () => {
    window.setTimeout(() => line('kites', 300), 60)
    expect(await waitingLineSeen(['kites'])).toBe(true)
    document.body.replaceChildren()
    const began = Date.now()
    expect(await waitingLineSeen(['kites'])).toBe(false)
    expect(Date.now() - began).toBeLessThan(600)
  })
})

describe('useUnsentAnswer', () => {
  const said: { words: string; options: NotifyOptions | undefined }[] = []
  const say = (words: string, options?: NotifyOptions) => void said.push({ words, options })
  beforeEach(() => {
    said.length = 0
  })

  it('only says "not sent" where the changed list\'s line is in view, and shows a toast where another list\'s is', async () => {
    const { result } = renderHook(() => useUnsentAnswer(deviceWith(() => ['kites']), say))
    line('wishlist', 300)
    await result.current.sayUnsent('Saved. Not sent to friends yet.', 'Saved. Friends will see the update.', ['kites'])
    expect(said).toEqual([{ words: 'Saved. Not sent to friends yet.', options: undefined }])
    // That toast is over when the list is sent.
    expect(result.current.takeUnsent('kites').toast).toBe('Saved. Not sent to friends yet.')

    said.length = 0
    line('kites', 340)
    await result.current.sayUnsent('Saved. Not sent to friends yet.', 'Saved. Friends will see the update.', ['kites'])
    expect(said).toEqual([{ words: 'Saved. Not sent to friends yet.', options: { quiet: true, replace: true } }])
    expect(result.current.takeUnsent('kites').toast).toBeNull()
  })

  it('a change that went out while the page was drawn is said once, as sent', async () => {
    let waiting: readonly string[] = ['kites']
    const { result } = renderHook(() => useUnsentAnswer(deviceWith(() => waiting), say))
    window.setTimeout(() => (waiting = []), 30)
    await result.current.sayUnsent('Saved. Not sent to friends yet.', 'Saved. Friends will see the update.', ['kites'])
    expect(said).toEqual([{ words: 'Saved. Friends will see the update.', options: { quiet: true, replace: true, unsay: 'Your changes have reached friends.' } }])
    // The line that came for it goes at the same moment: nothing more is said for that.
    expect(result.current.takeUnsent('kites')).toEqual({ toast: null, soon: { unsent: 'Saved. Not sent to friends yet.', sent: 'Saved. Friends will see the update.', said: true } })
  })

  it('"not sent" said of two lists is over when the last of them is sent', async () => {
    const { result } = renderHook(() => useUnsentAnswer(deviceWith(() => ['kites', 'wishlist']), say))
    await result.current.sayUnsent('Saved. Not sent to friends yet.', 'Saved. Friends will see the update.', ['kites', 'wishlist'])
    expect(result.current.takeUnsent('kites')).toEqual({ toast: null, soon: null })
    expect(result.current.takeUnsent('wishlist').toast).toBe('Saved. Not sent to friends yet.')
    expect(result.current.takeUnsent('wishlist')).toEqual({ toast: null, soon: null })
  })
})
