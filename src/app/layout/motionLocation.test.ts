import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { historyIndex, navigate, rememberedTitle, returnTo, useMotionLocation, useRouteEpoch } from './motionLocation.ts'

// jsdom has no View Transitions; record what the router asks for instead.
const dirs: string[] = []
beforeAll(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: (update: () => Promise<void> | void) => {
      dirs.push(document.documentElement.dataset.navDir ?? 'none')
      const done = Promise.resolve().then(update)
      return { finished: done, ready: done, updateCallbackDone: done, skipTransition: () => undefined }
    },
  })
})
afterEach(() => {
  dirs.length = 0
})

const settle = () => new Promise((r) => setTimeout(r, 0))
const waitForHash = (hash: string) => vi.waitFor(() => expect(window.location.hash).toBe(hash))

describe('router history and transitions', () => {
  it('judges a quick second tap from what is on screen, not from the half-finished one', () => {
    navigate('/lists', { replace: true })
    navigate('/list/x')
    navigate('/wishlist') // the list screen has not rendered yet: Lists -> Wishlist is lateral
    expect(dirs).toEqual(['forward', 'lateral'])
  })

  it('numbers entries, animates pushes by depth and history by its direction, and skips redirects', async () => {
    navigate('/wishlist', { replace: true })
    const base = historyIndex()
    navigate('/item/abc')
    expect(historyIndex()).toBe(base + 1)
    await settle()
    navigate('/settings')
    navigate('/settings') // same address again: no new entry
    expect(historyIndex()).toBe(base + 2)
    navigate('/item/new', { replace: true })
    expect(historyIndex()).toBe(base + 2)
    expect(dirs).toEqual(['forward', 'back'])

    window.history.back()
    await waitForHash('#/item/abc')
    await vi.waitFor(() => expect(dirs).toEqual(['forward', 'back', 'back']))
    expect(historyIndex()).toBe(base + 1)
    window.history.forward()
    await waitForHash('#/item/new')
    await vi.waitFor(() => expect(dirs.at(-1)).toBe('forward'))
  })

  it('remounts the screen on display when a quick A -> B -> A lands back on it, and only then', async () => {
    navigate('/wishlist', { replace: true })
    await settle()
    const { result } = renderHook(() => ({ epoch: useRouteEpoch(), path: useMotionLocation()[0] }))
    const start = result.current.epoch
    await act(async () => {
      navigate('/item/a')
      navigate('/wishlist') // before the item screen ever rendered
      await settle()
    })
    expect(result.current).toEqual({ epoch: start + 1, path: '/wishlist' })
    await act(async () => {
      navigate('/lists')
      await settle()
    })
    expect(result.current).toEqual({ epoch: start + 1, path: '/lists' })
  })

  it('returns to where a flow started and replaces that entry', async () => {
    navigate('/settings')
    const start = historyIndex()
    navigate('/welcome/start')
    navigate('/welcome/name')
    navigate('/welcome/occasion')
    returnTo(start + 1, '/')
    await waitForHash('#/')
    expect(historyIndex()).toBe(start + 1)
    window.history.back()
    await waitForHash('#/settings')
  })

  it('a navigation that does not animate, straight after one that does, leaves no direction behind', async () => {
    navigate('/lists', { replace: true })
    await settle()
    navigate('/list/x') // animates forward; its snapshot still shows Lists
    expect(document.documentElement.dataset.navDir).toBe('forward')
    navigate('/list/y', { replace: true }) // a redirect: no transition of its own
    await waitForHash('#/list/y')
    await settle()
    await settle()
    expect(document.documentElement.dataset.navDir).toBeUndefined()
  })

  it('numbers an entry the browser adds for the same address opened again, so Back through it still works', async () => {
    navigate('/wishlist', { replace: true })
    await settle()
    const before = historyIndex()
    // What a browser does for the same URL typed again: a new entry with no state, then popstate.
    window.history.pushState(null, '', window.location.href)
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
    expect(historyIndex()).toBe(before + 1)
    expect((window.history.state as Record<string, unknown>).hippoIdx).toBe(before + 1)
    navigate('/item/abc')
    window.history.back()
    await waitForHash('#/wishlist')
    await vi.waitFor(() => expect(historyIndex()).toBe(before + 1))
    expect(dirs.at(-1)).toBe('back')
  })
})

describe('the list name that travels from its row to the page title', () => {
  const NAME = 'view-transition-name'
  const holders = () => [...document.querySelectorAll<HTMLElement>('*')].filter((el) => el.style.getPropertyValue(NAME) === 'hippo-object')

  /** A Lists row, and a page title that is already in the document when the new screen is committed. */
  function stage(rows: Array<{ id: string; name: string }>, pageTitle?: string) {
    const host = document.createElement('div')
    host.innerHTML =
      rows.map((r) => `<a href="#/list/${r.id}"><span class="list-row__title">${r.name}</span></a>`).join('') +
      (pageTitle === undefined ? '' : `<div class="screen"><h1 class="app-hero__title">${pageTitle}</h1></div>`)
    document.body.append(host)
    const links = [...host.querySelectorAll<HTMLAnchorElement>('a')]
    const tap = (i: number) => links[i]!.querySelector('span')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    // The links are not followed here: the test navigates itself, as the app's link handler does.
    host.addEventListener('click', (e) => e.preventDefault())
    return { host, tap, rowTitle: (i: number) => links[i]!.querySelector<HTMLElement>('span')!, title: host.querySelector<HTMLElement>('.app-hero__title') }
  }
  afterEach(() => {
    document.body.replaceChildren()
    vi.restoreAllMocks()
  })

  async function fromLists() {
    navigate('/lists', { replace: true })
    await settle()
    await settle()
  }

  it('names the tapped row, hands the name to the matching title, and leaves nothing behind', async () => {
    await fromLists()
    const s = stage([{ id: 'abc', name: 'Birthday' }], 'Birthday')
    s.tap(0)
    navigate('/list/abc')
    // Captured as the old state: the row holds the name.
    expect(holders()).toEqual([s.rowTitle(0)])
    expect(rememberedTitle('/list/abc')).toBe('Birthday')
    await Promise.resolve()
    await Promise.resolve()
    // Captured as the new state: the title holds it, and the page is told to wait for it.
    expect(holders()).toEqual([s.title])
    expect(document.documentElement.dataset.navObject).toBe('')
    await settle()
    await settle()
    expect(holders()).toEqual([])
    expect(document.documentElement.dataset.navObject).toBeUndefined()
    expect(document.documentElement.dataset.navDir).toBeUndefined()
  })

  it('tells the stylesheet how much taller the row line is for its letters than the title line, and forgets it after', async () => {
    await fromLists()
    const s = stage([{ id: 'abc', name: 'Birthday' }], 'Birthday')
    const sized = (el: HTMLElement, fontSize: number, height: number) => {
      el.style.fontSize = `${fontSize}px`
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ height, width: 100, top: 0, left: 0, right: 100, bottom: height, x: 0, y: 0, toJSON: () => ({}) })
    }
    // Row: 17px letters on a 25.5px line (1.5). Title: 32px letters on a 36px line (1.125).
    sized(s.rowTitle(0), 17, 25.5)
    sized(s.title!, 32, 36)
    const scale = () => document.documentElement.style.getPropertyValue('--object-old-scale')
    s.tap(0)
    navigate('/list/abc')
    expect(scale()).toBe('')
    await Promise.resolve()
    await Promise.resolve()
    expect(scale()).toBe('1.333')
    await settle()
    await settle()
    expect(scale()).toBe('')
  })

  it('tells the stylesheet how much wider the title\'s letters are than the row\'s at one height, only when that is a little', async () => {
    const stretch = () => document.documentElement.style.getPropertyValue('--object-old-stretch')
    // The width of an element's text is read with a range over what it holds.
    const widths = new Map<Node, number>()
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      let held: Node | null = null
      return { selectNodeContents: (n: Node) => void (held = n), getBoundingClientRect: () => ({ width: (held && widths.get(held)) ?? 0 }) } as unknown as Range
    })
    const open = async (id: string, rowWidth: number, titleWidth: number) => {
      await fromLists()
      const s = stage([{ id, name: 'Birthday' }], 'Birthday')
      s.rowTitle(0).style.fontSize = '17px'
      s.title!.style.fontSize = '32px'
      widths.set(s.rowTitle(0), rowWidth).set(s.title!, titleWidth)
      s.tap(0)
      navigate(`/list/${id}`)
      expect(stretch()).toBe('')
      await Promise.resolve()
      await Promise.resolve()
      const seen = `${stretch()}|${document.documentElement.dataset.navObject}`
      await settle()
      await settle()
      expect(stretch()).toBe('')
      expect(document.documentElement.dataset.navObject).toBeUndefined()
      document.body.replaceChildren()
      return seen
    }
    // Row: 68px of text at 17px (4 letter heights). Title: 121.6px at 32px (3.8): 5% narrower.
    expect(await open('abc', 68, 121.6)).toBe('0.95|')
    // A name that wraps in one place and not in the other differs by far more: it is not
    // stretched, and the stylesheet is told that the two are unlike (one goes, then the other comes).
    expect(await open('abd', 68, 64)).toBe('|unlike')
    // A width that cannot be read (no layout) leaves it alone, and says nothing of the two.
    expect(await open('abe', 0, 121.6)).toBe('|')
  })

  it('tells the stylesheet when the name has left the sheet, from where its row was and where the sheet begins', async () => {
    await fromLists()
    const root = document.documentElement
    root.style.setProperty('--ease-move', 'cubic-bezier(.3,0,0,1)')
    const s = stage([{ id: 'abc', name: 'Birthday' }], 'Birthday')
    const sheet = document.createElement('div')
    sheet.className = 'screen__body'
    sheet.innerHTML = '<div class="screen__sheet"></div>'
    s.host.querySelector('.screen')!.append(sheet)
    const at = (el: Element, top: number, height: number) =>
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ height, width: 100, top, left: 0, right: 100, bottom: top + height, x: 0, y: top, toJSON: () => ({}) })
    const clear = () => root.style.getPropertyValue('--object-clear')
    const go = async () => {
      s.tap(0)
      navigate('/list/abc')
      await Promise.resolve()
      await Promise.resolve()
      const seen = clear()
      await settle()
      await settle()
      expect(clear()).toBe('')
      navigate('/lists')
      await settle()
      await settle()
      return seen
    }
    at(s.title!, 82, 36) // its middle is at 100
    at(sheet.firstElementChild!, 150, 600)
    // A row far down the list: the sheet's edge is 87.5% of the way, which the move's curve
    // (fast at first) reaches after half its time.
    at(s.rowTitle(0), 488, 24) // middle at 500
    expect(await go()).toBe('0.507')
    // A row right under the edge passes it early: never before the first 30%.
    at(s.rowTitle(0), 155, 24) // middle at 167: the edge is 17 of the 67 to go
    expect(await go()).toBe('0.3')
    // The edge is almost at the title: the letters still change in time to finish with the move.
    at(sheet.firstElementChild!, 101, 600)
    at(s.rowTitle(0), 888, 24)
    expect(await go()).toBe('0.6')
    // Nothing to go by (the title is not above the sheet's edge): the stylesheet's own 30% holds.
    at(sheet.firstElementChild!, 60, 600)
    expect(await go()).toBe('')
    root.style.removeProperty('--ease-move')
  })

  it('gives the name to no title when the page shows another text', async () => {
    await fromLists()
    const s = stage([{ id: 'abc', name: 'Birthday' }], 'List')
    s.tap(0)
    navigate('/list/abc')
    expect(holders()).toEqual([s.rowTitle(0)])
    await Promise.resolve()
    await Promise.resolve()
    expect(holders()).toEqual([])
    expect(document.documentElement.dataset.navObject).toBeUndefined()
  })

  it('does not apply on the way back, to the new-list form, to the whole wishlist, or to a tap made long ago', async () => {
    await fromLists()
    const s = stage([
      { id: 'abc', name: 'Birthday' },
      { id: 'new', name: 'New list' },
      { id: 'main', name: 'Wishlist' },
    ])
    s.tap(1)
    navigate('/list/new')
    expect(holders()).toEqual([])
    await settle()
    await fromLists()
    s.tap(2)
    navigate('/list/main')
    expect(holders()).toEqual([])
    await settle()
    await fromLists()
    // A tap on one row, then a navigation to another list: not this row's name.
    s.tap(0)
    navigate('/list/zzz')
    expect(holders()).toEqual([])
    await settle()
    await fromLists()
    const now = Date.now()
    s.tap(0)
    vi.spyOn(Date, 'now').mockReturnValue(now + 5000)
    navigate('/list/abc')
    expect(holders()).toEqual([])
    await settle()
    vi.restoreAllMocks()
    // Back to the Lists screen from the page: the rows are not there when the old state is captured.
    s.tap(0)
    window.history.back()
    await waitForHash('#/lists')
    expect(holders()).toEqual([])
  })

  it('a second tap that overtakes the first leaves one holder of the name, never two', async () => {
    await fromLists()
    const s = stage([
      { id: 'abc', name: 'Birthday' },
      { id: 'def', name: 'Wedding' },
    ])
    s.tap(0)
    navigate('/list/abc')
    expect(holders()).toEqual([s.rowTitle(0)])
    s.tap(1)
    navigate('/list/def')
    expect(holders()).toEqual([s.rowTitle(1)])
    await settle()
    await settle()
    expect(holders()).toEqual([])
  })
})
