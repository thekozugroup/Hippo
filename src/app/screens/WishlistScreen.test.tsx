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
  // (The categories are read apart from the wishes, and can come a moment after them.)
  await screen.findByRole('button', { name: 'Kitchen' })
}

const countLine = () => screen.getAllByRole('status').find((n) => n.classList.contains('sr-only') && n.closest('main'))

describe('the category row with no categories yet', () => {
  it('offers the way to add some, and no "All categories" with nothing to choose between', async () => {
    const core = createCore({ dbName: `wishlist-${Math.random()}`, transport: new MemoryTransport() })
    await setOnboarding(core.db, { status: 'completed', step: 0, answers: {}, updatedAt: core.now() })
    await createItem(core.db, { title: 'Kite' })
    window.location.hash = '#/wishlist'
    render(<App core={core} />)
    await screen.findByText('Kite')
    const row = screen.getByRole('group', { name: 'Category' })
    await waitFor(() => expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Add categories']))
  })
})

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
    // The list is behind the sheet, so the button that closes it says what is left.
    await user.click(within(sheet).getByRole('button', { name: 'Show 0 wishes' }))
    // The choice shows on the control and as a chip on the screen, in its own group: it is not a category,
    // and it is a plain button that says what a press does.
    expect(screen.getByRole('button', { name: 'Sort and filter, 1 choice on' })).toBeInTheDocument()
    const on = within(screen.getByRole('group', { name: 'Sort and filters on' })).getByRole('button', { name: 'Remove filter: Would love' })
    expect(on).toHaveTextContent('Would love')
    expect(on).not.toHaveAttribute('aria-pressed')
    expect(within(screen.getByRole('group', { name: 'Category' })).queryByRole('button', { name: /Would love/ })).toBeNull()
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
    await user.click(within(sheet).getByRole('button', { name: 'Show 0 wishes' }))
    const chip = screen.getByRole('button', { name: 'Remove filter: Nice to have' })
    chip.focus()
    await user.keyboard('{Enter}')
    // The chip is gone, its group with it, and focus is on the control that holds the choice: not lost to the page.
    expect(screen.queryByRole('group', { name: 'Sort and filters on' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sort and filter' })).toHaveFocus()
  })

  it('keeps the choices that are on in their own group under the categories, never in the row that scrolls', async () => {
    const user = userEvent.setup()
    await openWishlist()
    await user.click(screen.getByRole('button', { name: 'Sort and filter' }))
    const sheet = await screen.findByRole('dialog', { name: 'Sort and filter' })
    await user.click(within(sheet).getByRole('button', { name: 'Would love' }))
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Sort' }), 'oldest')
    await user.click(within(sheet).getByRole('button', { name: 'Show 1 wish' }))
    const group = screen.getByRole('group', { name: 'Sort and filters on' })
    expect(within(group).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Remove filter: Would love', 'Remove sort: Oldest first'])
    expect(group).toHaveClass('wishlist-bar__choices')
    expect(group.closest('.wishlist-bar__row')).toBeNull()
    // The categories and the one control stay where they were, in the row above.
    const row = group.parentElement!.querySelector('.wishlist-bar__row')!
    expect(within(row as HTMLElement).getByRole('button', { name: 'Sort and filter, 2 choices on' })).toBeInTheDocument()
    expect(within(row as HTMLElement).getByRole('button', { name: 'Kitchen' })).toBeInTheDocument()
  })

  it('says which filters left nothing to show, and "Clear filters" leaves focus on the Sort and filter control', async () => {
    const user = userEvent.setup()
    await openWishlist()
    const wishes = () => screen.getByRole('region', { name: 'Wishes' })
    await user.click(screen.getByRole('button', { name: 'Sort and filter' }))
    const sheet = await screen.findByRole('dialog', { name: 'Sort and filter' })
    await user.click(within(sheet).getByRole('button', { name: 'Nice to have' }))
    await user.click(within(sheet).getByRole('button', { name: 'Show 0 wishes' }))
    expect(within(wishes()).getByText('No wishes marked “Nice to have”.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Kitchen' }))
    expect(within(wishes()).getByText('No wishes fit both filters.')).toBeInTheDocument()
    await user.click(within(wishes()).getByRole('button', { name: 'Clear filters' }))
    expect(within(wishes()).getAllByRole('link')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Sort and filter' })).toHaveFocus()
  })

  it('shows a changed order as a chip too, and one press puts the usual order back', async () => {
    const user = userEvent.setup()
    await openWishlist()
    const titles = () => within(screen.getByRole('region', { name: 'Wishes' })).getAllByRole('link').map((a) => a.textContent)
    const usual = titles()
    await user.click(screen.getByRole('button', { name: 'Sort and filter' }))
    const sheet = await screen.findByRole('dialog', { name: 'Sort and filter' })
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Sort' }), 'oldest')
    await user.click(within(sheet).getByRole('button', { name: 'Show 3 wishes' }))
    expect(screen.getByRole('button', { name: 'Sort and filter, 1 choice on' })).toBeInTheDocument()
    expect(titles()).not.toEqual(usual)
    await user.click(screen.getByRole('button', { name: 'Remove sort: Oldest first' }))
    expect(titles()).toEqual(usual)
    expect(screen.getByRole('button', { name: 'Sort and filter' })).toHaveFocus()
  })

  it('opens the categories from the sheet, and closing them puts focus on the Sort and filter control', async () => {
    const user = userEvent.setup()
    await openWishlist()
    await user.click(screen.getByRole('button', { name: 'Sort and filter' }))
    const sheet = await screen.findByRole('dialog', { name: 'Sort and filter' })
    await user.click(within(sheet).getByRole('button', { name: 'Edit categories' }))
    const cats = await screen.findByRole('dialog', { name: /categories/i })
    await waitFor(() => expect(sheet).not.toHaveAttribute('open'))
    await user.click(within(cats).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sort and filter' })).toHaveFocus())
  })
})
