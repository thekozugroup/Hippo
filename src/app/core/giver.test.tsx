import { render, screen } from '@testing-library/react'
import { addGuestListFromLink, buildShareLink, createCore, createItem, createSharedList, MemoryTransport, publishList } from '../../core/index.ts'
import { App } from '../App.tsx'

describe('a list shared with me whose loading fails after it opened', () => {
  it('stays on the list and shows the connection banner, not "Something went wrong"', async () => {
    const transport = new MemoryTransport()
    const owner = createCore({ dbName: `giver-owner-${Math.random()}`, transport })
    const lamp = await createItem(owner.db, { title: 'Lamp' })
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: [lamp.id] })
    await publishList(owner, list.id)
    const guest = createCore({ dbName: `giver-guest-${Math.random()}`, transport: new MemoryTransport({ network: transport.network }) })
    const g = await addGuestListFromLink(guest, buildShareLink(list, 'https://hippo.example/app/'))

    // Reading this device's saved copy of the list fails once the list is open.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    guest.db.events.where = (() => {
      throw new Error('disk error')
    }) as typeof guest.db.events.where

    window.location.hash = `#/g/${g.topic}`
    render(<App core={guest} />)
    expect(await screen.findByText('Hippo cannot reach its sync servers')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'List not available' })).toBeNull()
    expect(screen.queryByText(/Something went wrong/)).toBeNull()
    expect(warn).toHaveBeenCalledWith('Hippo: the list did not finish loading', expect.any(Error))
    warn.mockRestore()
  })
})
