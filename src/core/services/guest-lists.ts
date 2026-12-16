// The records of lists shared with me (PRD 4.4): remembering a list from its link, listing,
// hiding. Kept apart from the live session (giver-lists.ts) so the screens that only list
// shared lists do not load the session's code.

import { DEFAULT_RELAYS } from '../config.ts'
import { decryptJson } from '../crypto/aead.ts'
import { deriveListKeys, generateSigningKey, topicForSecret } from '../crypto/keys.ts'
import { parseShareLink, shareLinkFor } from '../crypto/link.ts'
import { getCachedEvent } from '../db/event-cache.ts'
import type { HippoDb } from '../db/schema.ts'
import { HippoError } from '../errors.ts'
import type { GuestList } from '../model/types.ts'
import { parseListMetaPayload, tryParse } from '../model/validate.ts'
import { metaSlot } from '../protocol/slots.ts'
import type { CoreDeps } from './deps.ts'
import { isOwnListIdentity } from './ownership.ts'

export const OWN_LIST_MESSAGE = 'This is your own list. Hippo hides claims from list owners, so it cannot be opened as a guest on this device.'

/**
 * Parses a share link and remembers the list (FR-24), generating this
 * device's guest key. Returns the existing record when the list was added
 * before. Throws `invalid-link`, or `own-list` when this device owns, has
 * rotated away from, or has deleted the list (FR-25).
 */
export async function addGuestListFromLink(deps: CoreDeps, link: string): Promise<GuestList> {
  const parsed = parseShareLink(link)
  const topic = topicForSecret(parsed.listSecret)
  if (await isOwnListIdentity(deps.db, { topic, ownerPubkey: parsed.ownerPubkey })) {
    throw new HippoError('own-list', OWN_LIST_MESSAGE)
  }
  return deps.db.transaction('rw', deps.db.guestLists, async () => {
    const existing = await deps.db.guestLists.get(topic)
    if (existing) {
      // Reopening a link restores a hidden list with the same guest key, so earlier claims are still mine.
      delete existing.hiddenAt
      existing.lastOpenedAt = deps.now()
      await deps.db.guestLists.put(existing)
      return existing
    }
    const now = deps.now()
    const guest: GuestList = {
      topic,
      ownerPubkey: parsed.ownerPubkey,
      listSecret: parsed.listSecret,
      relays: parsed.relays ?? [...DEFAULT_RELAYS],
      guestSecretKey: generateSigningKey(),
      addedAt: now,
      lastOpenedAt: now,
    }
    await deps.db.guestLists.add(guest)
    return guest
  })
}

/** Rebuilds the share link of a list shared with me (to pass it on, or to open it elsewhere). */
export function buildGuestShareLink(guest: Pick<GuestList, 'ownerPubkey' | 'listSecret' | 'relays'>, appBaseUrl: string): string {
  return shareLinkFor(guest, appBaseUrl)
}

export interface GuestListSummary {
  topic: string
  /** From the cached meta event; undefined until the list has loaded once. */
  name?: string
  eventDate?: string
  unpublished: boolean
  nickname?: string
  addedAt: number
  lastOpenedAt: number
}

/** A remembered list shared with me, or `undefined`. Hidden lists are returned too (check `hiddenAt`). */
export async function getGuestList(db: HippoDb, topic: string): Promise<GuestList | undefined> {
  return db.guestLists.get(topic)
}

/** "Lists shared with me", most recently opened first, with names from the local cache. Hidden lists are left out. */
export async function listGuestLists(db: HippoDb): Promise<GuestListSummary[]> {
  const guests = (await db.guestLists.orderBy('lastOpenedAt').reverse().toArray()).filter((g) => g.hiddenAt === undefined)
  return Promise.all(
    guests.map(async (g) => {
      const s: GuestListSummary = { topic: g.topic, unpublished: false, addedAt: g.addedAt, lastOpenedAt: g.lastOpenedAt }
      if (g.nickname) s.nickname = g.nickname
      const d = metaSlot(g.topic)
      const row = await getCachedEvent(db, g.topic, d)
      if (row && row.event.pubkey === g.ownerPubkey) {
        const meta = tryParse(parseListMetaPayload, decryptJson(deriveListKeys(g.listSecret).contentKey, row.event.content, d))
        if (meta) {
          s.name = meta.name
          if (meta.eventDate) s.eventDate = meta.eventDate
          s.unpublished = meta.status === 'unpublished'
        }
      }
      return s
    }),
  )
}

/**
 * Removes a list from "Lists shared with me" on this device. The record is
 * hidden, not deleted: the guest key, nickname and cached events stay, so
 * opening the same link again (`addGuestListFromLink`) restores the same
 * identity and my claims can still be changed or taken back. Hidden lists
 * are not listed, not opened by topic and not synced; backups include them.
 */
export async function hideGuestList(deps: Pick<CoreDeps, 'db' | 'now'>, topic: string): Promise<void> {
  await deps.db.transaction('rw', deps.db.guestLists, async () => {
    const g = await deps.db.guestLists.get(topic)
    if (!g || g.hiddenAt !== undefined) return
    g.hiddenAt = deps.now()
    await deps.db.guestLists.put(g)
  })
}
