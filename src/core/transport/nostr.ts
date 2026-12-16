// Transport over public Nostr relays using nostr-tools' SimplePool.

import { SimplePool } from 'nostr-tools/pool'
import { normalizeURL } from 'nostr-tools/utils'
import { LIMITS } from '../model/limits.ts'
import type { EoseInfo, Filter, NostrEvent, PublishResult, RelayAnswer, RelayResult, Transport, TransportProvider, Unsubscribe } from './types.ts'

export interface NostrTransportOptions {
  /** Share one pool (and its sockets) between transports for different relay sets. */
  pool?: SimplePool
  publishTimeoutMs?: number
  fetchTimeoutMs?: number
  /** How long a subscription waits for a relay's EOSE before treating it as done. */
  eoseTimeoutMs?: number
}

const DEFAULT_PUBLISH_TIMEOUT = 8000
const DEFAULT_FETCH_TIMEOUT = 6000
const DEFAULT_EOSE_TIMEOUT = 6000
/** How often a send that waits for its answer looks whether its connection is still there. */
const CONNECTION_CHECK_MS = 200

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

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(timer)
        reject(e instanceof Error ? e : new Error(message(e)))
      },
    )
  })
}

export class NostrTransport implements Transport {
  readonly relays: readonly string[]
  private readonly pool: SimplePool
  private readonly ownsPool: boolean
  private readonly publishTimeoutMs: number
  private readonly fetchTimeoutMs: number
  private readonly eoseTimeoutMs: number
  private readonly closers = new Set<() => void>()

  constructor(relays: readonly string[], options: NostrTransportOptions = {}) {
    this.relays = [...new Set(relays)]
    this.ownsPool = options.pool === undefined
    this.pool = options.pool ?? new SimplePool({ enableReconnect: true })
    this.publishTimeoutMs = options.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT
    this.eoseTimeoutMs = options.eoseTimeoutMs ?? DEFAULT_EOSE_TIMEOUT
  }

  /**
   * One relay's answer to a send. A send whose connection is lost before the answer ends there:
   * the library keeps it open until its own timeout (it connects again later by itself, and does
   * not send again), so the caller's retry would wait seconds for an answer that cannot come.
   * The library's record of the send is ended with it (`openPublishes`): left behind, its timer
   * would end a later send of the same event, the retry, as timed out.
   */
  private async publishTo(url: string, event: NostrEvent): Promise<string> {
    const relay = await this.pool.ensureRelay(url, { connectionTimeout: Math.max(this.publishTimeoutMs * 0.8, this.publishTimeoutMs - 1000) })
    return new Promise<string>((resolve, reject) => {
      const answer = relay.publish(event)
      // The record is made before `publish` first waits, so this one is this send's.
      const open = openPublishes(relay)
      const mine = open?.get(event.id)
      const watch = setInterval(() => {
        if (relay.connected) return
        clearInterval(watch)
        if (mine && open?.get(event.id) === mine) {
          clearTimeout(mine.timeout)
          open.delete(event.id)
        }
        reject(new Error('connection lost'))
      }, CONNECTION_CHECK_MS)
      answer.then(resolve, reject).finally(() => clearInterval(watch))
    })
  }

  async publish(event: NostrEvent): Promise<PublishResult> {
    const settled = await Promise.allSettled(
      this.relays.map((url) => withTimeout(this.publishTo(url, event), this.publishTimeoutMs + 500, 'publish timed out')),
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
   * the caller can tell "no relay answered" from "the relays have nothing".
   */
  subscribe(filter: Filter, onEvent: (e: NostrEvent) => void, onEose?: (info: EoseInfo) => void): Unsubscribe {
    let closed = false
    let eosed = false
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
      onEose?.({ ...this.connectionInfo(), relaysAnswered: answered.size, answers })
    }
    const settle = (url: string, didAnswer: boolean): void => {
      if (settled.has(url)) return
      if (didAnswer) answered.add(url)
      settled.add(url)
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

  fetch(filter: Filter, opts: { timeoutMs?: number } = {}): Promise<NostrEvent[]> {
    const timeoutMs = opts.timeoutMs ?? this.fetchTimeoutMs
    return new Promise((resolve) => {
      const seen = new Map<string, NostrEvent>()
      let done = false
      let unsubscribe: Unsubscribe = () => undefined
      const finish = (): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        unsubscribe()
        resolve([...seen.values()])
      }
      const timer = setTimeout(finish, timeoutMs)
      unsubscribe = this.subscribe(
        filter,
        (e) => {
          // A hostile relay could stream events without end; keep a bounded set.
          if (!seen.has(e.id) && seen.size < LIMITS.eventsPerFetch) seen.set(e.id, e)
        },
        () => queueMicrotask(finish),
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
