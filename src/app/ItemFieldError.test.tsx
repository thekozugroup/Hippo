// A wish form that is sent with a field to fix: the field takes focus, and its whole part
// (label, control and the words that say what is wrong) is brought into the window, unless all
// of it already shows above the toast.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createCore, createSharedList, MemoryTransport } from '../core/index.ts'
import { clearCaptureDraft } from './core/capture.ts'
import { App } from './App.tsx'

/** Where the field's part and the toast are drawn (jsdom draws nothing: every box is empty). */
function drawn(field: { top: number; bottom: number }, toast: { top: number; height: number } | null) {
  const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 300, x: 0, y: top, width: 300, height: bottom - top, toJSON: () => ({}) }) as DOMRect
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('field')) return box(field.top, field.bottom)
    if (this.classList.contains('toast-region') && toast) return box(toast.top, toast.top + toast.height)
    return box(0, 0)
  })
}

async function sentEmpty(): Promise<{ part: HTMLElement; moved: ReturnType<typeof vi.fn> }> {
  const moved = vi.fn()
  Element.prototype.scrollIntoView = moved
  const core = createCore({ dbName: `item-field-error-${Math.random()}`, transport: new MemoryTransport() })
  window.location.hash = '#/item/new'
  render(<App core={core} />)
  await screen.findByRole('heading', { level: 1, name: 'Add a wish' })
  fireEvent.click(screen.getByRole('button', { name: 'Add to wishlist' }))
  const name = screen.getByRole('textbox', { name: 'Name' })
  await waitFor(() => expect(name).toHaveFocus())
  expect(name).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Give this wish a name.')).toBeInTheDocument()
  // The field says what is wrong: the words that it needs checking are said, and no toast sits over the form.
  expect(document.querySelector('[data-notify-quiet]')).toHaveTextContent('Please check one field.')
  expect(document.querySelector('.toast:not(.is-leaving) .toast__message')?.textContent ?? '').toBe('')
  return { part: name.closest<HTMLElement>('.field')!, moved }
}

describe('a new list sent with no name', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('the field takes focus and its whole part is brought into the window, as on the wish form', async () => {
    drawn({ top: -20, bottom: 70 }, null)
    const moved = vi.fn()
    Element.prototype.scrollIntoView = moved
    const core = createCore({ dbName: `list-field-error-${Math.random()}`, transport: new MemoryTransport() })
    window.location.hash = '#/list/new'
    render(<App core={core} />)
    const name = await screen.findByRole('textbox', { name: 'List name' })
    fireEvent.change(name, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create list' }))
    await waitFor(() => expect(name).toHaveFocus())
    expect(name).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(moved).toHaveBeenCalledTimes(1))
    expect(moved.mock.contexts[0]).toBe(name.closest('.field'))
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))
  })
})

describe('a list\'s details saved with no name', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('the field takes focus and its whole part is brought into the window', async () => {
    drawn({ top: -20, bottom: 70 }, null)
    const moved = vi.fn()
    Element.prototype.scrollIntoView = moved
    const core = createCore({ dbName: `list-details-error-${Math.random()}`, transport: new MemoryTransport() })
    const list = await createSharedList(core, { name: 'Kites', itemIds: [] })
    window.location.hash = `#/list/${list.id}`
    render(<App core={core} />)
    const name = await screen.findByDisplayValue('Kites')
    fireEvent.change(name, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }))
    await waitFor(() => expect(name).toHaveFocus())
    expect(name).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(moved).toHaveBeenCalledTimes(1))
    expect(moved.mock.contexts[0]).toBe(name.closest('.field'))
  })
})

describe('a wish form sent with a field to fix', () => {
  beforeEach(() => {
    clearCaptureDraft()
    localStorage.clear()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('leaves the page where it is when the field\'s whole part shows', async () => {
    drawn({ top: 200, bottom: 290 }, null)
    const { moved } = await sentEmpty()
    expect(moved).not.toHaveBeenCalled()
  })

  it('brings the field\'s whole part to the middle of the window when its error is below the edge', async () => {
    drawn({ top: window.innerHeight - 60, bottom: window.innerHeight + 30 }, null)
    const { part, moved } = await sentEmpty()
    expect(moved).toHaveBeenCalledTimes(1)
    expect(moved.mock.contexts[0]).toBe(part)
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))
  })

  it('brings it in when it shows, but under a toast that is showing', async () => {
    drawn({ top: 560, bottom: 650 }, { top: 620, height: 56 })
    const { part, moved } = await sentEmpty()
    expect(moved).toHaveBeenCalledTimes(1)
    expect(moved.mock.contexts[0]).toBe(part)
  })
})
