import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Button, LinkButton } from './Button.tsx'

describe('Button', () => {
  it('fires onClick and defaults to type=button', async () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick}>Add</Button>)
    const btn = screen.getByRole('button', { name: 'Add' })
    expect(btn).toHaveAttribute('type', 'button')
    await userEvent.click(btn)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('ignores clicks while loading, keeps focus and announces busy', async () => {
    const onClick = vi.fn()
    render(
      <Button loading onClick={onClick}>
        Save
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Save' })
    expect(btn).toHaveAttribute('aria-busy', 'true')
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).not.toBeDisabled()
    btn.focus()
    await userEvent.click(btn)
    await userEvent.keyboard('{Enter}')
    expect(onClick).not.toHaveBeenCalled()
    expect(btn).toHaveFocus()
  })

  it('is natively disabled when disabled', async () => {
    const onClick = vi.fn()
    render(
      <Button disabled onClick={onClick}>
        Share
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Share' })
    expect(btn).toBeDisabled()
    await userEvent.click(btn)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('hides the icon from assistive tech and applies the variant class', () => {
    render(
      <Button variant="primary" size="md" icon={<svg data-testid="icon" />}>
        Go
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Go' })
    expect(btn).toHaveClass('btn--primary', 'btn--md')
    expect(screen.getByTestId('icon').closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it('shows the spinner inside the icon slot, next to the icon, while loading', () => {
    render(
      <Button loading icon={<svg data-testid="icon" />}>
        Save
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Save' })
    const slot = btn.querySelector('.btn__icon')
    expect(slot).not.toBeNull()
    expect(slot?.querySelector('.btn__spinner')).not.toBeNull()
    expect(slot).toContainElement(screen.getByTestId('icon'))
    expect(btn.querySelectorAll('.btn__spinner')).toHaveLength(1)
    expect(btn).toHaveAttribute('aria-busy', 'true')
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).not.toBeDisabled()
  })

  it('shows no spinner for an icon button that is not loading', () => {
    render(<Button icon={<svg />}>Save</Button>)
    expect(screen.getByRole('button', { name: 'Save' }).querySelector('.btn__spinner')).toBeNull()
  })

  it('shows the spinner outside any icon slot when loading without an icon', () => {
    render(<Button loading>Save</Button>)
    const btn = screen.getByRole('button', { name: 'Save' })
    const spinner = btn.querySelector('.btn__spinner')
    expect(spinner).not.toBeNull()
    expect(spinner?.closest('.btn__icon')).toBeNull()
    expect(btn.querySelector('.btn__icon')).toBeNull()
    expect(spinner).toHaveAttribute('aria-hidden', 'true')
    expect(btn).toHaveAttribute('aria-busy', 'true')
  })
})

describe('LinkButton', () => {
  it('renders a link with the href', () => {
    render(<LinkButton href="#/lists">Lists</LinkButton>)
    expect(screen.getByRole('link', { name: 'Lists' })).toHaveAttribute('href', '#/lists')
  })
})
