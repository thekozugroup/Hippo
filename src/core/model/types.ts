// Local data model and wire payloads, PROTOCOL.md sections 1 and 4.

export type Importance = 'nice' | 'want' | 'love'

export const IMPORTANCE_LEVELS: readonly Importance[] = ['nice', 'want', 'love']

/** Money in integer minor units plus an ISO 4217 code. */
export interface Money {
  amount: number
  currency: string
}

export interface Item {
  id: string
  title: string
  url?: string
  imageUrl?: string
  price?: Money
  quantity: number
  importance: Importance
  notes?: string
  categoryIds: string[]
  allowContributions: boolean
  createdAt: number
  updatedAt: number
  archivedAt?: number
}

export interface Category {
  id: string
  name: string
  emoji?: string
  order: number
}

export type SharedListStatus = 'draft' | 'published' | 'unpublished'

/**
 * How a list's wishes are chosen. Absent: picked by hand (`itemIds` are the picks). `all`: every
 * active wish; `categories`: active wishes in at least one of `includeCategoryIds`. Either way
 * wishes in an excluded category are dropped, `addedItemIds` are added and `leftOutItemIds`
 * dropped (PROTOCOL.md section 1).
 */
export type ListScope = 'all' | 'categories'

/** A list I own. */
export interface SharedList {
  id: string
  name: string
  message?: string
  eventDate?: string
  itemIds: string[]
  showPrices: boolean
  showNotes: boolean
  ownerSecretKey: string
  listSecret: string
  relays: string[]
  status: SharedListStatus
  createdAt: number
  updatedAt: number
  publishedAt?: number
  /**
   * True while the list's latest local state (published content, or the
   * cut-off after unpublishing) has not been accepted by any relay yet.
   * `retryPendingSync` retries it.
   */
  syncPending?: boolean
  /**
   * True from publishing (or rotating) until a relay first accepts the list
   * under its current link. While true the link does not work yet, so the UI
   * shows the list as not shared yet and does not offer the link.
   */
  linkPending?: boolean
  /**
   * The wishlist itself (a random id like any list). Always `scope: 'all'`; only `leftOutItemIds`
   * apply. When two devices each made one, `reconcileLists` keeps one (`mainListOf`).
   */
  main?: true
  /** Absent: picked by hand. Otherwise `itemIds` is the resolved membership, kept current by `reconcileLists`. */
  scope?: ListScope
  includeCategoryIds?: string[]
  excludeCategoryIds?: string[]
  /** Wishes always on the list, on top of the rule. */
  addedItemIds?: string[]
  /** Wishes never on the list. */
  leftOutItemIds?: string[]
  /** Shown as a list inside the shared wishlist (the main list's meta, `highlights`). */
  inWishlist?: boolean
}

/**
 * The fields of a list that say how its wishes are chosen. Locally they are fields of the
 * `SharedList` row; between devices they travel in their own account record (`rule`), so devices
 * on 0.2.2, which reject a `list` record with fields they do not know, still get every list.
 */
export const LIST_RULE_FIELDS = ['main', 'scope', 'includeCategoryIds', 'excludeCategoryIds', 'addedItemIds', 'leftOutItemIds', 'inWishlist'] as const

export type ListRule = Pick<SharedList, (typeof LIST_RULE_FIELDS)[number]>

/** A list shared with me. */
export interface GuestList {
  topic: string
  ownerPubkey: string
  listSecret: string
  relays: string[]
  guestSecretKey: string
  nickname?: string
  addedAt: number
  lastOpenedAt: number
  /**
   * Set when the giver removed the list from this device. The record (and so
   * the guest key and nickname) is kept so that opening the link again
   * restores the same identity and the giver's claims stay theirs.
   */
  hiddenAt?: number
  /** Last known titles of items I claimed (shared item id -> title), shown after the owner removes or stops sharing them. */
  claimTitles?: Record<string, string>
}

export interface ListMetaPayload {
  v: 1
  name: string
  message?: string
  eventDate?: string
  /** The owner's first name or nickname, shown to givers ("Ann's list"). Max 40 characters. */
  ownerName?: string
  itemIds: string[]
  showPrices: boolean
  showNotes: boolean
  status: 'published' | 'unpublished'
  updatedAt: number
  /** The main list only: other lists shown inside it, sharing its claims (PROTOCOL.md section 4). */
  highlights?: ListHighlight[]
}

/**
 * A list inside the shared wishlist. `id` is 16 bytes hex derived from the main list's secret and
 * the list's local id; `items` is a lowercase hex bitmap over the meta's `itemIds` (bit `i`, byte
 * `i >> 3`, mask `1 << (i & 7)`), exactly `2 * ceil(itemIds.length / 8)` characters.
 */
export interface ListHighlight {
  id: string
  name: string
  eventDate?: string
  message?: string
  items: string
}

export interface ItemPayload {
  v: 1
  id: string
  title: string
  url?: string
  imageUrl?: string
  price?: Money
  quantity: number
  importance: Importance
  notes?: string
  allowContributions: boolean
  updatedAt: number
}

export type ClaimKind = 'full' | 'pledge'
export type ClaimStatus = 'reserved' | 'purchased' | 'withdrawn'

export interface ClaimPayload {
  v: 1
  id: string
  itemId: string
  kind: ClaimKind
  quantity?: number
  amount?: Money
  status: ClaimStatus
  nickname?: string
  createdAt: number
  updatedAt: number
}

/**
 * A list this device no longer owns under that topic: the old side of a
 * rotation, or a deleted list. Kept for good so the device never opens the
 * topic or owner key as a guest (FR-25). `pending` holds the old secrets
 * only until the old link has been cut off (unpublished meta and item
 * tombstones accepted by at least one relay).
 */
export interface RetiredList {
  topic: string
  ownerPubkey: string
  listId: string
  reason: 'rotated' | 'deleted'
  retiredAt: number
  pending?: RetiredListSecrets
}

export interface RetiredListSecrets {
  ownerSecretKey: string
  listSecret: string
  relays: string[]
  name: string
  /** Shared (derived) item ids whose slots need a tombstone. */
  itemIds: string[]
}
