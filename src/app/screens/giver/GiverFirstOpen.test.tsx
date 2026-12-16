// A giver opens a link for the first time: the list comes from the sync servers event by event.
// Its name is said as soon as it is known; the wishes keep their placeholder until a server has
// sent all it holds, so the cards are first drawn whole and nothing then moves them.
import { render, screen, waitFor } from '@testing-library/react'
import { buildShareLink, createCore, createItem, createSharedList, MemoryNetwork, MemoryTransport, publishList } from '../../../core/index.ts'
import { App } from '../../App.tsx'

describe('the first open of a shared list', () => {
  it('shows the placeholder, not a part of the list, until a sync server has sent all it holds', async () => {
    const network = new MemoryNetwork()
    const owner = createCore({ dbName: `first-open-owner-${Math.random()}`, transport: new MemoryTransport({ network }) })
    const kite = await createItem(owner.db, { title: 'Kite' })
    const lamp = await createItem(owner.db, { title: 'Reading lamp' })
    const list = await createSharedList(owner, { name: 'Birthday', itemIds: [kite.id, lamp.id] })
    await publishList(owner, list.id)

    // The giver's servers send the events, and what they say after them only when the test lets them.
    const held: Array<() => void> = []
    const transport = new MemoryTransport({ network })
    const subscribe = transport.subscribe.bind(transport)
    transport.subscribe = (filter, onEvent, onEose, onStored) =>
      subscribe(
        filter,
        onEvent,
        (info) => held.push(() => onEose?.(info)),
        () => held.push(() => onStored?.()),
      )
    const giver = createCore({ dbName: `first-open-giver-${Math.random()}`, transport })
    window.location.hash = new URL(buildShareLink(list, 'https://hippo.example/app/')).hash
    render(<App core={giver} />)

    // The name is there as soon as it is known.
    await screen.findByRole('heading', { level: 1, name: 'Birthday' })
    await waitFor(() => expect(held.length).toBeGreaterThanOrEqual(2))
    // The wishes are not: what has come may be part of the list.
    expect(screen.getByLabelText('Loading the list')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Wishes' })).toBeNull()
    expect(screen.queryByText('Kite')).toBeNull()
    expect(screen.queryByLabelText('How this works')).toBeNull()
    // What stands under the list waits as the placeholder does, and is not alone on the page.
    const footer = screen.getByLabelText('About this list')
    expect(footer).toHaveClass('giver-footer--waits')

    // One server has sent all it holds: the list is drawn whole, with what stands above it.
    held[0]?.()
    await screen.findByRole('heading', { name: 'Wishes' })
    expect(screen.getByText('Kite')).toBeInTheDocument()
    expect(screen.getByText('Reading lamp')).toBeInTheDocument()
    expect(screen.getByLabelText('How this works')).toBeInTheDocument()
    expect(screen.queryByLabelText('Loading the list')).toBeNull()
    expect(screen.getByLabelText('About this list')).not.toHaveClass('giver-footer--waits')
  })
})
