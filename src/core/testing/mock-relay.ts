// A minimal in-process NIP-01 relay for integration and end-to-end tests.
// Node only. Supports EVENT/REQ/CLOSE with OK/EOSE/CLOSED/NOTICE replies,
// signature checks, replaceable and addressable replacement, NIP-40
// expiration and the filter fields kinds, authors, ids, #<tag>, since,
// until and limit. Like real relays it can cap how many events one request
// returns (NIP-11 `max_limit`), sending the newest.
//
// Run standalone (e.g. from Playwright's webServer):
//   node src/core/testing/mock-relay.ts            # port from MOCK_RELAY_PORT or 7447
//   MOCK_RELAY_MAX_LIMIT=100 node src/core/testing/mock-relay.ts   # cap answers at 100 events
// It prints `mock relay listening on ws://127.0.0.1:<port>` once ready.

import { WebSocketServer, type WebSocket } from 'ws'
import { matchFilter } from 'nostr-tools/filter'
import { verifyEvent } from 'nostr-tools/pure'
import type { Filter } from 'nostr-tools/filter'
import type { NostrEvent } from 'nostr-tools/core'
import { RelayStore } from '../transport/relay-store.ts'

export interface MockRelay {
  url: string
  port: number
  /** Events currently stored (after replacement). */
  readonly events: NostrEvent[]
  /** Every REQ filter received, for asserting access patterns. */
  readonly filters: Filter[]
  clear(): void
  /** Simulates an outage: drops every connection and refuses new ones until `resume()`. Stored events are kept. */
  pause(): void
  resume(): void
  /** Simulates a relay that accepts connections but never answers a request (no events, no EOSE) until `speak()`. */
  silence(): void
  speak(): void
  /** Delays every answer by `ms` (0: answer at once), keeping their order on each connection. For timing tests. */
  setLatency(ms: number): void
  /** Caps every answer at `max` events per filter, the newest first (like a relay's NIP-11 `max_limit`); undefined: no cap. */
  setMaxLimit(max: number | undefined): void
  /** Simulates a broken relay that ignores `until` in requests, so asking for an older page returns the same newest page. */
  setIgnoreUntil(on: boolean): void
  close(): Promise<void>
}

export interface MockRelayOptions {
  /** As `setMaxLimit`. */
  maxLimit?: number
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function toEvent(v: unknown): NostrEvent | null {
  if (!isRecord(v)) return null
  const { id, pubkey, sig, kind, created_at, content, tags } = v
  if (typeof id !== 'string' || typeof pubkey !== 'string' || typeof sig !== 'string') return null
  if (typeof kind !== 'number' || typeof created_at !== 'number' || typeof content !== 'string') return null
  if (!Array.isArray(tags) || !tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string'))) return null
  return { id, pubkey, sig, kind, created_at, content, tags: tags as string[][] }
}

function toFilter(v: unknown): Filter | null {
  return isRecord(v) ? (v as Filter) : null
}

function validCap(max: number | undefined): number | undefined {
  return max !== undefined && Number.isSafeInteger(max) && max > 0 ? max : undefined
}

export function startMockRelay(port = 0, options: MockRelayOptions = {}): Promise<MockRelay> {
  const store = new RelayStore()
  const filters: Filter[] = []
  const subs = new Map<WebSocket, Map<string, Filter[]>>()
  const wss = new WebSocketServer({ port, host: '127.0.0.1' })

  let latency = 0
  /** Per connection, when the last delayed answer goes out: a later answer never overtakes it. */
  const sendAt = new WeakMap<WebSocket, number>()
  const send = (ws: WebSocket, msg: unknown[]): void => {
    const deliver = () => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
    }
    if (latency <= 0) {
      deliver()
      return
    }
    const at = Math.max(Date.now() + latency, sendAt.get(ws) ?? 0)
    sendAt.set(ws, at)
    setTimeout(deliver, at - Date.now())
  }

  let paused = false
  let silent = false
  let maxLimit = validCap(options.maxLimit)
  let ignoreUntil = false
  /** The filter as this relay runs it: its cap applied, and `until` dropped when it ignores that. */
  const asRun = (f: Filter): Filter => {
    const out: Filter = { ...f }
    if (ignoreUntil) delete out.until
    if (maxLimit !== undefined) out.limit = Math.min(out.limit ?? maxLimit, maxLimit)
    return out
  }
  wss.on('connection', (ws) => {
    if (paused) {
      ws.terminate()
      return
    }
    subs.set(ws, new Map())
    ws.on('close', () => subs.delete(ws))
    ws.on('message', (data) => {
      let msg: unknown
      try {
        msg = JSON.parse(String(data))
      } catch {
        send(ws, ['NOTICE', 'error: invalid JSON'])
        return
      }
      if (!Array.isArray(msg) || typeof msg[0] !== 'string') {
        send(ws, ['NOTICE', 'error: invalid message'])
        return
      }
      const [type, ...rest] = msg as [string, ...unknown[]]
      if (type === 'EVENT') {
        const event = toEvent(rest[0])
        if (!event) {
          send(ws, ['NOTICE', 'error: invalid event'])
          return
        }
        if (!verifyEvent({ ...event })) {
          send(ws, ['OK', event.id, false, 'invalid: bad signature'])
          return
        }
        const outcome = store.add(event)
        if (outcome === 'expired') {
          send(ws, ['OK', event.id, false, 'invalid: event is expired'])
          return
        }
        if (outcome === 'duplicate' || outcome === 'replaced-newer-exists') {
          send(ws, ['OK', event.id, true, 'duplicate: have this event or a newer one'])
          return
        }
        send(ws, ['OK', event.id, true, ''])
        for (const [client, clientSubs] of subs) {
          for (const [subId, fs] of clientSubs) {
            if (fs.some((f) => matchFilter(f, event))) send(client, ['EVENT', subId, event])
          }
        }
        return
      }
      if (type === 'REQ' && silent) return
      if (type === 'REQ') {
        const subId = rest[0]
        if (typeof subId !== 'string') {
          send(ws, ['NOTICE', 'error: invalid subscription id'])
          return
        }
        const fs = rest.slice(1).map(toFilter)
        if (fs.length === 0 || fs.some((f) => f === null)) {
          send(ws, ['CLOSED', subId, 'error: invalid filter'])
          return
        }
        const valid = fs as Filter[]
        filters.push(...valid.map((f) => structuredClone(f)))
        subs.get(ws)?.set(subId, valid)
        const seen = new Set<string>()
        for (const f of valid) {
          for (const e of store.query(asRun(f))) {
            if (seen.has(e.id)) continue
            seen.add(e.id)
            send(ws, ['EVENT', subId, e])
          }
        }
        send(ws, ['EOSE', subId])
        return
      }
      if (type === 'CLOSE') {
        if (typeof rest[0] === 'string') subs.get(ws)?.delete(rest[0])
        return
      }
      send(ws, ['NOTICE', `error: unsupported message ${type}`])
    })
  })

  return new Promise((resolve, reject) => {
    wss.once('error', reject)
    wss.once('listening', () => {
      const address = wss.address()
      const actualPort = typeof address === 'object' && address !== null ? address.port : port
      resolve({
        url: `ws://127.0.0.1:${actualPort}`,
        port: actualPort,
        get events() {
          return store.all()
        },
        filters,
        clear: () => store.clear(),
        pause: () => {
          paused = true
          for (const client of wss.clients) client.terminate()
        },
        resume: () => {
          paused = false
        },
        silence: () => {
          silent = true
        },
        speak: () => {
          silent = false
        },
        setLatency: (ms: number) => {
          latency = Number.isFinite(ms) && ms > 0 ? ms : 0
        },
        setMaxLimit: (max: number | undefined) => {
          maxLimit = validCap(max)
        },
        setIgnoreUntil: (on: boolean) => {
          ignoreUntil = on
        },
        close: () =>
          new Promise<void>((done) => {
            for (const client of wss.clients) client.terminate()
            wss.close(() => done())
          }),
      })
    })
  })
}

// Standalone entry point. `process` is checked first so importing this file
// in a browser-like test environment does nothing.
const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href

if (isMain) {
  const port = Number(process.env.MOCK_RELAY_PORT ?? 7447)
  const maxLimit = process.env.MOCK_RELAY_MAX_LIMIT === undefined ? undefined : Number(process.env.MOCK_RELAY_MAX_LIMIT)
  void startMockRelay(port, maxLimit === undefined ? {} : { maxLimit }).then((relay) => {
    console.log(`mock relay listening on ${relay.url}`)
    const stop = (): void => {
      void relay.close().then(() => process.exit(0))
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
  })
}
