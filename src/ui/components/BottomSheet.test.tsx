import { useState } from 'react'
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BottomSheet } from './BottomSheet.tsx'

// jsdom does not implement <dialog> methods; model the parts we rely on.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Claim
      </button>
      <BottomSheet
        open={open}
        title="Claim this gift"
        description="Cast iron pan"
        onClose={() => {
          setOpen(false)
          onClose?.()
        }}
      >
        <label>
          Your name
          <input />
        </label>
        <button type="button">Confirm</button>
      </BottomSheet>
    </>
  )
}

describe('BottomSheet', () => {
  it('is closed by default and has no dialog in the accessibility tree', () => {
    render(<Harness />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('opens as a named, described dialog and moves focus inside', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Claim' }))
    const dialog = screen.getByRole('dialog', { name: 'Claim this gift' })
    expect(dialog).toHaveAccessibleDescription('Cast iron pan')
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(screen.getByRole('textbox', { name: 'Your name' })).toHaveFocus()
  })

  describe('where focus lands on opening', () => {
    /**
     * The sheet with a plain button first, or a text field first, opened by a control held as
     * pressed or as reached by keyboard. `ring` is whether that control shows a focus ring while it
     * has focus (by default, as the browser would for that input), and `focused` whether it takes
     * focus at all (a pressed button does not in Safari).
     */
    function open(first: 'button' | 'field', how: 'press' | 'keyboard', { ring = how === 'keyboard', focused = true } = {}) {
      function Sheet() {
        const [on, setOn] = useState(false)
        return (
          <>
            <button type="button" onClick={() => setOn(true)}>
              Open
            </button>
            <BottomSheet open={on} title="Take it back" onClose={() => setOn(false)}>
              {first === 'field' ? <input aria-label="Amount" /> : null}
              <button type="button">Confirm</button>
            </BottomSheet>
          </>
        )
      }
      render(<Sheet />)
      const opener = screen.getByRole('button', { name: 'Open' })
      const matches = opener.matches.bind(opener)
      // A pressed control holds focus without a focus ring; one reached by keyboard has the ring,
      // for as long as it has focus.
      vi.spyOn(opener, 'matches').mockImplementation((selector: string) =>
        selector === ':focus-visible' ? ring && document.activeElement === opener : matches(selector),
      )
      // A browser moves focus into the dialog as it opens (to the title, the first thing that can take it).
      const showModal = HTMLDialogElement.prototype.showModal
      HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
        HTMLDialogElement.prototype.showModal = showModal
        showModal.call(this)
        this.querySelector<HTMLElement>('[tabindex="-1"]')?.focus()
      }
      if (focused) opener.focus()
      // The last input before the click says how the control was used.
      if (how === 'press') fireEvent.pointerDown(opener)
      else fireEvent.keyDown(opener, { key: 'Enter' })
      fireEvent.click(opener)
    }

    it('opened by a press: the title takes focus, so no ring points at a button nobody chose', () => {
      open('button', 'press')
      expect(screen.getByRole('heading', { name: 'Take it back' })).toHaveFocus()
    })

    it('opened from the keyboard: the first control takes focus', () => {
      open('button', 'keyboard')
      expect(screen.getByRole('button', { name: 'Confirm' })).toHaveFocus()
    })

    it('goes by the last input, not by the ring: a press on a control that still shows one from the keyboard', () => {
      open('button', 'press', { ring: true })
      expect(screen.getByRole('heading', { name: 'Take it back' })).toHaveFocus()
    })

    it('goes by the last input where a pressed control never takes focus', () => {
      open('button', 'press', { focused: false })
      expect(screen.getByRole('heading', { name: 'Take it back' })).toHaveFocus()
    })

    it('goes by the last input: a key on a control that was focused by a press and shows no ring', () => {
      open('button', 'keyboard', { ring: false })
      expect(screen.getByRole('button', { name: 'Confirm' })).toHaveFocus()
    })

    it('a text field takes focus either way, so typing can start', () => {
      open('field', 'press')
      expect(screen.getByRole('textbox', { name: 'Amount' })).toHaveFocus()
    })
  })

  it('closes with the close button and returns focus to the trigger', async () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    const trigger = screen.getByRole('button', { name: 'Claim' })
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('closes on Escape (the dialog cancel event)', async () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Claim' }))
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes on a click on the backdrop but not on the content', async () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Claim' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('dialog'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  describe('pulling the sheet by its header (phones)', () => {
    const media = (wide: boolean, reduced: boolean) => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('min-width') ? wide : q.includes('reduce') ? reduced : false, media: q, addEventListener() {}, removeEventListener() {} }))
    }
    afterEach(() => vi.unstubAllGlobals())

    async function openSheet(onClose = vi.fn()) {
      render(<Harness onClose={onClose} />)
      await userEvent.click(screen.getByRole('button', { name: 'Claim' }))
      const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Claim this gift' })
      Object.defineProperty(dialog, 'offsetHeight', { configurable: true, value: 400 })
      const head = dialog.querySelector<HTMLElement>('.bottom-sheet__head')!
      return { dialog, head, onClose }
    }
    // Events carry their own times, so a test decides how fast the finger moved (100 ms a step unless said).
    let clock = 1000
    const at = (el: HTMLElement, type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', clientY: number, ms: number) => {
      clock += ms
      const ev = createEvent[type](el, { pointerId: 1, isPrimary: true, button: 0, clientY })
      Object.defineProperty(ev, 'timeStamp', { value: clock })
      fireEvent(el, ev)
    }
    const pull = (head: HTMLElement, to: number, release = true, stepMs = 100) => {
      at(head, 'pointerDown', 100, stepMs)
      at(head, 'pointerMove', 100 + to / 2, stepMs)
      at(head, 'pointerMove', 100 + to, stepMs)
      if (release) at(head, 'pointerUp', 100 + to, stepMs)
    }

    it('follows the finger down and closes when let go past a quarter of its height', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      pull(head, 140, false)
      expect(dialog.style.transform).toBe('translateY(140px)')
      expect(dialog).toHaveAttribute('data-dragging')
      at(head, 'pointerUp', 240, 100)
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(dialog).not.toHaveAttribute('open')
      // Nothing from the drag is left on the closed dialog.
      expect(dialog.style.transform).toBe('')
      expect(dialog).not.toHaveAttribute('data-dragging')
    })

    it('springs back when let go short of that, and stays open', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      pull(head, 40)
      expect(onClose).not.toHaveBeenCalled()
      expect(dialog).toHaveAttribute('open')
      expect(dialog.style.transform).toBe('')
      expect(dialog).toHaveAttribute('data-settling')
    })

    it('closes on a quick flick down, even a short one', async () => {
      media(false, false)
      const { head, onClose } = await openSheet()
      pull(head, 60, true, 10)
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('gives only a little when pulled up, however far the finger goes', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      pull(head, -600, false)
      const moved = Number(/translateY\((-?[\d.]+)px\)/.exec(dialog.style.transform)?.[1])
      expect(moved).toBeLessThan(0)
      expect(moved).toBeGreaterThan(-48)
      at(head, 'pointerUp', -500, 100)
      expect(onClose).not.toHaveBeenCalled()
    })

    it('treats a press without movement as a tap, and leaves the close button alone', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      pull(head, 2)
      expect(dialog.style.transform).toBe('')
      expect(dialog).not.toHaveAttribute('data-settling')
      // A drag that starts on the close button is not a drag.
      const close = screen.getByRole('button', { name: 'Close' })
      at(close, 'pointerDown', 100, 100)
      at(close, 'pointerMove', 300, 100)
      expect(dialog.style.transform).toBe('')
      expect(onClose).not.toHaveBeenCalled()
    })

    it('does not move on wide windows or under reduced motion', async () => {
      media(true, false)
      const wide = await openSheet()
      pull(wide.head, 200)
      expect(wide.onClose).not.toHaveBeenCalled()
      expect(wide.dialog.style.transform).toBe('')
      cleanup()
      media(false, true)
      const reduced = await openSheet()
      pull(reduced.head, 200)
      expect(reduced.onClose).not.toHaveBeenCalled()
    })

    it('does not count an old flick: a fast pull, a rest, then letting go leaves the sheet open', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      // 60px in 20 ms is a flick; three seconds of holding still is not.
      pull(head, 60, false, 10)
      at(head, 'pointerUp', 160, 3000)
      expect(onClose).not.toHaveBeenCalled()
      expect(dialog).toHaveAttribute('open')
      expect(dialog).toHaveAttribute('data-settling')
    })

    it('a sheet closed by the app during a pull ignores the rest of that gesture', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      const release = vi.fn()
      head.releasePointerCapture = release
      pull(head, 60, false)
      expect(dialog).toHaveAttribute('data-dragging')
      // Escape closes it while the finger is still down.
      fireEvent(dialog, new Event('cancel', { cancelable: true }))
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(dialog).not.toHaveAttribute('open')
      expect(release).toHaveBeenCalledWith(1)
      expect(dialog.style.transform).toBe('')
      at(head, 'pointerMove', 300, 100)
      at(head, 'pointerUp', 300, 100)
      expect(dialog.style.transform).toBe('')
      expect(dialog).not.toHaveAttribute('data-dragging')
      expect(dialog).not.toHaveAttribute('data-settling')
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('losing the pointer (the browser takes the gesture) springs the sheet back without closing', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      pull(head, 300, false)
      const ev = createEvent.lostPointerCapture(head, { pointerId: 1, isPrimary: true, clientY: 400 })
      fireEvent(head, ev)
      expect(onClose).not.toHaveBeenCalled()
      expect(dialog.style.transform).toBe('')
      expect(dialog).toHaveAttribute('data-settling')
    })

    it('a cancelled gesture never closes the sheet', async () => {
      media(false, false)
      const { dialog, head, onClose } = await openSheet()
      pull(head, 300, false)
      at(head, 'pointerCancel', 400, 100)
      expect(onClose).not.toHaveBeenCalled()
      expect(dialog.style.transform).toBe('')
    })
  })
})
