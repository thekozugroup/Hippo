// Writing the backup file (PRD FR-6). On its own, apart from reading one back (backup.ts): the
// screen shown after a crash offers a backup and loads with the app, and reading a file is only
// needed where one is chosen.

import { systemNow } from '../clock.ts'
import type { HippoDb } from '../db/schema.ts'
import { getSettings, setLastExportAt, type Theme } from '../db/settings.ts'
import type { Category, GuestList, Item, RetiredList, SharedList } from '../model/types.ts'
import { getSiteKey } from '../owner/site-key.ts'
import { LINK_PREVIEW_SETTING_KEY } from './link-preview.ts'

export const EXPORT_FORMAT = 'hippo-export'
/** Version 2 added the owner's name, the link lookup setting and whether setup is done. Version 1 files still import. */
export const EXPORT_VERSION = 2

export interface ExportSettings {
  theme?: Theme
  relays?: string[]
  /** The owner's display name: givers see "Ann's list" (max 40 characters). */
  ownerName?: string
  /** The opt-in link lookup (Settings, "Link lookup"); only `true` means on. */
  linkPreview?: boolean
  /** First-run setup was finished or closed on the exporting device, so a restore does not start it again. */
  setup?: 'completed' | 'dismissed'
}

export interface ExportFile {
  format: typeof EXPORT_FORMAT
  version: typeof EXPORT_VERSION
  exportedAt: number
  items: Item[]
  categories: Category[]
  sharedLists: SharedList[]
  guestLists: GuestList[]
  /** Rotated and deleted lists: needed to keep FR-25 and to finish cutting off old links. */
  retiredLists: RetiredList[]
  settings: ExportSettings
  /**
   * The site key, when this device owns a Hippo site (0.2.0, PROTOCOL.md section 13). Whoever holds
   * the file can act as the site's owner. Older versions ignore it.
   */
  site?: { secretKey: string; createdAt: number; front: string[] }
}

/** `record: false` (a transfer to another device) leaves "last backup" as it was. */
export async function exportData(db: HippoDb, now = systemNow(), options: { record?: boolean } = {}): Promise<ExportFile> {
  const [items, categories, sharedLists, guestLists, retiredLists, settings, linkPreview] = await Promise.all([
    db.items.toArray(),
    db.categories.toArray(),
    db.sharedLists.toArray(),
    db.guestLists.toArray(),
    db.retiredLists.toArray(),
    getSettings(db),
    db.settings.get(LINK_PREVIEW_SETTING_KEY),
  ])
  const file: ExportFile = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now,
    items,
    categories,
    sharedLists,
    guestLists,
    retiredLists,
    settings: { theme: settings.theme },
  }
  if (settings.relays) file.settings.relays = settings.relays
  if (settings.ownerName) file.settings.ownerName = settings.ownerName
  if (linkPreview?.value === true) file.settings.linkPreview = true
  const status = settings.onboarding?.status
  if (status === 'completed' || status === 'dismissed') file.settings.setup = status
  const site = await getSiteKey(db)
  if (site) file.site = { secretKey: site.secretKey, createdAt: site.createdAt, front: [...site.front] }
  if (options.record !== false) await setLastExportAt(db, now)
  return file
}
