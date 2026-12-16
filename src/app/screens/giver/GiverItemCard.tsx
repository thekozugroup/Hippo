import { useEffect, useState, type ReactNode } from 'react'
import { ExternalLink, TriangleAlert } from 'lucide-react'
import { Button, DotProgress, ImportanceMark, MoneyText, StatusPill, SuccessCheck, Thumb } from '../../../ui/index.ts'
import type { ClaimRow, GiverItemView } from '../../../core/index.ts'
import { importanceLevel, safeUrl } from '../../lib/format.ts'
import type { SheetRequest } from './ClaimSheet.tsx'
import { describeRow, fundingProgress, giverStatus, itemHeadingId, rowNeedsText } from './giverText.ts'

export interface GiverItemCardProps {
  view: GiverItemView
  pendingClaimIds: readonly string[]
  onRequest: (r: SheetRequest) => void
  onMarkPurchased: (row: ClaimRow, purchased: boolean) => void
}

/**
 * How long a gift made a moment ago may be on its way before its line says "Not sent yet". A send
 * is usually answered sooner, and then nothing is shown: no words that flash, and no card that
 * grows by a line and shrinks again. A gift that was already waiting when the card appeared, and
 * any gift while the browser is offline, says so at once.
 */
const NOT_SENT_AFTER_MS = 400

function useNotSent(pending: boolean, fresh: boolean): boolean {
  const [late, setLate] = useState(pending && !fresh)
  // Sent: the next change to this gift gets the same moment to go out.
  if (!pending && late) setLate(false)
  useEffect(() => {
    if (!pending || late) return
    const t = setTimeout(() => setLate(true), NOT_SENT_AFTER_MS)
    return () => clearTimeout(t)
  }, [pending, late])
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  return pending && (late || offline)
}

/**
 * One of my gifts on a wish: a plain line with its quiet actions, never a box. `text` is null
 * when the status pill already says the same thing. `entering`: the gift was made while this card
 * was on screen.
 */
export function MyGiftLine({ text, pending = false, entering = false, children }: { text: string | null; pending?: boolean; entering?: boolean; children: ReactNode }) {
  const notSent = useNotSent(pending, entering)
  return (
    <li className={entering ? 'giver-line giver-line--mine motion-enter' : 'giver-line giver-line--mine'}>
      <span className={text === null && !notSent ? 'giver-line__text giver-line__text--none' : 'giver-line__text'}>
        {text ?? <span className="sr-only">Your gift</span>}
        {/* The same words in the same place for every gift that waits, with or without a line of its own. */}
        {notSent ? <span className="giver-line__pending">Not sent yet</span> : null}
      </span>
      <span className="giver-line__actions">{children}</span>
    </li>
  )
}

/**
 * The check beside a pill that says the gift is mine. Whether it plays is decided once, when it
 * mounts (a new pill mounts it again), so a later snapshot never cuts the drawing short or replays it.
 */
function MineCheck({ play }: { play: boolean }) {
  const [still] = useState(!play)
  return <SuccessCheck ring still={still} className="giver-item__check" />
}

/** A giver's card for one wish: what it is, how much, whether it is still open, then the action. */
export function GiverItemCard({ view, pendingClaimIds, onRequest, onMarkPurchased }: GiverItemCardProps) {
  const { item, state } = view
  const href = safeUrl(item.url)
  const myRows = state.rows.filter((r) => r.mine)
  const otherRows = state.rows.filter((r) => !r.mine && rowNeedsText(r, item, state))
  const myConflict = myRows.some((r) => r.conflict)
  const status = giverStatus(item, state)
  const funding = fundingProgress(item, state)
  const remainingAmount = state.remainingAmount ?? 0
  const contributionsOpen = item.allowContributions && item.price !== undefined
  const canClaim = state.pledgeCount === 0 && state.remainingQuantity > 0
  const canPledge = contributionsOpen && remainingAmount > 0
  // "Cover the rest" is a pledge too, so it closes with contributions (the owner switched them off).
  const canCover = contributionsOpen && state.pledgeCount > 0 && remainingAmount > 0
  const closedWithPledges = !item.allowContributions && state.pledgeCount > 0
  const myPledge = myRows.some((r) => r.kind === 'pledge')
  const titleId = itemHeadingId(item.id)
  const main = canClaim ? 'claim' : canCover ? 'cover' : canPledge ? 'pledge' : null
  // What was on the card when it first showed; anything that changes after that enters with a
  // little motion, so a claim is seen to land (the dots fill in DotProgress).
  const [initial] = useState(() => ({ label: status?.label, mine: new Set(myRows.map((r) => r.claimId)) }))
  // My claims whose check has played in this visit: it draws once when a claim lands, not again
  // when the same gift is marked bought or not, and never for a gift that was there on open.
  const [played] = useState(() => new Set<string>())
  const playCheck = status?.mine !== undefined && !initial.mine.has(status.mine) && !played.has(status.mine)
  useEffect(() => {
    if (status?.mine !== undefined) played.add(status.mine)
  }, [status?.mine, played])

  return (
    <article className="giver-item" aria-labelledby={titleId}>
      <div className="giver-item__head">
        <Thumb name={item.title} src={safeUrl(item.imageUrl)} size="md" />
        <div className="giver-item__main">
          <h3 id={titleId} className="giver-item__title" tabIndex={-1}>
            {item.title}
          </h3>
          <p className="giver-item__meta">
            {item.price ? (
              <span className="giver-item__price">
                <MoneyText money={item.price} />
                {item.quantity > 1 ? <span className="app-muted"> each</span> : null}
              </span>
            ) : null}
            <ImportanceMark level={importanceLevel(item.importance)} />
          </p>
          {status ? (
            <span key={status.label} className={status.label === initial.label ? 'giver-item__status' : 'giver-item__status motion-enter'}>
              {status.mine !== undefined ? <MineCheck play={playCheck} /> : null}
              <StatusPill status={status.status} label={status.label} />
            </span>
          ) : null}
        </div>
      </div>

      {item.quantity > 1 && state.remainingQuantity > 0 && state.remainingQuantity < item.quantity ? (
        <p className="giver-item__line">{`${state.remainingQuantity} of ${item.quantity} still wanted`}</p>
      ) : null}

      {funding ? (
        <div className="giver-item__funding">
          <DotProgress label={`Funding for ${item.title}`} value={funding.value} valueText={funding.text} />
          <p className="giver-item__funding-line">
            <span>{funding.percent}</span>
            <span>{funding.rest}</span>
          </p>
          {funding.surplus ? <p className="giver-item__line">{funding.surplus}</p> : null}
        </div>
      ) : null}

      {otherRows.length > 0 ? (
        <ul className="giver-item__lines" aria-label={`Who is helping with ${item.title}`}>
          {otherRows.map((row) => (
            <li key={row.claimId} className="giver-line">
              <span className="giver-line__text">
                {describeRow(row, item.quantity)}
                {row.currencyMismatch ? ' (different currency, not counted)' : null}
                {row.conflict ? ' (too late, not counted)' : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {closedWithPledges ? (
        <p className="giver-item__line">
          {remainingAmount > 0 && myPledge ? 'Closed to new contributions. You can lower yours or take it back.' : 'Closed to new contributions.'}
        </p>
      ) : null}

      {myConflict ? (
        <p className="giver-item__warn" role="note">
          <TriangleAlert aria-hidden="true" size={18} />
          <span>Someone else got this first, so yours does not count.</span>
        </p>
      ) : null}

      {myRows.length > 0 ? (
        <ul className="giver-item__lines giver-item__mine" aria-label={`What you did for ${item.title}`}>
          {myRows.map((row) => (
            <MyGiftLine
              key={row.claimId}
              // A gift that does not count is said once, by the line above; here it only keeps "Take back".
              text={!row.conflict && rowNeedsText(row, item, state) ? describeRow(row, item.quantity) : null}
              pending={pendingClaimIds.includes(row.claimId)}
              entering={!initial.mine.has(row.claimId)}
            >
              {!row.conflict ? (
                <Button variant="ghost" size="md" aria-describedby={titleId} onClick={() => onMarkPurchased(row, row.status !== 'purchased')}>
                  {/* An amount chipped in is paid, not bought: the gift is bought once, by whoever gets it. */}
                  {row.kind === 'pledge' ? (row.status === 'purchased' ? 'Not paid yet' : 'Mark paid') : row.status === 'purchased' ? 'Not bought yet' : 'Mark bought'}
                </Button>
              ) : null}
              {/* A gift for a wish wanted once has nothing to change (one of one): "Take back" undoes it. */}
              {!row.conflict && (row.kind === 'pledge' || item.quantity > 1 || row.quantity > 1) ? (
                <Button variant="ghost" size="md" aria-describedby={titleId} onClick={() => onRequest({ mode: 'edit', view, row })}>
                  Change
                </Button>
              ) : null}
              <Button variant="ghost" size="md" aria-describedby={titleId} onClick={() => onRequest({ mode: 'withdraw', title: item.title, claimId: row.claimId, itemId: item.id })}>
                Take back
              </Button>
            </MyGiftLine>
          ))}
        </ul>
      ) : null}

      {main ? (
        <div className="giver-item__actions">
          <Button
            variant="primary"
            size="md"
            aria-describedby={titleId}
            onClick={() => onRequest({ mode: main, view })}
          >
            {main === 'claim' ? "I'll get this" : main === 'cover' ? 'Cover the rest' : 'Chip in'}
          </Button>
          {/* With an amount of mine on the wish, "Change" raises it: a second way to chip in would only be one more choice. */}
          {main !== 'pledge' && canPledge && !myPledge ? (
            <Button variant="ghost" size="md" aria-describedby={titleId} onClick={() => onRequest({ mode: 'pledge', view })}>
              Chip in
            </Button>
          ) : null}
        </div>
      ) : null}

      {item.notes || href ? (
        <div className="giver-item__extra">
          {item.notes ? <p className="giver-item__notes">{item.notes}</p> : null}
          {href ? (
            <a className="giver-item__link" href={href} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" size={16} />
              <span>
                See it at {new URL(href).hostname.replace(/^www\./, '')}
                <span className="sr-only"> (opens in a new tab)</span>
              </span>
            </a>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}
