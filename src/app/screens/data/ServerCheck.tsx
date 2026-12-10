// The sync servers this device uses, and on request what each one holds of this person's account.
// "Check servers" only reads: nothing is sent, nothing changes.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ServerCog } from 'lucide-react'
import { Button } from '../../../ui/index.ts'
import { accountRelays } from '../../../core/account/sync.ts'
import { inspectSyncServers, serverHost, type ServerReport, type ServersReport } from '../../../core/account/inspect.ts'
import { useCore } from '../../core/context.ts'
import { plural } from '../../lib/format.ts'

type ServerState = 'unknown' | 'ok' | 'behind' | 'silent' | 'answered'

function stateOf(s: ServerReport | undefined, records: number | undefined): ServerState {
  if (!s) return 'unknown'
  if (!s.answered) return 'silent'
  if (records === undefined || s.holds === undefined) return 'answered'
  return s.holds >= records ? 'ok' : 'behind'
}

function stateText(state: ServerState, s: ServerReport | undefined, records: number | undefined): string {
  switch (state) {
    case 'unknown':
      return ''
    case 'silent':
      return 'No answer'
    case 'answered':
      return 'Answered'
    case 'ok':
      return records === 0 ? 'Answered' : `Holds all ${records}`
    case 'behind':
      // A server that caps its answers shows only some of what it holds: the count is a lower bound.
      return s?.capped ? `Holds at least ${s.holds ?? 0} of ${records ?? 0}` : `Holds ${s?.holds ?? 0} of ${records ?? 0}`
  }
}

/** One sentence for the whole check, read out when it finishes. */
function checkSummary(report: ServersReport): string {
  const total = report.servers.length
  const answered = report.servers.filter((s) => s.answered).length
  if (answered === 0) return 'No sync server answered. Check your connection and try again.'
  const head = `${answered} of ${total} sync servers answered.`
  if (report.records === undefined) return `${head} Your wishlist is not synced, so they hold no synced copy of it.`
  if (report.records === 0) return `${head} They hold nothing of your wishlist yet.`
  const full = report.servers.filter((s) => s.answered && (s.holds ?? 0) >= (report.records ?? 0)).length
  if (full === answered) return `${head} Each holds all ${plural(report.records, 'record', 'records')} of your wishlist, encrypted.`
  const capped = report.servers.filter((s) => s.answered && s.capped && (s.holds ?? 0) < (report.records ?? 0)).length
  const behind = answered - full - capped
  const rest = [behind > 0 ? `${behind} ${behind === 1 ? 'is' : 'are'} catching up` : '', capped > 0 ? `${capped} only showed part of what ${capped === 1 ? 'it holds' : 'they hold'}` : ''].filter(Boolean).join(', and ')
  return `${head} ${full} of them hold all ${plural(report.records, 'record', 'records')}; ${rest}.`
}

export function ServerCheck() {
  const core = useCore()
  const configured = useLiveQuery(() => accountRelays(core.db), [core])
  const [report, setReport] = useState<ServersReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const relays = report?.servers.map((s) => s.relay) ?? core.forcedRelays ?? configured ?? []
  const byRelay = new Map(report?.servers.map((s) => [s.relay, s]))

  const check = async () => {
    setBusy(true)
    setFailed(false)
    try {
      setReport(await inspectSyncServers(core))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app-stack">
      <ul className="data-servers" aria-label="Sync servers">
        {relays.map((relay) => {
          const s = byRelay.get(relay)
          const state = stateOf(s, report?.records)
          return (
            <li key={relay} className="data-server" data-state={state}>
              <span className="data-server__dot" aria-hidden="true" />
              <span className="data-server__host">{serverHost(relay)}</span>
              <span className="data-server__state">{stateText(state, s, report?.records)}</span>
            </li>
          )
        })}
      </ul>
      <p className="app-note" role="status" aria-live="polite" data-testid="server-check-summary">
        {failed ? 'The check did not work. Please try again.' : report ? checkSummary(report) : ''}
      </p>
      <div>
        <Button variant="secondary" size="md" icon={<ServerCog />} loading={busy} onClick={() => void check()}>
          Check servers
        </Button>
      </div>
    </div>
  )
}
