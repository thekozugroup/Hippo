// The owner's name, saved in Settings while no sync server takes it: one toast says that the
// name is saved and that it is not sent yet, and not that friends see it.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createCore, createSharedList, getSettings, MemoryTransport, publishList, setOwnerName } from '../core/index.ts'
import { App } from './App.tsx'

const toasts = () => [...document.querySelectorAll('.toast:not(.is-leaving) .toast__message')].map((t) => t.textContent)

async function settingsWithSharedList(name?: string) {
  const transport = new MemoryTransport()
  const core = createCore({ dbName: `settings-name-${Math.random()}`, transport })
  const list = await createSharedList(core, { name: 'Birthday' })
  if (name) await setOwnerName(core.db, name)
  await publishList(core, list.id)
  window.location.hash = '#/settings'
  render(<App core={core} />)
  const field = await screen.findByRole('textbox', { name: 'First name or nickname' })
  return { core, transport, field }
}

describe('the owner\'s name in Settings, with a shared list', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('sent: says what friends see', async () => {
    const { core, field } = await settingsWithSharedList()
    fireEvent.change(field, { target: { value: 'Sam' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() => expect(toasts()).toEqual(['Saved. Friends see \u201cSam\u2019s list\u201d.']))
    expect((await getSettings(core.db)).ownerName).toBe('Sam')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(toasts()).toEqual(['Saved. Friends see \u201cSam\u2019s list\u201d.'])
  })

  it('not sent: one toast says the name is saved and not sent yet', async () => {
    const { transport, field } = await settingsWithSharedList()
    transport.offline = true
    fireEvent.change(field, { target: { value: 'Sam' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() => expect(toasts()).toEqual(['Name saved. Not sent to friends yet. Hippo keeps trying.']), { timeout: 12_000 })
  }, 20_000)

  it('removed and not sent: says so in one toast', async () => {
    const { transport, field } = await settingsWithSharedList('Sam')
    await waitFor(() => expect(field).toHaveValue('Sam'))
    transport.offline = true
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() => expect(toasts()).toEqual(['Name removed. Not sent to friends yet. Hippo keeps trying.']), { timeout: 12_000 })
  }, 20_000)
})
