// A list that does not open: where its back link and button lead. On a site with an owner the lists
// page is the owner's, so a visitor goes to the start instead of being asked to sign in.
import { render, screen } from '@testing-library/react'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { createCore, MemoryTransport } from '../../../core/index.ts'
import { encodeOwnerId } from '../../../core/owner/owner-id.ts'
import { App } from '../../App.tsx'
import { OWNER_TEST_STORAGE_KEY } from '../../owner/site-owner.ts'

const MISSING_TOPIC = 'a'.repeat(64)

async function openMissingList() {
  window.location.hash = `#/g/${MISSING_TOPIC}`
  render(<App core={createCore({ dbName: `way-out-${Math.random()}`, transport: new MemoryTransport() })} />)
  return screen.findByRole('heading', { level: 1, name: 'List not available' })
}

describe('a list that is not available', () => {
  it('leads a visitor on a site with an owner to the start, not to the owner-only lists', async () => {
    sessionStorage.setItem(OWNER_TEST_STORAGE_KEY, encodeOwnerId(getPublicKey(generateSecretKey())))
    await openMissingList()
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '#/')
    expect(screen.getByRole('link', { name: 'Go home' })).toHaveAttribute('href', '#/')
    expect(screen.queryByRole('link', { name: 'Go to lists' })).toBeNull()
  })

  it('leads to the lists on a site without an owner', async () => {
    await openMissingList()
    expect(screen.getByRole('link', { name: 'Lists' })).toHaveAttribute('href', '#/lists')
    expect(screen.getByRole('link', { name: 'Go to lists' })).toHaveAttribute('href', '#/lists')
  })
})
