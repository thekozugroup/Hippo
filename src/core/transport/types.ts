import type { NostrEvent } from 'nostr-tools/core'
import type { Filter } from 'nostr-tools/filter'

export type { NostrEvent, Filter }

export interface RelayResult {
  relay: string
  ok: boolean
  /** Relay message on OK, or the error / timeout reason. */
  message?: string
}

/** What a send that gave up says while the device is offline (`RelayResult.message`). */
export const OFFLINE_MESSAGE = 'offline'
/** What a send says that gave up waiting for a relay's answer: the relay may have the event all the same. */
export const TIMED_OUT_MESSAGE = 'publish timed out'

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

/** One relay's answer to a request: the ids it sent before its EOSE, as the relay claims them (unverified). */
export interface RelayAnswer {
  relay: string
  ids: ReadonlySet<string>
  /** The lowest `created_at` among them. A relay that caps its answers sends the newest, so nothing is known below this. */
  oldest?: number
}

/** PROTOCOL.md section 7. Implementations never throw for a single relay failure. */
export interface Transport {
  /** The relays this transport talks to, when it knows them (for reports such as "Check servers"). */
  readonly relays?: readonly string[]
  publish(event: NostrEvent): Promise<PublishResult>
  /**
   * `onStored` is called once, when the first relay that holds something for the filter has sent
   * all it holds (before `onEose`, which waits for every relay): from then on what has arrived is
   * a whole answer and no longer part of one. A transport that cannot tell does not call it.
   *
   * `onLate` is called once, when `onEose` said that no relay had answered and a relay then
   * sends all it holds after all, on the subscription that is still open (a relay that is slow,
   * not away). A transport that cannot tell does not call it.
   */
  subscribe(filter: Filter, onEvent: (e: NostrEvent) => void, onEose?: (info: EoseInfo) => void, onStored?: () => void, onLate?: () => void): Unsubscribe
  fetch(filter: Filter, opts?: { timeoutMs?: number }): Promise<NostrEvent[]>
  /**
   * As `fetch`, and whether any relay answered at all. A relay that was reached and holds
   * nothing for the filter has answered; no events and no answer says nothing of what the
   * relays hold (the device is offline, the relays are away or slow). A transport that cannot
   * tell leaves it out, and its `fetch` is taken for an answer.
   */
  fetchAnswered?(filter: Filter, opts?: { timeoutMs?: number }): Promise<{ events: NostrEvent[]; answered: boolean }>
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
