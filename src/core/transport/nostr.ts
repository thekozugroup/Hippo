// Transport over public Nostr relays using nostr-tools' SimplePool.

import { SimplePool } from 'nostr-tools/pool'
import { normalizeURL } from 'nostr-tools/utils'
import { LIMITS } from '../model/limits.ts'
import { OFFLINE_MESSAGE, TIMED_OUT_MESSAGE } from './types.ts'
import type { EoseInfo, Filter, NostrEvent, PublishResult, RelayAnswer, RelayResult, Transport, TransportProvider, Unsubscribe } from './types.ts'

export interface NostrTransportOptions {
  /** Share one pool (and its sockets) between transports for different relay sets. */
  pool?: SimplePool
  publishTimeoutMs?: number
  fetchTimeoutMs?: number
  /** How long a subscription waits for a relay's EOSE before treating it as done. */
  eoseTimeoutMs?: number
  /** How long a relay's answer to a send is still heard after the send has given up on it. */
  lateAnswerMs?: number
  /** Whether the device says it has no connection. Default: the browser's `navigator.onLine` is false. */
  offline?: () => boolean
  /** How long a send waits for its answer while the device says it has no connection. */
  offlineTimeoutMs?: number
  /** How long after such a send the next ones give up at once, while the device still says so. */
  offlineKnownMs?: number
}

const DEFAULT_PUBLISH_TIMEOUT = 8000
const DEFAULT_FETCH_TIMEOUT = 6000
const DEFAULT_EOSE_TIMEOUT = 6000
/**
 * A device that says it is offline is taken at its word, but not blindly: the send is still
 * tried (the word is sometimes wrong), and it gives up after this long, not after
 * `publishTimeoutMs`, so the person is told at once. An answer that comes later is still taken.
 */
const DEFAULT_OFFLINE_TIMEOUT = 1000
/**
 * After a send has ended that way, the sends that follow while the device still says it is
 * offline give up at once for this long: an action that makes several sends in a row (a new
 * link, a stop) is then answered after one wait, not one wait per send. They are still tried.
 */
const DEFAULT_OFFLINE_KNOWN = 4000
const browserOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false
export { OFFLINE_MESSAGE, TIMED_OUT_MESSAGE }
/** How often a send that waits for its answer looks whether its connection is still there. */
const CONNECTION_CHECK_MS = 200
/**
 * A send gives up after `publishTimeoutMs`, and the relay's answer is still listened for this
 * long from when it was sent: on a very slow connection the relay has the event and its answer
 * is only late.
 */
const DEFAULT_LATE_ANSWER = 20_000
/** How long an answer nobody waited for any more is kept for the next send of the same event. */
const LATE_ANSWER_KEEP_MS = 10 * 60_000
const LATE_ANSWERS_MAX = 200

interface OpenPublish {
  timeout?: ReturnType<typeof setTimeout>
}

/**
 * The sends a relay of the library is waiting on, by event id. Not part of its public types
 * (nostr-tools 2.26: `AbstractRelay.openEventPublishes`); nostr.test.ts fails if it goes away.
 */
export function openPublishes(relay: object): Map<string, OpenPublish> | undefined {
  const open = (relay as { openEventPublishes?: unknown }).openEventPublishes
  return open instanceof Map ? (open as Map<string, OpenPublish>) : undefined
}

function message(e: unknown): string {
  if (e instanceof Error) return e.message
  return typeof e === 'string' ? e : 'unknown error'
}

/** The part of the library's relay that a send uses. */
interface SendingRelay {
  readonly connected: boolean
  publishTimeout: number
  publish(event: NostrEvent): Promise<string>
}

/** One event on its way to one relay: every send of that event there waits on the same one. */
interface Flight {
  answer: Promise<string>
  /** The sends still waiting for the answer. */
  waiting: number
}

/** Open flights by relay (the pool's relay object, which transports may share) and event id. */
const flights = new WeakMap<object, Map<string, Flight>>()
/** Answers that came when no send waited for them any more, by relay address and event id. */
const lateAnswers = new Map<string, { said: string; until: number }>()

/** When a relay last answered a send (`lastSendAnswerAt`). */
let sendAnsweredAt = -Infinity

/**
 * When a relay last answered a send from this page, as `Date.now()` (`-Infinity`: none has).
 * A send that gave up waiting can tell relays that answer slowly (an earlier send of the same
 * action was answered meanwhile, late) from relays that do not answer at all.
 */
export function lastSendAnswerAt(): number {
  return sendAnsweredAt
}

function keepLate(key: string, said: string): void {
  const now = Date.now()
  for (const [k, v] of lateAnswers) if (v.until <= now || lateAnswers.size >= LATE_ANSWERS_MAX) lateAnswers.delete(k)
  lateAnswers.set(key, { said, until: now + LATE_ANSWER_KEEP_MS })
}

/** The answer kept for this event, once: the send that asks gets it, and the next one is sent. */
function takeLate(key: string): string | undefined {
  const kept = lateAnswers.get(key)
  if (!kept) return undefined
  lateAnswers.delete(key)
  return kept.until > Date.now() ? kept.said : undefined
}

/**
 * Sends the event to the relay, or joins the send of the same event that is still open there.
 * The library keeps one record per event id: a second `publish` of the same event would replace
 * the first one's, whose timer then ends the second as timed out.
 *
 * A flight whose connection is lost ends there: the library keeps it open until its own timeout
 * (it connects again later by itself, and does not send again), so a retry would wait for an
 * answer that cannot come. The library's record of it is ended with it (`openPublishes`).
 */
function fly(relay: SendingRelay, key: string, event: NostrEvent, lateAnswerMs: number): Flight {
  let open = flights.get(relay)
  if (!open) flights.set(relay, (open = new Map()))
  const had = open.get(event.id)
  if (had) return had
  const mine = open
  const flight: Flight = {
    waiting: 0,
    answer: new Promise<string>((resolve, reject) => {
      // The library's own limit for a send (4.4 s by default) is not the one that counts here.
      relay.publishTimeout = lateAnswerMs
      const answer = relay.publish(event)
      // The record is made before `publish` first waits, so this one is this flight's.
      const records = openPublishes(relay)
      const record = records?.get(event.id)
      const watch = setInterval(() => {
        if (relay.connected) return
        clearInterval(watch)
        if (record && records?.get(event.id) === record) {
          clearTimeout(record.timeout)
          records.delete(event.id)
        }
        reject(new Error('connection lost'))
      }, CONNECTION_CHECK_MS)
      answer.then(
        (said) => {
          clearInterval(watch)
          resolve(said)
        },
        (e: unknown) => {
          clearInterval(watch)
          reject(e)
        },
      )
    }),
  }
  open.set(event.id, flight)
  flight.answer.then(
    (said) => {
      mine.delete(event.id)
      sendAnsweredAt = Date.now()
      // Nobody is waiting any more: the next send of this event hears it.
      if (flight.waiting === 0) keepLate(key, said)
    },
    () => {
      mine.delete(event.id)
    },
  )
  return flight
}

export class NostrTransport implements Transport {
  readonly relays: readonly string[]
  private readonly pool: SimplePool
  private readonly ownsPool: boolean
  private readonly publishTimeoutMs: number
  private readonly fetchTimeoutMs: number
  private readonly eoseTimeoutMs: number
  private readonly lateAnswerMs: number
  private readonly offline: () => boolean
  private readonly offlineTimeoutMs: number
  private readonly offlineKnownMs: number
  /** When a send last ended without an answer after its own wait, while the device said it was offline. */
  private offlineFoundAt = -Infinity
  private readonly closers = new Set<() => void>()

  constructor(relays: readonly string[], options: NostrTransportOptions = {}) {
    this.relays = [...new Set(relays)]
    this.ownsPool = options.pool === undefined
    this.pool = options.pool ?? new SimplePool({ enableReconnect: true })
    this.publishTimeoutMs = options.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT
    this.eoseTimeoutMs = options.eoseTimeoutMs ?? DEFAULT_EOSE_TIMEOUT
    this.lateAnswerMs = Math.max(options.lateAnswerMs ?? DEFAULT_LATE_ANSWER, this.publishTimeoutMs + 500)
    this.offline = options.offline ?? browserOffline
    this.offlineTimeoutMs = Math.min(options.offlineTimeoutMs ?? DEFAULT_OFFLINE_TIMEOUT, this.publishTimeoutMs + 500)
    this.offlineKnownMs = options.offlineKnownMs ?? DEFAULT_OFFLINE_KNOWN
  }

  /**
   * One relay's answer to a send. The send ends once, whichever comes first: the answer, a lost
   * connection, or its time limit (which counts the connecting too). At the limit the caller is
   * told it failed, and the event stays on its way (`fly`): an answer that comes later is kept,
   * and the retry of the same event gets it at once, or joins the flight while it is still open.
   * While the device says it is offline the limit is short (`offlineTimeoutMs`), and after one
   * send has waited that out the next ones do not wait at all for a while (`offlineKnownMs`).
   */
  private publishTo(url: string, event: NostrEvent): Promise<string> {
    const key = `${url}\n${event.id}`
    const late = takeLate(key)
    if (late !== undefined) return Promise.resolve(late)
    return new Promise<string>((resolve, reject) => {
      let over = false
      let flight: Flight | undefined
      const offline = this.offline()
      // (Only a send that waited itself is remembered, so one in a while is given its time.)
      const known = offline && Date.now() - this.offlineFoundAt < this.offlineKnownMs
      const end = (settle: () => void) => {
        if (over) return
        over = true
        clearTimeout(limit)
        settle()
      }
      // This send found no answer while the device says it is offline, by its limit or by a
      // connection that failed: that is known for the ones that follow.
      const failed = (e: unknown) =>
        end(() => {
          if (offline && !known) this.offlineFoundAt = Date.now()
          reject(e)
        })
      const limit = setTimeout(
        () => {
          if (flight && !over) flight.waiting--
          failed(new Error(offline ? OFFLINE_MESSAGE : TIMED_OUT_MESSAGE))
        },
        offline ? (known ? 0 : this.offlineTimeoutMs) : this.publishTimeoutMs + 500,
      )
      this.pool.ensureRelay(url, { connectionTimeout: Math.max(this.publishTimeoutMs * 0.8, this.publishTimeoutMs - 1000) }).then(
        (relay) => {
          // Given up while connecting: nothing is sent after the caller was told it failed.
          if (over) return
          flight = fly(relay, key, event, this.lateAnswerMs)
          flight.waiting++
          flight.answer.then(
            (said) =>
              end(() => {
                // A relay answers: the device is not offline, whatever it says.
                this.offlineFoundAt = -Infinity
                resolve(said)
              }),
            failed,
          )
        },
        failed,
      )
    })
  }

  async publish(event: NostrEvent): Promise<PublishResult> {
    const settled = await Promise.allSettled(
      this.relays.map((url) => this.publishTo(url, event)),
    )
    const relays: RelayResult[] = settled.map((s, i) => {
      const relay = this.relays[i] ?? ''
      if (s.status === 'fulfilled') return { relay, ok: true, message: s.value }
      return { relay, ok: false, message: message(s.reason) }
    })
    return { ok: relays.some((r) => r.ok), relays }
  }

  /**
   * One subscription per relay, so the transport knows which relays really
   * answered (sent EOSE). A relay that accepts the socket but never answers
   * does not count as answered: after `eoseTimeoutMs` `onEose` reports it, and
   * the caller can tell "no relay answered" from "the relays have nothing". The
   * subscription stays open after that, and a relay whose answer is only late
   * is reported then (`onLate`).
   */
  subscribe(filter: Filter, onEvent: (e: NostrEvent) => void, onEose?: (info: EoseInfo) => void, onStored?: () => void, onLate?: () => void): Unsubscribe {
    let closed = false
    let eosed = false
    let stored = false
    // `onEose` said that no relay had answered: the first one that does after all is told (`onLate`).
    let unanswered = false
    const answered = new Set<string>()
    const settled = new Set<string>()
    const subs: { close: (reason?: string) => void }[] = []
    const seen = new Set<string>()
    // What each relay sent before it settled; nothing is recorded after that, so a subscription
    // that stays open for live events does not grow.
    const sent = new Map<string, { ids: Set<string>; oldest?: number }>()
    const note = (url: string, e: NostrEvent): void => {
      if (eosed || settled.has(url)) return
      let s = sent.get(url)
      if (!s) sent.set(url, (s = { ids: new Set() }))
      if (s.ids.size >= LIMITS.eventsPerFetch) return
      s.ids.add(e.id)
      if (s.oldest === undefined || e.created_at < s.oldest) s.oldest = e.created_at
    }
    const fireEose = (): void => {
      if (eosed || closed) return
      eosed = true
      clearTimeout(guard)
      const answers: RelayAnswer[] = [...answered].map((relay) => {
        const s = sent.get(relay)
        return { relay, ids: s?.ids ?? new Set<string>(), ...(s?.oldest !== undefined ? { oldest: s.oldest } : {}) }
      })
      sent.clear()
      unanswered = answered.size === 0
      onEose?.({ ...this.connectionInfo(), relaysAnswered: answered.size, answers })
    }
    const settle = (url: string, didAnswer: boolean): void => {
      if (settled.has(url)) return
      if (didAnswer) answered.add(url)
      settled.add(url)
      if (didAnswer && eosed && unanswered && !closed) {
        unanswered = false
        onLate?.()
      }
      // The first relay that had something has sent all of it.
      if (didAnswer && !stored && !eosed && !closed && (sent.get(url)?.ids.size ?? 0) > 0) {
        stored = true
        onStored?.()
      }
      if (settled.size >= this.relays.length) fireEose()
    }
    const guard = setTimeout(fireEose, this.eoseTimeoutMs)
    for (const url of this.relays) {
      void (async () => {
        let relay: Awaited<ReturnType<SimplePool['ensureRelay']>>
        try {
          relay = await this.pool.ensureRelay(url, { connectionTimeout: this.eoseTimeoutMs })
        } catch {
          settle(url, false)
          return
        }
        if (closed) return
        try {
          const sub = relay.subscribe([filter], {
            // Only a real EOSE counts as an answer: the library's own timeout is pushed past ours.
            eoseTimeout: this.eoseTimeoutMs + 60_000,
            onevent: (e) => {
              if (closed) return
              note(url, e)
              if (seen.has(e.id)) return
              if (seen.size < LIMITS.eventsPerFetch) seen.add(e.id)
              onEvent(e)
            },
            oneose: () => settle(url, true),
            onclose: () => settle(url, false),
          })
          subs.push(sub)
          if (closed) sub.close()
        } catch {
          settle(url, false)
        }
      })()
    }
    if (this.relays.length === 0) queueMicrotask(fireEose)
    const unsubscribe = (): void => {
      if (closed) return
      closed = true
      clearTimeout(guard)
      for (const sub of subs) {
        try {
          sub.close()
        } catch {
          // Closing a subscription on a dead socket is harmless.
        }
      }
      this.closers.delete(unsubscribe)
    }
    this.closers.add(unsubscribe)
    return unsubscribe
  }

  private connectionInfo(): Omit<EoseInfo, 'relaysAnswered'> {
    const status = this.pool.listConnectionStatus()
    let relaysReached = 0
    for (const r of this.relays) {
      try {
        if (status.get(normalizeURL(r))) relaysReached++
      } catch {
        // An unparsable relay URL is simply not reached.
      }
    }
    return { relaysReached, relaysTotal: this.relays.length }
  }

  async fetch(filter: Filter, opts: { timeoutMs?: number } = {}): Promise<NostrEvent[]> {
    return (await this.fetchAnswered(filter, opts)).events
  }

  fetchAnswered(filter: Filter, opts: { timeoutMs?: number } = {}): Promise<{ events: NostrEvent[]; answered: boolean }> {
    const timeoutMs = opts.timeoutMs ?? this.fetchTimeoutMs
    return new Promise((resolve) => {
      const seen = new Map<string, NostrEvent>()
      let done = false
      // (No relay had answered when the time ran out, or when all had been tried: nothing was heard.)
      let answered = false
      let unsubscribe: Unsubscribe = () => undefined
      const finish = (): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        unsubscribe()
        resolve({ events: [...seen.values()], answered })
      }
      const timer = setTimeout(finish, timeoutMs)
      unsubscribe = this.subscribe(
        filter,
        (e) => {
          // A hostile relay could stream events without end; keep a bounded set.
          if (!seen.has(e.id) && seen.size < LIMITS.eventsPerFetch) seen.set(e.id, e)
        },
        (info) => {
          answered = info.relaysAnswered > 0
          queueMicrotask(finish)
        },
      )
      if (done) unsubscribe()
    })
  }

  close(): void {
    for (const c of [...this.closers]) c()
    if (this.ownsPool) {
      try {
        this.pool.destroy()
      } catch {
        // Already closed.
      }
    }
  }
}

/** One shared pool; one transport per distinct relay set. */
export function createNostrTransportProvider(options: Omit<NostrTransportOptions, 'pool'> = {}): {
  provider: TransportProvider
  close: () => void
} {
  const pool = new SimplePool({ enableReconnect: true })
  const cache = new Map<string, NostrTransport>()
  const provider: TransportProvider = (relays) => {
    const key = [...relays].sort().join(',')
    let t = cache.get(key)
    if (!t) {
      t = new NostrTransport(relays, { ...options, pool })
      cache.set(key, t)
    }
    return t
  }
  return {
    provider,
    close: () => {
      for (const t of cache.values()) t.close()
      cache.clear()
      try {
        pool.destroy()
      } catch {
        // Already closed.
      }
    },
  }
}
