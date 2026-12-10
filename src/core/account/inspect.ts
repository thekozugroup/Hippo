// "Check servers" on the Your data screen: asks every sync server for this account's records and
// says, per server, whether it answered and how many of the account's records it holds. Read-only:
// it changes nothing here or on the servers. Without an account it only says which servers answer.

import { bytesToHex, randomBytes } from '../crypto/bytes.ts'
import { HIPPO_KIND } from '../protocol/slots.ts'
import type { CoreDeps } from '../services/deps.ts'
import { collectEvents } from '../transport/collect.ts'
import { deriveAccountKeys } from './keys.ts'
import { getAccountState } from './state.ts'
import { accountFilter, accountRelays, newestPerSlot } from './sync.ts'

/** A server that sent this many events or more may have capped its answer to the newest ones. */
const CAP_FLOOR = 100
const INSPECT_TIMEOUT_MS = 8000

export interface ServerReport {
  /** The server's address, as configured (wss://…). */
  relay: string
  answered: boolean
  /** Of the account's records, how many this server holds in their newest version. Absent without an account or answer. */
  holds?: number
  /** The server sent so many that it may have left older records out: `holds` is then a lower bound. */
  capped?: boolean
}

export interface ServersReport {
  servers: ServerReport[]
  /** The account's records found on any server (absent without an account). */
  records?: number
  checkedAt: number
}

/** Host name of a server address, for display ("relay.damus.io"). */
export function serverHost(relay: string): string {
  try {
    return new URL(relay).host
  } catch {
    return relay
  }
}

export async function inspectSyncServers(deps: CoreDeps, timeoutMs = INSPECT_TIMEOUT_MS): Promise<ServersReport> {
  const relays = await accountRelays(deps.db)
  const transport = deps.transports(relays)
  const asked = transport.relays && transport.relays.length > 0 ? [...transport.relays] : relays
  const st = await getAccountState(deps.db)
  const signedIn = st !== undefined && st.replacedAt === undefined
  const keys = signedIn ? deriveAccountKeys(st.secret) : undefined
  // Without an account: a filter that matches nothing, so a server's answer says only that it is there.
  const filter = keys ? accountFilter(keys) : { kinds: [HIPPO_KIND], authors: [bytesToHex(randomBytes(32))], limit: 1 }
  const got = await collectEvents(transport, filter, timeoutMs)
  const byRelay = new Map(got.answers.map((a) => [a.relay, a]))
  const now = deps.now()
  if (!keys) return { servers: asked.map((relay) => ({ relay, answered: byRelay.has(relay) })), checkedAt: now }

  const { bySlot } = newestPerSlot(got.events, keys, now)
  const records = [...bySlot.values()].filter((a) => a.payload === null || a.payload.type !== 'account')
  const servers = asked.map((relay): ServerReport => {
    const a = byRelay.get(relay)
    if (!a) return { relay, answered: false }
    const holds = records.filter((r) => a.ids.has(r.id)).length
    const capped = a.ids.size >= CAP_FLOOR && holds < records.length
    return { relay, answered: true, holds, ...(capped ? { capped: true } : {}) }
  })
  return { servers, records: records.length, checkedAt: now }
}
