import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Checkbox } from './Checkbox.tsx'
import { Switch } from './Switch.tsx'

function Controlled() {
  const [on, setOn] = useState(false)
  return <Switch label="Show prices" checked={on} onChange={(e) => setOn(e.target.checked)} />
}

describe('Switch', () => {
  it('marks the part of its row that is pressed, as a checkbox does: a toast keeps clear of it where the row is too tall to clear', () => {
    const { container } = render(
      <>
        <Switch label="Show prices" description="Givers see costs" />
        <Checkbox label="Keep me signed in" />
      </>,
    )
    const parts = Array.from(container.querySelectorAll('[data-press-target]'))
    expect(parts.map((p) => p.className)).toEqual(['switch__track', 'checkbox__box'])
    // (Each is in the label that is the control, which is what a press is traced to.)
    for (const p of parts) expect(p.closest('label')).not.toBeNull()
  })

  it('exposes role=switch with its label as the name', () => {
    render(<Switch label="Show prices" description="Givers see costs" />)
    expect(screen.getByRole('switch', { name: /Show prices/ })).not.toBeChecked()
  })

  it('keeps the description out of the name and exposes it as a description', () => {
    render(<Switch label="Show prices" description="Givers see costs" />)
    const sw = screen.getByRole('switch', { name: 'Show prices' })
    expect(sw).toHaveAccessibleDescription('Givers see costs')
  })

  it('toggles with a click and with Space', async () => {
    render(<Controlled />)
    const sw = screen.getByRole('switch', { name: 'Show prices' })
    await userEvent.click(sw)
    expect(sw).toBeChecked()
    await userEvent.keyboard(' ')
    expect(sw).not.toBeChecked()
  })

  it('clicking the label toggles it', async () => {
    render(<Controlled />)
    await userEvent.click(screen.getByText('Show prices'))
    expect(screen.getByRole('switch')).toBeChecked()
  })

  it('does not toggle when disabled', async () => {
    const onChange = vi.fn()
    render(<Switch label="Locked" disabled onChange={onChange} />)
    await userEvent.click(screen.getByRole('switch', { name: 'Locked' }))
    expect(onChange).not.toHaveBeenCalled()
  })
})
