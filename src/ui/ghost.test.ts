import { leaveGhost } from './ghost.ts'

let fades: { el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions; finish: () => void }[] = []

beforeEach(() => {
  vi.useFakeTimers()
  fades = []
  document.body.innerHTML = ''
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  Element.prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    let finish = () => {}
    const finished = new Promise<void>((resolve) => (finish = resolve))
    fades.push({ el: this, frames, options, finish })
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
  // (jsdom lays nothing out: a part is drawn unless it is `hidden`.)
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [new DOMRect()]) as unknown as DOMRectList
  })
  return box
}

/** Where parts are drawn from here on, by id: `[top, height]` in the window (the copy where it is put, 358 wide). A part's parts are drawn where it is unless they are named. */
function place(at: Record<string, [number, number]>, copyHeight = 315): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('ghost')) return new DOMRect(Number.parseFloat(this.style.left), Number.parseFloat(this.style.top), 358, copyHeight)
    const named = at[this.closest(Object.keys(at).map((id) => `#${id}`).join(', ') || '#none')?.id ?? '']
    return named ? new DOMRect(16, named[0], 358, named[1]) : new DOMRect(0, 0, 0, 0)
  })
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

  it('is put where the part was seen where the part has moved since (a part before it was taken out in the same commit)', () => {
    // The part is at 55 now: the button that was above it is gone. It was seen at 120.
    const box = page(55)
    leaveGhost(box, { top: 120 })
    box.remove()
    const ghost = document.querySelector<HTMLElement>('.ghost')!
    expect(ghost.style.top).toBe('120px')
    expect(ghost.style.left).toBe('16px')
    expect(ghost.style.height).toBe('315px')
    // And it is judged by where it was seen: a part that was seen in the window leaves a copy
    // also where it is above the window now.
    document.querySelector('.ghost')?.remove()
    const high = page(-400)
    leaveGhost(high, { top: 120 })
    expect(document.querySelector<HTMLElement>('.ghost')?.style.top).toBe('120px')
  })

  it('what takes the part\'s place in the same commit is held back while the copy goes, and fades in then; what was there before is left alone', async () => {
    const box = page(200)
    const section = box.parentElement!
    section.insertAdjacentHTML('afterbegin', '<h2 id="title">Sharing</h2><div id="note" hidden><p>Sharing is stopped.</p></div>')
    section.insertAdjacentHTML('beforeend', '<div id="result" hidden></div><div id="going" inert hidden></div><div id="closed" hidden></div>')
    leaveGhost(box)
    // The commit goes on: the box is taken out, a button is put in, and two parts that were
    // closed open (one of them is a part that is itself leaving).
    box.remove()
    section.querySelector('#note')!.removeAttribute('hidden')
    section.querySelector('#result')!.removeAttribute('hidden')
    section.querySelector('#going')!.removeAttribute('hidden')
    section.querySelector('#note')!.insertAdjacentHTML('afterend', '<button id="again">Share again</button>')
    // (All of it is drawn where the box was, and so is the heading, which was there before:
    // the page came down in the window.)
    place({ title: [200, 30], note: [200, 40], again: [250, 56], result: [320, 40], going: [380, 40] })
    await Promise.resolve()
    const ghost = document.querySelector('.ghost')!
    const late = fades.filter((f) => f.el !== ghost)
    expect(late.map((f) => f.el.id)).toEqual(['note', 'again', 'result'])
    for (const f of late) {
      expect(f.frames).toEqual([{ opacity: 0 }, { opacity: 1 }])
      // Held back (at no strength: `backwards`) for half the copy's fade.
      expect(f.options).toMatchObject({ delay: 80, duration: 180, fill: 'backwards' })
    }
    // The copy fades fast at first: it is below half strength when the others begin.
    expect(fades.find((f) => f.el === ghost)?.options).toMatchObject({ duration: 160, easing: 'ease-out' })
  })

  it('of what comes, only what is drawn where the copy is waits for it: a part that reaches past the copy is not held back as a whole', async () => {
    // A button at 200 to 256 leaves, and a link's box comes in its place: 181 to 500.
    document.body.innerHTML = '<div class="sheet"><section><h2 id="title">Sharing</h2><button id="start">Make its own link</button><div id="prices">Show prices</div></section></div>'
    const start = document.querySelector<HTMLElement>('#start')!
    const section = start.parentElement!
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      return (this.closest('[hidden]') ? [] : [new DOMRect()]) as unknown as DOMRectList
    })
    place({ start: [200, 56] }, 56)
    leaveGhost(start)
    start.remove()
    section.querySelector('#title')!.insertAdjacentHTML(
      'afterend',
      '<div id="box" class="app-stack motion-unfold"><div id="link"><div id="field"><label id="label">Link</label><div id="control"><input id="input" readonly><span id="mark"></span></div><p id="hint">Anyone with <b id="bold">this link</b> can see the list.</p></div><p id="closed" hidden>Not shown</p><button id="copy">Copy link</button></div><div id="result"><p id="sent">Sent.</p></div></div>',
    )
    // The label ends where the copy begins (it reaches 1 px into it); the field's row is under
    // the copy; the hint begins under the copy's last 12 px; the rest is clear of it.
    place({ box: [181, 319], link: [181, 250], field: [181, 130], label: [181, 20], control: [205, 44], hint: [244, 67], bold: [300, 12], copy: [320, 56], result: [440, 60], prices: [520, 56] }, 56)
    await Promise.resolve()
    const ghost = document.querySelector('.ghost')!
    const late = fades.filter((f) => f.el !== ghost)
    // The row as a whole (its parts are all under the copy), and the hint as a whole (it has
    // words of its own, though a part of it, further down, is clear of the copy): not the box, which unfolds with the page, and nothing that is clear
    // of the copy.
    expect(late.map((f) => f.el.id)).toEqual(['control', 'hint'])
    for (const f of late) expect(f.options).toMatchObject({ delay: 80, duration: 180, fill: 'backwards' })
  })

  it('a part that is held back is not held back again inside a part that is, or by a second copy in the same commit', async () => {
    document.body.innerHTML = '<div class="sheet"><section><button id="start">Share again</button><p id="said">Sharing stopped.</p></section></div>'
    const start = document.querySelector<HTMLElement>('#start')!
    const said = document.querySelector<HTMLElement>('#said')!
    const section = start.parentElement!
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      return (this.closest('[hidden]') ? [] : [new DOMRect()]) as unknown as DOMRectList
    })
    // The button's copy is at 200 to 256, the result's at 264 to 304 (both copies are drawn 56 tall here).
    place({ start: [200, 56], said: [264, 40] }, 56)
    leaveGhost(start)
    start.remove()
    leaveGhost(said)
    said.remove()
    section.insertAdjacentHTML('beforeend', '<div id="box"><div id="field"><div id="control"><input id="input" readonly></div><p id="hint">Anyone with this link can see the list.</p></div><button id="copy">Copy link</button></div>')
    // The field (row and hint) is under both copies; its row only under the first, its hint under both.
    place({ box: [181, 319], field: [181, 130], control: [205, 44], hint: [244, 67], copy: [330, 56] }, 56)
    await Promise.resolve()
    await Promise.resolve()
    const held = fades.filter((f) => !f.el.classList.contains('ghost')).map((f) => f.el.id)
    // The first copy holds the whole field back (all of its parts are under that copy); the
    // second finds the hint under it, inside a part that waits already.
    expect(held).toEqual(['field'])
  })

  it('two parts that leave copies in one commit hold what comes back once; a later copy holds it back again', async () => {
    const box = page(200)
    const section = box.parentElement!
    section.insertAdjacentHTML('beforeend', '<div class="unfold" id="result"><p>Sharing stopped.</p></div>')
    const result = section.querySelector<HTMLElement>('#result')!
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('ghost')) return new DOMRect(Number.parseFloat(this.style.left), Number.parseFloat(this.style.top), 358, 40)
      return this.id === 'next' ? new DOMRect(0, 0, 0, 0) : new DOMRect(16, 200, 358, 40)
    })
    leaveGhost(box)
    box.remove()
    leaveGhost(result, { top: 530 })
    result.remove()
    section.insertAdjacentHTML('beforeend', '<div id="came">The link</div>')
    await Promise.resolve()
    await Promise.resolve()
    const came = section.querySelector('#came')!
    expect(document.querySelectorAll('.ghost')).toHaveLength(2)
    expect(fades.filter((f) => f.el === came)).toHaveLength(1)
    // Its fade is over. It is closed, and shown again when the next part leaves beside it: it is held back again.
    fades.find((f) => f.el === came)!.finish()
    await Promise.resolve()
    await Promise.resolve()
    came.setAttribute('hidden', '')
    section.insertAdjacentHTML('beforeend', '<div id="other">Share again</div>')
    leaveGhost(section.querySelector<HTMLElement>('#other')!)
    section.querySelector('#other')!.remove()
    came.removeAttribute('hidden')
    await Promise.resolve()
    expect(fades.filter((f) => f.el === came)).toHaveLength(2)
  })

  it('where what takes the part\'s place begins lower than the part did, the copy is cut off above it; not where it begins at the same place or higher', async () => {
    const cutFor = async (replacementTop: number | null) => {
      const box = page(200)
      const section = box.parentElement!
      leaveGhost(box)
      box.remove()
      if (replacementTop !== null) {
        section.insertAdjacentHTML('beforeend', '<p id="note">Sharing is stopped.</p><button id="again">Share again</button>')
        const rect = HTMLElement.prototype.getBoundingClientRect
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
          if (this.id === 'note') return new DOMRect(16, replacementTop, 358, 40)
          if (this.id === 'again') return new DOMRect(16, replacementTop + 56, 358, 56)
          return rect.call(this)
        })
      }
      await Promise.resolve()
      return document.querySelector<HTMLElement>('.ghost')!.style.getPropertyValue('clip-path')
    }
    // The page came down by 118: the copy's top 118 would lie on what was above the part.
    expect(await cutFor(318)).toMatch(/^inset\(118px 0(px)? /)
    expect(await cutFor(200)).toBe('')
    expect(await cutFor(150)).toBe('')
    // Nothing takes its place, or what does is past the copy's end: the copy is whole.
    expect(await cutFor(null)).toBe('')
    expect(await cutFor(600)).toBe('')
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
