import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createCore, createItem, exportData, listItems, MemoryTransport, type Core } from '../../core/index.ts'
import { CoreProvider } from '../core/CoreProvider.tsx'
import { NotifyProvider } from '../core/NotifyProvider.tsx'
import { BackupImport, IMPORT_FAILED, IMPORT_INCOMPLETE } from './BackupImport.tsx'

const mocks = vi.hoisted(() => ({
  downloadBackup: vi.fn<() => Promise<'saved' | 'shared' | 'cancelled'>>(),
  // Null: the real list update runs.
  reconcileFailure: null as Error | null,
  resyncFailure: null as Error | null,
}))

vi.mock('./backup-file.ts', () => ({ downloadBackup: mocks.downloadBackup }))
vi.mock('../../core/services/list-rules.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../core/services/list-rules.ts')>()
  return {
    ...real,
    reconcileLists: (...args: Parameters<typeof real.reconcileLists>) => (mocks.reconcileFailure ? Promise.reject(mocks.reconcileFailure) : real.reconcileLists(...args)),
  }
})
vi.mock('./sync.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./sync.ts')>()
  return {
    ...real,
    resyncLists: (...args: Parameters<typeof real.resyncLists>) => {
      if (mocks.resyncFailure) throw mocks.resyncFailure
      real.resyncLists(...args)
    },
  }
})

function testCore(): Core {
  return createCore({ dbName: `backup-import-${Math.random()}`, transport: new MemoryTransport() })
}

/** A backup file with two wishes, made on another device. */
async function backupFile(settings: { ownerName?: string } = {}): Promise<File> {
  const other = testCore()
  await createItem(other.db, { title: 'Teapot' })
  await createItem(other.db, { title: 'Kettle' })
  const data = await exportData(other.db)
  return new File([JSON.stringify({ ...data, settings: { ...data.settings, ...settings } })], 'hippo-backup.json', { type: 'application/json' })
}

function renderImport(core: Core) {
  render(
    <CoreProvider core={core}>
      <NotifyProvider>
        <BackupImport>
          {(pick) => (
            <button type="button" onClick={pick}>
              Import backup
            </button>
          )}
        </BackupImport>
      </NotifyProvider>
    </CoreProvider>,
  )
}

async function chooseFile(file: File) {
  await userEvent.upload(screen.getByTestId('import-file'), file)
  return screen.findByRole('dialog', { name: 'Import this backup?' })
}

const titles = async (core: Core) => (await listItems(core.db)).map((i) => i.title).sort()

describe('BackupImport', () => {
  beforeEach(() => {
    mocks.downloadBackup.mockReset()
    mocks.reconcileFailure = null
    mocks.resyncFailure = null
  })

  it('"Replace all" asks again and offers a backup first; nothing is replaced until it is confirmed', async () => {
    const user = userEvent.setup()
    const core = testCore()
    await createItem(core.db, { title: 'Lamp' })
    mocks.downloadBackup.mockResolvedValue('saved')
    renderImport(core)
    const dialog = await chooseFile(await backupFile())
    await user.click(within(dialog).getByRole('button', { name: 'Replace all' }))

    const confirm = await screen.findByRole('dialog', { name: 'Replace everything on this device?' })
    expect(within(confirm).getByText(/This cannot be undone/)).toBeInTheDocument()
    expect(await titles(core)).toEqual(['Lamp'])

    // Saving a backup first does not replace anything by itself.
    await user.click(within(confirm).getByRole('button', { name: 'Save a backup first' }))
    expect(mocks.downloadBackup).toHaveBeenCalledWith(core.db, expect.any(Number))
    expect(await within(confirm).findByText('Backup saved. Keep the file somewhere private.')).toBeInTheDocument()
    expect(await titles(core)).toEqual(['Lamp'])

    // Back returns to the choice without importing.
    await user.click(within(confirm).getByRole('button', { name: 'Back' }))
    const again = await screen.findByRole('dialog', { name: 'Import this backup?' })
    await user.click(within(again).getByRole('button', { name: 'Replace all' }))

    // The confirmed replace stays a danger button.
    const replace = within(await screen.findByRole('dialog', { name: 'Replace everything on this device?' })).getByRole('button', { name: 'Replace all' })
    expect(replace).toHaveClass('btn--danger')
    await user.click(replace)
    await waitFor(async () => expect(await titles(core)).toEqual(['Kettle', 'Teapot']))
    expect(await screen.findByText('Imported 2 wishes.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the sheet while the import runs, and says when it failed before changing anything', async () => {
    const user = userEvent.setup()
    const core = testCore()
    await createItem(core.db, { title: 'Lamp' })
    renderImport(core)
    const dialog = await chooseFile(await backupFile())
    vi.spyOn(core.db, 'transaction').mockRejectedValueOnce(new Error('disk full'))
    await user.click(within(dialog).getByRole('button', { name: 'Merge' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(IMPORT_FAILED)
    expect(screen.getByRole('dialog', { name: 'Import this backup?' })).toBeInTheDocument()
    expect(await titles(core)).toEqual(['Lamp'])
  })

  it('says the import happened when updating the lists afterwards fails', async () => {
    const user = userEvent.setup()
    const core = testCore()
    renderImport(core)
    const dialog = await chooseFile(await backupFile())
    mocks.reconcileFailure = new Error('list rules')
    await user.click(within(dialog).getByRole('button', { name: 'Merge' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(IMPORT_INCOMPLETE)
    // Said once, under the picker (the sheet has closed).
    expect(screen.getAllByText(IMPORT_INCOMPLETE)).toHaveLength(1)
    expect(screen.queryByText(IMPORT_FAILED)).toBeNull()
    expect(await titles(core)).toEqual(['Kettle', 'Teapot'])
  })

  it('says once that a file is not a backup', async () => {
    const core = testCore()
    renderImport(core)
    await userEvent.upload(screen.getByTestId('import-file'), new File(['{"hello":1}'], 'x.json', { type: 'application/json' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This is not a Hippo backup')
    expect(screen.getAllByText(/This is not a Hippo backup/)).toHaveLength(1)
  })

  it('says the import happened when a follow-up step in the app fails', async () => {
    const user = userEvent.setup()
    const core = testCore()
    renderImport(core)
    const dialog = await chooseFile(await backupFile({ ownerName: 'Sam' }))
    mocks.resyncFailure = new Error('offline')
    await user.click(within(dialog).getByRole('button', { name: 'Merge' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(IMPORT_INCOMPLETE)
    expect(screen.queryByText(IMPORT_FAILED)).toBeNull()
    expect(await titles(core)).toEqual(['Kettle', 'Teapot'])
  })
})
