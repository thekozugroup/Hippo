import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { CloudOff, Copy, Link2Off, ListPlus, RefreshCw, Send, Share2, Trash2, X } from 'lucide-react'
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
  rotateList,
  stopStaysUnsent,
  syncList,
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
import { useBrowserOnline } from '../../lib/useBrowserOnline.ts'
import { useNotify, type NotifyOptions } from '../../core/notify.ts'
import { useCopied } from '../../lib/copied.ts'
import { requestPersistentStorage } from '../../core/storage.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { shareBaseUrl } from '../../lib/site-address.ts'
import { SiteReachNote } from '../../lib/SiteReach.tsx'
import { dismissSiteGuide, needsSiteSetup } from '../../lib/site-reach.ts'
import { canShareSheet, shareSheet } from '../../native/index.ts'
import { formatEventWhen, plural, summariseSync, type SyncSummary } from '../../lib/format.ts'
import { SyncFeedback, type FeedbackKind } from './SyncFeedback.tsx'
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
  useEffect(() => {
    const before = was.current
    was.current = gone
    if (before || !gone) return
    const until = performance.now() + 1000
    let id = 0
    const tick = () => {
      // The sheet that asked first is still closing: focus cannot leave it yet. And once it has
      // closed it hands focus back to the button that opened it, which is gone, so focus lands
      // on the page's heading, a frame before or after this: it is watched for that long, and
      // taken from the heading whenever it is there. (Focus the person has put somewhere is not
      // free, and is left alone.)
      if (!document.querySelector('dialog[open]')) focusReplacement(area.current?.querySelector<HTMLElement>(selector))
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
type GuideFor = 'own' | 'wishlist' | null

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
  const partOf = (id: string): LinkPart => (id === list.id && !isMainList(list) ? 'own' : 'main')
  // A send may end after the page was left. What it has to say is then shown on whatever screen
  // is there, as a toast that names the list it is about.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const say = (words: string, options?: NotifyOptions) => (here.current ? notify(words, options) : notify(`${isMainList(list) ? 'Your wishlist' : list.name}: ${words}`))
  const setSummary = (s: SyncSummary, kind: FeedbackKind = 'sent', part: LinkPart | null = null) => {
    setSummaryState(s)
    setFeedbackKind(kind)
    setAbout(part)
  }

  const failed = (e: unknown) => {
    const capped = isHippoError(e, 'too-many-added') ? `You can add up to ${LIMITS.ruleIds} wishes by hand.` : isHippoError(e, 'too-many-left-out') ? `You can leave out up to ${LIMITS.ruleIds} wishes.` : null
    say(capped ?? 'Something went wrong. Your change is saved here; try again soon.')
  }

  // The sends of a link so far, and whether one is under way now.
  const sends = useRef({ turn: 0, running: false })
  /** An action on a link (share, try again, stop, a new link) or deleting the list: one at a time. */
  const run = async (label: string, fn: () => Promise<void>, part: LinkPart | null = null) => {
    if (sends.current.running) {
      // Only the pressed button is busy, so a press on another link's button meanwhile is
      // answered in words.
      notify('Still sending. Try again in a moment.')
      return
    }
    sends.current = { turn: sends.current.turn + 1, running: true }
    setBusy(label)
    // A new send of a link, or its end: what the last one said is over, also if this one never
    // answers. The page does not go on saying "Sent." of a link that is being replaced, and a
    // toast about the last one goes too.
    setLinkSent(null)
    // (Not "Sharing stopped." under "Share again", nor what is said under a link that is being
    // stopped: each stays true until the send is over, and what the send brings takes its place
    // then, in one change, so what follows does not move up and down again.)
    // (Only what was said of this same link: a result of another one is not carried over to it.)
    if (!(keepsResult(label, feedbackKind) && about === part)) setSummaryState(null)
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
  const update = async (fn: (shown: () => boolean) => Promise<void>) => {
    const { turn, running } = sends.current
    const shown = () => !running && sends.current.turn === turn
    setUpdates((n) => n + 1)
    try {
      await fn(shown)
    } catch (e) {
      failed(e)
    } finally {
      setUpdates((n) => n - 1)
    }
  }

  /**
   * Whether the lists of these sends are with the servers now. A send that got no answer may
   * have been overtaken by the retry in the background, which got the same events through: then
   * there is nothing left waiting, and its "not sent" is not shown (it would be taken away again
   * a moment later). Shows the result where `shown` allows it. Returns whether all is sent.
   */
  const showSent = async (reports: SyncReport[], shown: () => boolean = () => true, kind: FeedbackKind = 'sent', part: LinkPart | null = null): Promise<boolean> => {
    const said = reports.every((r) => r.ok)
    const lists = said ? [] : await core.db.sharedLists.bulkGet(reports.map((r) => r.listId))
    const ok = said || lists.every((l) => l !== undefined && !l.syncPending && !l.linkPending)
    if (shown() && (said || !ok)) setSummary(summariseSync(reports), kind, part)
    return ok
  }
  /** After "Saved." for a change that no server has yet. */
  const notSentWords = () => (navigator.onLine === false ? 'Friends see the change once you are back online.' : 'Not sent to friends yet. Hippo keeps trying.')
  // What is said after "not yet": the page says the same where the link is, in more words.
  const trying = () => (navigator.onLine === false ? 'Hippo tries again when you are back online.' : 'Hippo keeps trying.')

  const change = (patch: SharedListPatch, message?: string) =>
    update(async (shown) => {
      const id = ensure ? (await ensure()).id : list.id
      await updateSharedList(core, id, patch)
      const reports = await syncAfterChange(core, id)
      if (reports.length === 0) {
        if (message) say(message)
        return
      }
      const ok = await showSent(reports, shown)
      if (!ok) nudgeSyncRetry()
      const words = !ok ? `${message ?? 'Saved.'} ${notSentWords()}` : message ? `${message} Friends will see the update.` : 'Updated for friends.'
      // A link's send was under way meanwhile: what is said of the link stays on the page, and
      // its toast is not replaced by this one a moment later. The change's words are only said.
      say(words, shown() ? undefined : { quiet: true })
    })

  /** Puts a wish on the list or takes it off (picks, or added and left out for a list with a rule). */
  const setWish = (item: Item, on: boolean) =>
    update(async (shown) => {
      const id = ensure ? (await ensure()).id : list.id
      await (on ? addWishToList(core, id, item.id) : removeWishFromList(core, id, item.id))
      const reports = await syncAfterChange(core, id)
      if (reports.length > 0 && !(await showSent(reports, shown))) nudgeSyncRetry()
      // The wish's own control shows the change; the words are for screen readers.
      if (isMainList(list)) notify(on ? `${item.title} is back on your wishlist.` : `${item.title} left out of your wishlist.`, { quiet: true })
      else notify(on ? `${item.title} added to the list.` : `${item.title} taken off the list.`, { quiet: true })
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
  const answeredAt = (part: LinkPart, words: string) => (here.current ? setAnswer({ part, words }) : say(words))
  const given = useRef<LinkAnswer | null>(null)
  const giveAnswer = useCallback(
    (a: LinkAnswer, seen: boolean) => {
      if (given.current === a) return
      given.current = a
      setAnswer((now) => (now === a ? null : now))
      notify(a.words, seen ? { quiet: true, replace: true } : undefined)
    },
    [notify],
  )
  const sharedNotice = async (r: SyncReport, before = '') => {
    const ok = await showSent([r], undefined, 'sent', partOf(r.listId))
    setLinkSent({ id: r.listId, ok })
    void requestPersistentStorage()
    if (!ok) nudgeSyncRetry()
    // `before` is a toast of this same press (the site that was just connected): it stays.
    if (before) notify(before)
    if (ok && !before) answered('Shared. Copy the link and send it.')
    else say(ok ? 'Shared. Copy the link and send it.' : `Not shared yet. ${trying()}`, { quiet: true })
  }

  const retry = (target: string) =>
    run(
      'retry',
      async () => {
        // Only what still waits: the retry in the background may have sent it a moment ago.
        const r = await syncList(core, target, { pendingOnly: true })
        const result = summariseSync([r])
        setLinkSent({ id: r.listId, ok: r.ok })
        if (!r.ok) {
          // The page goes on saying "Not shared yet" (or that the new link is not sent); the
          // press is answered here.
          nudgeSyncRetry()
          say((await oldLinkStaysOn(core.db, target)) ? `New link still not sent. ${trying()}` : `Still not shared. ${trying()}`)
        } else if (result.empty) {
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
        const r = await unpublishList(core, list.id)
        if (!r.ok) nudgeSyncRetry()
        // No server has the stop: friends still open the list, and the page says so where the
        // link was ("Sharing not stopped yet", with "Try again"). That is its result.
        if (await stopStaysUnsent(core.db, list.id)) {
          setSummaryState(null)
          answeredAt(partOf(list.id), `Sharing not stopped yet. ${trying()}`)
          return
        }
        setSummary(summariseSync([r]), 'stopped', partOf(list.id))
        answeredAt(partOf(list.id), 'Sharing stopped.')
      },
      partOf(list.id),
    )

  /** "Try again" for a stop that no server has taken. */
  const retryStop = () =>
    run(
      'retry',
      async () => {
        const r = await resendUnpublished(core, list.id)
        if (await stopStaysUnsent(core.db, list.id)) {
          nudgeSyncRetry()
          say(`Sharing still not stopped. ${trying()}`)
          return
        }
        setSummary(summariseSync([r]), 'stopped', partOf(list.id))
        answered('Sharing stopped.')
      },
      partOf(list.id),
    )

  const rotate = () =>
    run(
      'rotate',
      async () => {
        const r = await rotateList(core, list.id)
        setSummary(summariseSync([r.published, r.unpublishedOld]), 'rotated', partOf(list.id))
        setLinkSent({ id: r.published.listId, ok: r.published.ok })
        if (!r.published.ok || !r.unpublishedOld.ok) nudgeSyncRetry()
        if (!r.published.ok) answeredAt(partOf(list.id), `New link not sent yet. ${trying()}`)
        else if (r.unpublishedOld.ok) answeredAt(partOf(list.id), 'New link ready. The old link no longer works.')
        // The page says the new link is sent; that the old one still opens is said here.
        else say('New link ready. The old link stops working once Hippo reaches the sync servers.')
      },
      partOf(list.id),
    )

  return { busy, updating: updates > 0, summary, feedbackKind, linkSent, about, answer, giveAnswer, run, change, setWish, sharedNotice, retry, retryStop, unpublish, rotate }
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
  return <LabelSwap from={children} to="Still sending…" swapped={slow} />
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

/** How long the words about a new link that went out by itself wait for the old link's end. */
const OLD_LINK_WORDS_MS = 3000

/** What a link's part waits for, when a warning stands in its place. */
type Waits = 'share' | 'new-link' | 'stop' | null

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
  const online = useBrowserOnline()
  // A change is usually sent within a moment: the line is for a wait, not for every change.
  const waiting = useHeld(list.syncPending === true && busy === null && !actions.updating, SYNC_NOTE_MS)
  const status = useShownStatus(list, busy)
  // The same for a link that waits for a server.
  const linkPending = linkWaits(list, actions)
  const shared = status === 'published' && !linkPending
  // What is said of a send of this link is said here, with the link, and nowhere else on the page.
  const part: LinkPart = isMainList(list) ? 'main' : 'own'
  const mine = actions.about === part
  const taken = linkTaken(list, actions)
  const warned = !shared && status === 'published'
  const oldOn = useOldLinkOn(list)
  const oldLinkOn = oldOn && warned
  const stopUnsent = useStopUnsent(list, status)
  // While this page shows something that waits for the servers, the retry in the background
  // keeps a steady short pace: the person is watching for it.
  const pageWaits = list.syncPending === true || list.linkPending === true || oldOn
  useEffect(() => (pageWaits ? hurrySyncRetry() : undefined), [pageWaits])
  // A warning that the retry in the background has made untrue: the link's box (or "Share
  // again", for a stop) takes its place, the words are said, a toast that still says "not sent"
  // goes, and focus that was on "Try again" goes to what stands there now. (A send from this
  // page says its own words: "Try again" that finds the list sent meanwhile answers for itself.)
  const waits: Waits = warned ? (oldLinkOn ? 'new-link' : 'share') : stopUnsent ? 'stop' : null
  const waited = useRef(waits)
  const retryHadFocus = useRef(false)
  // What is still to be said of the old link after a new one went out by itself.
  const newLinkSaid = useRef<{ state: 'no' | 'waiting' | 'on'; timer: number }>({ state: 'no', timer: 0 })
  useEffect(() => {
    const was = waited.current
    waited.current = waits
    if (was === null || waits !== null || status !== (was === 'stop' ? 'unpublished' : 'published')) return
    if (retryHadFocus.current) {
      retryHadFocus.current = false
      window.requestAnimationFrame(() => focusReplacement(area.current?.querySelector<HTMLElement>(was === 'stop' ? '[data-share-start]' : '[data-share-copy]')))
    }
    if (busy !== null || taken) return
    if (was === 'new-link' && oldOn) {
      // The new link is out, and the event that ends the old one usually follows within a
      // moment (the same pass sends it): what is said of the old link waits for that, so that
      // "stops working once…" is not said of a link that is cut off a blink later.
      const n = newLinkSaid.current
      notify('', { quiet: true, replace: true })
      n.state = 'waiting'
      n.timer = window.setTimeout(() => {
        n.state = 'on'
        notify('New link ready. The old link stops working once Hippo reaches the sync servers.', { quiet: true })
      }, OLD_LINK_WORDS_MS)
      return
    }
    notify(was === 'stop' ? 'Sharing stopped.' : was === 'share' ? 'Shared. Copy the link and send it.' : 'New link ready. The old link no longer works.', { quiet: true, replace: true })
  }, [waits, status, busy, taken, oldOn, notify, area])
  useEffect(() => {
    const n = newLinkSaid.current
    if (n.state === 'no' || oldOn) return
    window.clearTimeout(n.timer)
    notify(n.state === 'waiting' ? 'New link ready. The old link no longer works.' : 'The old link no longer works.', { quiet: true })
    n.state = 'no'
  }, [oldOn, notify])
  useEffect(() => {
    const n = newLinkSaid.current
    return () => window.clearTimeout(n.timer)
  }, [])
  const retryFocus = {
    onFocus: () => {
      retryHadFocus.current = true
    },
    // (Not when the button goes away with focus on it, or the window loses focus.)
    onBlur: (e: { currentTarget: HTMLElement }) => {
      if (e.currentTarget.isConnected && document.hasFocus()) retryHadFocus.current = false
    },
  }
  // Two links on one page each have a "Try again": each is named for its link.
  const retryName = label ? `Try again: ${label.charAt(0).toLowerCase()}${label.slice(1)}` : undefined
  useFocusOnReplaced(area, status === 'unpublished' && (busy === 'unpublish' || (mine && actions.feedbackKind === 'stopped') || stopUnsent), '[data-share-start], [data-share-retry]')
  useFocusOnReplaced(area, linkPending && busy === null && mine && actions.feedbackKind === 'rotated', '[data-share-retry]')
  const said = <SendStatus list={list} actions={actions} mine={mine} part={part} />
  // A warning or a link's box that was there when the page opened is not revealed; one that
  // comes later is.
  const [warnCame, setWarnCame] = useState(arrived || !warned)
  if (!warned && !warnCame) setWarnCame(true)
  const [boxCame, setBoxCame] = useState(arrived || !shared)
  if (!shared && !boxCame) setBoxCame(true)
  const [stopCame, setStopCame] = useState(false)
  if (!stopUnsent && !stopCame && status !== 'unpublished') setStopCame(true)
  // A press made elsewhere on the page whose result is here: in the commit that shows it, is it
  // in view? (`answeredAt`.)
  const { answer, giveAnswer } = actions
  const answerLate = useRef(0)
  // (After every commit while an answer waits: the result can be drawn a commit after the answer
  // is known, when the list is read again. Once given, the answer is no longer `answer`.)
  useLayoutEffect(() => {
    if (answer?.part !== part) return
    window.clearTimeout(answerLate.current)
    const box = area.current?.querySelector(`[data-link-result="${part}"]`)?.getBoundingClientRect()
    if (box === undefined) {
      // Not drawn yet. The words wait for it a short while, and are shown if it does not come.
      answerLate.current = window.setTimeout(() => giveAnswer(answer, false), ANSWER_DRAWN_MS)
      return
    }
    giveAnswer(answer, box.top >= 0 && box.bottom <= window.innerHeight)
  })
  useEffect(() => () => window.clearTimeout(answerLate.current), [])
  // A result that comes with the link's box (a first share, sharing again) is revealed with it,
  // as one part: two parts unfolding one under the other would let what follows glide down
  // through the lower one. A result that comes to a box already there unfolds by itself.
  const [boxed, setBoxed] = useState({ shared, with: shared ? null : actions.summary })
  if (boxed.shared !== shared) setBoxed({ shared, with: shared ? actions.summary : null })
  const together = actions.summary !== null && actions.summary === boxed.with
  // What the press brought (the link's box in place of the button, the result under it) unfolds;
  // what follows glides to make room in step with it, and does not jump. The same when the
  // link's box comes later by itself, after a send that was tried again.
  useFollowMotion(area, `${status} ${linkPending} ${stopUnsent} ${sendStage(list, actions, mine)}`)
  if (stopUnsent) {
    // The stop is saved here and no server has it: the link still opens the list. That is said
    // in place of "Sharing is stopped", with the one thing to do about it.
    return (
      <div key="stop-waits" className={cx('app-stack', stopCame && 'motion-unfold')}>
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
    return (
      <>
        <p className="app-note">{status === 'draft' ? draftNote : 'Sharing is stopped. People with the link see it is no longer shared.'}</p>
        <Button key="start" variant="primary" fullWidth icon={<Send />} loading={busy === 'publish' && mine} onClick={onShare} data-share-start="">
          <BusyLabel busy={busy === 'publish' && mine}>{status === 'draft' ? shareLabel : 'Share again'}</BusyLabel>
        </Button>
        {said}
      </>
    )
  }
  if (!shared) {
    // "Not shared yet" is this link's result: no second banner says "not sent" beside it. It is
    // one part, revealed as one when a press on this page brought it (a share or a new link that
    // no server took), like the link's box.
    return (
      <div key="waits" className={cx('app-stack', warnCame && 'motion-unfold')}>
        <div className="app-banner app-banner--warn" data-link-result={part}>
          <CloudOff aria-hidden="true" />
          <div className="app-banner__body">
            <p className="app-banner__title">{oldLinkOn ? 'New link not sent yet' : 'Not shared yet'}</p>
            <p>
              {oldLinkOn
                ? online
                  ? `${NOT_HEARD} Until it has, the old link stays on.`
                  : 'You are offline. Hippo sends the new link when you are back online. Until then, the old link stays on.'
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
        <SendStatus list={list} actions={actions} mine={mine} part={part} together={together} />
      </div>
      {waiting ? (
        <p className="app-note" role="status">
          Some changes have not reached friends yet. {online ? 'Hippo keeps trying.' : 'Hippo sends them when you are back online.'}
        </p>
      ) : null}
    </>
  )
}

/** A "not sent yet" result goes away once the background retry has sent everything. */
function resultShown(list: SharedList, summary: SyncSummary | null): summary is SyncSummary {
  return summary !== null && !(summary.accepted === 0 && !summary.empty && !list.syncPending && !list.linkPending)
}

/** What `SendStatus` shows of a send: nothing, that it is going on, or its result. */
function sendStage(list: SharedList, actions: Actions, mine: boolean): 'none' | 'rotating' | 'result' {
  if (!mine) return 'none'
  if (actions.busy === 'rotate') return 'rotating'
  return resultShown(list, actions.summary) ? 'result' : 'none'
}

/**
 * What is said of a send of a link, where that link is: that a new link is being sent (the box
 * shows it already, and no server has it yet), that a send is taking long, and then its result.
 * `warned`: "Not shared yet" is on the page for this link, and is its result. `together`: the
 * result came with the link's box, and is revealed as part of it. `part`: the link it speaks of.
 */
function SendStatus({ list, actions, mine, part, warned = false, together = false }: { list: SharedList; actions: Actions; mine: boolean; part?: LinkPart; warned?: boolean; together?: boolean }) {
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
  // The result is said when the send is over, in the render that shows what it brought. Until
  // then "Sharing stopped." stays under a "Share again" that is being sent (see `run`).
  if (sending && !keepsResult(busy, feedbackKind)) return null
  return !warned && resultShown(list, summary) ? <SyncFeedback summary={summary} kind={feedbackKind} unfold={!together} part={part} /> : null
}

/**
 * The page's status line: a change to the list being sent, and its result. `sends`: also what is
 * said of a send of a link, where the page shows no part for that link to say it in.
 */
function SyncStatus({ list, actions, sends = false }: { list: SharedList; actions: Actions; sends?: boolean }) {
  return (
    <>
      {actions.updating ? (
        <p className="app-note" role="status">
          Updating…
        </p>
      ) : null}
      <SendStatus list={list} actions={actions} mine={actions.about === null || sends} {...(sends ? { part: 'main' as const } : {})} />
    </>
  )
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
    ;(next ?? area.current?.querySelector<HTMLElement>('[data-choose-wishes]'))?.focus()
  }, [rows, area])
  return (item) => {
    const i = rows.findIndex((r) => r.id === item.id)
    after.current = { gone: item.id, next: (rows[i + 1] ?? rows[i - 1])?.id }
  }
}

/** The wishes a list has now, each with a way to take it off. */
function OnListRows({ items, outOfWishlist, onRemove }: { items: Item[]; outOfWishlist: ReadonlySet<string>; onRemove: (item: Item) => void }) {
  return (
    <ul className="list-picker">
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
        <h2 className="app-section-title">{`Wishes on this list (${onList.length})`}</h2>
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
  const wishlistSaidHere = actions.about === 'main' && !wishlistLinkShown
  // The link's part comes into the page already in its state: what follows glides for it here.
  useFollowMotion(wishlistArea, `${mainStatus} ${wishlistLinkShown}`)

  return (
    <div className="app-sheet list-editor">
      <section className="app-stack list-editor__share" aria-labelledby="share-title" ref={wishlistArea}>
        <h2 id="share-title" className="app-section-title">
          Sharing
        </h2>
        <Switch
          label="Show on your wishlist"
          description="Friends who open your wishlist can switch to this list."
          checked={list.inWishlist === true}
          onChange={(e) => void change({ inWishlist: e.target.checked }, e.target.checked ? 'On your wishlist.' : 'Off your wishlist.')}
        />
        {list.inWishlist ? (
          <>
            {main === undefined || place === undefined ? (
              <Skeleton height={48} shape="tile" />
            ) : main && mainStatus === 'published' ? (
              !wishlistLinkShown ? null : <LinkState
                list={main}
                actions={actions}
                link={wishlistLinkFor(main, list.id)}
                title={list.name}
                arrived={linkPartAtOpen === false}
                area={wishlistArea}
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
          </>
        ) : null}
        <SyncStatus list={wishlistSaidHere && main ? main : list} actions={actions} sends={wishlistSaidHere} />

        <details className="list-own" open={ownOpen} onToggle={(e) => setOwnOpen(e.currentTarget.open)}>
          <summary className="list-own__summary">Share on its own</summary>
          <div className="app-stack list-own__body" ref={ownArea}>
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
          </div>
        </details>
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
        <SyncStatus list={list} actions={actions} />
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
              <ul className="list-picker">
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
