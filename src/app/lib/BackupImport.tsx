// Importing a backup file: the hidden file picker, reading and checking the file, the "Import this
// backup?" sheet, and the import itself. Used by Settings and by "I already use Hippo" in setup.
// In the Android app the picker is the system's document picker (the WebView's file chooser).

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Download } from 'lucide-react'
import { Button } from '../../ui/index.ts'
import { BottomSheet } from '../../ui/components/BottomSheet.tsx'
import { importData, isHippoError, listSharedLists, parseExportFile, setOnboarding, getSettings, type ExportFile, type ImportResult } from '../../core/index.ts'
import type { Core } from '../../core/index.ts'
import { accountSummary } from '../../core/account/service.ts'
import { useCore } from '../core/context.ts'
import { useNotify } from '../core/notify.ts'
import { writeSetupHint } from '../core/setupHint.ts'
import { isNativeApp } from '../native/platform.ts'
import { downloadBackup } from './backup-file.ts'
import { cameIn, plural } from './format.ts'
import { resyncLists } from './sync.ts'

/** Files larger than this are not Hippo backups. */
const MAX_BACKUP_FILE_BYTES = 20 * 1024 * 1024

/** Nothing was saved: the import stopped before it changed anything. */
export const IMPORT_FAILED = 'The import failed. Nothing was changed.'
/** The file's data was saved, but a step after it did not finish. */
export const IMPORT_INCOMPLETE = 'Imported. Some follow-up steps did not finish: reload Hippo.'

export interface BackupImportProps {
  /** Renders the control that opens the file picker. */
  children: (pick: () => void, busy: boolean) => ReactNode
  /** Offer only "Add to what is here" (setup on a new device: there is nothing to replace). */
  mergeOnly?: boolean
  /** After a successful import; the toast has been shown. */
  onImported?: (r: ImportResult) => void
}

/** What follows a saved import: setup is not shown again, and the lists shared from the file are sent again. */
async function afterImport(core: Core, file: ExportFile, notify: (m: string) => void): Promise<void> {
  const { db } = core
  // A restore is not a first run: Home opens with the restored data, not setup.
  const onboarding = (await getSettings(db)).onboarding
  if (!onboarding || onboarding.status === 'active') await setOnboarding(db, { status: 'completed', step: 0, answers: {}, updatedAt: core.now() })
  writeSetupHint(true, db.name)
  if (file.settings.ownerName) {
    const shared = (await listSharedLists(db)).filter((l) => l.status === 'published').map((l) => l.id)
    resyncLists(core, shared, notify)
  }
}

export function BackupImport({ children, mergeOnly = false, onImported }: BackupImportProps) {
  const core = useCore()
  const { db } = core
  const notify = useNotify()
  // The hidden input, kept in state (not a ref) because the picker control is rendered by the caller.
  const [fileInput, setFileInput] = useState<HTMLInputElement | null>(null)
  const [pending, setPending] = useState<{ name: string; file: ExportFile } | null>(null)
  // "Replace all" asks once more, and offers a backup of what is here first.
  const [confirmReplace, setConfirmReplace] = useState(false)
  // With sync on, the deletions reach every device signed in to the account, so the sheet says so.
  const syncing = useLiveQuery(async () => (await accountSummary(db)).phase === 'on', [db]) === true
  // Each step unmounts the button that opened it: focus moves to the new step's first control.
  const confirmFirst = useRef<HTMLButtonElement>(null)
  const chooseFirst = useRef<HTMLButtonElement>(null)
  const stepChanged = useRef(false)
  useEffect(() => {
    if (!stepChanged.current) return
    stepChanged.current = false
    ;(confirmReplace ? confirmFirst : chooseFirst).current?.focus()
  }, [confirmReplace])
  const toStep = (confirm: boolean) => {
    stepChanged.current = true
    setConfirmReplace(confirm)
  }
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  const close = () => {
    setPending(null)
    setConfirmReplace(false)
    setSaved(undefined)
  }

  const onFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0]
    setError(undefined)
    if (!file) return
    if (file.size > MAX_BACKUP_FILE_BYTES) {
      setError('That file is too large to be a Hippo backup.')
      return
    }
    try {
      const parsed = parseExportFile(JSON.parse(await file.text()))
      setConfirmReplace(false)
      setSaved(undefined)
      setPending({ name: file.name, file: parsed })
    } catch (e) {
      setError(
        isHippoError(e, 'unsupported-version')
          ? 'This is not a Hippo backup, or it comes from a newer version of Hippo.'
          : isHippoError(e, 'invalid-import')
            ? `This backup file is damaged and was not imported (${e.message}).`
            : 'This file could not be read. Choose a Hippo backup file (.json).',
      )
    } finally {
      input.value = ''
    }
  }

  const saveFirst = async () => {
    if (saving || busy) return
    setSaving(true)
    setSaved(undefined)
    try {
      const outcome = await downloadBackup(db, core.now())
      if (outcome === 'saved') setSaved('Backup saved. Keep the file somewhere private.')
      else if (outcome === 'shared') setSaved('Backup file ready. Keep it somewhere private.')
    } catch {
      setSaved('The backup could not be saved. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const doImport = async (mode: 'merge' | 'replace') => {
    if (!pending || busy) return
    const { file } = pending
    setBusy(true)
    setError(undefined)
    try {
      let r: ImportResult
      try {
        r = await importData(db, file, { mode, now: core.now() })
      } catch (e) {
        if (isHippoError(e, 'import-incomplete')) {
          close()
          setError(IMPORT_INCOMPLETE)
          return
        }
        setError(
          isHippoError(e, 'invalid-import')
            ? `Not imported: it has one of your own lists as a list shared with you, or the reverse. Nothing was changed.`
            : IMPORT_FAILED,
        )
        return
      }
      // The data is saved now: a failure from here on never says that nothing changed.
      try {
        await afterImport(core, file, notify)
      } catch {
        close()
        setError(IMPORT_INCOMPLETE)
        return
      }
      close()
      notify(
        r.siteKey === 'kept'
          ? `Imported ${cameIn(r.items, r.sharedLists + r.guestLists)}. This device kept its owner id.`
          : `Imported ${cameIn(r.items, r.sharedLists + r.guestLists)}.`,
      )
      onImported?.(r)
    } finally {
      setBusy(false)
    }
  }

  // One place for the error: in the sheet while it is open, under the picker otherwise.
  const errorLine = error ? (
    <p className="field__error" role="alert">
      {error}
    </p>
  ) : null
  const sheetError = pending !== null ? errorLine : null

  const pick = () => fileInput?.click()
  return (
    <>
      {children(pick, busy)}
      <input
        ref={setFileInput}
        type="file"
        accept={isNativeApp() ? 'application/json,.json,text/plain,application/octet-stream' : 'application/json,.json'}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="import-file"
        onChange={(e) => void onFile(e.currentTarget)}
      />
      {pending === null ? errorLine : null}
      <BottomSheet
        open={pending !== null}
        onClose={close}
        title={confirmReplace ? (syncing ? 'Replace everything on all your devices?' : 'Replace everything on this device?') : 'Import this backup?'}
        description={
          pending
            ? confirmReplace
              ? syncing
                ? `Every wish, list and category is deleted, here and on every device signed in to your account, then ${pending.name} is brought in. This cannot be undone.`
                : `Every wish, list and category on this device is deleted, then ${pending.name} is brought in. This cannot be undone.`
              : `${pending.name}: ${plural(pending.file.items.length, 'wish', 'wishes')}, ${plural(pending.file.categories.length, 'category', 'categories')}, ${plural(pending.file.sharedLists.length + pending.file.guestLists.length, 'list', 'lists')}.`
            : undefined
        }
      >
        {confirmReplace ? (
          <div className="app-stack">
            <p className="app-note">Save a backup of this device first, so you can go back.</p>
            <Button ref={confirmFirst} variant="secondary" fullWidth icon={<Download />} loading={saving} disabled={busy} onClick={() => void saveFirst()}>
              Save a backup first
            </Button>
            <p className="app-note" role="status">
              {saved ?? ''}
            </p>
            {sheetError}
            <Button variant="danger" fullWidth loading={busy} disabled={saving} onClick={() => void doImport('replace')}>
              Replace all
            </Button>
            <Button variant="ghost" fullWidth disabled={busy} onClick={() => toStep(false)}>
              Back
            </Button>
          </div>
        ) : (
          <div className="app-stack">
            {mergeOnly ? null : (
              <p className="app-note">
                Merge keeps your wishes and updates any also in the file. Replace all deletes everything {syncing ? 'on all your devices' : 'on this device'} first.
              </p>
            )}
            {sheetError}
            <Button ref={chooseFirst} variant="primary" fullWidth loading={busy} onClick={() => void doImport('merge')}>
              {mergeOnly ? 'Bring them in' : 'Merge'}
            </Button>
            {mergeOnly ? null : (
              <Button variant="danger" fullWidth disabled={busy} onClick={() => toStep(true)}>
                Replace all
              </Button>
            )}
          </div>
        )}
      </BottomSheet>
    </>
  )
}
