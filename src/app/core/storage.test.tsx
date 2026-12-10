import Dexie from 'dexie'
import { render, screen, waitFor } from '@testing-library/react'
import { createCore, MemoryTransport, openDb } from '../../core/index.ts'
import { App } from '../App.tsx'
import { CoreProvider } from './CoreProvider.tsx'
import { ErrorBoundary } from '../layout/ErrorBoundary.tsx'
import { checkStorage, isClosedForUpgrade, storageProblem, watchVersionChange } from './storage.ts'

const named = (name: string, inner?: Error) => Object.assign(new Error(name), { name, ...(inner ? { inner } : {}) })

describe('storageProblem', () => {
  it('maps a VersionError to "updated in another tab", not to the storage advice', () => {
    expect(storageProblem(named('VersionError'))).toBe('outdated')
    // Dexie wraps it in an OpenFailedError.
    expect(storageProblem(named('OpenFailedError', named('VersionError')))).toBe('outdated')
  })

  it('maps real storage failures to the storage advice', () => {
    for (const name of ['OpenFailedError', 'QuotaExceededError', 'MissingAPIError', 'InvalidStateError', 'DatabaseClosedError']) {
      expect(storageProblem(named(name)), name).toBe('unavailable')
    }
  })

  it('treats any storage error as "updated" once this page closed the database for an upgrade', () => {
    expect(storageProblem(named('DatabaseClosedError'), true)).toBe('outdated')
  })

  it('leaves other errors alone', () => {
    expect(storageProblem(new Error('render bug'))).toBeNull()
    expect(storageProblem(new Error('render bug'), true)).toBeNull()
    expect(storageProblem('VersionError')).toBeNull()
  })
})

describe('another tab upgrading the database', () => {
  beforeEach(() => {
    window.location.hash = '#/'
  })

  it('closes this connection, stops it reopening, and asks for a reload', async () => {
    const name = `upgrade-${Math.random()}`
    const db = openDb(name)
    render(<App core={createCore({ db, transport: new MemoryTransport() })} />)
    await waitFor(() => expect(db.isOpen()).toBe(true))
    await screen.findByRole('heading', { level: 1 })

    // Another tab with a newer Hippo opens the same database at a higher version.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const newer = new Dexie(name)
    newer.version(db.verno + 1).stores({ items: 'id' })
    await newer.open()

    expect(await screen.findByRole('heading', { level: 1, name: 'Hippo was updated in another tab' })).toBeInTheDocument()
    expect(screen.getByText(/Reload to continue/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
    expect(screen.queryByText(/private or incognito browsing/)).toBeNull()
    expect(isClosedForUpgrade(db)).toBe(true)
    // This page no longer reopens the database with its old schema.
    await expect(db.settings.get('theme')).rejects.toMatchObject({ name: 'DatabaseClosedError' })
    await waitFor(() => expect(document.title).toBe('Updated in another tab - Hippo'))
    newer.close()
    warn.mockRestore()
  })

  it('stops watching when unsubscribed', async () => {
    const name = `upgrade-off-${Math.random()}`
    const db = openDb(name)
    await db.open()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const stop = watchVersionChange(db)
    stop()
    const newer = new Dexie(name)
    newer.version(db.verno + 1).stores({ items: 'id' })
    await newer.open()
    expect(isClosedForUpgrade(db)).toBe(false)
    newer.close()
    warn.mockRestore()
  })

  it('a VersionError on opening shows the reload screen, not the storage advice', async () => {
    const db = openDb(`older-${Math.random()}`)
    db.open = (() => Promise.reject(named('OpenFailedError', named('VersionError')))) as typeof db.open
    expect(await checkStorage(db)).toBe('outdated')
    render(<App core={createCore({ db, transport: new MemoryTransport() })} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Hippo was updated in another tab' })).toBeInTheDocument()
    expect(screen.queryByText(/private or incognito browsing/)).toBeNull()
  })

  it('a real storage failure on opening still shows the storage advice', async () => {
    const db = openDb(`blocked-${Math.random()}`)
    db.open = (() => Promise.reject(named('OpenFailedError', named('UnknownError')))) as typeof db.open
    expect(await checkStorage(db)).toBe('unavailable')
  })

  it('a VersionError thrown while rendering shows the reload screen', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    function Boom(): never {
      throw named('VersionError')
    }
    render(
      <CoreProvider core={createCore({ dbName: `boom-${Math.random()}`, transport: new MemoryTransport() })}>
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      </CoreProvider>,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Hippo was updated in another tab' })).toBeInTheDocument()
    spy.mockRestore()
    warn.mockRestore()
  })
})
