// Live queries over the local database. Each hook returns `undefined` while
// the first result is loading; single-record hooks return `null` when the
// record does not exist.

import { useLiveQuery } from 'dexie-react-hooks'
import {
  getItem,
  getLinkPreviewEnabled,
  getPageLookupEnabled,
  getSettings,
  listCategories,
  MAIN_LIST_ID,
  listGuestLists,
  listItems,
  type Category,
  type GuestListSummary,
  type Item,
  type Settings,
  type SharedList,
} from '../../core/index.ts'
import type { HippoDb } from '../../core/db/schema.ts'
import { useCore } from './context.ts'

// Read here rather than through the list services, so the first screen does not load the code
// that publishes lists.
const listSharedLists = async (db: HippoDb): Promise<SharedList[]> => (await db.sharedLists.toArray()).sort((a, b) => b.createdAt - a.createdAt)
const getSharedList = (db: HippoDb, id: string): Promise<SharedList | undefined> => db.sharedLists.get(id)

export function useItems(includeArchived = false): Item[] | undefined {
  const { db } = useCore()
  return useLiveQuery(() => listItems(db, { includeArchived }), [db, includeArchived])
}

export function useItem(id: string | undefined): Item | null | undefined {
  const { db } = useCore()
  return useLiveQuery(async () => (id ? ((await getItem(db, id)) ?? null) : null), [db, id])
}

export function useCategories(): Category[] | undefined {
  const { db } = useCore()
  return useLiveQuery(() => listCategories(db), [db])
}

/** The lists I made (newest first), without the wishlist itself. */
export function useSharedLists(): SharedList[] | undefined {
  const { db } = useCore()
  return useLiveQuery(async () => (await listSharedLists(db)).filter((l) => l.main !== true), [db])
}

/** Every list I own, the wishlist's own (once it exists) included. */
export function useAllSharedLists(): SharedList[] | undefined {
  const { db } = useCore()
  return useLiveQuery(() => listSharedLists(db), [db])
}

/** The wishlist's own list, `null` until it is first shared or set up (it is made on demand). */
export function useMainList(): SharedList | null | undefined {
  const { db } = useCore()
  return useLiveQuery(async () => (await getSharedList(db, MAIN_LIST_ID)) ?? null, [db])
}

export function useSharedList(id: string | undefined): SharedList | null | undefined {
  const { db } = useCore()
  return useLiveQuery(async () => (id ? ((await getSharedList(db, id)) ?? null) : null), [db, id])
}

export function useGuestLists(): GuestListSummary[] | undefined {
  const { db } = useCore()
  return useLiveQuery(() => listGuestLists(db), [db])
}

export function useSettings(): Settings | undefined {
  const { db } = useCore()
  return useLiveQuery(() => getSettings(db), [db])
}

/** The opt-in for link lookups (off by default); `undefined` while it loads. */
export function useLinkPreviewEnabled(): boolean | undefined {
  const { db } = useCore()
  return useLiveQuery(() => getLinkPreviewEnabled(db), [db])
}

/** The Android app's "Read shop pages" setting (on unless turned off). */
export function usePageLookupEnabled(): boolean | undefined {
  const { db } = useCore()
  return useLiveQuery(() => getPageLookupEnabled(db), [db])
}

export interface AccountFlags {
  /** This device is signed in to a Hippo account (and was not told the code changed elsewhere). */
  signedIn: boolean
  /** The person confirmed they saved the recovery code. */
  codeSaved: boolean
}

/** Cheap account flags for Home (the full status lives with the account screens). */
export function useAccountFlags(): AccountFlags | undefined {
  const { db } = useCore()
  return useLiveQuery(async () => {
    const [account, saved] = await db.settings.bulkGet(['account', 'recoverySavedAt'])
    const v: unknown = account?.value
    const signedIn = typeof v === 'object' && v !== null && typeof (v as { replacedAt?: unknown }).replacedAt !== 'number'
    return { signedIn, codeSaved: typeof saved?.value === 'number' }
  }, [db])
}
