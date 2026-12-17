import { CloudOff } from 'lucide-react'
import { cx, SuccessCheck } from '../../../ui/index.ts'
import { hostOf, type SyncSummary } from '../../lib/format.ts'
import { useOnlineWords } from '../../lib/useOnlineWords.ts'
import { notSentWords } from './useLinkWords.ts'

/**
 * What the last action sent: the list as it is shared (`sent`), a change to a list that is
 * shared (`changed`), its end (sharing stopped), or a new link. A change is not said in a
 * share's words: "Friends with the link can see it" under a list that was just taken off the
 * wishlist, or beside a link that is not shared yet, would say the opposite of what was done.
 */
export type FeedbackKind = 'sent' | 'changed' | 'stopped' | 'rotated'

const WORDS: Record<FeedbackKind, { all: string; some: (accepted: number, total: number) => string; enough: string; note: string }> = {
  sent: {
    all: 'Sent. Friends with the link can see it.',
    some: (a, t) => `Sent to ${a} of ${t} sync servers.`,
    enough: 'That is enough for friends to see it.',
    note: 'The servers keep an encrypted copy that only the link opens.',
  },
  changed: {
    all: 'Sent. Friends will see the update.',
    some: (a, t) => `Sent to ${a} of ${t} sync servers.`,
    enough: 'That is enough for friends to see the update.',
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
 * Per-server outcome of the last publish, update, stop or new link, in plain words. `unfold`
 * false: it comes as part of something that is revealed as a whole (a link's box). `part`: the
 * link it is the result for, where the page has to find it (`data-link-result`).
 */
export function SyncFeedback({ summary, kind = 'sent', unfold = true, part }: { summary: SyncSummary; kind?: FeedbackKind; unfold?: boolean; part?: string | undefined }) {
  const online = useOnlineWords()
  if (summary.empty) {
    return (
      <p className="app-note motion-enter" data-link-result={part}>
        Everything was already up to date.
      </p>
    )
  }
  const words = WORDS[kind]
  const all = summary.accepted === summary.total
  const none = summary.accepted === 0
  return (
    <div className={cx('app-banner', none && 'app-banner--warn', unfold && 'motion-unfold')} data-link-result={part} data-sync-result={kind}>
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
