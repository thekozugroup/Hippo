import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createCategory, createCore, createItem, MemoryTransport, setOnboarding } from '../../core/index.ts'
import { App } from '../App.tsx'

async function openWishlist() {
  const core = createCore({ dbName: `wishlist-${Math.random()}`, transport: new MemoryTransport() })
  await setOnboarding(core.db, { status: 'completed', step: 0, answers: {}, updatedAt: core.now() })
  const kitchen = await createCategory(core.db, 'Kitchen')
  await createItem(core.db, { title: 'Teapot', categoryIds: [kitchen.id] })
  await createItem(core.db, { title: 'Kettle', categoryIds: [kitchen.id] })
  await createItem(core.db, { title: 'Kite', importance: 'love' })
  window.location.hash = '#/wishlist'
  render(<App core={core} />)
  await screen.findByRole('heading', { level: 1, name: 'Wishlist' })
  await screen.findByText('Kite')
}

const countLine = () => screen.getAllByRole('status').find((n) => n.classList.contains('sr-only') && n.closest('main'))

describe('wishlist count for screen readers', () => {
  it('is silent when the screen opens, and says how many wishes are shown after a filter or sort change', async () => {
    const user = userEvent.setup()
    await openWishlist()
    const line = countLine()
    expect(line).toBeDefined()
    expect(line).toHaveTextContent(/^$/)
    // The list itself is no longer one big live region.
    expect(screen.getByRole('region', { name: 'Wishes' })).not.toHaveAttribute('aria-live')

    await user.click(screen.getByRole('button', { name: 'Kitchen' }))
    await waitFor(() => expect(line).toHaveTextContent('2 wishes shown'))
    // Importance, order and archived wishes share one control; a choice applies at once.
    await user.click(screen.getByRole('button', { name: 'Sort and filter' }))
    const sheet = await screen.findByRole('dialog', { name: 'Sort and filter' })
    await user.click(within(sheet).getByRole('button', { name: 'Would love' }))
    await waitFor(() => expect(line).toHaveTextContent('0 wishes shown'))
    await user.click(within(sheet).getByRole('button', { name: 'Done' }))
    // The choice shows on the control and as a chip on the screen.
    expect(screen.getByRole('button', { name: 'Sort and filter (1 on)' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Category' })).getByRole('button', { name: 'Would love' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(line).toHaveTextContent('3 wishes shown'))

    // A sort keeps the count, but the line still changes, so it is said again.
    const before = line?.textContent
    await user.click(screen.getByRole('button', { name: 'Sort and filter' }))
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Sort' }), 'newest')
    await waitFor(() => expect(line?.textContent).not.toBe(before))
    expect(line).toHaveTextContent('3 wishes shown')
  })

  it('offers one Add a wish link on a phone, as a floating action, and takes a view choice off from its chip', async () => {
    const user = userEvent.setup()
    await openWishlist()
    const add = screen.getAllByRole('link', { name: 'Add a wish' })
    expect(add).toHaveLength(1)
    expect(add[0]?.closest('.screen__fab')).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'Sort and filter' }))
    const sheet = await screen.findByRole('dialog', { name: 'Sort and filter' })
    await user.click(within(sheet).getByRole('button', { name: 'Nice to have' }))
    await user.click(within(sheet).getByRole('button', { name: 'Done' }))
    const chip = within(screen.getByRole('group', { name: 'Category' })).getByRole('button', { name: 'Nice to have' })
    await user.click(chip)
    expect(screen.getByRole('button', { name: 'Sort and filter' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Category' })).queryByRole('button', { name: 'Nice to have' })).toBeNull()
  })
})
