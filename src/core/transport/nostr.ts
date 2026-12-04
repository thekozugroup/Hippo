// Transport over public Nostr relays using nostr-tools' SimplePool.

import { SimplePool } from 'nostr-tools/pool'
import { normalizeURL } from 'nostr-tools/utils'
import { LIMITS } from '../model/limits.ts'
import { collectEvents } from './collect.ts'
import { PAGE_FLOOR, type EoseInfo, type Filter, type NostrEvent, type PublishResult, type ReadOptions, type RelayAnswer, type RelayResult, type Transport, type TransportProvider, type Unsubscribe } from './types.ts'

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
/** A read pages for at most this long unless the caller says otherwise. */
const DEFAULT_READ_MAX_MS = 120_000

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

  async publish(event: NostrEvent): Promise<PublishResult> {
    let promises: Promise<string>[]
    try {
      promises = this.pool.publish([...this.relays], event, { maxWait: this.publishTimeoutMs })
    } catch (e) {
      return { ok: false, relays: this.relays.map((relay) => ({ relay, ok: false, message: message(e) })) }
    }
    const settled = await Promise.allSettled(
      promises.map((p) => withTimeout(p, this.publishTimeoutMs + 500, 'publish timed out')),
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
   *
   * With `read`, a one-time read instead of a live subscription: a relay that
   * sent a full page (`PAGE_FLOOR` events or more: it may have capped its
   * answer to the newest) is asked again with `until` set to the oldest
   * `created_at` it sent, until a page is not full (the relay sent all it
   * holds), a page brings no event this relay had not sent (it ignores
   * `until`, or more than a page share one second), a bound is reached, or a
   * page takes longer than `eoseTimeoutMs`. Each relay's answer then covers
   * every page, and says whether it is complete.
   */
  subscribe(filter: Filter, onEvent: (e: NostrEvent) => void, onEose?: (info: EoseInfo) => void, read?: ReadOptions): Unsubscribe {
    let closed = false
    let eosed = false
    const answered = new Set<string>()
    const settled = new Set<string>()
    /** Relays whose read reached the end of what they hold. */
    const complete = new Set<string>()
    const open = new Set<{ close: (reason?: string) => void }>()
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const seen = new Set<string>()
    // What each relay sent before it settled; nothing is recorded after that, so a subscription
    // that stays open for live events does not grow.
    const sent = new Map<string, { ids: Set<string>; oldest?: number }>()
    /** Records an event a relay sent; true when this relay had not sent it before. */
    const note = (url: string, e: NostrEvent): boolean => {
      if (eosed || settled.has(url)) return false
      let s = sent.get(url)
      if (!s) sent.set(url, (s = { ids: new Set() }))
      if (s.ids.size >= LIMITS.eventsPerFetch || s.ids.has(e.id)) return false
      s.ids.add(e.id)
      if (s.oldest === undefined || e.created_at < s.oldest) s.oldest = e.created_at
      return true
    }
    const clearTimers = (): void => {
      for (const t of timers) clearTimeout(t)
      timers.clear()
    }
    const fireEose = (): void => {
      if (eosed || closed) return
      eosed = true
      clearTimers()
      const answers: RelayAnswer[] = [...answered].map((relay) => {
        const s = sent.get(relay)
        return { relay, ids: s?.ids ?? new Set<string>(), ...(s?.oldest !== undefined ? { oldest: s.oldest } : {}), ...(read ? { complete: complete.has(relay) } : {}) }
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
    const later = (ms: number, fn: () => void): ReturnType<typeof setTimeout> => {
      const t = setTimeout(() => {
        timers.delete(t)
        fn()
      }, ms)
      timers.add(t)
      return t
    }
    // A relay that has not answered by now does not count. One that answered and is still paging
    // goes on: each further page has its own limit, and a read as a whole has `maxMs`.
    later(this.eoseTimeoutMs, () => {
      for (const url of this.relays) if (!answered.has(url)) settle(url, false)
    })
    if (read) later(read.maxMs ?? DEFAULT_READ_MAX_MS, () => {
      for (const url of this.relays) settle(url, answered.has(url))
    })
    for (const url of this.relays) {
      void (async () => {
        let relay: Awaited<ReturnType<SimplePool['ensureRelay']>>
        try {
          relay = await this.pool.ensureRelay(url, { connectionTimeout: this.eoseTimeoutMs })
        } catch {
          settle(url, false)
          return
        }
        if (closed || (read && settled.has(url))) return
        /** One request to this relay: the first, or (in a read) the page before `until`. */
        const ask = (until?: number): void => {
          let current = true
          let count = 0
          let fresh = 0
          let pageTimer: ReturnType<typeof setTimeout> | undefined
          let sub: { close: (reason?: string) => void } | undefined
          const end = (): void => {
            current = false
            if (pageTimer !== undefined) {
              clearTimeout(pageTimer)
              timers.delete(pageTimer)
            }
            if (sub && open.delete(sub)) sub.close()
          }
          try {
            sub = relay.subscribe([until === undefined ? filter : { ...filter, until }], {
              // Only a real EOSE counts as an answer: the library's own timeout is pushed past ours.
              eoseTimeout: this.eoseTimeoutMs + 60_000,
              onevent: (e) => {
                if (closed) return
                if (current) {
                  count++
                  if (note(url, e)) fresh++
                }
                if (seen.has(e.id)) return
                if (seen.size < LIMITS.eventsPerFetch) seen.add(e.id)
                onEvent(e)
              },
              // Sent, but outside the filter (a relay that ignores `until`) or badly signed: it still fills the page.
              oninvalidevent: () => {
                if (current) count++
              },
              oneose: () => {
                if (!current || settled.has(url)) return
                answered.add(url)
                if (!read) {
                  settle(url, true)
                  return
                }
                const s = sent.get(url)
                const full = count >= PAGE_FLOOR
                if (!full) complete.add(url)
                end()
                const next = full && fresh > 0 && s?.oldest !== undefined && s.ids.size < LIMITS.eventsPerFetch && !closed && read.more?.() !== false
                if (!next) {
                  settle(url, true)
                  return
                }
                read.onPage?.()
                ask(s.oldest)
              },
              onclose: () => {
                if (sub) open.delete(sub)
                if (!current) return
                current = false
                settle(url, answered.has(url))
              },
            })
          } catch {
            settle(url, answered.has(url))
            return
          }
          open.add(sub)
          if (closed) end()
          else if (read && until !== undefined) {
            pageTimer = later(this.eoseTimeoutMs, () => {
              end()
              settle(url, true)
            })
          }
        }
        ask()
      })()
    }
    if (this.relays.length === 0) queueMicrotask(fireEose)
    const unsubscribe = (): void => {
      if (closed) return
      closed = true
      clearTimers()
      for (const sub of [...open]) {
        open.delete(sub)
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

  /** Everything the relays hold for a filter (paged past their caps), at most `LIMITS.eventsPerFetch` events. */
  async fetch(filter: Filter, opts: { timeoutMs?: number } = {}): Promise<NostrEvent[]> {
    return (await collectEvents(this, filter, opts.timeoutMs ?? this.fetchTimeoutMs, LIMITS.eventsPerFetch)).events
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
