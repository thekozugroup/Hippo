import { leaveGhost } from './ghost.ts'

let fades: { el: Element; frames: Keyframe[]; finish: () => void }[] = []

beforeEach(() => {
  vi.useFakeTimers()
  fades = []
  document.body.innerHTML = ''
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    let finish = () => {}
    const finished = new Promise<void>((resolve) => (finish = resolve))
    fades.push({ el: this, frames, finish })
    return { finished } as never
  } as never
  window.matchMedia = ((q: string) => ({ matches: false, media: q })) as never
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (Element.prototype as { animate?: unknown }).animate
  delete (window as { matchMedia?: unknown }).matchMedia
})

/** A sheet with a link's box in it, seen at `top` in the window. */
function page(top: number): HTMLElement {
  document.body.innerHTML = `<div class="sheet"><section><div class="app-stack motion-unfold" id="box"><label for="link">Link</label><input id="link" name="link" readonly value="https://example.org/#/l/abc"><p role="status" data-link-result="own">Sent.</p></div></section></div>`
  const box = document.querySelector<HTMLElement>('#box')!
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    // The copy is drawn where its own `top` and `left` put it.
    if (this.classList.contains('ghost')) return new DOMRect(Number.parseFloat(this.style.left), Number.parseFloat(this.style.top), 358, 315)
    return this === box ? new DOMRect(16, top, 358, 315) : new DOMRect(0, 0, 0, 0)
  })
  return box
}

describe('leaveGhost', () => {
  it('leaves a copy where the part was seen, among the sheet\'s parts, that cannot be used or read, and fades it out', async () => {
    const box = page(120)
    leaveGhost(box)
    box.remove()
    const ghost = document.querySelector<HTMLElement>('.ghost')!
    expect(ghost.parentElement).toBe(document.querySelector('.sheet'))
    expect(ghost.style.top).toBe('120px')
    expect(ghost.style.left).toBe('16px')
    expect(ghost.style.width).toBe('358px')
    expect(ghost.style.height).toBe('315px')
    expect(ghost.hasAttribute('inert')).toBe(true)
    expect(ghost).toHaveAttribute('aria-hidden', 'true')
    expect(ghost).toHaveTextContent('Sent.')
    // Nothing in it has an id, a name or a live region of its own.
    expect(ghost.id).toBe('')
    expect(ghost.querySelector('[id], [name], [for], [role], [aria-live]')).toBeNull()
    expect(fades).toHaveLength(1)
    expect(fades[0]?.el).toBe(ghost)
    expect(fades[0]?.frames).toEqual([{ opacity: 1 }, { opacity: 0 }])
    fades[0]?.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(document.querySelector('.ghost')).toBeNull()
  })

  it('the copy goes after the fade\'s time also where the end of the fade is not reported', () => {
    leaveGhost(page(120))
    expect(document.querySelector('.ghost')).not.toBeNull()
    vi.advanceTimersByTime(400)
    expect(document.querySelector('.ghost')).toBeNull()
  })

  it('leaves nothing for a part that is not in the window, or where motion is off', () => {
    leaveGhost(page(-400))
    leaveGhost(page(900))
    expect(document.querySelector('.ghost')).toBeNull()
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as never
    leaveGhost(page(120))
    expect(document.querySelector('.ghost')).toBeNull()
    expect(fades).toHaveLength(0)
  })

  it('where "fixed" starts from another corner than the window\'s, the copy is put where the part was all the same', () => {
    const box = page(120)
    // Something above it has a transform: the copy is drawn 30 lower and 10 further right than asked.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('ghost')) return new DOMRect(Number.parseFloat(this.style.left) + 10, Number.parseFloat(this.style.top) + 30, 358, 315)
      return this === box ? new DOMRect(16, 120, 358, 315) : new DOMRect(0, 0, 0, 0)
    })
    leaveGhost(box)
    const ghost = document.querySelector<HTMLElement>('.ghost')!
    expect(ghost.style.top).toBe('90px')
    expect(ghost.style.left).toBe('6px')
  })
})
