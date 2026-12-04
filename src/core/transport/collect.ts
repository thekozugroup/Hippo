// Everything relays return for one filter, until they all answered or the time ran out, within
// fixed bounds. Used by account sync, the site's front page and the owner's lockers.

import type { Filter } from 'nostr-tools/filter'
import type { EoseInfo, NostrEvent, RelayAnswer, Transport, Unsubscribe } from './types.ts'

export interface Collected {
  events: NostrEvent[]
  /** At least one relay answered (EOSE). */
  answered: boolean
  /** How many relays answered, of how many were asked. */
  relaysAnswered: number
  relaysTotal: number
  /** What each relay that answered sent (empty when the transport does not say). */
  answers: readonly RelayAnswer[]
}

/** Everything relays return for a filter until they all answer or the time runs out, within fixed bounds. */
export function collectEvents(t: Transport, filter: Filter, timeoutMs: number, maxEvents = 60_000, maxBytes = 32 * 1024 * 1024): Promise<Collected> {
  return new Promise((resolve) => {
    const events: NostrEvent[] = []
    const ids = new Set<string>()
    let bytes = 0
    let done = false
    let answered = false
    let relaysAnswered = 0
    let relaysTotal = 0
    let answers: readonly RelayAnswer[] = []
    let stop: Unsubscribe = () => undefined
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      stop()
      resolve({ events, answered, relaysAnswered, relaysTotal, answers })
    }
    const timer = setTimeout(finish, timeoutMs)
    stop = t.subscribe(
      filter,
      (e) => {
        if (done || ids.has(e.id) || events.length >= maxEvents) return
        const size = typeof e.content === 'string' ? e.content.length : 0
        if (bytes + size > maxBytes) return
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
    )
    if (done) stop()
  })
}

