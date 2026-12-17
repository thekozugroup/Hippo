import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { CalendarPlus, CloudOff, Copy, LockKeyhole, RefreshCw, Share2, UserRound, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useLocation } from 'wouter'
import { Button, Chip, cx, durationToken, EmptyState, IconButton, lastInput, LinkButton, SectionHeader, Skeleton, StatusPill, SuccessCheck, TwoTone, useListMotion } from '../../../ui/index.ts'
import { BottomSheet } from '../../../ui/components/BottomSheet.tsx'
import { IconSwap } from '../../../ui/components/IconSwap.tsx'
import { LabelSwap } from '../../../ui/components/LabelSwap.tsx'
import {
  buildGuestShareLink,
  extractSharePayload,
  getGuestList,
  hideGuestList,
  mainListName,
  markSeen,
  type ClaimPayload,
  type ClaimRow,
  type GiverHighlight,
  type GiverListSession,
  type GiverListView,
} from '../../../core/index.ts'
import { useCore } from '../../core/context.ts'
import { useAddGuestLink, useGiverSession, useGiverView, type GiverProblem } from '../../core/giver.ts'
import { useSettings } from '../../core/data.ts'
import { useNotify } from '../../core/notify.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { ScreenMessage } from '../../layout/ScreenMessage.tsx'
import { shareBaseUrl } from '../../lib/site-address.ts'
import { SiteReachNote } from '../../lib/SiteReach.tsx'
import { canShareSheet, isNativeApp, shareSheet } from '../../native/index.ts'
import { canAddToCalendar, downloadCalendarEvent } from '../../lib/calendar.ts'
import { formatEventWhen, plural, possessive } from '../../lib/format.ts'
import { useCopied } from '../../lib/copied.ts'
import { ClaimSheet, type SheetRequest } from './ClaimSheet.tsx'
import { GiverItemCard, MyGiftLine } from './GiverItemCard.tsx'
import { describeRow, itemHeadingId, orderHighlights, sentNote, SENT_SHOWN_MS, OWNER_HIDDEN_NOTE, requestItemId, todayIso } from './giverText.ts'
import { useMarkPurchased } from './useMarkPurchased.ts'
import { useClaimNow } from './useClaimNow.ts'
import { useOnlineWords } from '../../lib/useOnlineWords.ts'
import { Unfold } from '../../../ui/components/Unfold.tsx'
import { useLineForBanner, useSending, type Sending } from './useSending.ts'
import { useInWindow } from '../../lib/useInWindow.ts'
import { continueFrom, shownAwayFrom } from '../../../ui/continueFrom.ts'
import { myRow, takesBackAtOnce, useTakeBack } from './useTakeBack.ts'
import { offersOpenInApp } from '../../pwa/open-in-app.ts'
import { OpenInAppLink } from '../../pwa/OpenInAppLink.tsx'
import { installGuideFor, readInstallEnv } from '../../pwa/guide.ts'
import { useGiverPlace } from './place.ts'
import { useEffectiveRole } from '../../owner/site-owner.ts'
import './GiverScreen.css'

function Banner({ icon, title, children, ref }: { icon: ReactNode; title: string; children?: ReactNode; ref?: Ref<HTMLDivElement> }) {
  return (
    <div className="app-banner" role="status" ref={ref}>
      {icon}
      <div className="app-banner__body">
        <p className="app-banner__title">{title}</p>
        {children}
      </div>
    </div>
  )
}

/**
 * No sync server answered. "Offline" only when the browser says so; otherwise the device is online
 * and the sync servers are not answering, which says nothing about whether the list exists.
 * `silent`: they were reached and have not answered yet (a slow connection): that is not called
 * "cannot reach", and what shows of the list came from them, not from what this device saved.
 * `online`: what is said of the browser's connection (`useOnlineWords`: a browser that is just
 * back online has asked again, and is not said to reach no server in the moment that takes).
 */
function ConnectionBanner({ hasList, silent, online, onRetry, ref }: { hasList: boolean; silent: boolean; online: boolean; onRetry: () => void; ref?: Ref<HTMLDivElement> }) {
  const title = !online ? 'You are offline' : silent ? 'Hippo has not heard back from its sync servers yet' : 'Hippo cannot reach its sync servers'
  const body = hasList
    ? online && silent
      ? 'Showing what this device has so far. Hippo keeps trying.'
      : 'Showing what this device saved. Hippo keeps trying.'
    : online
      ? 'So this list cannot open yet. Hippo keeps trying.'
      : 'Connect to the internet to open this list.'
  return (
    <Banner icon={<CloudOff aria-hidden="true" />} title={title} ref={ref}>
      <p>{body}</p>
      <div>
        <Button variant="secondary" size="md" icon={<RefreshCw />} onClick={onRetry}>
          Try again
        </Button>
      </div>
    </Banner>
  )
}

/** How long past its animation a leaving line may stay before it is taken away regardless. */
const LEAVE_SPARE_MS = 100

/** What the screen's line for my waiting gifts can say, and whether a line on its way out made way for another. */
type Line = 'waiting' | 'offline' | 'sent'
/** The animations that take a line away (GiverScreen.css). */
const LEAVES: ReadonlySet<string> = new Set(['giver-sending-out', 'giver-sending-fade'])
/** `from`: what the line showed when it was turned round half way (`continueFrom`). */
type Leaving = Partial<Record<Line, { swapped: boolean; from?: number }>>
const lineEl = (kind: Line) => document.querySelector<HTMLElement>(`.giver-sending__line[data-line="${kind}"]`)
const LINES: Record<Line, string> = {
  waiting: 'Your gifts are not sent yet. Hippo keeps trying.',
  offline: 'You are offline. Your gifts are sent when you are back online.',
  sent: sentNote(),
}

/**
 * A quiet line while some of my gifts have waited a while for the sync servers (the cards say
 * which, "Not sent yet"; `waiting` and `offline` come from `useNotSent`, which decides both, so
 * the line and the cards change in one render). It is one polite live region that stays in place, so it is announced
 * when it appears, once, and not for every gift. It floats above the bottom edge of the window
 * (outside the page, so nothing on the page moves when it comes or goes), under the toast.
 * Once the gifts have gone out the same line says "Sent." with the check for a moment (`sent`
 * counts the times), so the good news is where the wait was, and covers nothing.
 *
 * The page keeps room for it: its height goes to the root as `--end-room` with `data-end-room`
 * (a hook of `Screen`, Screen.css), so the last control scrolls clear of it and a control that
 * takes focus is never brought into view under it. Room once given stays for as long as the list
 * is open, so nothing moves when the line goes either.
 */
export function SendingNote({
  waiting,
  elsewhere = false,
  offline = false,
  sent = 0,
  others = 0,
  unsent = 0,
}: {
  waiting: boolean
  /** The wait is said by the connection banner, not here: its "Sent." is said here all the same. */
  elsewhere?: boolean
  offline?: boolean
  sent?: number
  /** With `sent`: how many gifts went out, when another gift of the same wait did not count (`sentNote`). */
  others?: number
  unsent?: number
}) {
  const line = useRef<HTMLSpanElement>(null)
  // Whether the wait was being said at the last render: by the waiting words, or by the banner.
  const [seen, setSeen] = useState(false)
  // "Sent." takes the line's place for a moment, then the line goes. It is the end of a wait that
  // was said here: gifts that went out before the line ever showed get no "Sent." from nowhere,
  // and while another gift still waits the line goes on saying that (its own "Sent." follows).
  // `unsent` takes it back at once (the gifts turned out not to count; their own message says so).
  const [said, setSaid] = useState({ sent, unsent })
  const [doneWas, setDone] = useState(false)
  // Known in this very render, so what follows sees one state and not one that is half changed.
  let done = doneWas
  if (sent !== said.sent || unsent !== said.unsent) {
    done = unsent === said.unsent && seen && !waiting && !elsewhere
    setSaid({ sent, unsent })
    setDone(done)
  }
  if (seen !== (waiting || elsewhere)) setSeen(waiting || elsewhere)
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setDone(false), SENT_SHOWN_MS)
    return () => clearTimeout(t)
  }, [done, said])
  const state: Line | null = waiting ? (offline ? 'offline' : 'waiting') : done ? 'sent' : null
  // The line that was there leaves over `--dur-exit` (as a toast does) and is not cut: it sinks out
  // when nothing follows it, and cross-fades with the line that takes its place, also when only
  // the reason for the wait changes. `swap` says the line now showing took another's place, so
  // it fades in where it is and does not rise.
  const [was, setWas] = useState<{ state: typeof state; swap: boolean; from?: number }>({ state, swap: false })
  // Each line leaves on its own: "Sent." taken back while the waiting line is still fading out
  // leaves both to finish, and neither is cut.
  const [leaving, setLeaving] = useState<Leaving>({})
  if (was.state !== state) {
    // A line that is turned round on its way (it was leaving and is wanted again, or was coming
    // in and has to go: the banner scrolled back and forth over its half) goes on from what it
    // shows now, read here before the change is drawn. Also one that had only just begun: a line
    // still whole that is wanted again stays whole, and is not brought in again from nothing.
    setWas({ state, swap: was.state !== null && state !== null, from: state && leaving[state] ? shownAwayFrom(lineEl(state), 0) : undefined })
    // The line that comes (back) is live again; the one that was there leaves.
    const next = { ...leaving }
    if (state) delete next[state]
    if (was.state) next[was.state] = { swapped: state !== null, from: shownAwayFrom(lineEl(was.state), 1) }
    setLeaving(next)
  }
  const continued = useRef(new WeakSet<object>())
  useLayoutEffect(() => {
    const turn = (kind: Line, by: { from?: number }) => {
      if (by.from === undefined || continued.current.has(by)) return
      continued.current.add(by)
      const el = lineEl(kind)
      if (el) continueFrom(el, by.from)
    }
    if (was.state) turn(was.state, was)
    for (const kind of Object.keys(leaving) as Line[]) turn(kind, leaving[kind]!)
  }, [was, leaving])
  const gone = (kind: Line) =>
    setLeaving((now) => {
      if (!now[kind]) return now
      const rest = { ...now }
      delete rest[kind]
      return rest
    })
  // A line goes when its leaving animation has ended (so it is never cut short of nothing); the
  // timer is for where no animation runs (reduced motion) or its end is not reported.
  useEffect(() => {
    if (Object.keys(leaving).length === 0) return
    const t = setTimeout(() => setLeaving({}), durationToken('--dur-exit', 160) + LEAVE_SPARE_MS)
    return () => clearTimeout(t)
  }, [leaving])
  useLayoutEffect(() => {
    const el = line.current
    if (!state || !el) return
    const root = document.documentElement
    const measure = () => {
      const now = Number.parseFloat(root.style.getPropertyValue('--end-room')) || 0
      root.style.setProperty('--end-room', `${Math.max(now, Math.ceil(el.getBoundingClientRect().height))}px`)
      root.dataset.endRoom = ''
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [state])
  useEffect(
    () => () => {
      document.documentElement.style.removeProperty('--end-room')
      delete document.documentElement.dataset.endRoom
    },
    [],
  )
  return createPortal(
    <p className="giver-sending" role="status">
      {(Object.keys(LINES) as Line[]).map((kind) => {
        // One element per line for as long as it is seen, live or leaving, so its check is drawn once.
        const live = state === kind
        const out = live ? undefined : leaving[kind]
        if (!live && !out) return null
        return (
          <span
            key={kind}
            data-line={kind}
            ref={live ? line : undefined}
            aria-hidden={out ? 'true' : undefined}
            // The check inside has animations of its own: only the line's own end counts, and only
            // the end of its leaving (the end of its coming in may be told a moment after the
            // line was turned round, and would take away a line that is still whole).
            onAnimationEnd={out ? (e) => e.target === e.currentTarget && LEAVES.has(e.animationName) && gone(kind) : undefined}
            className={cx('giver-sending__line', kind === 'sent' && 'giver-sending__line--sent', out ? 'is-leaving' : was.swap ? 'is-swap' : 'motion-enter', out?.swapped && 'is-swapped')}
          >
            {kind === 'sent' ? <SuccessCheck ring /> : <CloudOff aria-hidden="true" />}
            <span>{kind === 'sent' ? sentNote(others) : LINES[kind]}</span>
          </span>
        )
      })}
    </p>,
    document.body,
  )
}

/** Moves focus to a wish card's heading, falling back to the list of wishes or the page heading. */
function focusItem(itemId: string | undefined): void {
  const target =
    (itemId ? document.getElementById(itemHeadingId(itemId)) : null) ??
    document.getElementById('giver-items') ??
    document.querySelector<HTMLElement>('h1')
  if (!target) return
  // Focus never moves the page by itself. A heading that is whole in the window (the usual case:
  // the press was on its card) takes focus where it is. For someone using the keyboard, one that
  // is cut off or out of the window is brought in by the shortest way, so the focused name is
  // never out of view. After a press with a finger or a mouse there is no focus to see (no ring),
  // and the page stays where the press was made.
  target.focus({ preventScroll: true })
  if (lastInput() === 'pointer') return
  const box = target.getBoundingClientRect()
  if (box.top < 0 || box.bottom > window.innerHeight) target.scrollIntoView({ block: 'nearest' })
}

function claimRowFor(c: ClaimPayload): ClaimRow {
  return {
    claimId: c.id,
    eventId: '',
    kind: c.kind,
    quantity: c.kind === 'full' ? (c.quantity ?? 1) : 0,
    ...(c.amount ? { amount: c.amount } : {}),
    status: c.status === 'purchased' ? 'purchased' : 'reserved',
    mine: true,
    conflict: false,
    currencyMismatch: false,
    createdAt: c.createdAt,
  }
}

/**
 * My gifts on wishes that are no longer on the list: either the owner took
 * them off, or stopped sharing the whole list (or replaced the link). Titles
 * come from the last version seen on this device.
 */
export function GiverRemovedSection({ view, onRequest }: { view: GiverListView; onRequest: (r: SheetRequest) => void }) {
  if (view.removedItemsWithMyClaims.length === 0) return null
  const stopped = view.status === 'unpublished'
  return (
    <section className="app-stack" aria-labelledby="giver-removed">
      <SectionHeader title={<span id="giver-removed">{stopped ? 'Your gifts from this list' : 'Taken off the list'}</span>} />
      <p className="app-note">
        {stopped
          ? 'The owner stopped sharing this list or made a new link. Here is what you promised.'
          : 'The owner took these off after you marked them.'}
      </p>
      <div className="giver-items">
        {view.removedItemsWithMyClaims.map((r) => {
          const title = r.title ?? (stopped ? 'A wish from this list' : 'A removed wish')
          const titleId = itemHeadingId(r.itemId)
          return (
            <article key={r.itemId} className="giver-item" aria-labelledby={titleId}>
              <div className="giver-item__main">
                <h3 id={titleId} className="giver-item__title" tabIndex={-1}>
                  {title}
                </h3>
                <StatusPill status="removed" label={stopped ? 'No longer shared' : 'Taken off'} />
              </div>
              <ul className="giver-item__lines" aria-label={`What you did for ${title}`}>
                {r.myClaims.map((c) => (
                  <MyGiftLine key={c.id} text={describeRow(claimRowFor(c))}>
                    <Button variant="ghost" size="md" aria-describedby={titleId} onClick={() => onRequest({ mode: 'withdraw', title, claimId: c.id, itemId: r.itemId, what: { kind: 'gone' } })}>
                      Take back
                    </Button>
                  </MyGiftLine>
                ))}
              </ul>
            </article>
          )
        })}
      </div>
    </section>
  )
}

/**
 * First open of a shared list on this device: how it works, in two short lines. Shown once per
 * device and dismissible; the name is set in one place only, the chip at the top.
 */
function GiverIntro({ ownerName, onDismiss }: { ownerName: string | undefined; onDismiss: () => void }) {
  return (
    <section className="giver-intro motion-enter" aria-label="How this works">
      <div className="giver-intro__text">
        <p>Pick a wish to get, or chip in.</p>
        <p>{`${ownerName ?? 'The owner'} will not see who gets what.`}</p>
      </div>
      <IconButton variant="ghost" aria-label="Dismiss how this works" icon={<X />} onClick={onDismiss} />
    </section>
  )
}

/** Whether to show the giver intro: decided once, when settings first load, and recorded as shown. */
function useGiverIntro(): [show: boolean, dismiss: () => void, known: boolean] {
  const core = useCore()
  const settings = useSettings()
  const [show, setShow] = useState<boolean | null>(null)
  if (show === null && settings) setShow(settings.seen.giverIntro === undefined)
  useEffect(() => {
    if (show) void markSeen(core.db, 'giverIntro', Date.now()).catch(() => undefined)
  }, [show, core])
  return [show === true, () => setShow(false), show !== null]
}

/**
 * On an Android phone's browser, a quiet way to open this list in the Hippo app (nothing on a
 * computer, an iPhone or inside the app). The link carries the list's own link payload, built from
 * what this device saved; the page's address (the fallback) holds no secret.
 */
function OpenListInApp({ topic, highlight }: { topic: string; highlight?: string | undefined }) {
  const core = useCore()
  const [offered] = useState(() => offersOpenInApp(installGuideFor(readInstallEnv(false))))
  const [payload, setPayload] = useState<string | undefined>()
  useEffect(() => {
    if (!offered) return
    let live = true
    void getGuestList(core.db, topic)
      .then((guest) => {
        if (live && guest) setPayload(extractSharePayload(buildGuestShareLink(guest, shareBaseUrl())))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [offered, core, topic])
  return payload ? <OpenInAppLink route={{ kind: 'list', payload, ...(highlight ? { highlight } : {}) }} /> : null
}

function InviteOthers({ topic, listName, highlight, wishlist }: { topic: string; listName: string; highlight?: string | undefined; wishlist: boolean }) {
  const core = useCore()
  const notify = useNotify()
  const canShare = canShareSheet()
  const [copied, markCopied] = useCopied()

  const linkFor = async (): Promise<string | null> => {
    const guest = await getGuestList(core.db, topic)
    if (!guest) return null
    // From a list opened on its own, the link to pass on is that list's, not the whole wishlist's.
    const link = buildGuestShareLink(guest, shareBaseUrl())
    return highlight ? `${link}/${highlight}` : link
  }

  const copy = async () => {
    try {
      const link = await linkFor()
      if (!link) throw new Error('missing')
      await navigator.clipboard.writeText(link)
      // The button turns into a check; the words are for screen readers.
      markCopied()
      notify('Link copied. Send it to others who want to help.', { quiet: true })
    } catch {
      notify('Copy did not work. Ask the sender to share it.')
    }
  }

  const share = async () => {
    const link = await linkFor().catch(() => null)
    const outcome = link ? await shareSheet({ title: listName, url: link }) : 'failed'
    if (outcome === 'failed') notify('Sharing did not work. Copy the link instead.')
  }

  return (
    <section className="app-stack giver-footer" aria-labelledby="giver-invite">
      <SectionHeader title={<span id="giver-invite">Invite others</span>} />
      <p className="app-note">{`Anyone with the link can see the ${wishlist && !highlight ? 'wishlist' : 'list'} and who is getting what.`}</p>
      <SiteReachNote what="the link" />
      <div className="app-row app-row--fill">
        <Button variant="secondary" size="md" fullWidth icon={<IconSwap from={<Copy />} to={<SuccessCheck key={copied} />} swapped={copied > 0} />} onClick={() => void copy()}>
          <LabelSwap from="Copy link" to="Copied" swapped={copied > 0} />
        </Button>
        {canShare ? (
          <Button variant="secondary" size="md" fullWidth icon={<Share2 />} onClick={() => void share()}>
            Share link
          </Button>
        ) : null}
      </div>
    </section>
  )
}

/** The lists inside a shared wishlist, as one row of chips: "All wishes" first. */
function HighlightChips({ highlights, selected, onSelect }: { highlights: GiverHighlight[]; selected: string | undefined; onSelect: (id: string | undefined) => void }) {
  const [today] = useState(todayIso)
  return (
    <div className="giver-lists">
      <div className="app-chips" role="group" aria-label="Lists">
        <Chip selected={selected === undefined} onClick={() => onSelect(undefined)}>
          All wishes
        </Chip>
        {orderHighlights(highlights, today).map((h) => (
          <Chip key={h.id} selected={selected === h.id} onClick={() => onSelect(h.id)}>
            {h.name}
          </Chip>
        ))}
      </div>
    </div>
  )
}

const CHIP_KEY = 'hippo:giver-chip:'

/** The chip chosen on a shared wishlist, kept for the browser tab so a reload keeps it. */
function readChip(topic: string): string | undefined {
  try {
    return globalThis.sessionStorage?.getItem(CHIP_KEY + topic) ?? undefined
  } catch {
    return undefined
  }
}

function writeChip(topic: string, id: string | undefined): void {
  try {
    if (id) globalThis.sessionStorage?.setItem(CHIP_KEY + topic, id)
    else globalThis.sessionStorage?.removeItem(CHIP_KEY + topic)
  } catch {
    // Not kept: the choice still holds on this screen.
  }
}

/** The way from one list to the whole wishlist: an address, or an action on the front page. */
function SeeWhole({ showAll }: { showAll: { href: string } | { onClick: () => void } }) {
  return (
    <p>
      {'href' in showAll ? (
        <a className="app-text-link app-text-link--line" href={showAll.href}>
          See the whole wishlist
        </a>
      ) : (
        <button type="button" className="app-text-link giver-all-link" onClick={showAll.onClick}>
          See the whole wishlist
        </button>
      )}
    </p>
  )
}

/** How long a message for screen readers stays in its live region before the region is emptied. */
const SAID_MS = 3000

function GiverList({
  session,
  view,
  sending,
  dedicated,
  showAll,
}: {
  session: GiverListSession
  view: GiverListView
  /** What is known and said of my gifts being sent: the session's, so it outlasts a switch of view. */
  sending: Sending
  /** One list inside a shared wishlist, opened from its own link: the dedicated view. */
  dedicated: string | undefined
  /** The way from the dedicated view to the whole wishlist: an address, or an action on the front page. */
  showAll: { href: string } | { onClick: () => void }
}) {
  const core = useCore()
  const notify = useNotify()
  const [, navigate] = useLocation()
  const [request, setRequest] = useState<SheetRequest | null>(null)
  const [confirmForget, setConfirmForget] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  const { sent, said: sentSaid, notSent, banner: bannerSpoke } = sending
  // The banner says the wait only where it can be read: scrolled out of the window, it leaves
  // that to the line, which is always in view.
  const [bannerRef, bannerSeen] = useInWindow()
  const lineSays = useLineForBanner(bannerSpoke, view.status === 'offline', bannerSeen)
  // (The banner keeps its words while it folds away, when the list is no longer "not reached":
  // the reason it gave, and whether there was a list to show under it.)
  const onlineWords = useOnlineWords()
  const [bannerSays, setBannerSays] = useState({ silent: false, hasList: false, online: onlineWords })
  if (view.status === 'offline' && (bannerSays.silent !== (view.silent === true) || bannerSays.hasList !== (view.meta !== null) || bannerSays.online !== onlineWords)) {
    setBannerSays({ silent: view.silent === true, hasList: view.meta !== null, online: onlineWords })
  }
  const waits = notSent.claimIds.length > 0
  const markPurchased = useMarkPurchased(session, sent)
  // The button pressed is gone once the gift is mine (or someone else's), so focus goes to the wish.
  const claimNow = useClaimNow(session, sent, focusItem)
  const takeBack = useTakeBack(session, sent, focusItem)
  // A sheet is for a choice: how many, how much, whether to take back a gift that cannot be put
  // back with one press. Getting the only one left of a wish is no choice, so that press is the
  // claim; and taking that gift back is one press too, since "I'll get this" undoes it.
  const open = (r: SheetRequest) => {
    if (r.mode === 'claim' && r.view.state.remainingQuantity === 1) void claimNow(r.view)
    else if (r.mode === 'withdraw' && r.itemId && takesBackAtOnce(myRow(view.items, r.itemId, r.claimId))) void takeBack(r.claimId, r.itemId)
    else setRequest(r)
  }
  const [showIntro, dismissIntro, introKnown] = useGiverIntro()
  const place = useGiverPlace()
  // While a sheet covers the cards, they keep showing what was there; the change (dots filling,
  // a pill appearing) plays as the sheet leaves, where it can be seen.
  const [cardsView, setCardsView] = useState(view)
  if (!request && cardsView !== view) setCardsView(view)
  const cards = request ? cardsView : view
  // What is said of gifts that are not sent (`sending`) goes by the list as it is now, also under
  // a sheet: the cards and the screen's line say it together.
  // A card that grows by a line (a gift of mine, with its actions) moves everything under it: the
  // cards below and the rest of the page glide to their new place and do not jump.
  const cardList = useRef<HTMLDivElement>(null)
  useListMotion(cardList, true, { enter: false, tail: true })
  const meta = view.meta
  // A list that is read for the first time comes event by event: its name first, then its wishes
  // and what is taken. The page's top says the name as soon as it is known; the wishes keep their
  // placeholder until a sync server has sent all it holds (`reading`), and until it is known
  // whether the short introduction is shown, so the list is first drawn whole, with all that
  // stands above it, and nothing then moves it.
  const reading = view.status === 'loading' && (!meta || view.reading === true)
  const waitsForIntro = meta !== null && !introKnown && view.status !== 'unpublished'
  const list = reading || waitsForIntro ? null : meta
  // A list inside a shared wishlist, opened from its link: only its wishes, under its name, date
  // and message. An id the wishlist does not carry (taken off it, or with no wish) shows a short
  // state under the wishlist's name, with the way to the whole wishlist, not every wish.
  const own = view.highlights.find((h) => h.id === dedicated)
  const gone = dedicated !== undefined && !own && meta !== null && view.status !== 'unpublished'
  const wishlist = view.highlights.length > 0 || (meta !== null && meta.name === mainListName(meta.ownerName))
  // The whole wishlist: a chip per list inside it, chosen on the screen (kept for the tab).
  const [chip, setChip] = useState(() => readChip(view.topic))
  const stillOpen = (itemIds?: readonly string[]) => {
    const inside = itemIds ? new Set(itemIds) : undefined
    return view.items.filter((v) => (!inside || inside.has(v.item.id)) && (v.state.status === 'available' || v.state.status === 'partial')).length
  }
  // The count beside the heading changes as the list loads and with every gift, which is not
  // news to read out each time. It is said when the giver chooses a list: what they are looking at.
  const [said, setSaid] = useState('')
  const choose = (id: string | undefined) => {
    setChip(id)
    writeChip(view.topic, id)
    const to = view.highlights.find((h) => h.id === id)
    setSaid(`${to ? to.name : 'All wishes'}: ${stillOpen(to?.itemIds)} still open`)
  }
  // Once said, the words go: the heading's own count is what stays on the page to be read.
  useEffect(() => {
    if (!said) return
    const t = setTimeout(() => setSaid(''), SAID_MS)
    return () => clearTimeout(t)
  }, [said])
  const chosen = gone ? undefined : (own ?? view.highlights.find((h) => h.id === chip))
  const inChosen = chosen ? new Set(chosen.itemIds) : undefined
  const visible = (items: GiverListView['items']) => (inChosen ? items.filter((v) => inChosen.has(v.item.id)) : items)
  const available = stillOpen(chosen?.itemIds)
  const myActive = new Set<string>()
  for (const v of view.items) if (v.state.rows.some((r) => r.mine)) myActive.add(v.item.id)
  for (const r of view.removedItemsWithMyClaims) myActive.add(r.itemId)

  const focusAfter = useRef<{ itemId: string | undefined } | null>(null)
  const closeSheet = (succeeded: boolean) => {
    // The button that opened the sheet may be gone (for example "I'll get this" after getting it), so focus the wish itself.
    // A nickname is about no wish: the sheet returns focus to the chip that opened it.
    if (succeeded && request?.mode !== 'nickname') focusAfter.current = { itemId: request ? requestItemId(request) : undefined }
    setRequest(null)
  }
  // Runs after the sheet has closed and returned focus (child effects run first), so this has the last word.
  useEffect(() => {
    if (request || !focusAfter.current) return
    focusItem(focusAfter.current.itemId)
    focusAfter.current = null
  }, [request])

  const forget = async () => {
    if (forgetting) return
    setForgetting(true)
    try {
      await hideGuestList(core, view.topic)
      session.stop()
      setConfirmForget(false)
      notify('Removed. Open the link again to bring it back.')
      navigate(place.back ? place.back.href.replace(/^#/, '') : '/')
    } catch {
      setForgetting(false)
      notify('Could not remove the list. Please try again.')
    }
  }

  const title = own?.name ?? meta?.name ?? (view.status === 'loading' ? 'Opening list…' : 'Shared list')
  const eventDate = chosen ? chosen.eventDate : meta?.eventDate
  const message = chosen ? chosen.message : meta?.message
  // A wishlist's name already says whose it is.
  const ownerLine = meta?.ownerName && (own || meta.name !== `${possessive(meta.ownerName)} wishlist`) ? `${possessive(meta.ownerName)} list` : undefined
  const intro = meta ? (
    <>
      {ownerLine ? <p className="giver-owner">{ownerLine}</p> : null}
      {eventDate ? <p className="giver-date">{formatEventWhen(eventDate)}</p> : null}
      {canAddToCalendar(eventDate) && !isNativeApp() ? (
        <button type="button" className="giver-calendar frost frost--on-hero" onClick={() => downloadCalendarEvent(title, eventDate)}>
          <CalendarPlus aria-hidden="true" />
          Add to calendar
        </button>
      ) : null}
      {message ? <p className="giver-message">{message}</p> : null}
    </>
  ) : null

  return (
    <AppScreen
      width="wide"
      title={title}
      compactTitle
      intro={intro}
      {...(meta ? { occasion: chosen?.name ?? meta.name } : {})}
      {...(place.back ? { back: place.back.href, backLabel: place.back.label } : {})}
      busy={reading}
      actions={
        meta ? (
          <Chip
            tone="frost"
            avatar={<UserRound size={16} />}
            onClick={() => setRequest({ mode: 'nickname', ...(view.nickname ? { current: view.nickname } : {}) })}
            aria-label={view.nickname ? `Your name on this list: ${view.nickname}. Change` : 'Add your name for others to see'}
          >
            {view.nickname ?? 'Add your name'}
          </Chip>
        ) : undefined
      }
    >
      {list && view.status !== 'unpublished' && !own && !gone && view.highlights.length > 0 ? (
        <HighlightChips highlights={view.highlights} selected={chosen?.id} onSelect={choose} />
      ) : null}

      {/* It comes and goes while the list is on the page: unfolded, so the cards glide and never
          jump under a finger. */}
      <Unfold open={view.status === 'offline'}>
        <ConnectionBanner hasList={bannerSays.hasList} silent={bannerSays.silent} online={bannerSays.online} onRetry={() => session.retryNow()} ref={bannerRef} />
      </Unfold>
      {/* While the sync servers are not reached at all, the banner above says it already, where
          it is in the window; and for the moment after, while the gifts go out (`useSending`).
          "Sent." ends that wait too. */}
      {meta && view.status !== 'unpublished' ? (
        <SendingNote
          waiting={waits && (!bannerSpoke || lineSays)}
          elsewhere={waits && bannerSpoke && !lineSays}
          offline={notSent.offline}
          sent={sentSaid.said}
          others={sentSaid.others}
          unsent={sentSaid.unsaid}
        />
      ) : null}

      {showIntro && list && view.status !== 'unpublished' && !gone ? (
        <GiverIntro
          ownerName={list.ownerName}
          onDismiss={() => {
            dismissIntro()
            document.getElementById('giver-items')?.focus()
          }}
        />
      ) : null}

      {/* The placeholders give way to the list at once (the list is drawn where they were).
          Where the notice above takes their place, because no sync server answered, they fold
          away as it unfolds, and come back the same way for "Try again": what follows goes
          from where it was seen to its new place, and is at no moment alone on an empty sheet. */}
      {reading || waitsForIntro || (view.status === 'offline' && list === null) ? (
        <Unfold open={reading || waitsForIntro}>
          <div className="app-stack" role="group" aria-label="Loading the list">
            <Skeleton height={120} shape="tile" />
            <Skeleton height={120} shape="tile" />
          </div>
        </Unfold>
      ) : null}

      {view.status === 'live' && !meta ? (
        <EmptyState
          title={<TwoTone muted="Nothing here yet." bright="This list was not found." />}
          description="It may not be shared yet, or the link was replaced. Ask the sender for the latest link."
        />
      ) : null}

      {view.status === 'unpublished' ? (
        <EmptyState
          title={<TwoTone muted="Sharing stopped." bright="This list is no longer shared." />}
          description="The owner stopped sharing it or made a new link. Ask them for the new one."
        />
      ) : null}

      {gone ? (
        <section className="app-stack" aria-label="This list">
          <p>This list is no longer shown.</p>
          <SeeWhole showAll={showAll} />
        </section>
      ) : null}

      {list && view.status !== 'unpublished' && !gone ? (
        <section className="app-stack" aria-labelledby="giver-items">
          <div className="app-row app-row--between">
            <h2 id="giver-items" className="app-section-title" tabIndex={-1}>
              {chosen && !own ? chosen.name : 'Wishes'}
            </h2>
            <span className="app-note">{chosen && !own ? `${chosen.name}: ${available} still open` : `${available} still open`}</span>
            <span className="sr-only" aria-live="polite">
              {said}
            </span>
          </div>
          {visible(view.items).length === 0 ? (
            <p className="app-note">Nothing on this list yet. Check back later.</p>
          ) : (
            <div ref={cardList} className="giver-items motion-reveal">
              {visible(cards.items).map((v) => (
                <GiverItemCard
                  key={v.item.id}
                  view={v}
                  notSentClaimIds={notSent.claimIds}
                  onRequest={open}
                  onMarkPurchased={(row, p) => void markPurchased(row, p)}
                />
              ))}
            </div>
          )}
          {own ? <SeeWhole showAll={showAll} /> : null}
        </section>
      ) : null}

      <GiverRemovedSection view={view} onRequest={setRequest} />

      {list && view.status !== 'unpublished' && !gone ? <InviteOthers topic={view.topic} listName={own?.name ?? list.name} highlight={own?.id} wishlist={wishlist} /> : null}

      {/* While the list's placeholder waits to be shown, so does this: it is not alone on the page. */}
      <section className={cx('app-stack app-stack--tight giver-footer', (reading || waitsForIntro) && 'giver-footer--waits')} aria-label="About this list">
        <p className="app-note giver-privacy">
          <LockKeyhole aria-hidden="true" size={16} /> {OWNER_HIDDEN_NOTE}
        </p>
        {meta && view.status !== 'unpublished' ? <OpenListInApp topic={view.topic} highlight={own?.id} /> : null}
        {place.canRemove ? (
          <div>
            <Button variant="ghost" size="md" onClick={() => setConfirmForget(true)}>
              Remove from this device
            </Button>
          </div>
        ) : null}
        {place.footer}
      </section>

      <ClaimSheet request={request} session={session} sent={sent} onClose={closeSheet} />
      <BottomSheet
        open={confirmForget}
        onClose={() => setConfirmForget(false)}
        title="Remove this list from this device?"
        description="To see it again, open the link you were sent. Your gifts stay yours to change."
      >
        <div className="app-stack">
          {myActive.size > 0 ? (
            <p className="app-note" role="note">
              {`You have ${plural(myActive.size, 'gift', 'gifts')} here. Removing the list does not take ${myActive.size === 1 ? 'it' : 'them'} back: others still see ${myActive.size === 1 ? 'it' : 'them'} as taken. Take back what you need first.`}
            </p>
          ) : null}
          <Button variant="danger" fullWidth loading={forgetting} onClick={() => void forget()}>
            Remove from this device
          </Button>
          <Button variant="secondary" fullWidth onClick={() => setConfirmForget(false)}>
            Keep it
          </Button>
        </div>
      </BottomSheet>
    </AppScreen>
  )
}

function GiverReady({ session, highlight, routed }: { session: GiverListSession; highlight: string | undefined; routed: boolean }) {
  const view = useGiverView(session)
  const sending = useSending(session, view)
  // On the front page there is no address of its own: "See the whole wishlist" switches in place,
  // and focus goes to the page's heading, as it would on a new page.
  const [whole, setWhole] = useState(false)
  const focusTitle = useRef(false)
  useEffect(() => {
    if (!whole || !focusTitle.current) return
    focusTitle.current = false
    const id = window.requestAnimationFrame(() => document.querySelector<HTMLElement>('h1')?.focus())
    return () => window.cancelAnimationFrame(id)
  }, [whole])
  if (!view) return null
  const dedicated = routed || !whole ? highlight : undefined
  const showAll = routed
    ? { href: `#/g/${session.topic}` }
    : {
        onClick: () => {
          focusTitle.current = true
          setWhole(true)
        },
      }
  return <GiverList key={dedicated ?? ''} session={session} view={view} sending={sending} dedicated={dedicated} showAll={showAll} />
}

/**
 * Where to go from a list that is not open: the lists, or the start for a visitor on a site with an
 * owner (the lists page is the owner's, so it would ask a visitor to sign in).
 */
function useWayOut(): { href: string; backLabel: string; label: string } {
  const role = useEffectiveRole()
  return role === 'owner' || role === 'unowned' ? { href: '#/lists', backLabel: 'Lists', label: 'Go to lists' } : { href: '#/', backLabel: 'Home', label: 'Go home' }
}

function Opening() {
  const out = useWayOut()
  return (
    <AppScreen title="Opening list…" compactTitle back={out.href} backLabel={out.backLabel} busy>
      <div className="app-stack">
        <Skeleton height={120} shape="tile" />
        <Skeleton height={120} shape="tile" />
      </div>
    </AppScreen>
  )
}

function Problem({ problem }: { problem: GiverProblem }) {
  const out = useWayOut()
  if (problem.kind === 'own-list') {
    return (
      <AppScreen title="This is your own list" compactTitle back={out.href} backLabel={out.backLabel}>
        <ScreenMessage
          actions={
            problem.listId ? (
              <LinkButton href={`#/list/${problem.listId}`} variant="primary">
                Open list settings
              </LinkButton>
            ) : (
              <LinkButton href={out.href} variant="primary">
                {out.href === '#/lists' ? 'Go to your lists' : out.label}
              </LinkButton>
            )
          }
        >
          <p>You made this list, so Hippo does not show what friends are getting.</p>
        </ScreenMessage>
      </AppScreen>
    )
  }

  if (problem.kind === 'invalid-link') {
    return (
      <AppScreen title="This link does not work" compactTitle back="#/" backLabel="Home">
        <ScreenMessage
          actions={
            <LinkButton href="#/" variant="secondary">
              Go home
            </LinkButton>
          }
        >
          <p>Part of it may have been cut off. Ask the sender for the whole link.</p>
        </ScreenMessage>
      </AppScreen>
    )
  }

  return (
    <AppScreen title="List not available" compactTitle back={out.href} backLabel={out.backLabel}>
      <ScreenMessage
        actions={
          <LinkButton href={out.href} variant="secondary">
            {out.label}
          </LinkButton>
        }
      >
        <p>
          {problem.kind === 'not-found'
            ? 'It is no longer on this device. Open the link you were sent again.'
            : 'Something went wrong. Reload the page to try again.'}
        </p>
      </ScreenMessage>
    </AppScreen>
  )
}

/**
 * `#/l/<payload>`: adds the list, then replaces this history entry with
 * `#/g/<topic>` so the link's secret leaves the address bar and history.
 */
export function GiverLinkScreen({ payload, highlight }: { payload: string; highlight?: string }) {
  const state = useAddGuestLink(payload)
  const [, navigate] = useLocation()
  const done = useRef(false)
  useEffect(() => {
    if (state.kind !== 'added' || done.current) return
    done.current = true
    const part = highlight && /^[0-9a-f]{32}$/.test(highlight) ? `/${highlight}` : ''
    navigate(`/g/${state.topic}${part}`, { replace: true })
  }, [state, navigate, highlight])
  if (state.kind === 'opening' || state.kind === 'added') return <Opening />
  return <Problem problem={state} />
}

/**
 * `#/g/<topic>`: a remembered list shared with me; `#/g/<topic>/<id>` opens one of the lists inside
 * a shared wishlist on its own (the dedicated view). On the front page (`routed` false) the
 * dedicated view comes from the page's entry and "See the whole wishlist" switches in place.
 */
export function GiverScreen({ topic, highlight, routed = true }: { topic: string; highlight?: string; routed?: boolean }) {
  const state = useGiverSession(topic)
  if (state.kind === 'ready') return <GiverReady key={state.session.topic} session={state.session} highlight={highlight} routed={routed} />
  if (state.kind === 'opening') return <Opening />
  return <Problem problem={state} />
}
