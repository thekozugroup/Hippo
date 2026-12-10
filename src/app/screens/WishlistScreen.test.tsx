import { render, screen, waitFor } from '@testing-library/react'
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
    await user.click(screen.getByRole('button', { name: 'Would love' }))
    await waitFor(() => expect(line).toHaveTextContent('0 wishes shown'))
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(line).toHaveTextContent('3 wishes shown'))

    // A sort keeps the count, but the line still changes, so it is said again.
    const before = line?.textContent
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'newest')
    await waitFor(() => expect(line?.textContent).not.toBe(before))
    expect(line).toHaveTextContent('3 wishes shown')
  })
})
