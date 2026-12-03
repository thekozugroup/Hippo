// What the owner's devices keep published for the site (PROTOCOL.md section 13): the front page and
// one locker per passkey. Any device that holds the site key (and, for lockers, the account secret)
// does this: it rewrites what changed (lists chosen for the front page, the owner's name, a new
// recovery code, a new owner id) and re-signs what would expire within 60 days, like every other
// event Hippo keeps alive. Never throws for network trouble; the result says whether to retry.

import { sha256 } from '@noble/hashes/sha2.js'
import { DEFAULT_RELAYS } from '../config.ts'
import { bytesToHex, utf8Encode } from '../crypto/bytes.ts'
import { publicKeyOf } from '../crypto/keys.ts'
import { encodeSharePayload } from '../crypto/link.ts'
import { sameRelaySet } from '../config.ts'
import type { HippoDb } from '../db/schema.ts'
import { getSettings } from '../db/settings.ts'
import { isHex, isObject } from '../model/guards.ts'
import { LIMITS } from '../model/limits.ts'
import { expirationOf, nextCreatedAt, REFRESH_BEFORE_EXPIRY } from '../protocol/build.ts'
import type { CoreDeps } from '../services/deps.ts'
import { stableStringify } from '../services/util.ts'
import type { Transport } from '../transport/types.ts'
import { getAccountState } from '../account/state.ts'
import { buildFrontEvent, buildFrontTombstone, type FrontPayload } from './front-page.ts'
import { buildLockerEvent, buildLockerTombstone, fetchLockerEvent, isOwnLocker, lockerPublic } from './locker.ts'
import { FRONT_CLEANUP_KEY, FRONT_STATE_KEY, LOCKER_CLEANUP_KEY, LOCKER_STATE_KEY } from './owner-state.ts'
import { getSiteKey, type SiteKey } from './site-key.ts'
import { highlightIdFor, mainListName, mainListOf, mainLiveIds, wishlistLayout } from '../services/list-rules.ts'
import type { SharedList } from '../model/types.ts'
import { listPasskeys } from './passkeys.ts'

/** Where the owner publishes: the default relays always (visitors look there), plus any set in Settings. */
export async function ownerRelays(db: HippoDb): Promise<string[]> {
  const own = (await getSettings(db)).relays ?? []
  return [...new Set([...own, ...DEFAULT_RELAYS])].slice(0, LIMITS.relays)
}

const hashOf = (v: unknown): string => bytesToHex(sha256(utf8Encode(stableStringify(v))))

interface Published {
  hash: string
  createdAt: number
  expiresAt?: number
  /** Lockers: when this device last checked that the copy on the relays is its account's (ms). */
  checkedAt?: number
}

function readPublished(v: unknown): Published | undefined {
  if (!isObject(v) || typeof v.hash !== 'string' || typeof v.createdAt !== 'number') return undefined
  return {
    hash: v.hash,
    createdAt: v.createdAt,
    ...(typeof v.expiresAt === 'number' ? { expiresAt: v.expiresAt } : {}),
    ...(typeof v.checkedAt === 'number' ? { checkedAt: v.checkedAt } : {}),
  }
}

/** How often a device checks that each locker on the relays is still its account's own. */
export const LOCKER_CHECK_EVERY_MS = 60 * 60 * 1000

function due(p: Published | undefined, hash: string, nowMs: number): boolean {
  if (!p || p.hash !== hash) return true
  return p.expiresAt === undefined || p.expiresAt - Math.floor(nowMs / 1000) < REFRESH_BEFORE_EXPIRY
}

/** The share link's payload of a published list. */
function linkOf(l: SharedList): string {
  return encodeSharePayload({
    ownerPubkey: publicKeyOf(l.ownerSecretKey),
    listSecret: l.listSecret,
    ...(sameRelaySet(l.relays, DEFAULT_RELAYS) ? {} : { relays: [...l.relays] }),
  })
}

/** Shared, and its current link accepted by a relay: its link works for visitors. */
const linkWorks = (l: SharedList): boolean => l.status === 'published' && !l.linkPending

/**
 * What the front page should say now: the owner's name and the chosen lists that are shared. Each
 * chosen id is resolved here (PROTOCOL.md section 13.2): the wishlist is itself; a list shared on its
 * own keeps its own link; a list the shared wishlist carries (`wishlistLayout`, the same answer its
 * published meta gives) becomes the wishlist's link with that list's id in `highlight`. A chosen list
 * that is none of these is left out until it is.
 */
export async function frontPayloadFor(db: HippoDb, site: SiteKey, now: number): Promise<FrontPayload> {
  const settings = await getSettings(db)
  const all = await db.sharedLists.toArray()
  const main = mainListOf(all)
  const carried = new Set<string>()
  if (main && linkWorks(main)) {
    const layout = wishlistLayout(main, mainLiveIds(main, await db.items.toArray()), all, settings.ownerName)
    for (const l of layout.carried) carried.add(l.id)
  }
  const out: FrontPayload = { v: 1, lists: [], updatedAt: now }
  if (settings.ownerName) out.ownerName = settings.ownerName
  for (const id of site.front) {
    const l = all.find((x) => x.id === id)
    if (!l) continue
    if (l.id === main?.id) {
      if (linkWorks(l)) out.lists.push({ name: mainListName(settings.ownerName), link: linkOf(l) })
    } else if (linkWorks(l)) {
      out.lists.push({ name: l.name, link: linkOf(l) })
    } else if (main && carried.has(l.id)) {
      out.lists.push({ name: l.name, link: linkOf(main), highlight: highlightIdFor(main, l.id) })
    }
  }
  return out
}

export interface OwnerSyncOutcome {
  /** Something is still waiting for a relay: retry with backoff. */
  pending: boolean
  /** Events a relay accepted in this pass. */
  published: number
}

async function publishFront(deps: CoreDeps, transport: Transport, site: SiteKey): Promise<{ ok: boolean; sent: boolean }> {
  const now = deps.now()
  const payload = await frontPayloadFor(deps.db, site, now)
  const { updatedAt: _u, ...content } = payload
  const hash = hashOf({ pub: site.pubkey, content })
  const prev = readPublished((await deps.db.settings.get(FRONT_STATE_KEY))?.value)
  if (!due(prev, hash, now)) return { ok: true, sent: false }
  const event = buildFrontEvent(site.secretKey, site.pubkey, payload, nextCreatedAt(now, prev?.createdAt))
  if (!event) return { ok: false, sent: false }
  const result = await transport.publish(event)
  if (!result.ok) return { ok: false, sent: false }
  const exp = expirationOf(event)
  await deps.db.transaction('rw', deps.db.settings, async () => {
    // Only if the site key did not change meanwhile.
    if ((await getSiteKey(deps.db))?.pubkey !== site.pubkey) return
    await deps.db.settings.put({ key: FRONT_STATE_KEY, value: { hash, createdAt: event.created_at, ...(exp !== undefined ? { expiresAt: exp } : {}) } })
  })
  return { ok: true, sent: true }
}

async function publishLockers(deps: CoreDeps, transport: Transport, site: SiteKey, account: string): Promise<{ ok: boolean; sent: number }> {
  const passkeys = await listPasskeys(deps.db)
  const stateRow = (await deps.db.settings.get(LOCKER_STATE_KEY))?.value
  const state: Record<string, Published> = {}
  if (isObject(stateRow)) {
    for (const [id, v] of Object.entries(stateRow)) {
      const p = readPublished(v)
      if (p && isHex(id, 16)) state[id] = p
    }
  }
  let ok = true
  let sent = 0
  for (const pk of passkeys) {
    const now = deps.now()
    let keys
    try {
      keys = lockerPublic(pk.lockerKey, pk.boxPub)
    } catch {
      continue
    }
    const hash = hashOf({ account, site: site.secretKey, box: pk.boxPub, signer: keys.pubkey })
    const prev = state[pk.id]
    let write = due(prev, hash, now)
    let after = prev?.createdAt
    // Anyone who once held the account also holds this locker's signing key and can overwrite it.
    // Check now and then that the copy on the relays is this account's; write it again when not.
    if (!write && prev && (prev.checkedAt === undefined || now - prev.checkedAt >= LOCKER_CHECK_EVERY_MS)) {
      const got = await fetchLockerEvent(transport, keys, deps.now, 4000)
      if (got.answered) {
        state[pk.id] = { ...prev, checkedAt: now }
        if (!got.best || !isOwnLocker(got.best, account)) {
          write = true
          after = Math.max(prev.createdAt, got.best?.createdAt ?? 0)
        }
      }
    }
    if (!write) continue
    const event = buildLockerEvent(keys, { v: 1, account, site: site.secretKey, at: now }, nextCreatedAt(now, after))
    const result = await transport.publish(event)
    if (!result.ok) {
      ok = false
      continue
    }
    sent++
    const exp = expirationOf(event)
    state[pk.id] = { hash, createdAt: event.created_at, checkedAt: now, ...(exp !== undefined ? { expiresAt: exp } : {}) }
  }
  for (const id of Object.keys(state)) if (!passkeys.some((p) => p.id === id)) delete state[id]
  await deps.db.settings.put({ key: LOCKER_STATE_KEY, value: state })
  return { ok, sent }
}

/** Empties lockers of removed passkeys and the front page of a replaced owner id, until a relay accepts. */
async function cleanUp(deps: CoreDeps, transport: Transport): Promise<boolean> {
  let ok = true
  const lockers = (await deps.db.settings.get(LOCKER_CLEANUP_KEY))?.value
  if (Array.isArray(lockers)) {
    const left: string[] = []
    for (const key of lockers.filter((x): x is string => isHex(x, 32))) {
      try {
        if (!(await transport.publish(buildLockerTombstone(key, Math.floor(deps.now() / 1000) + 1))).ok) left.push(key)
      } catch {
        // Not a valid key: dropped.
      }
    }
    if (left.length > 0) ok = false
    await deps.db.settings.put({ key: LOCKER_CLEANUP_KEY, value: left })
  }
  const front = (await deps.db.settings.get(FRONT_CLEANUP_KEY))?.value
  if (Array.isArray(front)) {
    const left: string[] = []
    for (const sk of front.filter((x): x is string => isHex(x, 32))) {
      try {
        if (!(await transport.publish(buildFrontTombstone(sk, publicKeyOf(sk), Math.floor(deps.now() / 1000) + 1))).ok) left.push(sk)
      } catch {
        // Not a valid key: dropped.
      }
    }
    if (left.length > 0) ok = false
    await deps.db.settings.put({ key: FRONT_CLEANUP_KEY, value: left })
  }
  return ok
}

/** Whether a clean-up is still waiting (it runs on a signed-out device too, until it lands). */
export async function hasOwnerCleanup(db: HippoDb): Promise<boolean> {
  const rows = await db.settings.bulkGet([LOCKER_CLEANUP_KEY, FRONT_CLEANUP_KEY])
  return rows.some((r) => Array.isArray(r?.value) && r.value.length > 0)
}

/** One pass: clean-up (always), then the front page and lockers when this device holds the site key. */
export async function runOwnerSync(deps: CoreDeps): Promise<OwnerSyncOutcome> {
  const site = await getSiteKey(deps.db)
  if (!site) {
    if (!(await hasOwnerCleanup(deps.db))) return { pending: false, published: 0 }
    const ok = await cleanUp(deps, deps.transports(await ownerRelays(deps.db))).catch(() => false)
    return { pending: !ok, published: 0 }
  }
  const transport = deps.transports(await ownerRelays(deps.db))
  let pending = false
  let published = 0
  try {
    const front = await publishFront(deps, transport, site)
    if (!front.ok) pending = true
    if (front.sent) published++
    const st = await getAccountState(deps.db)
    if (st && st.replacedAt === undefined) {
      const lockers = await publishLockers(deps, transport, site, st.secret)
      if (!lockers.ok) pending = true
      published += lockers.sent
    }
    if (!(await cleanUp(deps, transport))) pending = true
  } catch {
    pending = true
  }
  return { pending, published }
}

/** Adds a key to one of the clean-up lists (a removed passkey's locker signing key, a replaced site key). */
export async function queueCleanup(db: HippoDb, key: typeof LOCKER_CLEANUP_KEY | typeof FRONT_CLEANUP_KEY, value: string): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const cur = (await db.settings.get(key))?.value
    const list = Array.isArray(cur) ? cur.filter((x): x is string => isHex(x, 32)) : []
    if (!list.includes(value)) list.push(value)
    await db.settings.put({ key, value: list.slice(-50) })
  })
}
