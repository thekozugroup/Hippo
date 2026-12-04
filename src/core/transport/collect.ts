// Everything relays return for one filter, until they all answered or the time ran out, within
// fixed bounds. Relays cap how many events one request returns, so this is a paged read
// (`ReadOptions`): each relay is asked for older pages until it has sent all it holds. Used by
// account sync, the site's front page, the owner's lockers and `NostrTransport.fetch`.

import type { Filter } from 'nostr-tools/filter'
import type { EoseInfo, NostrEvent, RelayAnswer, Transport, Unsubscribe } from './types.ts'

/** Paging stops this long after the read started, whatever the relays still send. */
export const READ_MAX_MS = 120_000

export interface Collected {
  events: NostrEvent[]
  /** At least one relay answered (EOSE). */
  answered: boolean
  /** How many relays answered, of how many were asked. */
  relaysAnswered: number
  relaysTotal: number
  /** What each relay that answered sent, over every page (empty when the transport does not say). */
  answers: readonly RelayAnswer[]
  /** Events were dropped because the read reached its bound of events or bytes: `events` is not everything that came. */
  truncated: boolean
}

/**
 * Everything relays hold for a filter, until they all answer or the time runs out, within fixed
 * bounds. `timeoutMs` is how long relays have to answer; each further page a relay is asked for
 * gives that long again, up to `READ_MAX_MS` in all.
 */
export function collectEvents(t: Transport, filter: Filter, timeoutMs: number, maxEvents = 60_000, maxBytes = 32 * 1024 * 1024): Promise<Collected> {
  return new Promise((resolve) => {
    const events: NostrEvent[] = []
    const ids = new Set<string>()
    let bytes = 0
    let done = false
    let truncated = false
    let answered = false
    let relaysAnswered = 0
    let relaysTotal = 0
    let answers: readonly RelayAnswer[] = []
    let stop: Unsubscribe = () => undefined
    const started = Date.now()
    // The transport stops paging after READ_MAX_MS and then reports; this waits a little longer.
    const latest = started + READ_MAX_MS + timeoutMs
    let deadline = started + timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      stop()
      resolve({ events, answered, relaysAnswered, relaysTotal, answers, truncated })
    }
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(finish, Math.max(0, deadline - Date.now()))
    }
    arm()
    stop = t.subscribe(
      filter,
      (e) => {
        if (done || ids.has(e.id)) return
        const size = typeof e.content === 'string' ? e.content.length : 0
        if (events.length >= maxEvents || bytes + size > maxBytes) {
          truncated = true
          return
        }
        bytes += size
        ids.add(e.id)
        events.push(e)
      },
      (info: EoseInfo) => {
        answered = info.relaysAnswered > 0
        relaysAnswered = info.relaysAnswered
        relaysTotal = info.relaysTotal
        answers = info.answers ?? []
        setTimeout(finish, 0)
      },
      {
        more: () => !done && !truncated && events.length < maxEvents,
        onPage: () => {
          const next = Math.min(latest, Date.now() + timeoutMs)
          if (next <= deadline) return
          deadline = next
          arm()
        },
        maxMs: READ_MAX_MS,
      },
    )
    if (done) stop()
  })
}
