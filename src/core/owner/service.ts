// The site owner's actions (PROTOCOL.md section 13, PRD FR-31 to FR-35): claiming the site, the
// passkeys and their lockers, signing in as the owner with a passkey or a recovery code, and
// replacing the owner id, and locking everyone else out. The WebAuthn ceremony itself is the app's
// (src/app/owner/passkey.ts); this module sees a passkey's PRF output only for the sign-in or the
// enrolment in progress, and never stores it (PROTOCOL.md 13.3).

import { DEFAULT_RELAYS } from '../config.ts'
import { deriveAccountKeys, isAccountSecret } from '../account/keys.ts'
import { acceptAccountEvent, accountSlot, SITE_ID } from '../account/records.ts'
import { AccountError, changeRecoveryCode, ensureAccount, signInToAccount, accountSecret } from '../account/service.ts'
import { getAccountState } from '../account/state.ts'
import { HIPPO_KIND } from '../protocol/slots.ts'
import type { CoreDeps } from '../services/deps.ts'
import { collectEvents } from '../transport/collect.ts'
import { fetchLocker, lockerFromPrf } from './locker.ts'
import { FRONT_CLEANUP_KEY, LOCKER_CLEANUP_KEY, LOCKER_STATE_KEY } from './owner-state.ts'
import { ownerRelays, queueCleanup, runOwnerSync } from './owner-sync.ts'
import { ensureSiteKey, getSiteKey, putSiteKey, replaceSiteKey, siteKeyFrom, type SiteKey } from './site-key.ts'
import { addPasskeyRow, deletePasskeyRow, listPasskeys, type PasskeyRow } from './passkeys.ts'

/** Turns the account on if needed and makes the site key. Returns the site key. */
export async function claimSite(deps: Pick<CoreDeps, 'db' | 'now'>): Promise<SiteKey> {
  await ensureAccount(deps)
  return ensureSiteKey(deps.db, deps.now())
}

/**
 * A new owner id, for a site key that may have leaked. The old front page is emptied (retried until
 * a relay accepts), every locker is rewritten with the new key, and the person must set the new id
 * on their site. Returns the new site key.
 */
export async function replaceOwnerId(deps: CoreDeps): Promise<SiteKey> {
  const { old, site } = await replaceSiteKey(deps.db, deps.now())
  if (old) await queueCleanup(deps.db, FRONT_CLEANUP_KEY, old.secretKey)
  return site
}

/**
 * "Lock everyone else out": a new recovery code and a new owner id together. Whoever had the old
 * code, a device link or a signed-in device loses the account (the old one is retired) and, once
 * the site is redeployed with the new id, the site. Every locker is written again for the new
 * account. Returns both; the person must save the code and set the id on the site.
 */
export async function lockEveryoneOut(deps: CoreDeps): Promise<{ secret: string; site: SiteKey }> {
  const secret = await changeRecoveryCode(deps)
  const site = await replaceOwnerId(deps)
  return { secret, site }
}

export type AddPasskeyResult =
  /** Saved, and a relay accepted its locker: it signs a new browser in from now on. */
  | { kind: 'ready'; passkey: PasskeyRow }
  /** Saved; the locker is not on a relay yet. Hippo keeps trying; until then it cannot sign in. */
  | { kind: 'pending'; passkey: PasskeyRow }

/**
 * Stores a passkey and publishes its locker at once. Needs the site key. From the PRF output only the
 * locker's signing key and the public key it is sealed to are kept; the PRF output itself is dropped.
 */
export async function addPasskey(deps: CoreDeps, input: { label: string; credentialId: string; prf: string }): Promise<AddPasskeyResult> {
  if (!(await getSiteKey(deps.db))) throw new Error('no site key')
  if (!(await accountSecret(deps.db))) await ensureAccount(deps)
  const keys = lockerFromPrf(input.prf)
  const passkey = await addPasskeyRow(deps.db, { label: input.label, credentialId: input.credentialId, lockerKey: keys.secretKey, boxPub: keys.boxPub, createdAt: deps.now() })
  await runOwnerSync(deps)
  const state = (await deps.db.settings.get(LOCKER_STATE_KEY))?.value as Record<string, unknown> | undefined
  return state && state[passkey.id] ? { kind: 'ready', passkey } : { kind: 'pending', passkey }
}

/** Removes a passkey: its record goes (on every device), and its locker is emptied on the relays. */
export async function removePasskey(deps: CoreDeps, id: string): Promise<void> {
  const row = (await listPasskeys(deps.db)).find((p) => p.id === id)
  if (!row) return
  await queueCleanup(deps.db, LOCKER_CLEANUP_KEY, row.lockerKey)
  await deletePasskeyRow(deps.db, id)
  void runOwnerSync(deps).catch(() => undefined)
}

export type OpenLockerResult =
  | { kind: 'ok'; account: string; site: SiteKey }
  /** Relays answered, and nothing is stored for this passkey. */
  | { kind: 'not-found' }
  /** No relay answered. */
  | { kind: 'offline' }
  /** The passkey belongs to a Hippo whose owner id is not this site's. */
  | { kind: 'other-site' }

/** Opens the locker of a passkey (its PRF output) and checks it is this site's owner's. Writes nothing. */
export async function openLocker(deps: CoreDeps, prf: string, ownerPubkey: string): Promise<OpenLockerResult> {
  const transport = deps.transports(await ownerRelays(deps.db))
  const got = await fetchLocker(transport, lockerFromPrf(prf), deps.now)
  if (got.kind !== 'found') return { kind: got.kind === 'none' ? 'not-found' : 'offline' }
  const site = siteKeyFrom(got.payload.site, deps.now())
  if (site.pubkey !== ownerPubkey) return { kind: 'other-site' }
  return { kind: 'ok', account: got.payload.account, site }
}

/**
 * Signs this device in as the site's owner with what a locker or a checked recovery code gave: the
 * account (merged with what the device holds, as any sign-in) and the site key at once, so this
 * device is the owner before its first sync. Throws `other-account` when the device is signed in to
 * another account.
 */
export async function signInAsOwner(
  deps: Pick<CoreDeps, 'db' | 'now'>,
  account: string,
  site: SiteKey | undefined,
  options: { localData?: 'merge' | 'remove' } = {},
): Promise<'signed-in' | 'already'> {
  // Never merge silently: wishes or lists already on this device (someone else's, perhaps, on a
  // shared browser) go into the owner's account only when the person chose that.
  const cur = await getAccountState(deps.db)
  const same = cur !== undefined && cur.secret === account && cur.replacedAt === undefined
  if (!same && (await hasLocalData(deps.db))) {
    if (!options.localData) throw new AccountError('local-data')
    if (options.localData === 'remove') await removeLocalData(deps.db)
  }
  const out = await signInToAccount(deps, account)
  if (site) {
    const cur = await getSiteKey(deps.db)
    if (!cur || cur.pubkey !== site.pubkey) await putSiteKey(deps.db, { ...site, front: cur?.front ?? site.front })
  }
  return out
}

/** Wishes, lists or lists shared with this device: data that signing in as the owner would merge. */
export async function hasLocalData(db: CoreDeps['db']): Promise<boolean> {
  const [items, lists, guests] = await Promise.all([db.items.count(), db.sharedLists.count(), db.guestLists.count()])
  return items + lists + guests > 0
}

/** Removes this device's own wishes, categories and lists (after the person saved a backup). Settings such as the theme stay. */
export async function removeLocalData(db: CoreDeps['db']): Promise<void> {
  await db.transaction('rw', [db.items, db.categories, db.sharedLists, db.guestLists, db.retiredLists, db.events, db.settings], async () => {
    await Promise.all([db.items.clear(), db.categories.clear(), db.sharedLists.clear(), db.guestLists.clear(), db.retiredLists.clear(), db.events.clear()])
    await db.settings.bulkDelete(['ownerName', 'relays', 'lastExportAt'])
  })
}

export type PeekResult = { kind: 'site'; site: SiteKey } | { kind: 'no-site' } | { kind: 'offline' }

/**
 * Before signing in as the owner with a recovery code: reads the account's `site` record from the
 * relays (and nothing else) to check that this account owns this site. Writes nothing.
 */
export async function peekAccountSite(deps: CoreDeps, secret: string, timeoutMs = 8000): Promise<PeekResult> {
  if (!isAccountSecret(secret)) return { kind: 'no-site' }
  const keys = deriveAccountKeys(secret)
  const relays = [...new Set([...(await ownerRelays(deps.db)), ...DEFAULT_RELAYS])].slice(0, 20)
  // Only the `site` slot: the whole account can be thousands of events, more than a relay returns for one request.
  const got = await collectEvents(deps.transports(relays), { kinds: [HIPPO_KIND], authors: [keys.pubkey], '#t': [keys.topic], '#d': [accountSlot(keys, 'site', SITE_ID)] }, timeoutMs)
  let best: { createdAt: number; site: SiteKey | null } | null = null
  for (const raw of got.events) {
    const a = acceptAccountEvent(raw, keys, deps.now())
    if (!a || !a.payload || a.payload.type !== 'site') continue
    let site: SiteKey | null = null
    if (!a.payload.del) {
      const key = a.payload.data.key as { secretKey?: unknown; createdAt?: unknown } | undefined
      try {
        site = siteKeyFrom(String(key?.secretKey), typeof key?.createdAt === 'number' ? key.createdAt : 0)
      } catch {
        site = null
      }
    }
    if (!best || a.createdAt > best.createdAt) best = { createdAt: a.createdAt, site }
  }
  if (best?.site) return { kind: 'site', site: best.site }
  return got.answered ? { kind: 'no-site' } : { kind: 'offline' }
}

/** True when this device holds the site key whose public key is `ownerPubkey`. */
export async function isSiteOwner(deps: Pick<CoreDeps, 'db'>, ownerPubkey: string | undefined): Promise<boolean> {
  if (!ownerPubkey) return false
  return (await getSiteKey(deps.db))?.pubkey === ownerPubkey
}

