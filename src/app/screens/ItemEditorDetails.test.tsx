import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createCore, createItem, MemoryTransport, type Core } from '../../core/index.ts'
import { App } from '../App.tsx'
import { clearCaptureDraft, handleStartupCapture } from '../core/capture.ts'

function testCore(): Core {
  return createCore({ dbName: `details-${Math.random()}`, transport: new MemoryTransport() })
}

async function openAt(core: Core, hash: string, heading: string) {
  window.location.hash = hash
  const view = render(<App core={core} />)
  await screen.findByRole('heading', { level: 1, name: heading })
  return view
}

/** The "More details" button, and whether the part it opens is open. */
const more = () => screen.getByRole('button', { name: 'More details' })
const isOpen = () => more().getAttribute('aria-expanded') === 'true'
/** The part it opens. */
const body = () => document.getElementById(more().getAttribute('aria-controls') ?? '') as HTMLElement
const preview = () => document.querySelector('.item-form .thumb')

describe('wish form: More details', () => {
  beforeEach(() => {
    window.location.hash = '#/'
    clearCaptureDraft()
  })

  it('keeps how many, chipping in, notes and the picture link behind a closed "More details" on a new wish', async () => {
    const user = userEvent.setup()
    await openAt(testCore(), '#/item/new', 'Add a wish')
    expect(isOpen()).toBe(false)
    // Closed, the part is there for the button that names it, hidden and empty.
    expect(body()).toHaveAttribute('hidden')
    expect(screen.queryByRole('spinbutton', { name: 'How many?' })).toBeNull()
    await user.click(more())
    expect(isOpen()).toBe(true)
    const details = body()
    for (const field of [
      screen.getByRole('spinbutton', { name: 'How many?' }),
      screen.getByRole('switch', { name: 'Let friends chip in' }),
      screen.getByRole('textbox', { name: 'Notes' }),
      screen.getByRole('textbox', { name: 'Picture link' }),
    ]) {
      expect(details).toContainElement(field)
    }
    // The main fields stay outside it.
    for (const field of [
      screen.getByRole('textbox', { name: 'Shop link' }),
      screen.getByRole('textbox', { name: 'Name' }),
      screen.getByRole('textbox', { name: 'Price' }),
      screen.getByRole('radiogroup', { name: 'How much do you want it?' }),
      screen.getByRole('group', { name: 'Categories' }),
    ]) {
      expect(details).not.toContainElement(field)
    }
  })

  it('opens by itself for a wish that has any of those details', async () => {
    const core = testCore()
    const plain = await createItem(core.db, { title: 'Kite' })
    const noted = await createItem(core.db, { title: 'Teapot', notes: 'Blue' })
    const view = await openAt(core, `#/item/${plain.id}`, 'Edit wish')
    expect(isOpen()).toBe(false)
    view.unmount()
    await openAt(core, `#/item/${noted.id}`, 'Edit wish')
    expect(isOpen()).toBe(true)
  })

  it('opens by itself for a shared page that brought a picture', async () => {
    handleStartupCapture(
      { search: `?title=Lamp&image=${encodeURIComponent('https://img.example/lamp.jpg')}`, href: 'http://localhost/?x', hash: '' } as Location,
      { replaceState: () => undefined } as unknown as History,
    )
    await openAt(testCore(), '#/item/new', 'Add a wish')
    expect(isOpen()).toBe(true)
    expect(screen.getByRole('textbox', { name: 'Picture link' })).toHaveValue('https://img.example/lamp.jpg')
  })

  it('opens to show a field that needs fixing', async () => {
    const user = userEvent.setup()
    await openAt(testCore(), '#/item/new', 'Add a wish')
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Kite')
    // Closed again by hand with a bad picture link in it.
    await user.click(more())
    await user.type(screen.getByRole('textbox', { name: 'Picture link' }), 'not a link')
    // (A picture link is a detail: the part stays open by itself for it, and is closed by hand.)
    await user.click(more())
    await waitFor(() => expect(isOpen()).toBe(false))
    await user.click(screen.getByRole('button', { name: 'Add to wishlist' }))
    await waitFor(() => expect(isOpen()).toBe(true))
    expect(await screen.findByText('Use an image address that starts with https://')).toBeInTheDocument()
  })

  it('shows the preview tile only once there is a name or a picture', async () => {
    const user = userEvent.setup()
    await openAt(testCore(), '#/item/new', 'Add a wish')
    // (The tile is with the picture link, under "More details".)
    await user.click(more())
    expect(preview()).toBeNull()
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Kite')
    expect(preview()).not.toBeNull()
    expect(preview()).toHaveTextContent('K')
    await user.clear(screen.getByRole('textbox', { name: 'Name' }))
    expect(preview()).toBeNull()
  })
})
