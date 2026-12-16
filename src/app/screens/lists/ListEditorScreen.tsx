import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { ChevronDown, CloudOff, Copy, Link2Off, ListPlus, RefreshCw, Send, Share2, Trash2, X } from 'lucide-react'
import { useLocation } from 'wouter'
import { useLiveQuery } from 'dexie-react-hooks'
import { rememberedTitle } from '../../layout/motionLocation.ts'
import { Button, Chip, EmptyState, IconButton, LinkButton, SectionHeader, Skeleton, SuccessCheck, TextField, TwoTone, cx } from '../../../ui/index.ts'
import { BottomSheet } from '../../../ui/components/BottomSheet.tsx'
import { IconSwap } from '../../../ui/components/IconSwap.tsx'
import { LabelSwap } from '../../../ui/components/LabelSwap.tsx'
import { Switch } from '../../../ui/components/Switch.tsx'
import { TextArea } from '../../../ui/components/TextArea.tsx'
import { Checkbox } from '../../../ui/components/Checkbox.tsx'
import { SegmentedControl } from '../../../ui/components/SegmentedControl.tsx'
import { expectReplacement } from '../../../ui/focusExpected.ts'
import { focusReplacement } from '../../../ui/focusReplacement.ts'
import { useFollowMotion } from '../../../ui/followMotion.ts'
import { Unfold } from '../../../ui/components/Unfold.tsx'
import {
  addWishToList,
  buildShareLink,
  createSharedList,
  deleteSharedList,
  draftMainList,
  ensureMainList,
  highlightIdFor,
  isHippoError,
  isMainList,
  LIMITS,
  oldLinkStaysOn,
  publishList,
  removeWishFromList,
  repairOwnerList,
  resendUnpublished,
  retryPendingSync,
  rotateList,
  stopStaysUnsent,
  syncList,
  TIMED_OUT_MESSAGE,
  lastSendAnswerAt,
  unpublishList,
  updateSharedList,
  type Category,
  type Core,
  type Item,
  type ListScope,
  type SharedList,
  type SharedListPatch,
  type SyncReport,
} from '../../../core/index.ts'
import { useCore } from '../../core/context.ts'
import { useCategories, useItems, useListPlaceInWishlist, useMainList, useSharedList } from '../../core/data.ts'
import { hurrySyncRetry, nudgeSyncRetry } from '../../core/core.ts'
import { useHeld } from '../../lib/useHeld.ts'
import { useOnlineWords } from '../../lib/useOnlineWords.ts'
import { SAID_TOGETHER_MS, useNotify, type NotifyOptions } from '../../core/notify.ts'
import { useCopied } from '../../lib/copied.ts'
import { requestPersistentStorage } from '../../core/storage.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { shareBaseUrl } from '../../lib/site-address.ts'
import { SiteReachNote } from '../../lib/SiteReach.tsx'
import { dismissSiteGuide, needsSiteSetup } from '../../lib/site-reach.ts'
import { canShareSheet, shareSheet } from '../../native/index.ts'
import { formatEventWhen, plural, summariseSync, type SyncSummary } from '../../lib/format.ts'
import { SyncFeedback, type FeedbackKind } from './SyncFeedback.tsx'
import { LINK_WORDS, notSentWords, useLinkWords, type Waits } from './useLinkWords.ts'
import { FrontPageSwitch } from '../../owner/OwnerSettings.tsx'
import './ListEditorScreen.css'

// The guided screen before a first share is for the Android app only; the website never loads it.
const SiteGuideSheet = __HIPPO_NATIVE__ ? lazy(() => import('./SiteGuideSheet.tsx')) : null

interface DetailsState {
  name: string
  eventDate: string
  message: string
}

type DetailsErrors = Partial<Record<keyof DetailsState, string>>

function validateDetails(d: DetailsState): DetailsErrors {
  const e: DetailsErrors = {}
  if (!d.name.trim()) e.name = 'Give the list a name, like "Birthday 2027".'
  if (d.eventDate && !/^\d{4}-\d{2}-\d{2}$/.test(d.eventDate)) e.eventDate = 'Pick a date, or leave it empty.'
  return e
}

function MessageField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <TextArea
      label="Message to friends (optional)"
      value={value}
      maxLength={LIMITS.message}
      rows={3}
      placeholder="Thank you for thinking of me."
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

function DetailsFields({ value, onChange, errors }: { value: DetailsState; onChange: (v: DetailsState) => void; errors: DetailsErrors }) {
  return (
    <>
      <TextField
        label="List name"
        required
        aria-required="true"
        value={value.name}
        maxLength={LIMITS.name}
        placeholder="Birthday 2027"
        onChange={(e) => onChange({ ...value, name: e.target.value })}
        {...(errors.name ? { error: errors.name } : {})}
      />
      <TextField
        label="Date (optional)"
        type="date"
        value={value.eventDate}
        onChange={(e) => onChange({ ...value, eventDate: e.target.value })}
        hint="Shown to friends. Sharing does not stop on this date."
        {...(errors.eventDate ? { error: errors.eventDate } : {})}
      />
      <MessageField value={value.message} onChange={(message) => onChange({ ...value, message })} />
    </>
  )
}

function EmptyWishlistNote() {
  return (
    <p className="app-note">
      Your wishlist is empty. <a className="app-text-link" href="#/item/new">Add a wish</a> first, then come back to put it on this list.
    </p>
  )
}

function ItemPicker({ items, selected, onToggle }: { items: Item[]; selected: readonly string[]; onToggle: (id: string, on: boolean) => void }) {
  if (items.length === 0) return <EmptyWishlistNote />
  return (
    <ul className="list-picker">
      {items.map((item) => (
        <li key={item.id}>
          <Checkbox label={item.title} checked={selected.includes(item.id)} onChange={(e) => onToggle(item.id, e.target.checked)} />
        </li>
      ))}
    </ul>
  )
}

type ScopeChoice = ListScope | 'picked'

const SCOPE_OPTIONS: { value: ScopeChoice; label: string }[] = [
  { value: 'all', label: 'All wishes' },
  { value: 'categories', label: 'By category' },
  { value: 'picked', label: 'Chosen' },
]

/** Category chips that toggle (`aria-pressed`): which categories a list takes, or leaves out. */
function CategoryChips({ label, categories, selected, onToggle }: { label: string; categories: Category[]; selected: readonly string[]; onToggle: (id: string, on: boolean) => void }) {
  return (
    <div className="app-stack app-stack--tight">
      <p className="list-chips__label" id={`chips-${label.replace(/\W+/g, '-')}`}>
        {label}
      </p>
      <div className="list-chips" role="group" aria-labelledby={`chips-${label.replace(/\W+/g, '-')}`}>
        {categories.map((c) => {
          const on = selected.includes(c.id)
          return (
            <Chip key={c.id} selected={on} onClick={() => onToggle(c.id, !on)}>
              {c.emoji ? `${c.emoji} ${c.name}` : c.name}
            </Chip>
          )
        })}
      </div>
    </div>
  )
}

function CategoryRules({
  categories,
  include,
  exclude,
  onChange,
}: {
  categories: Category[] | undefined
  include: readonly string[]
  exclude: readonly string[]
  onChange: (next: { include: string[]; exclude: string[] }) => void
}) {
  if (categories === undefined) return <Skeleton height={44} shape="tile" />
  if (categories.length === 0) {
    return (
      <p className="app-note">
        You have no categories yet. <a className="app-text-link" href="#/wishlist">Add categories</a> on the Wishlist page.
      </p>
    )
  }
  const toggle = (list: readonly string[], id: string, on: boolean) => (on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id))
  // A category the list takes its wishes from cannot also be left out, so "Leave out" offers the others.
  const others = categories.filter((c) => !include.includes(c.id))
  return (
    <>
      <CategoryChips
        label="Include"
        categories={categories}
        selected={include}
        onToggle={(id, on) => onChange({ include: toggle(include, id, on), exclude: on ? exclude.filter((x) => x !== id) : [...exclude] })}
      />
      {include.length === 0 ? <p className="app-note">Choose a category to add its wishes.</p> : null}
      {others.length > 0 ? (
        <CategoryChips
          label="Leave out"
          categories={others}
          selected={exclude}
          onToggle={(id, on) => onChange({ exclude: toggle(exclude, id, on), include: [...include] })}
        />
      ) : null}
    </>
  )
}

/** `#/list/new?name=Birthday` (the occasion chips on Lists) fills in the name. */
function suggestedName(): string {
  const hash = typeof window === 'undefined' ? '' : window.location.hash
  const query = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : ''
  const name = new URLSearchParams(query).get('name')?.trim() ?? ''
  return name.length <= 60 ? name : ''
}

function NewListForm() {
  const core = useCore()
  const notify = useNotify()
  const [, navigate] = useLocation()
  const items = (useItems() ?? []).sort((a, b) => b.createdAt - a.createdAt)
  const categories = useCategories()
  const [details, setDetails] = useState<DetailsState>(() => ({ name: suggestedName(), eventDate: '', message: '' }))
  const [errors, setErrors] = useState<DetailsErrors>({})
  const [scope, setScope] = useState<ScopeChoice>('all')
  const [picked, setPicked] = useState<string[]>([])
  const [rules, setRules] = useState<{ include: string[]; exclude: string[] }>({ include: [], exclude: [] })
  const [saving, setSaving] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const errs = validateDetails(details)
    setErrors(errs)
    if (Object.keys(errs).length > 0) {
      window.requestAnimationFrame(() => document.querySelector<HTMLElement>('.list-form [aria-invalid="true"]')?.focus())
      return
    }
    setSaving(true)
    try {
      const list = await createSharedList(core, {
        name: details.name.trim(),
        ...(details.message.trim() ? { message: details.message.trim() } : {}),
        ...(details.eventDate ? { eventDate: details.eventDate } : {}),
        ...(scope === 'picked' ? { itemIds: picked } : { scope }),
        ...(scope === 'categories' ? { includeCategoryIds: rules.include, excludeCategoryIds: rules.exclude } : {}),
        // New lists are on the wishlist; the list's page has the switch.
        inWishlist: true,
      })
      // A new list is shown inside the shared wishlist, so the wishlist is sent again, now.
      void syncAfterChange(core, list.id)
        .then((reports) => reports.every((r) => r.ok) || nudgeSyncRetry())
        .catch(() => nudgeSyncRetry())
      // The list's own page opens with its name as the title: the words are for screen readers.
      notify(`Created ${list.name}.`, { quiet: true })
      navigate(`/list/${list.id}`, { replace: true })
    } catch (err) {
      setSaving(false)
      setErrors({ name: isHippoError(err, 'invalid-input') ? 'A field is too long. Check the name and message.' : 'Could not create the list. Please try again.' })
    }
  }

  return (
    <form className="list-form app-stack app-stack--loose" onSubmit={(e) => void submit(e)} noValidate>
      <div className="app-stack">
        <DetailsFields value={details} onChange={setDetails} errors={errors} />
      </div>
      <fieldset className="list-fieldset">
        <legend className="app-section-title">What goes on it?</legend>
        <SegmentedControl label="Which wishes" options={SCOPE_OPTIONS} value={scope} onChange={setScope} />
        {scope === 'all' ? (
          <p className="app-note">Every wish, and new ones as you add them. You can take some off later.</p>
        ) : scope === 'categories' ? (
          <CategoryRules categories={categories} include={rules.include} exclude={rules.exclude} onChange={setRules} />
        ) : (
          <>
            <p className="app-note">{picked.length === 0 ? 'Choose wishes. You can change this later.' : `${plural(picked.length, 'wish', 'wishes')} chosen`}</p>
            <ItemPicker items={items} selected={picked} onToggle={(id, on) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)))} />
          </>
        )}
      </fieldset>
      <Button type="submit" variant="primary" fullWidth loading={saving}>
        Create list
      </Button>
    </form>
  )
}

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

/**
 * A share button disappears once its list is shared: focus moves to what replaces it. The list may
 * show "Not shared yet" (with Try again) for a moment before the link, so focus follows until the
 * link's Copy button is there, unless the person has moved focus elsewhere. Returns `arm`, called
 * as the share starts.
 */
function useFocusAfterShare(area: RefObject<HTMLElement | null>, busy: string | null, published: boolean, pending: boolean): () => void {
  const armed = useRef(false)
  // At once, in the commit that takes the button away, while focus is on nothing: a frame later
  // the app has parked it on the page's heading (`FocusKeeper`), which a screen reader would
  // start to read. (Bringing the control into the window for the keyboard waits a frame, below.)
  useLayoutEffect(() => {
    if (!armed.current || busy !== null || !published) return
    const active = document.activeElement
    if (active && active !== document.body) return
    area.current?.querySelector<HTMLElement>(pending ? '[data-share-retry]' : '[data-share-copy]')?.focus({ preventScroll: true })
  }, [area, busy, published, pending])
  useEffect(() => {
    if (!armed.current || busy !== null || !published) return
    const id = window.requestAnimationFrame(() => {
      // Focus on "Try again" or on the link's "Copy" was put there by this hook: it may move on.
      const target = area.current?.querySelector<HTMLElement>(pending ? '[data-share-retry]' : '[data-share-copy]')
      const free = focusReplacement(target, (el) => el.hasAttribute('data-share-retry') || el.hasAttribute('data-share-copy'))
      if (!free || !pending) armed.current = false
    })
    return () => window.cancelAnimationFrame(id)
  }, [area, busy, published, pending])
  return () => {
    armed.current = true
  }
}

/**
 * A button that was pressed goes away with what it did ("Stop sharing" once sharing is stopped,
 * "Make a new link" when no server took the new one), and focus would fall to the page's
 * heading. It goes to the control that now stands for that link (`selector`, inside `area`),
 * unless the person has put focus somewhere else. `gone`: turns true with the change this page
 * made (never for one made in another tab).
 */
function useFocusOnReplaced(area: RefObject<HTMLElement | null>, gone: boolean, selector: string): void {
  const was = useRef(gone)
  // (A layout effect: the heading is told not to take focus before the frame in which it would.)
  useLayoutEffect(() => {
    const before = was.current
    was.current = gone
    if (before || !gone) return
    const WATCH_MS = 1000
    expectReplacement(WATCH_MS)
    const until = performance.now() + WATCH_MS
    const target = () => area.current?.querySelector<HTMLElement>(selector)
    const sheetOpen = () => document.querySelector('dialog[open]') !== null
    // In the commit that takes the button away, while focus is on nothing. (Bringing the control
    // into the window for someone using the keyboard waits a frame, for the page to settle.)
    const active = document.activeElement
    const first = !sheetOpen() && (!active || active === document.body) ? target() : undefined
    first?.focus({ preventScroll: true })
    let settled = first === undefined
    let id = 0
    const tick = () => {
      // The sheet that asked first is still closing: focus cannot leave it yet. And once it has
      // closed it hands focus back to the button that opened it, which is gone, so focus falls
      // to the page: it is watched for that long, and taken from there whenever it is. (Focus
      // the person has put somewhere is not free, and is left alone.)
      if (!sheetOpen()) {
        const now = target()
        focusReplacement(now, settled ? undefined : (el) => el === now)
        settled = true
      }
      if (performance.now() < until) id = window.requestAnimationFrame(tick)
    }
    id = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(id)
  }, [area, gone, selector])
}

/** How long changes may be on their way before the page says they have not reached friends yet. */
const SYNC_NOTE_MS = 2000

/** Sends this list's change, and every other shared list it changed (the wishlist showing it). */
async function syncAfterChange(core: Core, id: string): Promise<SyncReport[]> {
  const due = (await core.db.sharedLists.toArray()).filter((l) => l.status === 'published' && (l.id === id || l.syncPending === true))
  return Promise.all(due.map((l) => syncList(core, l.id)))
}

type Confirm = 'unpublish' | 'rotate' | 'delete' | null
/** A page's two links: the wishlist's (which opens this list too), and the list's own. */
type LinkPart = 'main' | 'own'
/** The words that answer a press whose result shows with a link, until the page has drawn it. */
interface LinkAnswer {
  part: LinkPart
  words: string
}
/** How long a send may take before the page says in words that it is still going on. */
const SLOW_SEND_MS = 5000

/** A result that says no server took what was sent. */
function notSent(summary: SyncSummary): boolean {
  return summary.accepted === 0 && !summary.empty
}

/**
 * The result of a send that is known to have got through. One whose answers all came late
 * says "not sent" of every server: it is no result to show, now or under the next send.
 */
function through(summary: SyncSummary): SyncSummary | null {
  return notSent(summary) ? null : summary
}

/** How long a press waits for an answer that is only late, before the page says "not sent". */
const LATE_ANSWER_MS = 1500
/**
 * How long it waits where the servers are known to answer, slowly: one of them answered a send
 * since the press. (A relay's answer is heard for 20 seconds from its send, which gives up
 * after 8.5: this is the rest of that time.)
 */
const SLOW_ANSWER_MS = 12_000

/** Said when the line about changes that wait goes because they are sent. */
const REACHED = 'Your changes have reached friends.'

/** How long the words about a change that is not sent wait for the page to draw its line about that. */
const LINE_DRAWN_MS = 150
type GuideFor = 'own' | 'wishlist' | null

/**
 * How a change that no server has yet is answered, and how that answer ends.
 *
 * The line about changes that wait ("Some changes have not reached friends yet") says so where
 * the link is. Where that line is whole in the window, a toast with the same news beside it
 * would be the news twice, and the words are only said; where it is not, a toast shows them.
 * When the changes have reached friends the line goes, and so does a toast that still says
 * they have not (`takeUnsent`). A change that goes out within a moment of being said as not
 * sent is said once, as sent.
 */
function useUnsentAnswer(db: Core['db'], say: (words: string, options?: NotifyOptions) => void) {
  // What was last said as "not sent" of a change, the lists it left waiting, and whether a
  // toast showed it. `sent`: what is said in its place where the change goes out a blink later.
  // `asSent`: it went out while the page was drawn, and was said as sent.
  const unsentSaid = useRef<{ words: string; sent: string; lists: Set<string>; toast: boolean; at: number; asSent: boolean } | null>(null)
  /**
   * Whether the line of one of these lists is whole in the window. It is drawn in a commit
   * after the send's result is known and unfolds from there, at its full size under a clip: it
   * is looked for frame by frame for a moment (`LINE_DRAWN_MS`; there is none where a warning
   * stands in the link's place), and where it is, is read on the frame after it came.
   */
  const lineSeen = async (ids: readonly string[]): Promise<boolean> => {
    const frame = () =>
      new Promise<void>((resolve) => {
        // (No frame is drawn in a window in the background.)
        const t = window.setTimeout(resolve, 50)
        window.requestAnimationFrame(() => (window.clearTimeout(t), resolve()))
      })
    const lines = () => [...document.querySelectorAll<HTMLElement>('[data-waiting-line]')].filter((line) => ids.includes(line.dataset.waitingLine ?? ''))
    const until = Date.now() + LINE_DRAWN_MS
    do await frame()
    while (lines().length === 0 && Date.now() < until)
    await frame()
    return lines().some((line) => {
      const box = line.getBoundingClientRect()
      return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight
    })
  }
  /**
   * Says `words` of a change that left some of these lists waiting, once the change is over and
   * the page shows that. `sent`: the words for the same change when it has gone out after all.
   */
  const sayUnsent = async (words: string, sent: string, listIds: readonly string[]): Promise<void> => {
    const stillWaiting = async () => (await db.sharedLists.bulkGet([...listIds])).flatMap((l) => (l?.syncPending ? [l.id] : []))
    const waiting = await stillWaiting()
    const seen = await lineSeen(waiting)
    // Sent while the page was drawn: "not sent" is not said of it any more.
    // (The line that came for it goes at the same moment, and says so in a sentence of its own
    // before or after these words: that one is not said beside them.)
    if (waiting.length > 0 && (await stillWaiting()).length === 0) {
      unsentSaid.current = { words, sent, lists: new Set(waiting), toast: false, at: Date.now(), asSent: true }
      return say(sent, { quiet: true, unsay: REACHED })
    }
    unsentSaid.current = { words, sent, lists: new Set(waiting), toast: !seen, at: Date.now(), asSent: false }
    say(words, seen ? { quiet: true } : undefined)
  }
  /**
   * A list's changes are with friends now, and "not sent" was last said of no other list that
   * still waits. `toast`: the words of the toast that said it, which is then over. `soon`: it
   * was said only a moment ago (`SAID_TOGETHER_MS`), so the good news is said in its place and
   * not after it: the words that were said, and the ones for the change gone out (`said`: those
   * were said already).
   */
  const takeUnsent = useCallback((id: string): { toast: string | null; soon: { unsent: string; sent: string; said: boolean } | null } => {
    const t = unsentSaid.current
    if (t === null || !t.lists.delete(id) || t.lists.size > 0) return { toast: null, soon: null }
    unsentSaid.current = null
    return { toast: t.toast ? t.words : null, soon: Date.now() - t.at < SAID_TOGETHER_MS ? { unsent: t.words, sent: t.sent, said: t.asSent } : null }
  }, [])
  return { sayUnsent, takeUnsent }
}

/**
 * What a list editor needs to run one action at a time and report how sending went. `ensure`: the
 * list is not stored yet (the wishlist before the owner first acts on it); it is made first.
 */
function useEditorActions(list: SharedList, ensure?: () => Promise<SharedList>) {
  const core = useCore()
  const notify = useNotify()
  // The action on a link that is under way (or deleting the list), by its label.
  const [busy, setBusy] = useState<string | null>(null)
  const [summary, setSummaryState] = useState<SyncSummary | null>(null)
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind>('sent')
  // What the last send said of a list's link. It is known before the list is read again from the
  // device, so the page never shows the list as still waiting for a link a server just took.
  const [linkSent, setLinkSent] = useState<{ id: string; ok: boolean } | null>(null)
  // Which link the action under way, or the last result, is about: it is said where that link is
  // (`LinkState`). A change to the list is about neither, and is said by the page's status line.
  const [about, setAbout] = useState<LinkPart | null>(null)
  // The lists that the last change left waiting when its send ended: the line that says so comes
  // at once for them (`LinkState`), and an entry goes when its list is sent after all.
  const [changeUnsent, setChangeUnsent] = useState<readonly string[]>([])
  const forgetUnsent = useCallback((id: string) => setChangeUnsent((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : ids)), [])
  const partOf = (id: string): LinkPart => (id === list.id && !isMainList(list) ? 'own' : 'main')
  // A send may end after the page was left. What it has to say is then shown on whatever screen
  // is there, as a toast that names the list it is about.
  const here = useRef(true)
  const named = isMainList(list) ? 'Your wishlist' : list.name
  // The answer to a press that waits for the page to draw its result (`answeredAt`).
  const waitingAnswer = useRef<{ answer: LinkAnswer; named: string } | null>(null)
  const given = useRef<LinkAnswer | null>(null)
  const notifyNow = useRef(notify)
  useEffect(() => {
    notifyNow.current = notify
  })
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      // The page is left before it drew the result: the answer is given like one that came after.
      const w = waitingAnswer.current
      waitingAnswer.current = null
      if (w === null || given.current === w.answer) return
      given.current = w.answer
      notifyNow.current(`${w.named}: ${w.answer.words}`)
    }
  }, [])
  const say = (words: string, options?: NotifyOptions) => (here.current ? notify(words, options) : notify(`${named}: ${words}`))
  const setSummary = (s: SyncSummary | null, kind: FeedbackKind = 'sent', part: LinkPart | null = null) => {
    setSummaryState(s)
    setFeedbackKind(kind)
    setAbout(part)
  }

  const failed = (e: unknown) => {
    const capped = isHippoError(e, 'too-many-added') ? `You can add up to ${LIMITS.ruleIds} wishes by hand.` : isHippoError(e, 'too-many-left-out') ? `You can leave out up to ${LIMITS.ruleIds} wishes.` : null
    say(capped ?? 'Something went wrong. Your change is saved here; try again soon.')
  }

  // The sends of a link so far, and whether one is under way now.
  const sends = useRef({ turn: 0, running: false, began: 0 })
  /** An action on a link (share, try again, stop, a new link) or deleting the list: one at a time. */
  const run = async (label: string, fn: () => Promise<void>, part: LinkPart | null = null) => {
    if (sends.current.running) {
      // Only the pressed button is busy, so a press on another link's button meanwhile is
      // answered in words.
      notify('Still sending. Try again in a moment.')
      return
    }
    sends.current = { turn: sends.current.turn + 1, running: true, began: Date.now() }
    setBusy(label)
    // A new send of a link, or its end: what the last one said is over, also if this one never
    // answers. The page does not go on saying "Sent." of a link that is being replaced, and a
    // toast about the last one goes too.
    setLinkSent(null)
    // (Not "Sharing stopped." under "Share again", nor what is said under a link that is being
    // stopped: each stays true until the send is over, and what the send brings takes its place
    // then, in one change, so what follows does not move up and down again.)
    // (Only what was said of this same link: a result of another one is not carried over to it.
    // And only a result that says something was sent: "Not sent yet" is not said of a link
    // while it is being sent, and a send whose answer came late left a result that says so.)
    if (!(keepsResult(label, feedbackKind) && about === part && summary !== null && !notSent(summary))) setSummaryState(null)
    setAbout(part)
    notify('', { quiet: true, replace: true })
    try {
      await fn()
    } catch (e) {
      failed(e)
    } finally {
      sends.current.running = false
      setBusy(null)
    }
  }

  // Changes to the list under way (a switch, a wish taken off, details saved).
  const [updates, setUpdates] = useState(0)
  /**
   * A change to the list. It never waits for a link's send and never holds one up: each has its
   * own busy state. `fn` is told whether its result may be shown: not when a link's send was
   * under way at any time during the change, because what is said of that send, and its
   * result, stay. (The change's own words are said either way.)
   */
  const update = async (fn: (shown: () => boolean) => Promise<void | (() => Promise<void>)>) => {
    const { turn, running } = sends.current
    const shown = () => !running && sends.current.turn === turn
    setUpdates((n) => n + 1)
    let after: (() => Promise<void>) | undefined
    try {
      after = (await fn(shown)) ?? undefined
    } catch (e) {
      failed(e)
    } finally {
      setUpdates((n) => n - 1)
    }
    // What `fn` left to do once the change is over and the page shows that (the line about
    // changes that wait comes then).
    if (after) await after().catch(failed)
  }

  /**
   * Whether the lists of these sends are with the servers now. A send that got no answer may
   * have been overtaken by the retry in the background, which got the same events through: then
   * there is nothing left waiting, and its "not sent" is not shown (it would be taken away again
   * a moment later). Shows the result where `shown` allows it. Returns whether all is sent.
   */
  const showSent = async (reports: SyncReport[], shown: () => boolean = () => true, kind: FeedbackKind = 'sent', part: LinkPart | null = null): Promise<boolean> => {
    const summary = summariseSync(reports)
    // A change's send that found nothing to send: the pass in the background had taken the change
    // already. That is no result of its own ("already up to date" is not what a change is
    // answered with): what the page says stays, and the change is with friends once nothing waits.
    const overtaken = summary.empty && part === null
    const said = reports.every((r) => r.ok) && !overtaken
    const lists = said ? [] : await core.db.sharedLists.bulkGet(reports.map((r) => r.listId))
    const ok = said || lists.every((l) => l !== undefined && !l.syncPending && !l.linkPending)
    if (part === null) {
      // A change that still waits is said by the line about changes that wait, where the link
      // is, in words that give the reason (offline, or the servers): no second message says
      // "not sent" in the status line, and the result of the change before does not stay there.
      setChangeUnsent(ok ? [] : lists.flatMap((l) => (l !== undefined && l.syncPending ? [l.id] : [])))
      if (shown() && !ok) setSummaryState(null)
      else if (shown() && said) setSummary(summary, kind, part)
      return ok
    }
    // (A send that was answered late, or that the pass in the background got through: its
    // report says "not sent" of something that is sent. Nothing is shown for it, and what the
    // send before said of this link is over.)
    if (shown()) setSummary(said || !ok ? summary : null, kind, part)
    return ok
  }
  const listWaits = async (id: string): Promise<boolean> => {
    const l = await core.db.sharedLists.get(id)
    return l !== undefined && (l.syncPending === true || l.linkPending === true)
  }
  const anyWaits = async (reports: readonly SyncReport[]): Promise<boolean> => {
    for (const r of reports) if (await listWaits(r.listId)) return true
    return false
  }
  /**
   * A send that ended without an answer may be answered a moment later: one that gave up waiting
   * (the server may have the events, and only its answer is late), and one that began while the
   * browser was offline when the browser is back (what waits is sent at once then). Before the
   * page says "not sent" of such a send, what waits is sent once more, which takes an answer that
   * came meanwhile, and the press stays busy for up to `LATE_ANSWER_MS`: "not sent" is then not
   * said of something that is sent a blink later. The same for a send that found nothing to send
   * because the pass in the background was sending the change already. A send that was refused,
   * or that ends while the browser is offline, is answered at once. `stillWaits`: whether what
   * the send was for still waits.
   *
   * Servers that answer, only slowly, are waited for longer (`SLOW_ANSWER_MS`): where one of
   * them answered a send since this one began (`began`), the answers still missing are on their
   * way, and the press stays busy for as long as that last try goes on. An action that makes
   * several sends in a row on a connection that takes ten seconds per answer is then not
   * answered with "not sent" a second before its last answer comes. Servers that are silent
   * give no such sign, and are not waited for.
   */
  const heardLate = async (reports: readonly SyncReport[], beganOffline: boolean, stillWaits: () => Promise<boolean>, began: number = sends.current.began): Promise<void> => {
    if (navigator.onLine === false) return
    // Nothing was sent by this send: the pass in the background had taken the change, and may
    // still be sending it.
    const overtaken = reports.length > 0 && reports.every((r) => r.events.length === 0)
    if (!overtaken && reports.every((r) => r.ok)) return
    const gaveUp = reports.some((r) => r.events.some((e) => e.result.relays.some((x) => !x.ok && x.message === TIMED_OUT_MESSAGE)))
    if ((!gaveUp && !beganOffline && !overtaken) || !(await stillWaits())) return
    const again = { over: false }
    void retryPendingSync(core)
      .catch(() => undefined)
      .then(() => (again.over = true))
    const from = Date.now()
    for (;;) {
      await new Promise((resolve) => window.setTimeout(resolve, 100))
      if (!(await stillWaits())) return
      const slow = !again.over && lastSendAnswerAt() >= began
      if (Date.now() - from >= (slow ? SLOW_ANSWER_MS : LATE_ANSWER_MS)) return
    }
  }
  const { sayUnsent, takeUnsent } = useUnsentAnswer(core.db, say)
  /** After "Saved." for a change that no server has yet. */
  const changeUnsentWords = () => (navigator.onLine === false ? 'Friends see the change once you are back online.' : 'Not sent to friends yet. Hippo keeps trying.')
  // What is said after "not yet": the page says the same where the link is, in more words.
  const trying = () => (navigator.onLine === false ? 'Hippo tries again when you are back online.' : 'Hippo keeps trying.')

  const change = (patch: SharedListPatch, message?: string) =>
    update(async (shown) => {
      const offline = navigator.onLine === false
      const began = Date.now()
      const id = ensure ? (await ensure()).id : list.id
      await updateSharedList(core, id, patch)
      const reports = await syncAfterChange(core, id)
      if (reports.length === 0) {
        if (message) say(message)
        return
      }
      await heardLate(reports, offline, () => anyWaits(reports), began)
      const ok = await showSent(reports, shown)
      if (!ok) nudgeSyncRetry()
      const sentWords = message ? `${message} Friends will see the update.` : 'Updated for friends.'
      const words = !ok ? `${message ?? 'Saved.'} ${changeUnsentWords()}` : sentWords
      // A link's send was under way meanwhile: what is said of the link stays on the page, and
      // its toast is not replaced by this one a moment later. The change's words are only said.
      if (ok || !shown()) return say(words, shown() ? undefined : { quiet: true })
      // Not sent: answered once this change is over, by the line about changes that wait or,
      // where that is not in view, by a toast (`useUnsentAnswer`).
      return () => sayUnsent(words, sentWords, reports.map((r) => r.listId))
    })

  /** Puts a wish on the list or takes it off (picks, or added and left out for a list with a rule). */
  const setWish = (item: Item, on: boolean) =>
    update(async (shown) => {
      const offline = navigator.onLine === false
      const began = Date.now()
      const id = ensure ? (await ensure()).id : list.id
      await (on ? addWishToList(core, id, item.id) : removeWishFromList(core, id, item.id))
      const reports = await syncAfterChange(core, id)
      await heardLate(reports, offline, () => anyWaits(reports), began)
      const ok = reports.length === 0 || (await showSent(reports, shown))
      if (!ok) nudgeSyncRetry()
      // The wish's own control shows the change; the words are for screen readers.
      const words = isMainList(list) ? (on ? `${item.title} is back on your wishlist.` : `${item.title} left out of your wishlist.`) : on ? `${item.title} added to the list.` : `${item.title} taken off the list.`
      if (ok || !shown()) return notify(ok ? words : `${words} ${changeUnsentWords()}`, { quiet: true })
      // A change that no server has yet is answered as it is for a switch: the row is gone as
      // if all were well, so where the line about changes that wait is not in view, a toast says it.
      const unsent = `${words} ${changeUnsentWords()}`
      return () => sayUnsent(unsent, `${words} Friends will see the update.`, reports.map((r) => r.listId))
    })

  // One confirmation for one action: the result shows with the link (the banner under its box, or
  // "Not shared yet" in its place), so the words go to screen readers only, and a toast about
  // what was there before goes. A toast is shown for what the page does not say.
  const answered = (words: string) => say(words, { quiet: true, replace: true })
  // "Stop sharing" and "Make a new link" are pressed at the end of the page and their result is
  // with the link, further up. The words are kept until the page has drawn the result; the
  // link's own part then says whether it can be seen (`LinkState`, after the commit): said only
  // where it can, shown as a toast where it is out of view.
  const [answer, setAnswer] = useState<LinkAnswer | null>(null)
  const answeredAt = (part: LinkPart, words: string) => {
    if (!here.current) return say(words)
    const a = { part, words }
    waitingAnswer.current = { answer: a, named }
    setAnswer(a)
  }
  const giveAnswer = useCallback(
    (a: LinkAnswer, seen: boolean) => {
      if (given.current === a) return
      given.current = a
      if (waitingAnswer.current?.answer === a) waitingAnswer.current = null
      setAnswer((now) => (now === a ? null : now))
      notify(a.words, seen ? { quiet: true, replace: true } : undefined)
    },
    [notify],
  )
  const sharedNotice = async (r: SyncReport, before = '') => {
    await heardLate([r], false, () => listWaits(r.listId))
    const ok = await showSent([r], undefined, 'sent', partOf(r.listId))
    setLinkSent({ id: r.listId, ok })
    void requestPersistentStorage()
    if (!ok) nudgeSyncRetry()
    // `before` is a toast of this same press (the site that was just connected): it stays.
    if (before) notify(before)
    if (ok && !before) answered('Shared. Copy the link and send it.')
    else if (ok) say('Shared. Copy the link and send it.', { quiet: true })
    // What is said is what the page shows: "Not shared yet" in the link's place for a link that
    // never worked, and "Not sent yet" under the link of a list that is shared again.
    else if ((await core.db.sharedLists.get(r.listId))?.linkPending === true) say(`Not shared yet. ${trying()}`, { quiet: true })
    else say(notSentWords(navigator.onLine !== false), { quiet: true })
  }

  const retry = (target: string) =>
    run(
      'retry',
      async () => {
        const offline = navigator.onLine === false
        // Only what still waits: the retry in the background may have sent it a moment ago.
        const r = await syncList(core, target, { pendingOnly: true })
        const result = summariseSync([r])
        await heardLate([r], offline, () => listWaits(target))
        const sent = r.ok || !(await listWaits(target))
        setLinkSent({ id: r.listId, ok: sent })
        if (!sent) {
          // The page goes on saying "Not shared yet" (or that the new link is not sent); the
          // press is answered here.
          nudgeSyncRetry()
          say((await oldLinkStaysOn(core.db, target)) ? `New link still not sent. ${trying()}` : `Still not shared. ${trying()}`)
        } else if (result.empty || !r.ok) {
          // Sent already: the link takes the warning's place, and there are no servers to list.
          say('Shared. Copy the link and send it.')
        } else {
          setSummary(result, 'sent', partOf(target))
          answered('Shared. Copy the link and send it.')
        }
      },
      partOf(target),
    )

  const unpublish = () =>
    run(
      'unpublish',
      async () => {
        const offline = navigator.onLine === false
        const r = await unpublishList(core, list.id)
        await heardLate([r], offline, () => stopStaysUnsent(core.db, list.id))
        if (!r.ok) nudgeSyncRetry()
        // No server has the stop: friends still open the list, and the page says so where the
        // link was ("Sharing not stopped yet", with "Try again"). That is its result.
        if (await stopStaysUnsent(core.db, list.id)) {
          setSummaryState(null)
          answeredAt(partOf(list.id), `Sharing not stopped yet. ${trying()}`)
          return
        }
        setSummary(through(summariseSync([r])), 'stopped', partOf(list.id))
        answeredAt(partOf(list.id), 'Sharing stopped.')
      },
      partOf(list.id),
    )

  /** "Try again" for a stop that no server has taken. */
  const retryStop = () =>
    run(
      'retry',
      async () => {
        const offline = navigator.onLine === false
        const r = await resendUnpublished(core, list.id)
        await heardLate([r], offline, () => stopStaysUnsent(core.db, list.id))
        if (await stopStaysUnsent(core.db, list.id)) {
          nudgeSyncRetry()
          say(`Sharing still not stopped. ${trying()}`)
          return
        }
        setSummary(through(summariseSync([r])), 'stopped', partOf(list.id))
        answered('Sharing stopped.')
      },
      partOf(list.id),
    )

  const rotate = () =>
    run(
      'rotate',
      async () => {
        const offline = navigator.onLine === false
        const r = await rotateList(core, list.id)
        await heardLate([r.published, r.unpublishedOld], offline, async () => (await listWaits(list.id)) || (await oldLinkStaysOn(core.db, list.id)))
        const newOk = r.published.ok || !(await listWaits(list.id))
        const oldOk = r.unpublishedOld.ok || !(await oldLinkStaysOn(core.db, list.id))
        setSummary(summariseSync([r.published, r.unpublishedOld]), 'rotated', partOf(list.id))
        setLinkSent({ id: r.published.listId, ok: newOk })
        if (!newOk || !oldOk) nudgeSyncRetry()
        if (!newOk) answeredAt(partOf(list.id), `New link not sent yet. ${trying()}`)
        else if (oldOk) answeredAt(partOf(list.id), 'New link ready. The old link no longer works.')
        // The page says the new link is sent; that the old one still opens is said here.
        else say(LINK_WORDS.newLinkOldOn)
      },
      partOf(list.id),
    )

  return { busy, updating: updates > 0, summary, feedbackKind, linkSent, about, changeUnsent, forgetUnsent, takeUnsent, answer, giveAnswer, run, change, setWish, sharedNotice, retry, retryStop, unpublish, rotate }
}

type Actions = ReturnType<typeof useEditorActions>

/** In the Android app, the first share checks that the site the link opens on answers. */
async function guideFirst(): Promise<boolean> {
  return Boolean(SiteGuideSheet) && (await needsSiteSetup())
}

function SiteGuide({ open, onClose, onGo }: { open: boolean; onClose: () => void; onGo: (before: string) => void }) {
  if (!open || !SiteGuideSheet) return null
  return (
    <Suspense fallback={null}>
      <SiteGuideSheet
        open={open}
        onClose={onClose}
        onConnected={({ host }) => onGo(`Connected to ${host}.`)}
        onShareAnyway={() => {
          dismissSiteGuide()
          onGo('')
        }}
      />
    </Suspense>
  )
}

/**
 * A link no server has taken yet (`linkPending`: a first send, or a new link) is shown as "Not
 * shared yet". Not while "Make a new link" is being sent, and not in the moment after a server
 * took it, when the answer is known and the list has not been read again yet.
 */
function linkWaits(list: SharedList, actions: Pick<Actions, 'busy' | 'linkSent'>): boolean {
  return list.linkPending === true && actions.busy !== 'rotate' && !linkTaken(list, actions)
}

/** The last send of this list's link was taken by a server. */
function linkTaken(list: SharedList, actions: Pick<Actions, 'linkSent'>): boolean {
  return actions.linkSent?.id === list.id && actions.linkSent.ok
}

/**
 * The list is saved as shared, or as stopped, before that has been sent. While the send is under
 * way the page stays as it was, with its button busy: "has not heard back from the sync servers"
 * is only said once a send has failed, never of one that is on its way; what a share brings (the
 * link, the buttons to stop it) comes when it has ended; and "Share again" is not offered while
 * "Stop sharing" is still being sent (a press on it would be refused). Returns the status to show.
 */
function useShownStatus(list: SharedList, busy: string | null): SharedList['status'] {
  const [settled, setSettled] = useState(list.status)
  const held = busy === 'publish' || busy === 'unpublish'
  if (!held && settled !== list.status) setSettled(list.status)
  return held ? settled : list.status
}

/** Whether the link a list had before "Make a new link" is still on (`oldLinkStaysOn`). */
function useOldLinkOn(list: SharedList): boolean {
  const { db } = useCore()
  return useLiveQuery(() => oldLinkStaysOn(db, list.id), [db, list.id, list.linkPending]) === true
}

/** Said of a send that no server has answered: true of servers that are away and of slow ones. */
const NOT_HEARD = 'Hippo has not heard back from the sync servers yet.'

/**
 * Whether a stop of this list's link has reached no server yet (`stopStaysUnsent`): friends who
 * have the link still open the list. `status`: the status the page shows.
 */
function useStopUnsent(list: SharedList, status: SharedList['status']): boolean {
  const { db } = useCore()
  const known = useLiveQuery(() => stopStaysUnsent(db, list.id), [db, list.id, list.status, list.syncPending])
  // Until the device has answered, what the list itself says of its sends stands in.
  return status === 'unpublished' && (known ?? list.syncPending === true)
}

/**
 * The words of a button that is busy with a send. After 5 seconds they say that the send is
 * still going on, in the button itself: no line comes for it, so nothing on the page moves.
 */
function BusyLabel({ busy, children }: { busy: boolean; children: string }) {
  const slow = useHeld(busy, SLOW_SEND_MS)
  const notify = useNotify()
  useEffect(() => {
    if (slow) notify('Still sending…', { quiet: true })
  }, [slow, notify])
  return <LabelSwap from={children} to="Still sending…" swapped={slow} fit />
}

/**
 * Whether what the page says of a link stays while this send of it is under way: "Sharing
 * stopped." under a "Share again", and the last result under a link that is being stopped.
 */
function keepsResult(send: string | null, said: FeedbackKind): boolean {
  return (send === 'publish' && said === 'stopped') || send === 'unpublish'
}

/** How long the words that answer a press wait for the page to draw its result. */
const ANSWER_DRAWN_MS = 400

/**
 * Whether the line about changes that wait shows under a link.
 *
 * A change is usually sent within a moment: the line is for a wait, not for every change. It
 * comes once a change has waited `SYNC_NOTE_MS` with no send under way, or at once when a
 * change's send has ended and the change still waits. From then on it stays for as long as
 * something waits, also while the next change is tried: it does not come and go with a press.
 */
function useWaitingLine(list: SharedList, actions: Actions): boolean {
  const pending = list.syncPending === true && actions.busy === null
  const unsent = pending && !actions.updating && actions.changeUnsent.includes(list.id)
  const due = useHeld(pending && !actions.updating, SYNC_NOTE_MS) || unsent
  const [kept, setKept] = useState(false)
  if (kept !== (pending && (kept || due))) setKept(pending && (kept || due))
  const { forgetUnsent } = actions
  const stillWaits = list.syncPending === true
  useEffect(() => {
    if (!stillWaits) forgetUnsent(list.id)
  }, [stillWaits, forgetUnsent, list.id])
  return pending && (kept || due)
}

/**
 * A press made elsewhere on the page whose result is in this link's part: once the result is
 * drawn, says whether it is in view (`giveAnswer`; `answeredAt` then shows the words or only
 * says them).
 */
function useAnswerPlace(area: RefObject<HTMLElement | null>, part: LinkPart, actions: Actions): void {
  const { answer, giveAnswer } = actions
  const answerLate = useRef(0)
  const answerSeen = useRef(0)
  // (After every commit while an answer waits: the result can be drawn a commit after the answer
  // is known, when the list is read again. Once given, the answer is no longer `answer`.)
  useLayoutEffect(() => {
    if (answer?.part !== part) return
    window.clearTimeout(answerLate.current)
    window.cancelAnimationFrame(answerSeen.current)
    const result = () => area.current?.querySelector(`[data-link-result="${part}"]`)
    if (!result()) {
      // Not drawn yet. The words wait for it a short while, and are shown if it does not come.
      answerLate.current = window.setTimeout(() => giveAnswer(answer, false), ANSWER_DRAWN_MS)
      return
    }
    // Where it is, is read once the window has come to rest: the page's parts move the window
    // in this same commit (a change above the window takes the window with it), after this.
    answerSeen.current = window.requestAnimationFrame(() => {
      const box = result()?.getBoundingClientRect()
      giveAnswer(answer, box !== undefined && box.top >= 0 && box.bottom <= window.innerHeight)
    })
  })
  useEffect(
    () => () => {
      window.clearTimeout(answerLate.current)
      window.cancelAnimationFrame(answerSeen.current)
    },
    [],
  )
}

/** The state of one link: share it, it is waiting for a relay, the link itself, or stopped. */
function LinkState({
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
  const { busy } = actions
  const notify = useNotify()
  const online = useOnlineWords()
  const waiting = useWaitingLine(list, actions)
  const status = useShownStatus(list, busy)
  const oldOn = useOldLinkOn(list)
  const taken = linkTaken(list, actions)
  // The same for a link that waits for a server. A warning that stands in the link's place
  // stays until all of that send is out: the list's own event is taken first, and the wishes on
  // it a moment or a pass later. A link shown in between would open a list with wishes
  // missing, and the line about changes that wait would speak of changes nobody made.
  const linkWaiting = linkWaits(list, actions) && status === 'published'
  const restWaits = status === 'published' && list.syncPending === true && busy !== 'rotate' && !taken
  const [warnKept, setWarnKept] = useState<'share' | 'new-link' | false>(false)
  const warns = linkWaiting ? (oldOn ? 'new-link' : 'share') : warnKept !== false && restWaits ? warnKept : false
  if (warns !== warnKept) setWarnKept(warns)
  const linkPending = linkWaits(list, actions) || warns !== false
  const shared = status === 'published' && !linkPending
  // What is said of a send of this link is said here, with the link, and nowhere else on the page.
  const part: LinkPart = isMainList(list) ? 'main' : 'own'
  const mine = actions.about === part
  const warned = !shared && status === 'published'
  // The warning is about a new link (the old one stays on until the new one is out).
  const newLinkWarned = warned && warns === 'new-link'
  const stopUnsent = useStopUnsent(list, status)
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
    silent: busy !== null || taken,
    sending: busy !== null && mine,
    say: notify,
    sayGone: (words) => notify(`${named}: ${words}`, { quiet: true }),
  })
  // Two links on one page each have a "Try again": each is named for its link.
  const retryName = label ? `Try again: ${label.charAt(0).toLowerCase()}${label.slice(1)}` : undefined
  useFocusOnReplaced(area, status === 'unpublished' && (busy === 'unpublish' || (mine && actions.feedbackKind === 'stopped') || stopUnsent), '[data-share-start], [data-share-retry]')
  useFocusOnReplaced(area, linkPending && busy === null && mine && actions.feedbackKind === 'rotated', '[data-share-retry]')
  // A result that the page showed as a warning in the link's place ("Not shared yet", "Sharing
  // not stopped yet") is over when the warning goes by itself: it is not shown under what takes
  // the warning's place for the moment in which the list is not yet marked as sent everywhere.
  const [spent, setSpent] = useState<SyncSummary | null>(null)
  if ((warned || stopUnsent) && spent !== actions.summary) setSpent(actions.summary)
  // The same for "Not sent yet" under a link's box that went because the list was sent after
  // all: the list is marked as waiting again for a moment by the next pass or the next change,
  // and the result does not come back for that.
  const [sentSince, setSentSince] = useState<SyncSummary | null>(null)
  if (mine && busy === null && actions.summary !== null && sentSince !== actions.summary && notSent(actions.summary) && !resultShown(list, actions.summary)) setSentSince(actions.summary)
  const over = actions.summary !== null && (actions.summary === spent || actions.summary === sentSince)
  const said = <SendStatus list={list} actions={actions} mine={mine} part={part} over={over} />
  // The line about changes that wait is not put under a result that says the same of the link.
  const resultWaits = mine && !over && resultShown(list, actions.summary) && notSent(actions.summary)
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
  const lineOver = !lineDrawn && list.syncPending !== true && busy === null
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
    unsentSaid.current = resultWaits ? actions.summary : null
    if (before === null || resultWaits || before !== actions.summary || busy !== null || !shared) return
    if (actions.feedbackKind === 'sent') notify('Sent. Friends with the link can see it.', { quiet: true })
    // A new link whose send was answered with "not sent" as it went out: that was the last
    // thing said of it, and a toast may still say so.
    else if (actions.feedbackKind === 'rotated') notify(oldOn ? LINK_WORDS.newLinkOldOn : LINK_WORDS.newLink, { quiet: true, replace: true })
  }, [resultWaits, actions.summary, actions.feedbackKind, busy, shared, oldOn, notify])
  // A warning or a link's box that was there when the page opened is not revealed; one that
  // comes later is.
  const [warnCame, setWarnCame] = useState(arrived || !warned)
  if (!warned && !warnCame) setWarnCame(true)
  const [boxCame, setBoxCame] = useState(arrived || !shared)
  if (!shared && !boxCame) setBoxCame(true)
  const [stopCame, setStopCame] = useState(false)
  if (!stopUnsent && !stopCame && status !== 'unpublished') setStopCame(true)
  useAnswerPlace(area, part, actions)
  // A result that comes with the link's box (a first share, sharing again) is revealed with it,
  // as one part: two parts unfolding one under the other would let what follows glide down
  // through the lower one. A result that comes to a box already there unfolds by itself.
  const [boxed, setBoxed] = useState({ shared, with: shared ? null : actions.summary })
  if (boxed.shared !== shared) setBoxed({ shared, with: shared ? actions.summary : null })
  const together = actions.summary !== null && actions.summary === boxed.with
  // What the press brought (the link's box in place of the button, the result under it) unfolds;
  // what follows glides to make room in step with it, and does not jump. The same when the
  // link's box comes later by itself, after a send that was tried again.
  useFollowMotion(area, `${status} ${linkPending} ${stopUnsent} ${sendStage(list, actions, mine && !over)} ${waitingShown} ${online}`)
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
        <Button variant="secondary" fullWidth icon={<RefreshCw />} loading={busy === 'retry' && mine} onClick={() => void actions.retryStop()} data-share-retry="" aria-label={retryName} {...retryFocus}>
          <BusyLabel busy={busy === 'retry' && mine}>Try again</BusyLabel>
        </Button>
      </div>
    )
  }
  if (!shared && status !== 'published') {
    // "Sharing stopped. The link now says the list is no longer shared." under the button says
    // what the note says: while that result is there (also under a "Share again" that is being
    // sent), the note is not, and the page says it once.
    const stopSaid = status === 'unpublished' && mine && !over && actions.feedbackKind === 'stopped' && resultShown(list, actions.summary) && !notSent(actions.summary) && busy !== 'rotate'
    // The two hand over to each other while the page is looked at (the result is taken away
    // when the other link on the page is sent): the result folds away and the note is revealed,
    // while the button between them and what follows glide once, for this part's stage.
    return (
      <>
        <Unfold open={!stopSaid} follow={false}>
          <p className="app-note">{status === 'draft' ? draftNote : 'Sharing is stopped. People with the link see it is no longer shared.'}</p>
        </Unfold>
        <Button key="start" variant="primary" fullWidth icon={<Send />} loading={busy === 'publish' && mine} onClick={onShare} data-share-start="">
          <BusyLabel busy={busy === 'publish' && mine}>{status === 'draft' ? shareLabel : 'Share again'}</BusyLabel>
        </Button>
        <Unfold open={resultSaid(list, actions, mine, over)} follow={false}>
          {said}
        </Unfold>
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
        <Button variant="secondary" fullWidth icon={<RefreshCw />} loading={busy === 'retry' && mine} onClick={() => void actions.retry(list.id)} data-share-retry="" aria-label={retryName} {...retryFocus}>
          <BusyLabel busy={busy === 'retry' && mine}>Try again</BusyLabel>
        </Button>
        <SendStatus list={list} actions={actions} mine={mine} part={part} warned />
      </div>
    )
  }
  return (
    <>
      {/* Just shared: the link is revealed where the button was, so it is clear where it came from. */}
      <div className={cx('app-stack', boxCame && 'motion-unfold')}>
        <ShareLinkBox link={link} title={title} unsent={list.linkPending === true && !taken} {...(shareText ? { shareText } : {})} {...(hint ? { hint } : {})} {...(label ? { label } : {})} {...(testId ? { testId } : {})} />
        <SendStatus list={list} actions={actions} mine={mine} part={part} together={together} over={over} />
      </div>
      {/* It comes and goes by itself: revealed, and folded away again, while what follows glides
          for it (this part's stage, above). */}
      <Unfold open={waitingShown} follow={false}>
        <p className="app-note" role="status" data-waiting-line={list.id}>
          Some changes have not reached friends yet. {online ? 'Hippo keeps trying.' : 'Hippo sends them when you are back online.'}
        </p>
      </Unfold>
    </>
  )
}

/** A "not sent yet" result goes away once the background retry has sent everything. */
function resultShown(list: SharedList, summary: SyncSummary | null): summary is SyncSummary {
  return summary !== null && !(summary.accepted === 0 && !summary.empty && !list.syncPending && !list.linkPending)
}

const resultNumbers = new WeakMap<SyncSummary, number>()
let resultCount = 0

/**
 * What `SendStatus` shows of a send: nothing, that it is going on, or its result. Each result is
 * a stage of its own: one that takes the place of another may be taller (a line of words in
 * place of a banner), and what follows moves for that as for a result that comes.
 */
function sendStage(list: SharedList, actions: Actions, mine: boolean): string {
  if (!mine) return 'none'
  if (actions.busy === 'rotate') return 'rotating'
  const { summary } = actions
  if (!resultShown(list, summary)) return 'none'
  if (!resultNumbers.has(summary)) resultNumbers.set(summary, ++resultCount)
  return `result ${resultNumbers.get(summary)}`
}

/**
 * Whether `SendStatus` shows the result of a send (and not the words of one that is under way).
 * The result is said when the send is over, in the render that shows what it brought. Until
 * then "Sharing stopped." stays under a "Share again" that is being sent (see `run`).
 */
function resultSaid(list: SharedList, actions: Actions, mine: boolean, over: boolean): boolean {
  const { busy, summary, feedbackKind } = actions
  if (!mine || busy === 'rotate') return false
  if (busy !== null && busy !== 'delete' && !keepsResult(busy, feedbackKind)) return false
  return !over && resultShown(list, summary)
}

/**
 * What is said of a send of a link, where that link is: that a new link is being sent (the box
 * shows it already, and no server has it yet), that a send is taking long, and then its result.
 * `warned`: "Not shared yet" is on the page for this link, and is its result. `together`: the
 * result came with the link's box, and is revealed as part of it. `part`: the link it speaks of.
 * `over`: the result was shown as a warning that has gone by itself, and is not shown again.
 */
function SendStatus({
  list,
  actions,
  mine,
  part,
  warned = false,
  together = false,
  over = false,
}: {
  list: SharedList
  actions: Actions
  mine: boolean
  part?: LinkPart
  warned?: boolean
  together?: boolean
  over?: boolean
}) {
  const { busy, summary, feedbackKind } = actions
  const sending = mine && busy !== null && busy !== 'delete'
  const slow = useHeld(sending && busy === 'rotate', SLOW_SEND_MS)
  if (!mine) return null
  // (Any other send that takes long says so in its own button: `BusyLabel`.)
  if (busy === 'rotate') {
    return (
      <p className="app-note" role="status">
        {slow ? 'Still sending the new link…' : 'Sending the new link…'}
      </p>
    )
  }
  return !warned && resultSaid(list, actions, mine, over) && resultShown(list, summary) ? <SyncFeedback summary={summary} kind={feedbackKind} unfold={!together} part={part} /> : null
}

/**
 * The page's status line: the result of a change to the list that was sent. `sends`: also what is
 * said of a send of a link, where the page shows no part for that link to say it in.
 */
function SyncStatus({ list, actions, sends = false, area }: { list: SharedList; actions: Actions; sends?: boolean; area: RefObject<HTMLElement | null> }) {
  const mine = actions.about === null || sends
  // The result comes and goes in `area`, the part of the page it is in: what follows glides for
  // it, and a window that is further down the page stays on what it shows.
  useFollowMotion(area, sendStage(list, actions, mine))
  // (A change shows on its own control at once, and takes no line here while it is sent: a line
  // that comes and goes with every press would move what was pressed.)
  return <SendStatus list={list} actions={actions} mine={mine} {...(sends ? { part: 'main' as const } : {})} />
}

function ConfirmSheets({
  confirm,
  setConfirm,
  actions,
  onDelete,
  wishlist = false,
}: {
  confirm: Confirm
  setConfirm: (c: Confirm) => void
  actions: Actions
  onDelete?: () => void
  /** The wishlist's own page: stopping or replacing its link affects every list on it. */
  wishlist?: boolean
}) {
  return (
    <>
      <BottomSheet
        open={confirm === 'unpublish'}
        onClose={() => setConfirm(null)}
        title="Stop sharing this link?"
        description={
          wishlist
            ? 'Stops your wishlist and every list on it. You can share again with the same link.'
            : 'People with the link will see it is no longer shared. You can share it again with the same link.'
        }
      >
        <div className="app-stack">
          <Button
            variant="danger"
            fullWidth
            onClick={() => {
              setConfirm(null)
              void actions.unpublish()
            }}
          >
            Stop sharing
          </Button>
          <Button variant="secondary" fullWidth onClick={() => setConfirm(null)}>
            Keep sharing
          </Button>
        </div>
      </BottomSheet>
      <BottomSheet
        open={confirm === 'rotate'}
        onClose={() => setConfirm(null)}
        title="Make a new link?"
        description={
          wishlist
            ? 'The wishlist link and every list link stop working, and gifts friends marked do not carry over.'
            : 'The current link stops working, and gifts friends marked do not carry over. Send the new link to everyone again.'
        }
      >
        <div className="app-stack">
          <Button
            variant="danger"
            fullWidth
            onClick={() => {
              setConfirm(null)
              void actions.rotate()
            }}
          >
            Make a new link
          </Button>
          <Button variant="secondary" fullWidth onClick={() => setConfirm(null)}>
            Keep the current link
          </Button>
        </div>
      </BottomSheet>
      {onDelete ? (
        <BottomSheet
          open={confirm === 'delete'}
          onClose={() => setConfirm(null)}
          title="Delete this list?"
          description="Its own link stops working and the list is deleted. Its wishes stay in your wishlist."
        >
          <div className="app-stack">
            <Button variant="danger" fullWidth onClick={onDelete}>
              Delete list
            </Button>
            <Button variant="secondary" fullWidth onClick={() => setConfirm(null)}>
              Keep it
            </Button>
          </div>
        </BottomSheet>
      ) : null}
    </>
  )
}

/** Whether a page has anything to offer under "Manage" for this link (`LinkManagement`). */
function useManageShown(list: SharedList, actions: Actions): boolean {
  const status = useShownStatus(list, actions.busy)
  const stopUnsent = useStopUnsent(list, status)
  // A link no server has yet has nothing to stop or replace, and a stop that no server has is
  // not over: "Try again", where the link is, is the one thing to do.
  return status !== 'draft' && !linkWaits(list, actions) && !stopUnsent
}

/** Stop sharing and a new link, for a link that was shared. */
function LinkManagement({ list, actions, setConfirm, entering = false }: { list: SharedList; actions: Actions; setConfirm: (c: Confirm) => void; entering?: boolean }) {
  // As the link's own part shows it: the buttons come with the link, not while it is being sent,
  // and "Stop sharing" stays, busy, until the stop has been sent.
  const status = useShownStatus(list, actions.busy)
  const shown = useManageShown(list, actions)
  // "Stop sharing" goes with the stop and comes back with "Share again": it is folded away and
  // revealed, and "Make a new link" under it glides in step (what follows this part is moved by
  // the part the link is in).
  const own = useRef<HTMLDivElement>(null)
  useFollowMotion(own, status, { tail: false })
  // The part is revealed when it comes after the page was opened.
  const [came, setCame] = useState(entering)
  if (!shown && !came) setCame(true)
  if (!shown) return null
  return (
    // One part: brought by a share, it is revealed as one, in step with what follows it.
    <div ref={own} className={cx('app-stack', came && 'motion-unfold')}>
      <Unfold open={status === 'published'} follow={false}>
        <Button variant="secondary" fullWidth icon={<Link2Off />} onClick={() => setConfirm('unpublish')} loading={actions.busy === 'unpublish'}>
          <BusyLabel busy={actions.busy === 'unpublish'}>Stop sharing</BusyLabel>
        </Button>
      </Unfold>
      <Button key="new" variant="secondary" fullWidth icon={<RefreshCw />} onClick={() => setConfirm('rotate')} loading={actions.busy === 'rotate'}>
        Make a new link
      </Button>
    </div>
  )
}

/** Every active wish with a checkbox: checked is on the list. Changes apply at once. */
function WishesSheet({ open, onClose, title, items, onList, onToggle }: { open: boolean; onClose: () => void; title: string; items: Item[]; onList: readonly string[]; onToggle: (item: Item, on: boolean) => void }) {
  return (
    <BottomSheet open={open} onClose={onClose} title={title}>
      <div className="app-stack">
        <ItemPicker
          items={items}
          selected={onList}
          onToggle={(id, on) => {
            const item = items.find((i) => i.id === id)
            if (item) onToggle(item, on)
          }}
        />
        <Button variant="primary" fullWidth onClick={onClose}>
          Done
        </Button>
      </div>
    </BottomSheet>
  )
}

/**
 * After a wish row goes (taken off the list, or put back), focus moves to the next row's button,
 * else the previous row's, else "Choose wishes" in `area`. Returns what to call as a row goes.
 */
function useRowFocus(rows: readonly Item[], area: RefObject<HTMLElement | null>): (item: Item) => void {
  const after = useRef<{ gone: string; next: string | undefined } | null>(null)
  useEffect(() => {
    const a = after.current
    if (!a || rows.some((i) => i.id === a.gone)) return
    after.current = null
    const next = a.next ? area.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(a.next)}"] button`) : null
    // (The focus itself never moves the page: a row next to the pressed one is in view already.)
    focusReplacement(next ?? area.current?.querySelector<HTMLElement>('[data-choose-wishes]'))
  }, [rows, area])
  return (item) => {
    const i = rows.findIndex((r) => r.id === item.id)
    after.current = { gone: item.id, next: (rows[i + 1] ?? rows[i - 1])?.id }
  }
}

/**
 * Motion for the wish rows in `area`: when a row goes or comes, the rows after it and what follows
 * on the page glide to their places, and a page that gets shorter at its end keeps its length, so
 * nothing above the row moves (`useFollowMotion`). The list is not there while it has no rows:
 * what follows glides for that change too. `rows` is undefined while the wishes are being read.
 */
function useRowsMotion(list: RefObject<HTMLElement | null>, area: RefObject<HTMLElement | null>, rows: readonly Item[] | undefined): void {
  useFollowMotion(list, rows?.map((i) => i.id).join(' '))
  useFollowMotion(area, rows === undefined ? undefined : rows.length === 0)
}

/** The wishes a list has now, each with a way to take it off. */
function OnListRows({
  items,
  outOfWishlist,
  onRemove,
  listRef,
}: {
  items: Item[]
  outOfWishlist: ReadonlySet<string>
  onRemove: (item: Item) => void
  listRef: RefObject<HTMLUListElement | null>
}) {
  return (
    <ul className="list-picker" ref={listRef}>
      {items.map((item) => (
        <li key={item.id} className="list-wish" data-row={item.id}>
          <span className="list-wish__title">
            {item.title}
            {outOfWishlist.has(item.id) ? <span className="list-wish__note">Left out of your wishlist</span> : null}
          </span>
          <IconButton variant="ghost" icon={<X />} aria-label={`Take ${item.title} off this list`} onClick={() => onRemove(item)} />
        </li>
      ))}
    </ul>
  )
}

/** "2 archived wishes are left off until you unarchive them." */
function ArchivedNote({ count }: { count: number }) {
  if (count === 0) return null
  return <p className="app-note">{`${plural(count, 'archived wish is', 'archived wishes are')} left off until you unarchive ${count === 1 ? 'it' : 'them'}.`}</p>
}

function WishesSection({
  list,
  actions,
  active,
  archivedOnList,
  outOfWishlist,
}: {
  list: SharedList
  actions: Actions
  active: Item[] | undefined
  archivedOnList: Item[]
  /** Wishes on this list that friends do not see through the wishlist (left out of it). */
  outOfWishlist: ReadonlySet<string>
}) {
  const categories = useCategories()
  const [sheet, setSheet] = useState(false)
  const area = useRef<HTMLFieldSetElement>(null)
  const scope: ScopeChoice = list.scope ?? 'picked'
  const onList = (active ?? []).filter((i) => list.itemIds.includes(i.id))
  const rowGone = useRowFocus(onList, area)
  const rows = useRef<HTMLUListElement>(null)
  useRowsMotion(rows, area, active === undefined ? undefined : onList)
  // Wishes left out of a list with a rule, that are still in the wishlist.
  const leftOut = (active ?? []).filter((i) => (list.leftOutItemIds ?? []).includes(i.id) && !list.itemIds.includes(i.id)).length
  const setScope = (next: ScopeChoice) => {
    const words: Record<ScopeChoice, string> = {
      all: 'Now all wishes. New wishes join the list.',
      categories: 'Now by category. Choose categories to add wishes.',
      picked: 'Now chosen by hand. It keeps its current wishes.',
    }
    void actions.change({ scope: next === 'picked' ? null : next }, words[next])
  }
  return (
    <fieldset className="list-fieldset list-editor__wishes" ref={area}>
      <legend>
        {/* (No count before the wishes are read: "(0)" would be said of a list that has some.) */}
        <h2 className="app-section-title">{active === undefined ? 'Wishes on this list' : `Wishes on this list (${onList.length})`}</h2>
      </legend>
      <SegmentedControl label="Which wishes" options={SCOPE_OPTIONS} value={scope} onChange={setScope} />
      {scope === 'all' ? <p className="app-note">Every wish, and new ones as you add them.</p> : null}
      {scope === 'categories' ? (
        <CategoryRules
          categories={categories}
          include={list.includeCategoryIds ?? []}
          exclude={list.excludeCategoryIds ?? []}
          onChange={({ include, exclude }) => void actions.change({ includeCategoryIds: include, excludeCategoryIds: exclude })}
        />
      ) : null}
      {active === undefined ? (
        <Skeleton height={48} shape="tile" />
      ) : active.length === 0 ? (
        <EmptyWishlistNote />
      ) : (
        <>
          {onList.length === 0 ? (
            <p className="app-note">No wishes on this list yet.</p>
          ) : (
            <OnListRows
              items={onList}
              outOfWishlist={outOfWishlist}
              listRef={rows}
              onRemove={(item) => {
                rowGone(item)
                void actions.setWish(item, false)
              }}
            />
          )}
          {leftOut > 0 ? <p className="app-note">{`${plural(leftOut, 'wish', 'wishes')} left out. Choose wishes to put ${leftOut === 1 ? 'it' : 'them'} back.`}</p> : null}
          <div>
            <Button variant="secondary" size="md" icon={<ListPlus />} onClick={() => setSheet(true)} data-choose-wishes="">
              Choose wishes
            </Button>
          </div>
          <WishesSheet open={sheet} onClose={() => setSheet(false)} title="Wishes on this list" items={active} onList={list.itemIds} onToggle={(item, on) => void actions.setWish(item, on)} />
        </>
      )}
      <ArchivedNote count={archivedOnList.length} />
    </fieldset>
  )
}

function useActiveItems(list: SharedList) {
  const allItems = useItems(true)
  const active = allItems?.filter((i) => i.archivedAt === undefined).sort((a, b) => b.createdAt - a.createdAt)
  const archivedOnList = (allItems ?? []).filter((i) => i.archivedAt !== undefined && list.itemIds.includes(i.id))
  return { active, archivedOnList }
}

function useRepairOnOpen(list: SharedList) {
  const core = useCore()
  // Repair once when the editor opens: republishes anything relays lost (owner events only).
  const repaired = useRef(false)
  useEffect(() => {
    if (repaired.current || list.status === 'draft') return
    repaired.current = true
    void repairOwnerList(core, list.id).catch(() => undefined)
  }, [core, list.id, list.status])
}

/** The link to one list inside the shared wishlist: the wishlist's link, then the list's id there. */
function wishlistLinkFor(main: SharedList, listId: string): string {
  return `${buildShareLink(main, shareBaseUrl())}/${highlightIdFor(main, listId)}`
}

/** Shares the wishlist if it is not shared yet (without putting it on the front page). */
async function shareWishlist(core: Core): Promise<SyncReport> {
  const main = await ensureMainList(core)
  if (main.status === 'published') return syncList(core, main.id)
  return publishList(core, main.id)
}

function ListEditor({ list }: { list: SharedList }) {
  const core = useCore()
  const notify = useNotify()
  const [, navigate] = useLocation()
  const actions = useEditorActions(list)
  const { busy, run, change } = actions
  const main = useMainList()
  const place = useListPlaceInWishlist(list.id)
  const { active, archivedOnList } = useActiveItems(list)
  useRepairOnOpen(list)

  const stored: DetailsState = { name: list.name, eventDate: list.eventDate ?? '', message: list.message ?? '' }
  const [details, setDetails] = useState<DetailsState>(stored)
  // The details as this form loaded them: saving writes only what was changed here.
  const [detailsBase, setDetailsBase] = useState<DetailsState>(stored)
  // A field not touched here follows changes made elsewhere (another tab).
  const follow = (Object.keys(stored) as (keyof DetailsState)[]).filter((k) => stored[k] !== detailsBase[k] && details[k] === detailsBase[k])
  if (follow.length > 0) {
    const update = Object.fromEntries(follow.map((k) => [k, stored[k]])) as Partial<DetailsState>
    setDetails({ ...details, ...update })
    setDetailsBase({ ...detailsBase, ...update })
  }
  const [errors, setErrors] = useState<DetailsErrors>({})
  const ownShared = list.status === 'published' && !list.linkPending
  const mainShared = main?.status === 'published' && !main.linkPending
  const [openedAs] = useState(() => ({ own: ownShared, wishlist: mainShared }))
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [guide, setGuide] = useState<GuideFor>(null)
  // The separate link is out of the way unless this list already has one.
  const [ownOpen, setOwnOpen] = useState(() => list.status !== 'draft' || !list.inWishlist)

  // Wishes left out of the wishlist are not seen through it, so they do not count here.
  const outOfWishlist: ReadonlySet<string> = new Set(list.inWishlist ? (main?.leftOutItemIds ?? []) : [])
  const liveCount = (active ?? []).filter((i) => list.itemIds.includes(i.id) && !outOfWishlist.has(i.id)).length
  const changedKeys = (Object.keys(details) as (keyof DetailsState)[]).filter((k) => details[k] !== detailsBase[k])
  const dirty = changedKeys.length > 0

  const saveDetails = async (e: FormEvent) => {
    e.preventDefault()
    const errs = validateDetails(details)
    setErrors(errs)
    if (Object.keys(errs).length > 0) return
    const patch: SharedListPatch = {}
    if (changedKeys.includes('name')) patch.name = details.name.trim()
    if (changedKeys.includes('message')) patch.message = details.message.trim() || null
    if (changedKeys.includes('eventDate')) patch.eventDate = details.eventDate || null
    const words: Record<keyof DetailsState, string> = { name: 'name', eventDate: 'date', message: 'message' }
    const elsewhere = changedKeys.filter((k) => stored[k] !== detailsBase[k]).map((k) => words[k])
    await change(patch, elsewhere.length > 0 ? `Details saved. The ${elsewhere.join(' and ')} had also been changed somewhere else; yours replaced it.` : 'Details saved.')
    setDetailsBase(details)
  }

  // The wishlist is saved as shared before it has been sent. While that send is under way this
  // part stays as it was, with its button busy: the link's state (which could only say "Not
  // shared yet") comes when the send has ended, with the link or with the warning.
  const sharingMain = busy === 'publish' && actions.about === 'main'
  const mainNow = main === undefined ? undefined : (main?.status ?? 'draft')
  const [mainSettled, setMainSettled] = useState(mainNow)
  if (!sharingMain && mainSettled !== mainNow) setMainSettled(mainNow)
  const mainStatus = sharingMain ? mainSettled : mainNow

  const wishlistArea = useRef<HTMLElement>(null)
  // What "Show on your wishlist" brings: a part of its own inside the section, so that it can
  // unfold and fold away as one.
  const wishlistPart = useRef<HTMLDivElement>(null)
  const ownArea = useRef<HTMLDivElement>(null)
  const armWishlist = useFocusAfterShare(wishlistArea, busy, main?.status === 'published', main?.linkPending === true)
  const armOwn = useFocusAfterShare(ownArea, busy, list.status === 'published', list.linkPending === true)

  const shareInWishlist = async (before = '') => {
    armWishlist()
    await actions.sharedNotice(await shareWishlist(core), before)
  }
  const shareOwn = async (before = '') => {
    armOwn()
    await actions.sharedNotice(await publishList(core, list.id), before)
  }
  const startShare = (which: 'own' | 'wishlist') =>
    run(
      'publish',
      async () => {
        if (await guideFirst()) {
          setGuide(which)
          return
        }
        await (which === 'own' ? shareOwn() : shareInWishlist())
      },
      which === 'own' ? 'own' : 'main',
    )

  const remove = () =>
    run('delete', async () => {
      setConfirm(null)
      const r = await deleteSharedList(core, list.id)
      if (r.cutOff && !r.cutOff.ok) nudgeSyncRetry()
      if (r.wishlistPending) void syncAfterChange(core, list.id).then((rs) => rs.every((x) => x.ok) || nudgeSyncRetry())
      notify(`Deleted ${list.name}. Wishes stay in your wishlist.`)
      navigate('/lists')
    })

  // On the front page, a list on the wishlist goes as the wishlist's link opening this list; the
  // wishlist is shared first if it is not yet.
  // Says whether the wishlist is shared now: not after a share that is still waiting for a sync server.
  const prepareFront = async () => {
    const r = await shareWishlist(core)
    if (!r.ok) nudgeSyncRetry()
    return r.ok
  }
  const opensList = 'The link opens this list. People can also open your whole wishlist from it.'
  // The wishlist's link has its part on this page while the wishlist shows this list. Where it
  // has none (the wishlist is not shared, or does not show this list), what is said of a send of
  // that link is said by the page's status line.
  const wishlistLinkShown = list.inWishlist === true && mainStatus === 'published' && place?.carried === true
  // Whether that part was there when the page had loaded: one that comes later is revealed.
  const [linkPartAtOpen, setLinkPartAtOpen] = useState<boolean | null>(null)
  if (linkPartAtOpen === null && main !== undefined && place !== undefined) setLinkPartAtOpen(wishlistLinkShown)
  // The link's part comes into the page already in its state: what follows glides for it here.
  // So does what follows the whole part when the switch brings it or takes it away (it unfolds
  // and folds by `Unfold`, which leaves what follows to this), also while the wishlist is not
  // shared and the part holds a note and a button.
  // Taken off the wishlist, the part closes with the press, while it still holds what it showed:
  // the stored list and its place on the wishlist follow a moment later, one after the other,
  // and the part would be emptied by the first before the second closed it.
  const [takingOff, setTakingOff] = useState(false)
  const offTurn = useRef(0)
  if (takingOff && list.inWishlist !== true) setTakingOff(false)
  const onWishlist = list.inWishlist === true && !takingOff
  // A result that the link's part shows goes to the page's status line with the part: in the
  // commit of the press that closes it, so what follows moves once, by what the part took less
  // the line (and not all the way up, and back down for the line when the stored list follows).
  const wishlistSaidHere = actions.about === 'main' && (!wishlistLinkShown || takingOff)
  const showOnWishlist = (on: boolean) => {
    const turn = ++offTurn.current
    setTakingOff(!on)
    // A change that could not be stored: the part is back, with the switch.
    void change({ inWishlist: on }, on ? 'On your wishlist.' : 'Off your wishlist.').then(() => offTurn.current === turn && setTakingOff(false))
  }
  useFollowMotion(wishlistArea, `${onWishlist} ${mainStatus} ${wishlistLinkShown}`)
  useFollowMotion(wishlistPart, `${mainStatus} ${wishlistLinkShown}`, { tail: false })

  return (
    <div className="app-sheet list-editor">
      <section className="app-stack list-editor__share" aria-labelledby="share-title" ref={wishlistArea}>
        <h2 id="share-title" className="app-section-title">
          Sharing
        </h2>
        <Switch
          label="Show on your wishlist"
          description="Friends who open your wishlist can switch to this list."
          checked={onWishlist}
          onChange={(e) => showOnWishlist(e.target.checked)}
        />
        <Unfold open={onWishlist} follow={false} className="app-stack" ref={wishlistPart}>
            {main === undefined || place === undefined ? (
              <Skeleton height={48} shape="tile" />
            ) : main && mainStatus === 'published' ? (
              !wishlistLinkShown ? null : <LinkState
                list={main}
                actions={actions}
                link={wishlistLinkFor(main, list.id)}
                title={list.name}
                arrived={linkPartAtOpen === false}
                area={wishlistPart}
                hint={opensList}
                label="Link to this list"
                testId="wishlist-link"
                shareLabel="Share this list"
                draftNote=""
                onShare={() => void startShare('wishlist')}
              />
            ) : mainStatus === 'unpublished' ? (
              <>
                <p className="app-note">You stopped sharing your wishlist, so this list is not shared either.</p>
                <Button variant="primary" fullWidth icon={<Send />} loading={sharingMain} onClick={() => void startShare('wishlist')}>
                  <BusyLabel busy={sharingMain}>Share your wishlist again</BusyLabel>
                </Button>
              </>
            ) : (
              <>
                <p className="app-note">{liveCount === 0 ? 'This list has no wishes yet. Add wishes below, then share.' : `Not shared yet. ${opensList}`}</p>
                <Button variant="primary" fullWidth icon={<Send />} loading={sharingMain} disabled={liveCount === 0} onClick={() => void startShare('wishlist')}>
                  <BusyLabel busy={sharingMain}>Share this list</BusyLabel>
                </Button>
              </>
            )}
            {mainShared && place && !place.carried && place.reason !== 'off' ? (
              <p className="app-note">
                {place.reason === 'limit'
                  ? 'Your wishlist shows up to 24 lists, so this one is not shown. Turn another list off, or share this one with its own link.'
                  : 'Friends see this list once it has a wish on your wishlist.'}
              </p>
            ) : null}
            <FrontPageSwitch
              listId={list.id}
              shared={ownShared || (mainShared && place?.carried === true)}
              {...(ownShared || mainShared ? { waiting: 'wish' as const } : { prepare: prepareFront })}
            />
        </Unfold>
        <SyncStatus list={wishlistSaidHere && main ? main : list} actions={actions} sends={wishlistSaidHere} area={wishlistArea} />

        {/* A part of several controls above two more sections: it unfolds, and what follows
            glides for it (a native disclosure would move the rest of the page in one frame). */}
        <div className="list-own">
          <button type="button" className="list-own__summary" aria-expanded={ownOpen} aria-controls="list-own-body" onClick={() => setOwnOpen((o) => !o)}>
            <span>Share on its own</span>
            <ChevronDown className="list-own__chevron" aria-hidden="true" />
          </button>
          <Unfold open={ownOpen} id="list-own-body" className="app-stack list-own__body" ref={ownArea}>
            <p className="app-note">This link shows only these wishes. A gift marked here does not show on your wishlist, so two people could get the same wish.</p>
            <LinkState
              list={list}
              actions={actions}
              link={buildShareLink(list, shareBaseUrl())}
              title={list.name}
              area={ownArea}
              hint="Anyone with this link can see the list and mark gifts."
              label="Link on its own"
              shareLabel="Make its own link"
              draftNote="No separate link yet."
              onShare={() => void startShare('own')}
            />
            <Switch
              label="Show prices"
              description="On this link. Needed for chipping in."
              checked={list.showPrices}
              onChange={(e) => void change({ showPrices: e.target.checked }, e.target.checked ? 'Prices are shown.' : 'Prices are hidden.')}
            />
            <Switch
              label="Show notes"
              description="On this link. Like size or colour."
              checked={list.showNotes}
              onChange={(e) => void change({ showNotes: e.target.checked }, e.target.checked ? 'Notes are shown.' : 'Notes are hidden.')}
            />
            {list.inWishlist ? null : <FrontPageSwitch listId={list.id} shared={ownShared} />}
            <LinkManagement list={list} actions={actions} setConfirm={setConfirm} entering={!openedAs.own} />
          </Unfold>
        </div>
      </section>

      <form className="list-form app-stack" onSubmit={(e) => void saveDetails(e)} noValidate aria-labelledby="details-title">
        <h2 id="details-title" className="app-section-title">
          Details
        </h2>
        <DetailsFields value={details} onChange={setDetails} errors={errors} />
        <Button type="submit" variant="secondary" size="md" disabled={!dirty} loading={actions.updating && dirty}>
          Save details
        </Button>
      </form>

      <WishesSection list={list} actions={actions} active={active} archivedOnList={archivedOnList} outOfWishlist={outOfWishlist} />

      <section className="app-stack" aria-labelledby="manage-title">
        <SectionHeader title={<span id="manage-title">Manage</span>} />
        <Button variant="danger" fullWidth icon={<Trash2 />} onClick={() => setConfirm('delete')} loading={busy === 'delete'}>
          Delete list
        </Button>
      </section>

      <SiteGuide
        open={guide !== null}
        onClose={() => setGuide(null)}
        onGo={(before) => {
          const which = guide
          setGuide(null)
          void run('publish', () => (which === 'own' ? shareOwn(before) : shareInWishlist(before)), which === 'own' ? 'own' : 'main')
        }}
      />
      <ConfirmSheets confirm={confirm} setConfirm={setConfirm} actions={actions} onDelete={() => void remove()} />
    </div>
  )
}

/**
 * `#/list/main`: the wishlist's own link. Every wish is on it, unless left out here or on its page.
 * `stored` false: the wishlist is not made yet (`draftMainList`); it is made when the owner acts.
 */
function MainListEditor({ list, stored = true }: { list: SharedList; stored?: boolean }) {
  const core = useCore()
  const ensure = stored ? undefined : () => ensureMainList(core, list)
  const actions = useEditorActions(list, ensure)
  const { busy, run, change } = actions
  const { active, archivedOnList } = useActiveItems(list)
  useRepairOnOpen(list)
  const [message, setMessage] = useState(list.message ?? '')
  const [messageBase, setMessageBase] = useState(list.message ?? '')
  if ((list.message ?? '') !== messageBase && message === messageBase) {
    setMessage(list.message ?? '')
    setMessageBase(list.message ?? '')
  }
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [guide, setGuide] = useState(false)
  const [sheet, setSheet] = useState(false)
  const area = useRef<HTMLElement>(null)
  const arm = useFocusAfterShare(area, busy, list.status === 'published', list.linkPending === true)
  // "Manage" is there when it has something to offer (`LinkManagement`).
  const manage = useManageShown(list, actions)
  // "Manage" that comes after the page was opened (with a share, or once a stop is sent) is revealed.
  const [manageCame, setManageCame] = useState(false)
  if (!manage && !manageCame) setManageCame(true)
  const onList = (active ?? []).filter((i) => list.itemIds.includes(i.id))
  const leftOut = (active ?? []).filter((i) => !list.itemIds.includes(i.id))
  const wishesArea = useRef<HTMLFieldSetElement>(null)
  const rowGone = useRowFocus(leftOut, wishesArea)
  const leftOutRows = useRef<HTMLUListElement>(null)
  useRowsMotion(leftOutRows, wishesArea, active === undefined ? undefined : leftOut)

  // Sharing does not touch the front page: "Show on this site's front page" below does that.
  const share = async (before = '') => {
    arm()
    const id = ensure ? (await ensure()).id : list.id
    await actions.sharedNotice(await publishList(core, id), before)
  }
  const startShare = () =>
    run(
      'publish',
      async () => {
        if (await guideFirst()) {
          setGuide(true)
          return
        }
        await share()
      },
      'main',
    )

  return (
    <div className="app-sheet list-editor">
      <section className="app-stack list-editor__share" aria-labelledby="share-title" ref={area}>
        <h2 id="share-title" className="app-section-title">
          Sharing
        </h2>
        <LinkState
          list={list}
          actions={actions}
          link={buildShareLink(list, shareBaseUrl())}
          title="My wishlist"
          shareText="My wishlist"
          area={area}
          shareLabel="Share your wishlist"
          draftNote={
            onList.length === 0
              ? 'Not shared yet. Friends get a private link and see wishes as you add them.'
              : `Not shared yet. Friends get a private link to ${plural(onList.length, 'wish', 'wishes')}, and new ones as you add them.`
          }
          onShare={() => void startShare()}
        />
        <SyncStatus list={list} actions={actions} area={area} />
        <p className="app-note">You do not see who is getting what.</p>
      </section>

      <form
        className="list-form app-stack"
        noValidate
        aria-labelledby="details-title"
        onSubmit={(e) => {
          e.preventDefault()
          void change({ message: message.trim() || null }, 'Message saved.').then(() => setMessageBase(message))
        }}
      >
        <h2 id="details-title" className="app-section-title">
          Message
        </h2>
        <MessageField value={message} onChange={setMessage} />
        <Button type="submit" variant="secondary" size="md" disabled={message === messageBase} loading={actions.updating && message !== messageBase}>
          Save message
        </Button>
      </form>

      <section className="app-stack" aria-labelledby="show-title">
        <h2 id="show-title" className="app-section-title">
          What friends see
        </h2>
        <Switch
          label="Show prices"
          description="Needed for chipping in."
          checked={list.showPrices}
          onChange={(e) => void change({ showPrices: e.target.checked }, e.target.checked ? 'Prices are shown.' : 'Prices are hidden.')}
        />
        <Switch
          label="Show notes"
          description="Like size or colour."
          checked={list.showNotes}
          onChange={(e) => void change({ showNotes: e.target.checked }, e.target.checked ? 'Notes are shown.' : 'Notes are hidden.')}
        />
        {stored ? <FrontPageSwitch listId={list.id} shared={list.status === 'published' && !list.linkPending} wishlist /> : null}
      </section>

      <fieldset className="list-fieldset list-editor__wishes" ref={wishesArea}>
        <legend>
          <h2 className="app-section-title">{`Left out (${leftOut.length})`}</h2>
        </legend>
        <p className="app-note">Every wish is on your wishlist, unless you leave it out.</p>
        {active === undefined ? (
          <Skeleton height={48} shape="tile" />
        ) : active.length === 0 ? (
          <p className="app-note">
            Your wishlist is empty.{' '}
            <a className="app-text-link" href="#/item/new">
              Add a wish
            </a>{' '}
            and it shows here.
          </p>
        ) : (
          <>
            {leftOut.length > 0 ? (
              <ul className="list-picker" ref={leftOutRows}>
                {leftOut.map((item) => (
                  <li key={item.id} className="list-wish" data-row={item.id}>
                    <span className="list-wish__title">{item.title}</span>
                    <Button
                      variant="ghost"
                      size="md"
                      onClick={() => {
                        rowGone(item)
                        void actions.setWish(item, true)
                      }}
                      aria-label={`Put back ${item.title}`}
                    >
                      Put back
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div>
              <Button variant="secondary" size="md" onClick={() => setSheet(true)} data-choose-wishes="">
                Choose wishes
              </Button>
            </div>
            <WishesSheet open={sheet} onClose={() => setSheet(false)} title="Wishes on your wishlist" items={active} onList={list.itemIds} onToggle={(item, on) => void actions.setWish(item, on)} />
          </>
        )}
        <ArchivedNote count={archivedOnList.length} />
      </fieldset>

      {manage ? (
        // Brought by the share: it comes with what glides down to make room above it.
        <section className={cx('app-stack', manageCame && 'motion-unfold')} aria-labelledby="manage-title">
          <SectionHeader title={<span id="manage-title">Manage</span>} />
          <LinkManagement list={list} actions={actions} setConfirm={setConfirm} />
        </section>
      ) : null}

      <SiteGuide
        open={guide}
        onClose={() => setGuide(false)}
        onGo={(before) => {
          setGuide(false)
          void run('publish', () => share(before), 'main')
        }}
      />
      <ConfirmSheets confirm={confirm} setConfirm={setConfirm} actions={actions} wishlist />
    </div>
  )
}

/** `#/list/main`: until the owner first acts here, a wishlist that is not stored yet (`draftMainList`). */
function MainListScreen() {
  const core = useCore()
  const main = useMainList()
  const [draft, setDraft] = useState<SharedList | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (main !== null || draft) return
    void draftMainList(core).then(setDraft, () => setFailed(true))
  }, [core, main, draft])
  const list = main ?? (main === null ? draft : null)
  return (
    <AppScreen area="lists" width="wide" title="Your wishlist" compactTitle back="#/lists" backLabel="Back to lists" busy={!list && !failed}>
      {list ? (
        <MainListEditor key={list.id} list={list} stored={list === main} />
      ) : failed ? (
        <EmptyState title="Could not open your wishlist." description="Please try again." />
      ) : (
        <Skeleton height={120} shape="tile" />
      )}
    </AppScreen>
  )
}

export function ListEditorScreen({ id }: { id?: string }) {
  const list = useSharedList(id === 'main' ? undefined : id)
  if (id === 'main' || (list && isMainList(list))) return <MainListScreen />
  if (id === undefined) {
    return (
      <AppScreen area="lists" title="New list" back="#/lists" backLabel="Back to lists">
        <NewListForm />
      </AppScreen>
    )
  }
  return (
    <AppScreen
      area="lists"
      width="wide"
      // Until the list has loaded, the name of the row that led here (so the title is never a placeholder on the way in).
      title={list ? list.name : ((list === undefined ? rememberedTitle(`/list/${id}`) : undefined) ?? 'List')}
      occasion={list?.name}
      compactTitle
      intro={list?.eventDate ? <p>{formatEventWhen(list.eventDate)}</p> : null}
      back="#/lists"
      backLabel="Back to lists"
      busy={list === undefined}
    >
      {list === undefined ? (
        <Skeleton height={120} shape="tile" />
      ) : list === null || isMainList(list) ? (
        <EmptyState
          title={<TwoTone muted="Not found." bright="This list is not on this device." />}
          description="It may be deleted, or made on another device."
          action={
            <LinkButton href="#/lists" variant="secondary">
              Go to lists
            </LinkButton>
          }
        />
      ) : (
        <ListEditor key={list.id} list={list} />
      )}
    </AppScreen>
  )
}

export default ListEditorScreen
