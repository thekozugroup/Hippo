// Storage health: detect a database that cannot be opened (private
// browsing, blocked site data) or that a newer Hippo in another tab has
// upgraded, ask the browser to keep Hippo's data (navigator.storage.persist),
// and remind people to export a backup when it will not.

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { HippoDb } from '../../core/index.ts'

/** Dexie and IndexedDB errors that mean the database cannot be used on this device. */
const STORAGE_ERRORS = new Set([
  'MissingAPIError',
  'OpenFailedError',
  'DatabaseClosedError',
  'InvalidStateError',
  'QuotaExceededError',
  'UnknownError',
  'VersionError',
  'SecurityError',
])

function errorNames(e: unknown): string[] {
  if (!(e instanceof Error)) return []
  const inner = (e as Error & { inner?: unknown }).inner
  return inner instanceof Error ? [e.name, inner.name] : [e.name]
}

export function isStorageError(e: unknown): boolean {
  return errorNames(e).some((n) => STORAGE_ERRORS.has(n))
}

/**
 * What is wrong with the on-device database. `outdated`: a newer Hippo in another tab upgraded it,
 * so this page's code is older than the database (a VersionError, or this connection was closed for
 * the upgrade); reloading fixes it. `unavailable`: the browser does not let Hippo save (private
 * browsing, blocked site data, no space).
 */
export type StorageProblem = 'outdated' | 'unavailable'

/** The problem an error shows, or null for errors that are not about storage. */
export function storageProblem(e: unknown, closedForUpgrade = false): StorageProblem | null {
  if (!isStorageError(e)) return null
  if (closedForUpgrade || errorNames(e).includes('VersionError')) return 'outdated'
  return 'unavailable'
}

// Databases whose connection this page closed because another tab upgraded them.
const closedForUpgrade = new WeakSet<HippoDb>()
const upgradeListeners = new Set<() => void>()

/** Whether this page closed `db` for another tab's upgrade. */
export function isClosedForUpgrade(db: HippoDb): boolean {
  return closedForUpgrade.has(db)
}

/**
 * When another tab opens a newer Hippo that upgrades the database, IndexedDB asks this page to let
 * go of it. This page then closes its connection for good (Dexie would otherwise reopen it with the
 * old schema and fail with a VersionError) and says so, so the person reloads into the new version.
 * Returns the unsubscribe.
 */
export function watchVersionChange(db: HippoDb): () => void {
  // Dexie calls the newest subscriber first; returning false skips its own handler, which would
  // close the connection but let the next query open it again.
  const onVersionChange = (): false => {
    db.close()
    if (!closedForUpgrade.has(db)) {
      closedForUpgrade.add(db)
      for (const l of upgradeListeners) l()
    }
    return false
  }
  db.on('versionchange', onVersionChange)
  return () => db.on('versionchange').unsubscribe(onVersionChange)
}

function subscribeUpgrade(cb: () => void): () => void {
  upgradeListeners.add(cb)
  return () => upgradeListeners.delete(cb)
}

/** True once this page closed `db` for another tab's upgrade. */
export function useClosedForUpgrade(db: HippoDb): boolean {
  return useSyncExternalStore(
    subscribeUpgrade,
    () => closedForUpgrade.has(db),
    () => false,
  )
}

/**
 * Opens the database and reads from it. Resolves `ok`, or the problem when that fails or does not
 * finish within `timeoutMs` (for example when another tab blocks an upgrade, or the browser refuses
 * storage).
 */
export async function checkStorage(db: HippoDb, timeoutMs = 10_000): Promise<'ok' | StorageProblem> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<StorageProblem>((resolve) => {
    timer = setTimeout(() => resolve('unavailable'), timeoutMs)
  })
  const probe = (async (): Promise<'ok' | StorageProblem> => {
    try {
      if (typeof indexedDB === 'undefined') return 'unavailable'
      await db.open()
      await db.settings.get('theme')
      return 'ok'
    } catch (e) {
      return storageProblem(e, closedForUpgrade.has(db)) ?? 'unavailable'
    }
  })()
  try {
    return await Promise.race([probe, timeout])
  } finally {
    clearTimeout(timer)
  }
}

const PERSIST_KEY = 'hippo:persist'
const DISMISS_KEY = 'hippo:backup-reminder-dismissed'
const CHANGE_EVENT = 'hippo:storage-reminder'

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage unavailable: the reminder just shows again next time.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

/**
 * Asks the browser to keep Hippo's data instead of clearing it under
 * storage pressure. Call after the first wish is saved or the first list is
 * published. Feature-detected and never blocks: callers do not await it.
 * Records the outcome so a backup reminder can be shown if it was refused.
 */
export async function requestPersistentStorage(storage: StorageManager | undefined = navigator.storage): Promise<boolean | undefined> {
  if (!storage || typeof storage.persist !== 'function') return undefined
  try {
    if (typeof storage.persisted === 'function' && (await storage.persisted())) {
      if (readLocal(PERSIST_KEY) !== 'granted') writeLocal(PERSIST_KEY, 'granted')
      return true
    }
    const granted = await storage.persist()
    writeLocal(PERSIST_KEY, granted ? 'granted' : 'denied')
    return granted
  } catch {
    return undefined
  }
}

function subscribe(cb: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(CHANGE_EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}

function snapshot(): string {
  return `${readLocal(PERSIST_KEY) ?? ''}|${readLocal(DISMISS_KEY) ?? ''}`
}

/**
 * A gentle reminder to export a backup, shown when the browser did not agree
 * to keep Hippo's data, until the person dismisses it or makes a backup.
 */
export function useBackupReminder(lastExportAt: number | undefined): { show: boolean; dismiss: () => void } {
  const state = useSyncExternalStore(subscribe, snapshot, () => '|')
  const [persistedNow, setPersistedNow] = useState(false)
  useEffect(() => {
    let cancelled = false
    void navigator.storage
      ?.persisted?.()
      .then((p) => {
        if (!cancelled && p) setPersistedNow(true)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  const [persist, dismissed] = state.split('|')
  return {
    show: persist === 'denied' && !dismissed && !persistedNow && lastExportAt === undefined,
    dismiss: () => writeLocal(DISMISS_KEY, String(Date.now())),
  }
}
