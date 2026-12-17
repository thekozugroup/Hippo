import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { CloudOff, Copy, RefreshCw, Send, Share2 } from 'lucide-react'
import { Button, SuccessCheck, TextField, cx, type ButtonProps } from '../../../ui/index.ts'
import { IconSwap } from '../../../ui/components/IconSwap.tsx'
import { LabelSwap } from '../../../ui/components/LabelSwap.tsx'
import { useFollowMotion } from '../../../ui/followMotion.ts'
import { Unfold } from '../../../ui/components/Unfold.tsx'
import { HeldSwap } from '../../../ui/components/HeldSwap.tsx'
import { leaveGhost } from '../../../ui/ghost.ts'
import { isMainList, type SharedList } from '../../../core/index.ts'
import { hurrySyncRetry } from '../../core/core.ts'
import { useHeld } from '../../lib/useHeld.ts'
import { useOnlineWords } from '../../lib/useOnlineWords.ts'
import { useNotify } from '../../core/notify.ts'
import { useCopied } from '../../lib/copied.ts'
import { SiteReachNote } from '../../lib/SiteReach.tsx'
import { canShareSheet, shareSheet } from '../../native/index.ts'
import type { SyncSummary } from '../../lib/format.ts'
import { SyncFeedback, type FeedbackKind } from './SyncFeedback.tsx'
import { LINK_WORDS, useLinkWords, type Waits } from './useLinkWords.ts'
import { REACHED } from './useUnsentAnswer.ts'
import { useAnswerPlace } from './useAnswerPlace.ts'
import { useFocusOnReplaced } from './useFocusOnReplaced.ts'
import { notSent, type Actions } from './useEditorActions.ts'
import { linkTaken, linkWaits, NOT_HEARD, partOfList, resultSaid, resultShown, sendStage, useLinkWarning, useShownStatus, useStopUnsent, useWaitingLine, type LinkPart } from './linkStatus.ts'

/** Names a button after the link it acts on: "Copy" and "Link to this list" give "Copy link to this list". */
function buttonName(verb: string, label: string | undefined): string | undefined {
  return label ? `${verb} ${label.charAt(0).toLowerCase()}${label.slice(1)}` : undefined
}

function ShareLinkBox({
  link,
  title,
  shareText = `My wishlist: ${title}`,
  hint = 'Anyone with this link can see the list and mark gifts. Send it only to people you trust.',
  label,
  testId = 'share-link',
  unsent = false,
}: {
  link: string
  title: string
  /** No server has this link yet (a new link that is being sent): copying it does not say to send it on. */
  unsent?: boolean
  /** The text the system share sheet sends with the link. */
  shareText?: string
  hint?: string
  /** Names the field and its buttons when a page shows two links ("Link to this list"). */
  label?: string
  testId?: string
}) {
  const notify = useNotify()
  const canShare = canShareSheet()
  const [copied, markCopied] = useCopied()
  const inputId = `${testId}-input`

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      markCopied()
      // The button itself turns into a check; the words are for screen readers.
      notify(unsent ? 'Link copied. It works once Hippo has sent it.' : 'Link copied. Send it to your friends.', { quiet: true })
    } catch {
      document.querySelector<HTMLInputElement>(`#${inputId}`)?.select()
      notify('Select the link and copy it.')
    }
  }

  const share = async () => {
    const outcome = await shareSheet({ title, text: shareText, url: link })
    if (outcome === 'failed') notify('Sharing did not work. Copy the link instead.')
  }

  return (
    <div className="app-stack">
      <TextField id={inputId} label={label ?? 'Link'} readOnly value={link} onFocus={(e) => e.currentTarget.select()} hint={hint} data-testid={testId} />
      <SiteReachNote />
      <div className="app-row app-row--fill">
        <Button
          variant="primary"
          size="md"
          fullWidth
          icon={<IconSwap from={<Copy />} to={<SuccessCheck key={copied} />} swapped={copied > 0} />}
          onClick={() => void copy()}
          data-share-copy=""
          // The visible text leads the name; "Copied" stands alone while it shows.
          aria-label={copied ? undefined : buttonName('Copy', label)}
        >
          <LabelSwap from="Copy link" to="Copied" swapped={copied > 0} />
        </Button>
        {canShare ? (
          <Button variant="secondary" size="md" fullWidth icon={<Share2 />} onClick={() => void share()} aria-label={buttonName('Share', label)}>
            Share link
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** How long a send may take before the page says in words that it is still going on. */
const SLOW_SEND_MS = 5000

/**
 * The words of a button that is busy with a send. After 5 seconds they say that the send is
 * still going on, in the button itself: no line comes for it, so nothing on the page moves.
 */
export function BusyLabel({ busy, children }: { busy: boolean; children: string }) {
  const slow = useHeld(busy, SLOW_SEND_MS)
  const notify = useNotify()
  useEffect(() => {
    if (slow) notify('Still sending…', { quiet: true })
  }, [slow, notify])
  return <LabelSwap from={children} to="Still sending…" swapped={slow} fit />
}

/** The state of one link: share it, it is waiting for a relay, the link itself, or stopped. */
export function LinkState({
  list,
  actions,
  link,
  title,
  shareText,
  arrived = false,
  hint,
  label,
  testId,
  shareLabel,
  draftNote,
  onShare,
  area,
}: {
  list: SharedList
  actions: Actions
  /** The part of the page this link's state is shown in: what comes after the state in it, and after it on the sheet, glides when the state changes. */
  area: RefObject<HTMLElement | null>
  link: string
  title: string
  shareText?: string
  /** This part came to the page after the page was opened (a share brought it): it is revealed. */
  arrived?: boolean
  hint?: string
  label?: string
  testId?: string
  shareLabel: string
  draftNote: string
  onShare: () => void
}) {
  const notify = useNotify()
  const online = useOnlineWords()
  const waiting = useWaitingLine(list, actions)
  const status = useShownStatus(list, actions)
  const { warns, oldOn } = useLinkWarning(list, actions, status)
  const taken = linkTaken(list, actions)
  const linkPending = linkWaits(list, actions) || warns !== false
  const shared = status === 'published' && !linkPending
  // What is said of a send of this link is said here, with the link, and nowhere else on the
  // page; and what is said here is of this link only (`resultOf`).
  const part = partOfList(list)
  const result = actions.resultOf(part)
  const { summary, kind } = result
  // The action under way on this link, if any (its button is busy, and its words say so). A
  // send of the page's other link is none of this part's: nothing here changes for it.
  const send = actions.sendOf(part)
  const warned = !shared && status === 'published'
  // The warning is about a new link (the old one stays on until the new one is out).
  const newLinkWarned = warned && warns === 'new-link'
  const stopUnsent = useStopUnsent(list, status, actions)
  // While this page shows something that waits for the servers, the retry in the background
  // keeps a steady short pace: the person is watching for it.
  const pageWaits = list.syncPending === true || list.linkPending === true || oldOn
  useEffect(() => (pageWaits ? hurrySyncRetry() : undefined), [pageWaits])
  // A warning that the retry in the background has made untrue: the link's box (or "Share
  // again", for a stop) takes its place, and what is said and where focus goes is `useLinkWords`.
  const waits: Waits = warned ? (newLinkWarned ? 'new-link' : 'share') : stopUnsent ? 'stop' : null
  const named = isMainList(list) ? 'Your wishlist' : list.name
  const retryFocus = useLinkWords({
    area,
    waits,
    status,
    oldOn,
    silent: send !== null || taken,
    sending: send !== null,
    say: notify,
    sayGone: (words) => notify(`${named}: ${words}`, { quiet: true }),
  })
  // Two links on one page each have a "Try again": each is named for its link.
  const retryName = label ? `Try again: ${label.charAt(0).toLowerCase()}${label.slice(1)}` : undefined
  // A stop made on this page: the page shows it once its send is over (`useShownStatus`), with
  // its result, and the button that was busy with it goes in that commit.
  useFocusOnReplaced(area, status === 'unpublished' && (kind === 'stopped' || stopUnsent), '[data-share-start], [data-share-retry]')
  useFocusOnReplaced(area, linkPending && send === null && kind === 'rotated', '[data-share-retry]')
  // A result that the page showed as a warning in the link's place ("Not shared yet", "Sharing
  // not stopped yet") is over when the warning goes by itself: it is not shown under what takes
  // the warning's place for the moment in which the list is not yet marked as sent everywhere.
  // (Only a result that says "not sent": the result of a "Try again" that got through can be
  // there a render before the warning has gone, and it is the one to show.)
  const [spent, setSpent] = useState<SyncSummary | null>(null)
  if ((warned || stopUnsent) && spent !== summary && (summary === null || notSent(summary))) setSpent(summary)
  // The same for "Not sent yet" under a link's box that went because the list was sent after
  // all: the list is marked as waiting again for a moment by the next pass or the next change,
  // and the result does not come back for that.
  const [sentSince, setSentSince] = useState<SyncSummary | null>(null)
  if (send === null && summary !== null && sentSince !== summary && notSent(summary) && !resultShown(list, summary)) setSentSince(summary)
  const over = summary !== null && (summary === spent || summary === sentSince)
  // The line about changes that wait is not put under a result that says the same of the link.
  const resultWaits = !over && resultShown(list, summary) && notSent(summary)
  const waitingShown = waiting && !resultWaits
  // "Not sent yet" under the link's box (a list shared again that no server took) goes when the
  // retry in the background got it through. That is said, as it is for a warning that goes
  // (`useLinkWords`): the result did not turn into one that says "Sent.".
  // The line about changes that wait goes when they are with friends: that is said (the line
  // said they were not), and a toast that still says "not sent" of them goes with it.
  const lineWas = useRef(false)
  const { takeUnsent } = actions
  // (Only a line that was on the page: where a warning stands in the link's place there is
  // none, and what that warning turns into is said by `useLinkWords`.)
  const lineDrawn = waitingShown && shared && !stopUnsent
  const lineOver = !lineDrawn && list.syncPending !== true && send === null
  useEffect(() => {
    const before = lineWas.current
    lineWas.current = lineDrawn
    if (!before || !lineOver) return
    const { toast, soon } = takeUnsent(list.id)
    // "Not sent" was said of the change a blink ago: the change is said once, as sent (where a
    // toast said it, a toast says this), and not as both.
    if (soon?.said) return
    if (soon) notify(soon.sent, toast !== null ? undefined : { quiet: true, unsay: soon.unsent })
    else notify(REACHED, { quiet: true, replace: toast ?? false })
  }, [lineDrawn, lineOver, takeUnsent, list.id, notify])
  const unsentSaid = useRef<SyncSummary | null>(null)
  useEffect(() => {
    const before = unsentSaid.current
    unsentSaid.current = resultWaits ? summary : null
    if (before === null || resultWaits || before !== summary || send !== null || !shared) return
    if (kind === 'sent') notify('Sent. Friends with the link can see it.', { quiet: true })
    // A new link whose send was answered with "not sent" as it went out: that was the last
    // thing said of it, and a toast may still say so.
    else if (kind === 'rotated') notify(oldOn ? LINK_WORDS.newLinkOldOn : LINK_WORDS.newLink, { quiet: true, replace: true })
  }, [resultWaits, summary, kind, send, shared, oldOn, notify])
  // A warning or a link's box that was there when the page opened is not revealed; one that
  // comes later is.
  const [warnCame, setWarnCame] = useState(arrived || !warned)
  if (!warned && !warnCame) setWarnCame(true)
  const [boxCame, setBoxCame] = useState(arrived || !shared)
  if (!shared && !boxCame) setBoxCame(true)
  const [stopCame, setStopCame] = useState(false)
  if (!stopUnsent && !stopCame && status !== 'unpublished') setStopCame(true)
  useAnswerPlace(area, part, actions)
  // Whether this part of the page is still there (see `LinkBoxPart`). (A part's own effects are
  // ended before those of what is inside it.)
  const here = useRef(true)
  useLayoutEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const stays = useCallback(() => here.current, [])
  // What this part says of a send: that a new link is going out, or the result of the last one.
  // It has one place, under the link's box or under the button, and it comes and goes there
  // under a clip (`Unfold`): a result that is over is wiped away while what follows glides up,
  // and is never gone in one frame. One that comes with the link's box (a first share, sharing
  // again) is there when the box is first drawn, and is revealed with it as one part: two
  // parts unfolding one under the other would let what follows glide down through the lower one.
  // While a new link goes out, "Sending the new link…" stands where the last result was, in the
  // room that result had. Where nothing was said, no line comes for it (the pressed button below
  // would move down for the line and again for the result): the button is busy, and the
  // result is the one thing that comes.
  const resultThere = resultSaid(list, result, over, send)
  const [saidBefore, setSaidBefore] = useState(resultThere)
  if (send !== 'rotate' && saidBefore !== resultThere) setSaidBefore(resultThere)
  const sendingSaid = send === 'rotate' && saidBefore
  const saidShown = sendingSaid || resultThere
  const said = <SendSaid summary={resultShown(list, summary) ? summary : null} kind={kind} sending={sendingSaid} part={part} />
  // What the press brought (the link's box in place of the button, the result under it) unfolds;
  // what follows glides to make room in step with it, and does not jump. The same when the
  // link's box comes later by itself, after a send that was tried again.
  useFollowMotion(area, `${status} ${linkPending} ${stopUnsent} ${sendStage(list, over ? null : summary, send)} ${waitingShown} ${online}`)
  // (The warning's own button, when its words change with the browser going offline or coming back.)
  const warning = useRef<HTMLDivElement>(null)
  useFollowMotion(warning, online, { tail: false })
  if (stopUnsent) {
    // The stop is saved here and no server has it: the link still opens the list. That is said
    // in place of "Sharing is stopped", with the one thing to do about it.
    return (
      <div key="stop-waits" ref={warning} className={cx('app-stack', stopCame && 'motion-unfold')}>
        <div className="app-banner app-banner--warn" data-link-result={part}>
          <CloudOff aria-hidden="true" />
          <div className="app-banner__body">
            <p className="app-banner__title">Sharing not stopped yet</p>
            <p>
              {online
                ? `${NOT_HEARD} Until it has, people with the link can still see the list.`
                : 'You are offline. Hippo stops sharing when you are back online. Until then, people with the link can still see the list.'}
            </p>
          </div>
        </div>
        <Button variant="secondary" fullWidth icon={<RefreshCw />} loading={send === 'retry'} onClick={() => void actions.retryStop()} data-share-retry="" aria-label={retryName} {...retryFocus}>
          <BusyLabel busy={send === 'retry'}>Try again</BusyLabel>
        </Button>
      </div>
    )
  }
  if (!shared && status !== 'published') {
    // "Sharing stopped. The link now says the list is no longer shared." under the button says
    // what the note says: while that result is there (also under a "Share again" that is being
    // sent), the note is not, and the page says it once.
    const stopSaid = status === 'unpublished' && !over && kind === 'stopped' && resultShown(list, summary) && !notSent(summary) && send !== 'rotate'
    // The two hand over to each other while the page is looked at (the result is taken away
    // when the other link on the page is sent): the result folds away and the note is revealed,
    // while the button between them and what follows glide once, for this part's stage.
    // (The note is the same part in every state of the link, by its key: when the share is
    // sent it folds away under the link's box that is revealed in its place, and is not gone in
    // one frame.)
    return (
      <>
        <Unfold key="note" open={!stopSaid} follow={false}>
          <p className="app-note">{status === 'draft' ? draftNote : 'Sharing is stopped. People with the link see it is no longer shared.'}</p>
        </Unfold>
        <StartPart key="start" stays={stays} variant="primary" fullWidth icon={<Send />} loading={send === 'publish'} onClick={onShare} data-share-start="">
          <BusyLabel busy={send === 'publish'}>{status === 'draft' ? shareLabel : 'Share again'}</BusyLabel>
        </StartPart>
        <ResultPart key="result" open={saidShown} stays={stays}>
          {said}
        </ResultPart>
      </>
    )
  }
  if (!shared) {
    // "Not shared yet" is this link's result: no second banner says "not sent" beside it. It is
    // one part, revealed as one when a press on this page brought it (a share or a new link that
    // no server took), like the link's box.
    return (
      <div key="waits" ref={warning} className={cx('app-stack', warnCame && 'motion-unfold')}>
        <div className="app-banner app-banner--warn" data-link-result={part}>
          <CloudOff aria-hidden="true" />
          <div className="app-banner__body">
            <p className="app-banner__title">{newLinkWarned ? 'New link not sent yet' : 'Not shared yet'}</p>
            <p>
              {newLinkWarned
                ? online
                  ? `${NOT_HEARD} ${oldOn ? 'Until it has, the old link stays on.' : 'The link shows here once it has.'}`
                  : `You are offline. Hippo sends the new link when you are back online.${oldOn ? ' Until then, the old link stays on.' : ''}`
                : online
                  ? `${NOT_HEARD} The link shows here once it has.`
                  : 'You are offline. Hippo shares the list when you are back online.'}
            </p>
          </div>
        </div>
        <Button variant="secondary" fullWidth icon={<RefreshCw />} loading={send === 'retry'} onClick={() => void actions.retry(list.id)} data-share-retry="" aria-label={retryName} {...retryFocus}>
          <BusyLabel busy={send === 'retry'}>Try again</BusyLabel>
        </Button>
        {/* (The warning is this link's result. Only a new link that is going out is said under it.) */}
        {send === 'rotate' ? <SendSaid summary={null} kind={kind} sending part={part} /> : null}
      </div>
    )
  }
  return (
    <>
      {/* The note of a link that was not shared, folding away (it is held while it leaves). */}
      <Unfold key="note" open={false} follow={false} />
      {/* Just shared: the link is revealed where the button was, so it is clear where it came from. */}
      <LinkBoxPart key="box" className={cx('app-stack', boxCame && 'motion-unfold')} stays={stays}>
        <ShareLinkBox link={link} title={title} unsent={list.linkPending === true && !taken} {...(shareText ? { shareText } : {})} {...(hint ? { hint } : {})} {...(label ? { label } : {})} {...(testId ? { testId } : {})} />
        <Unfold open={saidShown} follow={false}>
          {said}
        </Unfold>
      </LinkBoxPart>
      {/* It comes and goes by itself: revealed, and folded away again, while what follows glides
          for it (this part's stage, above). */}
      <Unfold key="waiting" open={waitingShown} follow={false}>
        <p className="app-note" role="status" data-waiting-line={list.id}>
          Some changes have not reached friends yet. {online ? 'Hippo keeps trying.' : 'Hippo sends them when you are back online.'}
        </p>
      </Unfold>
    </>
  )
}

/**
 * The link's box with the result under it. When the link stops being shared while the page is
 * looked at (a stop, a new link that no server took), the button or the warning that takes its
 * place is drawn in the same commit. The box and its result are not gone in that frame: a copy
 * stays where they were seen and fades (`leaveGhost`), over what comes in their place. Not when
 * the page itself, or the part of it the link is in, goes (`stays`).
 */
function LinkBoxPart({ className, stays, children }: { className: string; stays: () => boolean; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = el.current
    return () => {
      if (box && stays()) leaveGhost(box)
    }
  }, [stays])
  return (
    <div ref={el} className={className}>
      {children}
    </div>
  )
}

/**
 * The share button ("Share this list", "Share again"). When the share is out, the link's box (or
 * the warning) comes where it was, in one commit. The pressed button is not gone in that frame
 * with nothing in its place: a copy of it stays where it was and fades, and the box comes in
 * after it (`leaveGhost`). Not when the page or the link's part goes (`stays`).
 */
function StartPart({ stays, ...button }: ButtonProps & { stays: () => boolean }) {
  const el = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const start = el.current
    return () => {
      if (start && stays()) leaveGhost(start)
    }
  }, [stays])
  return <Button ref={el} {...button} />
}

/**
 * The result under the share button ("Sharing stopped."). When the list is shared again while
 * the page is looked at, the link's box (or the warning) comes where the button was, in one
 * commit, and the result's place is taken. It is not folded away under what came: there it
 * would be drawn where the next part of the page ("Show prices") arrives. A copy of it stays
 * where it was seen and fades first, and what takes its place comes in after it (`leaveGhost`),
 * as the link's box does when sharing stops. Not when the page or the link's part goes (`stays`).
 */
function ResultPart({ open, stays, children }: { open: boolean; stays: () => boolean; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null)
  // How far under the top of the link's part it is, as of the last render: the button above
  // it is taken out in the same commit, before this part is asked where it is.
  const under = useRef(0)
  useLayoutEffect(() => {
    const part = el.current
    const among = part?.parentElement
    if (part && among) under.current = part.getBoundingClientRect().top - among.getBoundingClientRect().top
  })
  useLayoutEffect(() => {
    const part = el.current
    return () => {
      const among = part?.parentElement
      if (part && among && !part.hidden && !part.inert && stays()) leaveGhost(part, { top: among.getBoundingClientRect().top + under.current })
    }
  }, [stays])
  return (
    <Unfold ref={el} open={open} follow={false}>
      {children}
    </Unfold>
  )
}

/**
 * What is said of a send of a link, where that link is: that a new link is being sent (the box
 * shows it already, and no server has it yet), or the
 * result of the last send (`summary`, of `kind`). `part`: the link it speaks of. It is put in an
 * `Unfold`, which reveals it and wipes it away.
 */
function SendSaid({ summary, kind, sending, part }: { summary: SyncSummary | null; kind: FeedbackKind; sending: boolean; part?: LinkPart }) {
  // One place, and what is in it changes: the last result, then the words that a new link is
  // going out, then that link's result. Each fades into the next, and while the new link goes
  // out the place keeps the height the last result had, so what follows (the pressed "Make a
  // new link" among it) does not move up for one line and down again for the result.
  // (A send that takes long says so in its own button: `BusyLabel`.)
  return (
    <HeldSwap stage={sending ? 'sending' : summary !== null ? `${kind} ${notSent(summary)}` : 'none'} hold={sending}>
      {sending ? (
        <p className="app-note" role="status">
          Sending the new link…
        </p>
      ) : summary !== null ? (
        <SyncFeedback summary={summary} kind={kind} part={part} />
      ) : null}
    </HeldSwap>
  )
}

/**
 * Where a page has no part for the wishlist's link (the wishlist does not show this list, or is
 * not shared), what is said of a send of that link is said here, in the page's status line.
 * `list`: the wishlist.
 */
export function SyncStatus({ list, actions, area }: { list: SharedList; actions: Actions; area: RefObject<HTMLElement | null> }) {
  const send = actions.sendOf('main')
  const result = actions.resultOf('main')
  const summary = resultShown(list, result.summary) ? result.summary : null
  // The result comes and goes in `area`, the part of the page it is in: what follows glides for
  // it, and a window that is further down the page stays on what it shows.
  useFollowMotion(area, sendStage(list, summary, send))
  return (
    <Unfold open={send === 'rotate' || resultSaid(list, result, false, send)} follow={false}>
      <SendSaid summary={summary} kind={result.kind} sending={send === 'rotate'} part="main" />
    </Unfold>
  )
}
