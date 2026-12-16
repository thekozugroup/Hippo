// Lists shared with me (PRD 4.4). A GiverListSession loads the cached
// events, subscribes live, keeps a ListState, and exposes an immutable view
// model compatible with React's useSyncExternalStore.

import type { Filter } from 'nostr-tools/filter'
import { randomId } from '../crypto/bytes.ts'
import { deriveListKeys, publicKeyOf, type ListKeys } from '../crypto/keys.ts'
import { cacheIfNewer, deleteCachedEvent, getCachedEvent, getCachedEvents } from '../db/event-cache.ts'
import { HippoError } from '../errors.ts'
import { codePointLength } from '../model/guards.ts'
import { LIMITS } from '../model/limits.ts'
import type { ClaimPayload, GuestList, ItemPayload, ListMetaPayload } from '../model/types.ts'
import { buildClaimEvent, expiresSoon, isExpired, nextCreatedAt } from '../protocol/build.ts'
import type { AcceptedClaim } from '../protocol/list-state.ts'
import type { AcceptedEvent } from '../protocol/receive.ts'
import { ListState } from '../protocol/list-state.ts'
import { receiveEvent } from '../protocol/receive.ts'
import { resolveItemState, type ItemState, type ResolveClaim } from '../protocol/resolve.ts'
import { HIPPO_KIND, claimSlot } from '../protocol/slots.ts'
import type { EoseInfo, NostrEvent, PublishResult, Transport, Unsubscribe } from '../transport/types.ts'
import type { CoreDeps } from './deps.ts'
import { OWN_LIST_MESSAGE } from './guest-lists.ts'
import { isOwnListIdentity } from './ownership.ts'
import { serialize } from './util.ts'
import { decodeBitmap } from '../model/bitmap.ts'

// The records of lists shared with me live in guest-lists.ts: Home reads them when the app opens,
// while a session (this module) loads only when a shared list is opened.
export { addGuestListFromLink, buildGuestShareLink, getGuestList, hideGuestList, listGuestLists, type GuestListSummary } from './guest-lists.ts'

function cleanNickname(nickname: string | undefined): string | undefined {
  const n = nickname?.replace(/\s+/g, ' ').trim()
  if (!n) return undefined
  if (codePointLength(n) > LIMITS.nickname) throw new HippoError('invalid-input', `nickname is longer than ${LIMITS.nickname} characters`)
  return n
}

// ---- View model ----

export type GiverListStatus = 'loading' | 'live' | 'offline' | 'unpublished'

export interface GiverItemView {
  item: ItemPayload
  state: ItemState
}

export interface RemovedItemView {
  itemId: string
  /** Last item content seen; null when the owner replaced it with a tombstone. */
  item: ItemPayload | null
  /** The item's title: from `item`, else the title remembered when I claimed it; undefined if never seen. */
  title?: string
  myClaims: ClaimPayload[]
}

/** A list inside a shared wishlist: its own name, date and message over some of the wishlist's wishes. */
export interface GiverHighlight {
  id: string
  name: string
  eventDate?: string
  message?: string
  /** Shared item ids, in the wishlist's order. */
  itemIds: string[]
}

/** The lists inside a wishlist's meta, with their bitmaps read into item ids. */
export function highlightsOf(meta: ListMetaPayload | null): GiverHighlight[] {
  if (!meta?.highlights) return []
  return meta.highlights.map((h) => {
    const out: GiverHighlight = { id: h.id, name: h.name, itemIds: decodeBitmap(h.items, meta.itemIds.length).map((i) => meta.itemIds[i]!) }
    if (h.eventDate) out.eventDate = h.eventDate
    if (h.message) out.message = h.message
    return out
  })
}

export interface GiverListView {
  topic: string
  status: GiverListStatus
  meta: ListMetaPayload | null
  /** Lists inside this one (a shared wishlist); they share its claims. Empty for an ordinary list. */
  highlights: GiverHighlight[]
  items: GiverItemView[]
  removedItemsWithMyClaims: RemovedItemView[]
  myPubkey: string
  nickname?: string
  /** My claim ids that no relay has accepted yet (retried by repair). */
  pendingClaimIds: string[]
  /**
   * Set while a list this device held no copy of is read for the first time and no sync server
   * has sent all it holds yet: what is here so far (`meta`, `items`) may be part of the list.
   * A page shows its placeholder until this is gone, so the list is first drawn whole. Never set
   * again once the list was shown: a list that was shown as not reached stays while "Try again"
   * (or the browser coming back online) asks the sync servers once more.
   */
  reading?: true
  /**
   * With status `offline`: the sync servers were reached and have not answered (they are slow, or
   * busy), as opposed to not reached at all. The question stays asked, and their answer is taken
   * when it comes.
   */
  silent?: true
}

/**
 * What other devices make of a claim I just sent, worked out with the same
 * rules they use (PROTOCOL.md sections 5 and 6) on everything this device
 * holds. Show success only for `counted`.
 */
export type ClaimOutcome =
  /** Accepted, and counted: a full claim that fits, a pledge in the item's currency, or a withdrawal. */
  | { kind: 'counted' }
  /** Accepted but not counted: another claim was counted first (`taken`), the pledge is in another currency, or the wish is gone. */
  | { kind: 'not-counted'; reason: 'taken' | 'currency' | 'unavailable' }
  /** Other devices would drop the event itself, for example because it is dated in the future (`future`). */
  | { kind: 'rejected'; reason: string }

export interface ClaimActionResult {
  claim: ClaimPayload
  result: PublishResult
  outcome: ClaimOutcome
}

/**
 * Called once a claim is saved on this device and judged, before it is sent. The outcome is
 * decided on this device by the receiving rules (a relay's answer only says the event was stored),
 * so the interface can answer at once and need not wait up to the publish timeout for the relays.
 * The action's promise still resolves with the relays' answer.
 */
export type OnLocalClaim = (local: { claim: ClaimPayload; outcome: ClaimOutcome }) => void

/** A version of a claim that is signed and saved, with how it stood when it was saved. */
interface SignedClaim {
  event: NostrEvent
  payload: ClaimPayload
  local: ClaimOutcome
}

export interface GiverSessionOptions {
  /** Time to wait for relays before showing 'offline'. */
  eoseTimeoutMs?: number
  /**
   * The longest wait between attempts to reach the relays again while the list is not reached
   * (the first ones come sooner, see `reconnectDelay`). Retries of unsent claims never wait
   * longer than this either.
   */
  retryMs?: number
  /** The first retry of an unsent claim; each later one waits twice as long, up to `CLAIM_RETRY_MAX_MS` (or `retryMs`, if that is shorter). */
  firstRetryMs?: number
}

/**
 * The longest wait between retries of a claim no relay has accepted. The person is looking at a
 * gift that says "Not sent yet", so the wait after the relays come back is kept short.
 */
const CLAIM_RETRY_MAX_MS = 5000

/**
 * How long to wait before retry number `attempt` (from 0) of an unsent claim: `firstMs`, doubling
 * each time, and never longer than `CLAIM_RETRY_MAX_MS` or `maxMs`.
 */
export function claimRetryDelay(attempt: number, firstMs: number, maxMs: number): number {
  return Math.min(maxMs, CLAIM_RETRY_MAX_MS, firstMs * 2 ** attempt)
}

/**
 * How long to wait before attempt number `attempt` (from 0) to reach the relays again after a
 * failed one: `firstMs`, doubling each time, up to `maxMs`. With a gift waiting to be sent
 * (`waiting`) it is the gift's own pace (`claimRetryDelay`): the person is looking at "Not sent
 * yet", whether the list was open when the relays went away or was opened while they were.
 */
export function reconnectDelay(attempt: number, firstMs: number, maxMs: number, waiting: boolean): number {
  return waiting ? claimRetryDelay(attempt, firstMs, maxMs) : Math.min(maxMs, firstMs * 2 ** attempt)
}

/** Giver filter: owner events and all claims for the topic (PROTOCOL.md section 7). */
export function giverFilter(topic: string): Filter {
  return { kinds: [HIPPO_KIND], '#t': [topic] }
}

type Listener = () => void

/**
 * My claim versions that are being sent right now in this tab, by database and event id; each is
 * answered by its own send. Kept outside the session: a send outlives a list that is closed and
 * opened again within the same seconds, and the new session must not date that claim again
 * either. (Another tab does not see this set; it goes by what the relays show it.)
 */
const inFlight = new Set<string>()

/** The browser says it has no connection. Where it says nothing (not a browser), it is taken to have one. */
function browserOffline(): boolean {
  return (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false
}

export class GiverListSession {
  readonly topic: string
  private guest: GuestList
  private readonly deps: CoreDeps
  private readonly keys: ListKeys
  private readonly myPubkey: string
  private readonly state: ListState
  private readonly transport: Transport
  private readonly listeners = new Set<Listener>()
  /** Event ids of my events that no relay has accepted yet. */
  private readonly pending = new Set<string>()
  /** Event ids of my claims whose slot no relay has ever accepted (re-stamped before sending). */
  private readonly unsent = new Set<string>()
  private readonly eoseTimeoutMs: number
  private readonly retryMs: number
  private readonly firstRetryMs: number
  private connection: 'loading' | 'live' | 'offline' = 'loading'
  /**
   * The list is here whole, or has been shown as it is: this device held a copy, a relay has sent
   * all it holds, or what had arrived was shown as not reached (a page that shows wishes never
   * goes back to its placeholder for a later try).
   */
  private whole = false
  /** The last attempt reached the relays and got no answer in its time (`GiverListView.silent`). */
  private silent = false
  /**
   * The relays still hold the question of the last attempt: they were reached and used up their
   * time without a word, so their answer may only be late. (Relays that closed the question
   * within a moment hold none.)
   */
  private asked = false
  /**
   * A late answer to a list that was never shown has begun to come (`receive`). What it has
   * brought so far is not shown: the list is drawn once, whole, when the relay says that is all
   * (`onLate`), or as far as it came if that takes longer than `firstRetryMs`.
   */
  private lateHeld = false
  private unsubscribe: Unsubscribe | null = null
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private snapshot: GiverListView
  private emitScheduled = false
  private stopped = false
  private startPromise: Promise<void> | null = null
  private retryScheduled = false
  /** Scheduled retries since my claims last all reached a relay (the first ones come sooner). */
  private retryAttempt = 0
  private retrying = false
  /** Counts the attempts to reach the relays: only the latest one's outcome matters. */
  private attempt = 0
  /** Failed attempts to reach the relays since they last answered. */
  private reconnects = 0
  private unwatchClock: (() => void) | null = null
  private unwatchOnline: (() => void) | null = null
  private judgedOffset: number | undefined

  constructor(deps: CoreDeps, guest: GuestList, options: GiverSessionOptions = {}) {
    this.deps = deps
    this.guest = guest
    this.topic = guest.topic
    this.keys = deriveListKeys(guest.listSecret)
    if (this.keys.topic !== guest.topic) throw new HippoError('invalid-input', 'guest list topic does not match its secret')
    this.myPubkey = publicKeyOf(guest.guestSecretKey)
    this.state = new ListState({
      topic: guest.topic,
      ownerPubkey: guest.ownerPubkey,
      contentKey: this.keys.contentKey,
      claimsKey: this.keys.claimsKey,
      now: deps.now,
    })
    this.transport = deps.transports(guest.relays)
    this.eoseTimeoutMs = options.eoseTimeoutMs ?? 8000
    this.retryMs = options.retryMs ?? 15000
    this.firstRetryMs = options.firstRetryMs ?? 2000
    this.snapshot = this.buildView()
  }

  // ---- useSyncExternalStore ----

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): GiverListView => this.snapshot

  // ---- Lifecycle ----

  /** Loads the cache (status stays 'loading'), then subscribes live. Resolves once the cache is shown. */
  start(): Promise<void> {
    this.startPromise ??= (async () => {
      // Judge dates with the corrected clock: wait (briefly) for its first measurement.
      await this.deps.clockSync?.ready().catch(() => undefined)
      if (this.stopped) return
      this.watchClock()
      this.watchOnline()
      const now = this.deps.now()
      const rows = []
      for (const r of await getCachedEvents(this.deps.db, this.topic)) {
        if (isExpired(r.event, now)) {
          await deleteCachedEvent(this.deps.db, this.topic, r.d)
          continue
        }
        rows.push(r)
      }
      this.state.ingestBatch(rows.map((r) => r.event))
      // Only a version the list holds can wait to be sent: one it refused is never sent, and
      // counted as waiting it would keep the retries going for as long as the list is open.
      for (const r of rows) {
        if (this.state.get(r.d)?.event.id !== r.event.id) continue
        if (r.pending) this.pending.add(r.event.id)
        if (r.unsent) this.unsent.add(r.event.id)
      }
      this.rememberTitles()
      if (this.state.meta) this.whole = true
      this.emit()
      if (!this.stopped) this.connect()
    })().catch((e: unknown) => {
      // The list stays open: it shows as not reached ("Try again", and a retry later) instead of loading forever.
      if (!this.stopped) this.notReached(0)
      throw e
    })
    return this.startPromise
  }

  stop(): void {
    this.stopped = true
    this.unwatchClock?.()
    this.unwatchClock = null
    this.unwatchOnline?.()
    this.unwatchOnline = null
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
  }

  /**
   * When the clock correction changes by more than a minute, events judged with the old time
   * (for example a claim dropped as dated in the future) are asked for again.
   */
  private watchClock(): void {
    const clock = this.deps.clockSync
    if (!clock) return
    this.judgedOffset = clock.offset()
    this.unwatchClock = clock.subscribe(() => {
      const next = clock.offset()
      if (Math.abs((next ?? 0) - (this.judgedOffset ?? 0)) < 60_000) return
      this.judgedOffset = next
      if (!this.stopped && this.startPromise) this.connect()
    })
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t)
      if (!this.stopped) fn()
    }, ms)
    this.timers.add(t)
  }

  private connect(): void {
    this.unsubscribe?.()
    this.asked = false
    const attempt = ++this.attempt
    const began = Date.now()
    const remote: NostrEvent[] = []
    let eosed = false
    // What the relays send is noted until they have said that it is all (`repairFrom`).
    let noting = true
    // An attempt that another one has replaced ("Try again", a changed clock) says nothing more.
    const failed = () => {
      if (attempt === this.attempt) this.notReached(Date.now() - began)
    }
    this.later(this.eoseTimeoutMs, () => {
      if (!eosed) failed()
    })
    this.unsubscribe = this.transport.subscribe(
      giverFilter(this.topic),
      (e) => {
        if (noting && remote.length < LIMITS.eventsPerFetch) remote.push(e)
        this.receive(e)
      },
      (info: EoseInfo) => {
        if (eosed) return
        eosed = true
        // A socket that opened but never answered is no answer: the list may well exist. It is
        // not asked again at once: the answer may only be late (`notReached`).
        if (info.relaysAnswered === 0) {
          if (attempt === this.attempt) this.notReached(Date.now() - began, info.relaysReached > 0)
          return
        }
        noting = false
        this.connection = 'live'
        this.reconnects = 0
        this.emit()
        void this.repairFrom(remote).catch(() => undefined)
      },
      () => {
        if (attempt !== this.attempt || this.whole) return
        this.whole = true
        this.emit()
      },
      () => {
        // A relay that was silent has sent all it holds after all: the list is read.
        if (attempt !== this.attempt || this.stopped) return
        noting = false
        this.lateHeld = false
        this.whole = true
        this.connection = 'live'
        this.reconnects = 0
        this.emit()
        void this.repairFrom(remote).catch(() => undefined)
      },
    )
  }

  /**
   * While some of my claims have not reached a relay, retries them for as long as the list is
   * open (in addition to the retry on reconnecting): soon at first, since a sync server that
   * blinked is usually back within seconds, then every `CLAIM_RETRY_MAX_MS`. The wait counts from
   * when the attempt before began (`spentMs` is how long it took): an attempt that waited seconds
   * for an answer that never came is followed at once, so the pace stays what the giver was told.
   */
  private scheduleRetry(spentMs = 0): void {
    // An attempt that is under way schedules the next one itself when it ends, from its own start.
    if (this.retryScheduled || this.retrying || this.stopped) return
    this.retryScheduled = true
    const delay = Math.max(0, claimRetryDelay(this.retryAttempt, this.firstRetryMs, this.retryMs) - spentMs)
    this.retryAttempt++
    this.later(delay, () => {
      this.retryScheduled = false
      if (this.pending.size === 0) {
        this.retryAttempt = 0
        return
      }
      this.retryPending()
    })
  }

  /** Sends my claims that no relay has accepted yet, unless that is already going on. */
  private retryPending(): void {
    if (this.retrying || this.stopped) return
    this.retrying = true
    const began = Date.now()
    void this.repair()
      .catch(() => undefined)
      .finally(() => {
        this.retrying = false
        if (this.pending.size === 0) this.retryAttempt = 0
        else this.scheduleRetry(Date.now() - began)
      })
  }

  /**
   * When the browser reports it is back online, what waits is sent at once instead of at the
   * next retry: a list that was never reached connects again, and my unsent claims go out.
   */
  private watchOnline(): void {
    const target = globalThis as { addEventListener?: (type: string, fn: () => void) => void; removeEventListener?: (type: string, fn: () => void) => void }
    if (typeof target.addEventListener !== 'function') return
    const onOnline = () => {
      if (this.stopped) return
      // (The connection is a new one: a question asked over the old one is asked again.)
      if (this.connection === 'offline') this.askNow(false)
      else if (this.pending.size > 0) {
        this.retryAttempt = 0
        this.retryPending()
      }
    }
    target.addEventListener('online', onOnline)
    this.unwatchOnline = () => target.removeEventListener?.('online', onOnline)
  }

  /**
   * "Try again": asks the relays again now instead of waiting for the next retry. Relays that were
   * reached and have not answered yet (`silent`) are not asked again while they hold the question
   * (`asked`): it is kept, since a new one would throw away the answer they may be about to
   * give. The list waits for it as it does for a new one, and says "not heard back" again after
   * `firstRetryMs`. Relays that closed the question are asked anew.
   */
  retryNow(): void {
    this.askNow(true)
  }

  private askNow(keepAsked: boolean): void {
    if (this.stopped || !this.startPromise || this.connection === 'live') return
    // What the page shows while not reached stays on it while this try runs.
    if (this.connection === 'offline' && this.state.meta) this.whole = true
    const kept = keepAsked && this.silent && this.asked
    // (A second press while the first one's wait runs changes nothing: that wait stands.)
    if (kept && this.connection === 'loading') return
    this.connection = 'loading'
    this.reconnects = 0
    this.emit()
    if (!kept) {
      this.silent = false
      this.connect()
      return
    }
    const asked = this.attempt
    this.later(this.firstRetryMs, () => {
      if (asked === this.attempt) this.goOffline()
    })
  }

  /**
   * An attempt to reach the relays got no answer; it took `spentMs` to find that out. The next
   * one follows soon at first (relays that blinked are usually back within seconds), then every
   * `retryMs`; with a gift waiting, at the gift's pace. The wait counts from when the failed
   * attempt began, as it does for a gift's retries: one that waited seconds for an answer that
   * never came is followed at once.
   *
   * Such a late failure says little about now (the relays may have come back while it waited),
   * so the first one is not yet called "not reached": the attempt that follows at once gets
   * `firstRetryMs` to answer before the list says so. A failure that comes quickly is said at once.
   *
   * `silent`: the relays were reached and have not answered. Where their time is used up they are
   * not asked again at once, which would throw away the answer they may be about to give: the
   * question stays asked for `eoseTimeoutMs` more at the least, whatever the pace of the retries,
   * and an answer that comes then is taken (`onLate` in `connect`). The list says "not heard
   * back" after `firstRetryMs`, as above. (Relays that say nothing within `firstRetryMs` and are
   * done, a connection that opened and closed, hold no question: they are asked at the pace.)
   */
  private notReached(spentMs: number, silent = false): void {
    if (this.connection === 'live') return
    const wait = Math.max(0, reconnectDelay(this.reconnects, this.firstRetryMs, this.retryMs, this.pending.size > 0) - spentMs)
    this.reconnects++
    const asked = this.attempt
    // Whether the question is still with the relays: the same test that sets the pace below.
    this.asked = silent && spentMs >= this.firstRetryMs
    const setSilent = (now: boolean) => {
      if (this.silent === now) return
      this.silent = now
      if (this.connection === 'offline') this.emit()
    }
    const askAgain = (after: number) =>
      this.later(after, () => {
        // Unless "Try again" (or the browser coming back online) has asked meanwhile.
        if (this.connection !== 'live' && asked === this.attempt) this.connect()
      })
    if (wait > 0 || this.connection === 'offline') {
      setSilent(silent)
      this.goOffline()
      askAgain(silent && spentMs >= this.firstRetryMs ? Math.max(wait, this.eoseTimeoutMs) : wait)
      return
    }
    if (silent) {
      this.later(this.firstRetryMs, () => {
        if (asked !== this.attempt || this.connection === 'live') return
        setSilent(true)
        this.goOffline()
      })
      askAgain(this.eoseTimeoutMs)
      return
    }
    this.silent = false
    this.connect()
    const attempt = this.attempt
    this.later(this.firstRetryMs, () => {
      if (attempt === this.attempt) this.goOffline()
    })
  }

  private goOffline(): void {
    if (this.connection !== 'loading') return
    // (What had arrived is shown as not reached from here on: it counts as shown.)
    if (this.state.meta) this.whole = true
    this.connection = 'offline'
    this.emit()
  }

  /**
   * An event came for a list that is shown as not reached and of which nothing was ever shown:
   * a slow relay has begun to answer. The rest usually follows within a moment, so the list is
   * not drawn wish by wish under the notice: see `lateHeld`.
   */
  private holdLate(): void {
    if (this.lateHeld) return
    this.lateHeld = true
    this.later(this.firstRetryMs, () => {
      if (!this.lateHeld) return
      this.lateHeld = false
      if (this.connection === 'offline' && this.state.meta) this.whole = true
      this.emit()
    })
  }

  private receive(e: NostrEvent): void {
    const slot = e.pubkey === this.myPubkey ? e.tags.find((t) => t[0] === 'd')?.[1] : undefined
    const before = slot === undefined ? undefined : this.state.get(slot)
    const r = this.state.ingest(e)
    if (!r.accepted) {
      if (slot !== undefined && before && (r.outcome === 'duplicate' || r.outcome === 'stale')) this.reached(slot, before, r.outcome === 'duplicate')
      return
    }
    const a = r.accepted
    // A version of mine from another device took the place of one that waited here: the relays
    // have the slot, and the older version is never sent.
    if (before && before.event.id !== a.event.id) this.forget(before.event.id)
    void cacheIfNewer(this.deps.db, this.topic, a.d, a.event).catch(() => undefined)
    if (a.type === 'item' || (a.type === 'claim' && a.event.pubkey === this.myPubkey)) this.rememberTitles()
    if (this.connection === 'offline' && !this.whole) this.holdLate()
    this.emit()
  }

  /**
   * A relay holds a version of this claim of mine, whatever my device was told when it sent it
   * (the answer to a send can be lost on the way back). The same version as here: nothing waits
   * for it any more. An earlier one: the claim has its place in line, so the version here is an
   * edit, sent as it is and never dated again.
   */
  private reached(d: string, current: AcceptedEvent, same: boolean): void {
    const id = current.event.id
    const wasUnsent = this.unsent.delete(id)
    const waited = same && this.pending.delete(id)
    if (!wasUnsent && !waited) return
    void cacheIfNewer(this.deps.db, this.topic, d, current.event, { pending: this.pending.has(id) }).catch(() => undefined)
    if (waited) this.emit()
  }

  /** Whether this version of a claim of mine is being sent right now (by this session or one before it). */
  private isSending(eventId: string): boolean {
    return inFlight.has(`${this.deps.db.name}:${eventId}`)
  }

  /**
   * Remembers the titles of items I claimed, so they can still be shown
   * after the owner removes an item or stops sharing the list (tombstones
   * carry no title).
   */
  private rememberTitles(): void {
    const items = this.state.items()
    const known = this.guest.claimTitles ?? {}
    const next: Record<string, string> = { ...known }
    let changed = false
    for (const c of this.myClaims()) {
      if (c.payload.status === 'withdrawn') continue
      const title = items.get(c.payload.itemId)?.payload?.title
      if (title === undefined || next[c.payload.itemId] === title) continue
      if (!(c.payload.itemId in next) && Object.keys(next).length >= LIMITS.claimTitles) continue
      next[c.payload.itemId] = title
      changed = true
    }
    if (!changed) return
    this.guest = { ...this.guest, claimTitles: next }
    const topic = this.topic
    void this.deps.db.guestLists
      .update(topic, { claimTitles: next })
      .catch(() => undefined)
  }

  private emit(): void {
    if (this.emitScheduled) return
    this.emitScheduled = true
    queueMicrotask(() => {
      this.emitScheduled = false
      this.snapshot = this.buildView()
      for (const l of [...this.listeners]) l()
    })
  }

  // ---- View ----

  private buildView(): GiverListView {
    // (The start of a late answer to a list that was never shown is kept back: `lateHeld`.)
    const held = this.lateHeld && this.connection === 'offline' && !this.whole
    const meta = held ? null : (this.state.meta?.payload ?? null)
    const itemEvents = this.state.items()
    const claims = this.state.claims()
    const byItem = new Map<string, ResolveClaim[]>()
    for (const c of claims) {
      const list = byItem.get(c.payload.itemId) ?? []
      list.push({ eventId: c.event.id, pubkey: c.event.pubkey, eventCreatedAt: c.event.created_at, payload: c.payload })
      byItem.set(c.payload.itemId, list)
    }
    const live = meta && meta.status === 'published' ? meta.itemIds : []
    const liveSet = new Set(live)
    const items: GiverItemView[] = []
    for (const id of live) {
      const item = itemEvents.get(id)?.payload
      if (!item) continue
      items.push({ item, state: resolveItemState(item, byItem.get(id) ?? [], { myPubkey: this.myPubkey }) })
    }
    const removed = new Map<string, RemovedItemView>()
    if (meta) {
      for (const c of this.myClaims()) {
        if (c.payload.status === 'withdrawn' || liveSet.has(c.payload.itemId)) continue
        let entry = removed.get(c.payload.itemId)
        if (!entry) {
          const item = itemEvents.get(c.payload.itemId)?.payload ?? null
          entry = { itemId: c.payload.itemId, item, myClaims: [] }
          const title = item?.title ?? this.guest.claimTitles?.[c.payload.itemId]
          if (title !== undefined) entry.title = title
        }
        entry.myClaims.push(c.payload)
        removed.set(c.payload.itemId, entry)
      }
    }
    const status: GiverListStatus = meta?.status === 'unpublished' ? 'unpublished' : this.connection
    const view: GiverListView = {
      topic: this.topic,
      status,
      meta,
      highlights: meta && meta.status === 'published' ? highlightsOf(meta) : [],
      items,
      removedItemsWithMyClaims: [...removed.values()],
      myPubkey: this.myPubkey,
      pendingClaimIds: this.myClaims()
        .filter((c) => this.pending.has(c.event.id))
        .map((c) => c.claimId),
    }
    if (this.guest.nickname) view.nickname = this.guest.nickname
    if (this.connection === 'loading' && !this.whole) view.reading = true
    if (this.connection === 'offline' && this.silent) view.silent = true
    return view
  }

  private myClaims(): AcceptedClaim[] {
    return this.state.claims().filter((c) => c.event.pubkey === this.myPubkey)
  }

  private myClaim(claimId: string): AcceptedClaim {
    const c = this.state.get(claimSlot(this.topic, claimId))
    if (!c || c.type !== 'claim' || c.event.pubkey !== this.myPubkey) {
      throw new HippoError('not-my-claim', 'claim not found or not yours')
    }
    return c
  }

  private liveItem(itemId: string): { item: ItemPayload; state: ItemState } {
    const meta = this.state.meta?.payload
    if (!meta) throw new HippoError('item-unavailable', 'list has not loaded yet')
    if (meta.status !== 'published') throw new HippoError('list-unpublished', 'this list is no longer shared')
    const found = this.buildView().items.find((v) => v.item.id === itemId)
    if (!found) throw new HippoError('item-unavailable', 'item is not on this list')
    return found
  }

  // ---- Claim actions ----

  /** A version that was replaced or accepted no longer waits for anything. */
  private forget(eventId: string): void {
    this.pending.delete(eventId)
    this.unsent.delete(eventId)
  }

  /**
   * One version of a claim is signed and saved at a time, so each gets a later `created_at`
   * than the one before, and each is built from the version before it and not from a copy read
   * earlier. Sending is not part of the turn: a second change to the same claim (bought,
   * straight after getting it) is saved and answered while the first is still on its way.
   */
  private turn<T>(claimId: string, fn: () => Promise<T>): Promise<T> {
    return serialize(`${this.deps.db.name}:claim:${claimId}`, fn)
  }

  /**
   * Signs and saves the next version of a claim; call it inside the claim's `turn` and hand the
   * result to `deliver`. The event is written to the cache (marked pending) before it is shown,
   * so a failed write never leaves a claim that exists only on screen. `fresh` marks a new
   * claim: its slot is `unsent` until a relay accepts it, and so is every edit made before then.
   */
  private async sign(payload: ClaimPayload, fresh: boolean): Promise<SignedClaim> {
    const d = claimSlot(this.topic, payload.id)
    const prev = await getCachedEvent(this.deps.db, this.topic, d)
    const current = this.state.get(d)
    const previousCreatedAt = Math.max(prev?.event.created_at ?? -1, current?.event.created_at ?? -1)
    const event = buildClaimEvent(payload, this.keys.claimsKey, {
      topic: this.topic,
      secretKey: this.guest.guestSecretKey,
      createdAt: nextCreatedAt(this.deps.now(), previousCreatedAt < 0 ? undefined : previousCreatedAt),
    })
    const unsent = fresh || prev?.unsent === true || (current !== undefined && this.unsent.has(current.event.id))
    await cacheIfNewer(this.deps.db, this.topic, d, event, { pending: true, unsent })
    // The version this one replaces is never sent again, so nothing waits for it.
    if (current) this.forget(current.event.id)
    this.pending.add(event.id)
    if (unsent) this.unsent.add(event.id)
    inFlight.add(`${this.deps.db.name}:${event.id}`)
    this.state.ingest(event)
    this.rememberTitles()
    this.emit()
    return { event, payload, local: this.judge(event, payload) }
  }

  /** Reports a signed version as saved, sends it, and settles what waits for it. */
  private async deliver({ event, payload, local }: SignedClaim, onLocal?: OnLocalClaim, answered = false): Promise<ClaimActionResult> {
    const d = claimSlot(this.topic, payload.id)
    try {
      onLocal?.({ claim: payload, outcome: local })
    } catch {
      // A failing listener never stops the claim from being sent.
    }
    let result: PublishResult
    const began = Date.now()
    try {
      // Made while the browser is offline, a gift is not on its way: it waits, and gets its date
      // when it is first sent (the retry, or the browser coming back online), not the date it
      // was written. A send begun now could sit out the timeout and arrive with this moment's
      // date, ahead of a gift someone else made and saw counted in the meantime. The browser's
      // word is not the last one: a repair that the relays have just answered (`answered`) sends,
      // since a browser can say it is offline on a network that works.
      result = !answered && browserOffline() ? { ok: false, relays: [] } : await this.transport.publish(event)
    } finally {
      inFlight.delete(`${this.deps.db.name}:${event.id}`)
    }
    const current = this.state.get(d)
    if (current?.event.id !== event.id) {
      // A later version of this claim took this one's place while it was being sent. This one is
      // finished whatever the relays said (the later version has its own send). Judged again it
      // would read as out of date, which says nothing about the action, so what held when it was
      // saved stands.
      this.forget(event.id)
      if (!current) {
        // The list never took this version (it is full): nothing is kept of it, so it does not
        // come back as a claim that waits to be sent.
        const kept = await getCachedEvent(this.deps.db, this.topic, d)
        if (kept?.event.id === event.id) await deleteCachedEvent(this.deps.db, this.topic, d)
      }
      if (result.ok && current && this.unsent.delete(current.event.id)) {
        // The slot has reached a relay with its first date, so the later version is an edit and
        // not a first send: a retry sends it as it is, without a new date.
        await cacheIfNewer(this.deps.db, this.topic, d, current.event, { pending: this.pending.has(current.event.id) })
      }
      this.emit()
      return { claim: payload, result, outcome: local }
    }
    if (result.ok) {
      this.forget(event.id)
      await cacheIfNewer(this.deps.db, this.topic, d, event)
      this.emit()
    } else {
      this.scheduleRetry(Date.now() - began)
    }
    return { claim: payload, result, outcome: this.judge(event, payload) }
  }

  /** A new claim: signed, saved, answered and sent. */
  private async publishClaim(payload: ClaimPayload, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    return this.deliver(await this.turn(payload.id, () => this.sign(payload, true)), onLocal)
  }

  /** A change to a claim of mine, built from the claim as it is when its turn comes. */
  private async amend(claimId: string, build: (prev: ClaimPayload) => ClaimPayload, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    return this.deliver(await this.turn(claimId, () => this.sign(build(this.myClaim(claimId).payload), false)), onLocal)
  }

  /**
   * A resend the app decides on (repair, a new nickname): `build` sees the claim as it is when
   * its turn comes and returns nothing when there is no longer anything to send.
   */
  private async resend(claimId: string, build: (current: AcceptedClaim) => ClaimPayload | null, answered = false): Promise<ClaimActionResult | null> {
    const signed = await this.turn(claimId, async () => {
      const current = this.state.get(claimSlot(this.topic, claimId))
      if (!current || current.type !== 'claim' || current.event.pubkey !== this.myPubkey) return null
      const next = build(current)
      return next ? this.sign(next, false) : null
    })
    return signed ? this.deliver(signed, undefined, answered) : null
  }

  /**
   * Runs the receiving rules (validation, slot ownership, last writer wins) and claim
   * resolution on my event the way another device holding the same events would: a fresh
   * state is built from everything this device has, with my event added last.
   */
  private judge(event: NostrEvent, payload: ClaimPayload): ClaimOutcome {
    const checked = receiveEvent(event, this.state.ctx)
    if (!checked.ok) return { kind: 'rejected', reason: checked.reason }
    const fresh = new ListState(this.state.ctx)
    fresh.ingestBatch(this.state.all().map((a) => a.event).filter((e) => e.id !== event.id))
    const r = fresh.ingest(event)
    if (r.outcome !== 'accepted' && r.outcome !== 'duplicate') return { kind: 'rejected', reason: r.outcome }
    if (payload.status === 'withdrawn') return { kind: 'counted' }
    const meta = fresh.meta?.payload
    const item = fresh.items().get(payload.itemId)?.payload
    if (!meta || meta.status !== 'published' || !item || !meta.itemIds.includes(payload.itemId)) return { kind: 'not-counted', reason: 'unavailable' }
    const claims: ResolveClaim[] = fresh
      .claims()
      .filter((c) => c.payload.itemId === payload.itemId)
      .map((c) => ({ eventId: c.event.id, pubkey: c.event.pubkey, eventCreatedAt: c.event.created_at, payload: c.payload }))
    const row = resolveItemState(item, claims).rows.find((x) => x.claimId === payload.id)
    if (!row) return { kind: 'not-counted', reason: 'unavailable' }
    if (row.conflict) return { kind: 'not-counted', reason: 'taken' }
    if (row.currencyMismatch) return { kind: 'not-counted', reason: 'currency' }
    return { kind: 'counted' }
  }

  private newClaim(itemId: string, fields: Pick<ClaimPayload, 'kind' | 'quantity' | 'amount'>): ClaimPayload {
    const now = this.deps.now()
    const c: ClaimPayload = { v: 1, id: randomId(), itemId, kind: fields.kind, status: 'reserved', createdAt: now, updatedAt: now }
    if (fields.quantity !== undefined) c.quantity = fields.quantity
    if (fields.amount !== undefined) c.amount = fields.amount
    if (this.guest.nickname) c.nickname = this.guest.nickname
    return c
  }

  /** "I'll get this" (FR-19). On an item that already has pledges, use `coverTheRest`. */
  async claim(itemId: string, quantity = 1, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    const { state } = this.liveItem(itemId)
    if (state.pledgeCount > 0) throw new HippoError('invalid-input', 'this item has pledges; use "cover the rest"')
    if (!Number.isSafeInteger(quantity) || quantity < 1) throw new HippoError('invalid-input', 'quantity must be a positive integer')
    if (quantity > state.remainingQuantity) throw new HippoError('item-unavailable', 'not enough quantity left')
    return this.publishClaim(this.newClaim(itemId, { kind: 'full', quantity }), onLocal)
  }

  /** Pledge `amount` minor units in the item currency (FR-20). */
  async pledge(itemId: string, amount: number, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    const { item, state } = this.liveItem(itemId)
    if (!item.allowContributions) throw new HippoError('contributions-disabled', 'this item does not accept contributions')
    if (!item.price) throw new HippoError('contributions-disabled', 'this item has no price to contribute towards')
    this.checkAmount(amount)
    // Nothing is needed any more (someone is getting it, or it is paid for): a new pledge would
    // only be surplus. Two pledges that cross on the way can still add up to more than the price.
    if (state.remainingAmount === 0) throw new HippoError('item-unavailable', 'this item is already fully covered')
    return this.publishClaim(this.newClaim(itemId, { kind: 'pledge', amount: { amount, currency: item.price.currency } }), onLocal)
  }

  /**
   * Pledges exactly what is still needed (PRD 4.6). Like `pledge`, refused
   * with `contributions-disabled` when the item does not take contributions
   * (for example after the owner turned them off).
   */
  async coverTheRest(itemId: string, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    const { item, state } = this.liveItem(itemId)
    if (!item.allowContributions) throw new HippoError('contributions-disabled', 'this item does not accept contributions')
    if (!item.price || state.remainingAmount === undefined) {
      throw new HippoError('contributions-disabled', 'this item has no price; claim it instead')
    }
    if (state.remainingAmount <= 0) throw new HippoError('item-unavailable', 'this item is already fully covered')
    return this.publishClaim(
      this.newClaim(itemId, { kind: 'pledge', amount: { amount: state.remainingAmount, currency: item.price.currency } }),
      onLocal,
    )
  }

  private checkAmount(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > LIMITS.amount) {
      throw new HippoError('invalid-input', 'amount must be a positive whole number of minor units')
    }
  }

  /** Changes the quantity of a full claim or the amount of a pledge. */
  async updateClaim(claimId: string, change: { quantity?: number; amount?: number }, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    return this.amend(
      claimId,
      (prev) => {
        if (prev.status === 'withdrawn') throw new HippoError('invalid-input', 'claim was withdrawn')
        const next: ClaimPayload = { ...prev, updatedAt: Math.max(this.deps.now(), prev.updatedAt + 1) }
        if (prev.kind === 'full' && change.quantity !== undefined) {
          if (!Number.isSafeInteger(change.quantity) || change.quantity < 1 || change.quantity > LIMITS.quantity) {
            throw new HippoError('invalid-input', 'quantity must be a positive integer')
          }
          next.quantity = change.quantity
        }
        if (prev.kind === 'pledge' && change.amount !== undefined && prev.amount) {
          this.checkAmount(change.amount)
          // Once contributions are closed (or the item is gone), a pledge may shrink but never grow.
          const item = this.state.items().get(prev.itemId)?.payload
          if (change.amount > prev.amount.amount && !item?.allowContributions) {
            throw new HippoError('contributions-disabled', 'this item no longer accepts contributions; a pledge can only be lowered')
          }
          next.amount = { amount: change.amount, currency: prev.amount.currency }
        }
        return next
      },
      onLocal,
    )
  }

  async markPurchased(claimId: string, purchased = true, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    return this.amend(
      claimId,
      (prev) => {
        if (prev.status === 'withdrawn') throw new HippoError('invalid-input', 'claim was withdrawn')
        return { ...prev, status: purchased ? 'purchased' : 'reserved', updatedAt: Math.max(this.deps.now(), prev.updatedAt + 1) }
      },
      onLocal,
    )
  }

  async withdraw(claimId: string, onLocal?: OnLocalClaim): Promise<ClaimActionResult> {
    return this.amend(claimId, (prev) => ({ ...prev, status: 'withdrawn', updatedAt: Math.max(this.deps.now(), prev.updatedAt + 1) }), onLocal)
  }

  /** Sets the nickname for future claims; with `applyToExisting`, republishes my live claims with it. */
  async setNickname(nickname: string | undefined, options: { applyToExisting?: boolean; onSaved?: () => void } = {}): Promise<ClaimActionResult[]> {
    const clean = cleanNickname(nickname)
    const guest = { ...this.guest }
    if (clean) guest.nickname = clean
    else delete guest.nickname
    await this.deps.db.guestLists.put(guest)
    this.guest = guest
    this.emit()
    // The name is saved here; gifts already marked are sent again with it after this.
    try {
      options.onSaved?.()
    } catch {
      // A failing listener never stops the gifts from being sent again.
    }
    if (!options.applyToExisting) return []
    const out: ClaimActionResult[] = []
    // Each claim is read again when its turn comes: one changed while the others were being
    // sent (marked bought, taken back) keeps that change.
    for (const claimId of this.myClaims().map((c) => c.claimId)) {
      const sent = await this.resend(claimId, ({ payload }) => {
        if (payload.status === 'withdrawn' || payload.nickname === clean) return null
        const next: ClaimPayload = { ...payload, updatedAt: Math.max(this.deps.now(), payload.updatedAt + 1) }
        if (clean) next.nickname = clean
        else delete next.nickname
        return next
      })
      if (sent) out.push(sent)
    }
    return out
  }

  // ---- Repair (PROTOCOL.md section 8) ----

  /**
   * Reads the topic again from the relays and takes in what they hold; sends nothing. For a
   * caller that is about to tell the giver a claim was sent: a relay that accepted it says
   * nothing about a claim for the same wish it already held, and this read brings that one in.
   */
  async refresh(options: { timeoutMs?: number } = {}): Promise<NostrEvent[]> {
    const remote = await this.transport.fetch(giverFilter(this.topic), options.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs })
    // A list closed while the read was under way takes nothing in any more.
    if (!this.stopped) for (const e of remote) this.receive(e)
    return remote
  }

  /** Fetches the topic from relays and republishes cached events they are missing. */
  async repair(options: { timeoutMs?: number } = {}): Promise<PublishResult[]> {
    return this.repairFrom(await this.refresh(options))
  }

  /**
   * My claims first: a claim no relay has ever accepted is re-stamped with
   * the current time and sent (so an offline draft is dated when it reaches
   * the relays); a live claim close to expiry is re-signed; anything else
   * the relays lack is republished unchanged. Then other authors' current
   * events the relays lack (optional in the protocol, cheap, and it helps
   * lists survive relay loss). Expired events are never sent.
   */
  private async repairFrom(remote: readonly NostrEvent[]): Promise<PublishResult[]> {
    const now = this.deps.now()
    const results: PublishResult[] = []
    const resent = new Set<string>()
    // The relays hold this list's events, so an answer with events in it is a connection that works.
    const answered = remote.length > 0

    // Sending one claim can take seconds, so each is read again when its turn comes: what is
    // sent is the claim as it is then, never a copy from before a change made in the meantime.
    for (const { claimId, d } of this.myClaims()) {
      const sent = await this.resend(claimId, ({ event, payload }) => {
        // A version on its way is answered by its own send. Dated again here, a claim that a
        // relay is about to accept would move later in line.
        if (this.isSending(event.id)) return null
        if (this.unsent.has(event.id)) {
          const at = this.deps.now()
          return { ...payload, createdAt: at, updatedAt: Math.max(at, payload.updatedAt) }
        }
        return payload.status !== 'withdrawn' && expiresSoon(event, now) ? payload : null
      }, answered)
      if (sent) {
        results.push(sent.result)
        resent.add(d)
      }
    }

    const remoteBySlot = new Map<string, NostrEvent>()
    for (const e of remote) {
      const d = e.tags.find((t) => t[0] === 'd')?.[1]
      if (d === undefined) continue
      const cur = remoteBySlot.get(`${e.pubkey}:${d}`)
      if (!cur || e.created_at > cur.created_at) remoteBySlot.set(`${e.pubkey}:${d}`, e)
    }
    const missing = this.state.all().filter((a) => {
      if (isExpired(a.event, now) || resent.has(a.d) || this.isSending(a.event.id)) return false
      const r = remoteBySlot.get(`${a.event.pubkey}:${a.d}`)
      return this.pending.has(a.event.id) || !r || (r.id !== a.event.id && r.created_at <= a.event.created_at)
    })
    missing.sort((a, b) => Number(b.event.pubkey === this.myPubkey) - Number(a.event.pubkey === this.myPubkey))
    for (const a of missing) {
      const result = await this.transport.publish(a.event)
      results.push(result)
      if (result.ok && this.pending.has(a.event.id)) {
        this.forget(a.event.id)
        await cacheIfNewer(this.deps.db, this.topic, a.d, a.event)
        this.emit()
      }
    }
    // Whatever still waits is tried again: also what waited when the list was opened, and a
    // version another session of this tab was sending, whose own send may yet fail.
    if (this.pending.size > 0) this.scheduleRetry()
    return results
  }
}

/**
 * Opens a remembered list as a giver. Refuses with `own-list` when this
 * device owns, rotated or deleted the list (FR-25), and `not-found` when it
 * was never added. Call `start()` on the result; call `stop()` when the
 * screen unmounts.
 */
export async function openGuestList(deps: CoreDeps, topic: string, options: GiverSessionOptions = {}): Promise<GiverListSession> {
  const guest = await deps.db.guestLists.get(topic)
  if (await isOwnListIdentity(deps.db, { topic, ...(guest ? { ownerPubkey: guest.ownerPubkey } : {}) })) {
    throw new HippoError('own-list', OWN_LIST_MESSAGE)
  }
  if (!guest || guest.hiddenAt !== undefined) throw new HippoError('not-found', 'list not found on this device')
  guest.lastOpenedAt = deps.now()
  await deps.db.guestLists.put(guest)
  return new GiverListSession(deps, guest, options)
}
