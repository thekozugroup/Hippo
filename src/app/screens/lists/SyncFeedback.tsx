import { CloudOff } from 'lucide-react'
import { cx, SuccessCheck } from '../../../ui/index.ts'
import { hostOf, type SyncSummary } from '../../lib/format.ts'
import { useOnlineWords } from '../../lib/useOnlineWords.ts'
import { notSentWords } from './useLinkWords.ts'

/**
 * What the last send of a link was: the list as it is shared (`sent`), its end (sharing
 * stopped), or a new link. (A change to a shared list has no result on the page: its control
 * shows it and a toast says it.)
 */
export type FeedbackKind = 'sent' | 'stopped' | 'rotated'

const WORDS: Record<FeedbackKind, { all: string; some: (accepted: number, total: number) => string; enough: string; note: string }> = {
  sent: {
    all: 'Sent. Friends with the link can see it.',
    some: (a, t) => `Sent to ${a} of ${t} sync servers.`,
    enough: 'That is enough for friends to see it.',
    note: 'The servers keep an encrypted copy that only the link opens.',
  },
  stopped: {
    all: 'Sharing stopped. The link now says the list is no longer shared.',
    some: (a, t) => `Sharing stopped on ${a} of ${t} sync servers.`,
    enough: 'That is enough for friends to see it.',
    note: 'The link still shows the list’s name. Gifts friends marked stay on the servers, encrypted, until they expire.',
  },
  rotated: {
    all: 'New link sent. The old link no longer shows the list.',
    some: (a, t) => `New link sent to ${a} of ${t} sync servers.`,
    enough: 'That is enough for friends with the new link to see it.',
    note: 'The servers keep an encrypted copy that only the new link opens.',
  },
}

/**
 * Per-server outcome of the last publish, stop or new link, in plain words. `part`: the link it
 * is the result for, where the page has to find it (`data-link-result`). It has no motion of its
 * own: the part it is in reveals it and wipes it away (`Unfold`, or a link's box).
 */
export function SyncFeedback({ summary, kind = 'sent', part }: { summary: SyncSummary; kind?: FeedbackKind; part?: string | undefined }) {
  const online = useOnlineWords()
  if (summary.empty) {
    return (
      <p className="app-note" data-link-result={part}>
        Everything was already up to date.
      </p>
    )
  }
  const words = WORDS[kind]
  const all = summary.accepted === summary.total
  const none = summary.accepted === 0
  return (
    <div className={cx('app-banner', none && 'app-banner--warn')} data-link-result={part}>
      {none ? <CloudOff aria-hidden="true" /> : <SuccessCheck ring />}
      <div className="app-banner__body">
        <p className="app-banner__title">{none ? notSentWords(online) : all ? words.all : words.some(summary.accepted, summary.total)}</p>
        {!none && !all ? <p>{words.enough}</p> : null}
        <details className="app-details">
          <summary>Details</summary>
          <ul className="sync-servers">
            {summary.servers.map((s) => (
              <li key={s.relay}>
                <span className="sync-servers__host">{hostOf(s.relay)}</span>
                <span className={s.ok ? 'sync-servers__ok' : 'sync-servers__fail'}>{s.ok ? 'Saved' : 'Failed'}</span>
              </li>
            ))}
          </ul>
          <p>{words.note}</p>
          <a className="app-text-link app-text-link--line" href="#/data">
            Where your data is
          </a>
        </details>
      </div>
    </div>
  )
}
