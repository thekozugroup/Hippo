import type { NostrEvent } from 'nostr-tools/core'
import type { Filter } from 'nostr-tools/filter'

export type { NostrEvent, Filter }

export interface RelayResult {
  relay: string
  ok: boolean
  /** Relay message on OK, or the error / timeout reason. */
  message?: string
}

export interface PublishResult {
  /** True when at least one relay accepted the event. */
  ok: boolean
  relays: RelayResult[]
}

export type Unsubscribe = () => void

/**
 * Passed to `onEose`. An addition to PROTOCOL.md's signature (callers may
 * ignore it): SimplePool also signals EOSE when every relay failed, and the
 * giver view needs to tell "caught up" from "offline".
 */
export interface EoseInfo {
  /** Relays with an open connection. */
  relaysReached: number
  /** Relays that answered the request (sent EOSE). Zero means nothing was heard, even if sockets are open. */
  relaysAnswered: number
  relaysTotal: number
  /** What each relay that answered sent before its EOSE, so a caller can tell which relay lacks an event. */
  answers?: readonly RelayAnswer[]
}

/** One relay's answer to a request: the ids it sent before its EOSE (over every page of a read), as the relay claims them (unverified). */
export interface RelayAnswer {
  relay: string
  ids: ReadonlySet<string>
  /** The lowest `created_at` among them. A relay that caps its answers sends the newest, so nothing is known below this. */
  oldest?: number
  /**
   * Only in a read (`ReadOptions`): true when the relay sent everything it holds for the filter
   * (its last page was not full), false when paging stopped before that (a bound, a time limit, or a
   * page that brought nothing new), so nothing is known at or below `oldest`. Absent when the
   * transport did not page.
   */
  complete?: boolean
}

/**
 * A relay that sent fewer events than this for one request sent all it holds. From this many on it
 * may have capped its answer to the newest (the default relays cap at 100 to 5,000), so a read asks
 * it for the page before.
 */
export const PAGE_FLOOR = 100

/**
 * Passed to `subscribe` for a one-time read rather than a live subscription. Relays cap how many
 * events they return for one request (100 to 5,000 for the default relays) and send the newest, so
 * after a relay's EOSE, when it sent a full page, the transport asks it again with `until` set to
 * the oldest `created_at` it sent, until a page is not full or brings no new event. `onEose` comes
 * once every relay finished (or gave up). No live events: each relay's request is closed when done.
 */
export interface ReadOptions {
  /** Asked before each further page: false stops paging (the caller keeps no more events). */
  more?: () => boolean
  /** Called when a relay answered a page and is asked for the next, so a caller can extend its own time limit. */
  onPage?: () => void
  /** Paging stops this long after the read started; relays still paging then count as answered, incompletely. */
  maxMs?: number
}

/** PROTOCOL.md section 7. Implementations never throw for a single relay failure. */
export interface Transport {
  publish(event: NostrEvent): Promise<PublishResult>
  subscribe(filter: Filter, onEvent: (e: NostrEvent) => void, onEose?: (info: EoseInfo) => void, read?: ReadOptions): Unsubscribe
  fetch(filter: Filter, opts?: { timeoutMs?: number }): Promise<NostrEvent[]>
  close(): void
}

/**
 * Shared lists and guest lists each carry their own relay list, so services
 * ask for a transport per relay set.
 */
export type TransportProvider = (relays: readonly string[]) => Transport

/** A provider that ignores relay lists; used with MemoryTransport in tests. */
export function staticTransport(t: Transport): TransportProvider {
  return () => t
}
