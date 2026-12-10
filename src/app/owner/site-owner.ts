// Who this site belongs to, and whether this device is its owner (PRD FR-31, PROTOCOL.md 13.1).
//
// - The website learns its owner id when it is built (HIPPO_OWNER or hippo.config.json, as
//   __HIPPO_OWNER__). With none, everything behaves as before 0.2.0: every visitor gets a wishlist.
// - The Android app is built for one site: the id baked in when it was known, and the site's own
//   hippo.json read at run time (cached, checked again every few hours), so an app built before the
//   claim learns it without a rebuild. A site the person chose in the app (Settings, Hippo site) is
//   judged only by its own hippo.json.
// - End-to-end tests cannot rebuild for each case, so on a loopback page `?owner=<id>` (or
//   `?owner=none`) stands in for the built-in id for that tab, like `?site=` and `?relays=`.
//
// This device is the owner when it holds the site key whose public key is the owner id. Small and
// dependency-free on purpose: the first screen needs it.

import { useEffect, useSyncExternalStore } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { decodeOwnerId } from '../../core/owner/owner-id.ts'
import { useCore } from '../core/context.ts'
import { isNativeApp } from '../native/platform.ts'
import { PUBLIC_SITE_URL, siteAddress, onSiteChange } from '../lib/site-address.ts'

export const OWNER_TEST_STORAGE_KEY = 'hippo:owner-test'
/** The app's cache of its site's hippo.json `owner`: { site, owner (or ''), checkedAt }. */
export const OWNER_CACHE_KEY = 'hippo:site-owner'
/** How old the app's cached answer may get before it asks the site again. */
export const OWNER_RECHECK_MS = 6 * 60 * 60 * 1000

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

function isLoopbackPage(href: string): boolean {
  // The Android app's own origin (https://localhost) is not a test page: no stand-ins there.
  if (isNativeApp()) return false
  try {
    const u = new URL(href)
    return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK.has(u.hostname)
  } catch {
    return false
  }
}

function session(): Storage | undefined {
  try {
    return globalThis.sessionStorage ?? undefined
  } catch {
    return undefined
  }
}

function local(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}

/** Copies `?owner=` into this tab's storage, on a loopback page only. Call before the first render. */
export function applyOwnerOverrideFromUrl(href: string): void {
  if (!isLoopbackPage(href)) return
  try {
    const raw = new URL(href).searchParams.get('owner')
    if (raw === null) return
    if (raw === 'none') session()?.setItem(OWNER_TEST_STORAGE_KEY, 'none')
    else if (decodeOwnerId(raw)) session()?.setItem(OWNER_TEST_STORAGE_KEY, raw.trim().toLowerCase())
  } catch {
    // Not a URL: ignored.
  }
}

interface CachedOwner {
  site: string
  owner: string
  checkedAt: number
}

function readCache(): CachedOwner | undefined {
  try {
    const raw = local()?.getItem(OWNER_CACHE_KEY)
    if (!raw) return undefined
    const v = JSON.parse(raw) as Partial<CachedOwner>
    if (typeof v.site !== 'string' || typeof v.owner !== 'string' || typeof v.checkedAt !== 'number') return undefined
    if (v.owner !== '' && !decodeOwnerId(v.owner)) return undefined
    return { site: v.site, owner: v.owner, checkedAt: v.checkedAt }
  } catch {
    return undefined
  }
}

const listeners = new Set<() => void>()
let version = 0
function changed(): void {
  version++
  for (const fn of listeners) fn()
}

/** Pure: which owner id applies, from every source, in order of precedence. */
export function pickOwner(input: { loopback: boolean; test: string | null | undefined; native: boolean; site: string; builtSite: string; built: string; cache: CachedOwner | undefined }): string | undefined {
  if (input.loopback && input.test) return input.test === 'none' ? undefined : (decodeOwnerId(input.test) ? input.test : undefined)
  if (input.native) {
    const cached = input.cache && input.cache.site === input.site ? input.cache : undefined
    if (cached) return cached.owner || undefined
    // The built-in id belongs to the built-in site only.
    return input.site === input.builtSite && input.built ? input.built : undefined
  }
  return input.built || undefined
}

/** The owner id (hippo1...) of the site this page belongs to, or undefined when it has none. */
export function configuredOwnerId(): string | undefined {
  const href = typeof window === 'undefined' ? '' : window.location.href
  return pickOwner({
    loopback: isLoopbackPage(href),
    test: session()?.getItem(OWNER_TEST_STORAGE_KEY),
    native: isNativeApp(),
    site: siteAddress(),
    builtSite: PUBLIC_SITE_URL,
    built: __HIPPO_OWNER__,
    cache: isNativeApp() ? readCache() : undefined,
  })
}

/** The owner's public key (hex), or undefined. */
export function configuredOwnerPubkey(): string | undefined {
  return decodeOwnerId(configuredOwnerId())
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
// A different site chosen in the app has its own owner.
onSiteChange(changed)

/** Re-renders when the owner id may have changed (the app read its site's hippo.json). */
export function useConfiguredOwner(): string | undefined {
  // The version only makes React read the owner again after a change.
  useSyncExternalStore(subscribe, () => version)
  return configuredOwnerId()
}

/**
 * The Android app: asks its site's hippo.json for the owner, when the cached answer is older than
 * `OWNER_RECHECK_MS` (or `force`). The file is hostile: only a valid owner id is taken. Never throws.
 */
export async function refreshOwnerFromSite(fetchFile: ((url: string) => Promise<{ status: number; body: string }>) | undefined, now = Date.now(), force = false, maxAgeMs = OWNER_RECHECK_MS): Promise<void> {
  if (!fetchFile) return
  const site = siteAddress()
  if (!site) return
  const cached = readCache()
  if (!force && cached && cached.site === site && now - cached.checkedAt < maxAgeMs) return
  try {
    const file = await fetchFile(`${site}hippo.json`)
    if (file.status < 200 || file.status >= 300 || file.body.length > 16 * 1024) return
    const info = JSON.parse(file.body) as { app?: unknown; owner?: unknown }
    if (info.app !== 'Hippo') return
    const owner = decodeOwnerId(info.owner) ? String(info.owner).trim().toLowerCase() : ''
    const before = configuredOwnerId()
    local()?.setItem(OWNER_CACHE_KEY, JSON.stringify({ site, owner, checkedAt: now } satisfies CachedOwner))
    if (configuredOwnerId() !== before) changed()
  } catch {
    // Offline or not a Hippo site: the cached answer stays.
  }
}

export type SiteRole =
  /** No owner configured: Hippo as before 0.2.0. */
  | 'unowned'
  /** This device holds the site key: the owner. */
  | 'owner'
  /** Anyone else on an owned site. */
  | 'visitor'

/** The pure decision. */
export function roleFor(ownerPubkey: string | undefined, sitePubkey: string | undefined): SiteRole {
  if (!ownerPubkey) return 'unowned'
  return sitePubkey === ownerPubkey ? 'owner' : 'visitor'
}

/** The site key's public key as stored on this device (written only by core/owner/site-key.ts, which checks it). */
function storedSitePubkey(value: unknown): string | null {
  const pubkey = typeof value === 'object' && value !== null ? (value as { pubkey?: unknown }).pubkey : undefined
  return typeof pubkey === 'string' && /^[0-9a-f]{64}$/.test(pubkey) ? pubkey : null
}

/** This device's role on this site; undefined while the database answers. */
export function useSiteRole(): SiteRole | undefined {
  const { db } = useCore()
  const owner = useConfiguredOwner()
  const pubkey = decodeOwnerId(owner)
  const site = useLiveQuery(async () => storedSitePubkey((await db.settings.get('site'))?.value), [db])
  if (!pubkey) return 'unowned'
  if (site === undefined) return undefined
  return roleFor(pubkey, site ?? undefined)
}

/** Whether this device holds any site key (the owner's claim may not be deployed yet). */
export function useHasSiteKey(): boolean | undefined {
  const { db } = useCore()
  return useLiveQuery(async () => storedSitePubkey((await db.settings.get('site'))?.value) !== null, [db])
}

/**
 * The role screens follow. A device that holds a site key the site does not report (yet) is the
 * owner part-way through a change (a new owner id not deployed yet): it keeps the owner's screens,
 * and Home says what is left to do.
 */
export function useEffectiveRole(): SiteRole | undefined {
  const role = useSiteRole()
  const hasKey = useHasSiteKey()
  if (role === 'visitor') return hasKey === undefined ? undefined : hasKey ? 'owner' : 'visitor'
  return role
}

/** In the app: read the site's hippo.json for the owner once after start, and again whenever the site is chosen or checked. */
export function useOwnerRefresh(fetchFile: ((url: string) => Promise<{ status: number; body: string }>) | undefined): void {
  useEffect(() => {
    void refreshOwnerFromSite(fetchFile)
    return onSiteChange(() => void refreshOwnerFromSite(fetchFile, Date.now(), true))
  }, [fetchFile])
}
