import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { ChevronDown, Link2Off, ListPlus, RefreshCw, Send, Trash2, X } from 'lucide-react'
import { useLocation } from 'wouter'
import { rememberedTitle } from '../../layout/motionLocation.ts'
import { Button, Chip, EmptyState, IconButton, LinkButton, SectionHeader, Skeleton, TextField, TwoTone, cx } from '../../../ui/index.ts'
import { BottomSheet } from '../../../ui/components/BottomSheet.tsx'
import { Switch } from '../../../ui/components/Switch.tsx'
import { TextArea } from '../../../ui/components/TextArea.tsx'
import { Checkbox } from '../../../ui/components/Checkbox.tsx'
import { SegmentedControl } from '../../../ui/components/SegmentedControl.tsx'
import { focusReplacement } from '../../../ui/focusReplacement.ts'
import { useFocusAfterShare } from './useFocusAfterShare.ts'
import { focusFirstError } from '../../lib/focusFirstError.ts'
import { useFollowMotion } from '../../../ui/followMotion.ts'
import { Unfold } from '../../../ui/components/Unfold.tsx'
import {
  buildShareLink,
  createSharedList,
  deleteSharedList,
  draftMainList,
  ensureMainList,
  highlightIdFor,
  isHippoError,
  isMainList,
  LIMITS,
  publishList,
  repairOwnerList,
  syncList,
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
import { useNotify } from '../../core/notify.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { shareBaseUrl } from '../../lib/site-address.ts'
import { dismissSiteGuide, needsSiteSetup } from '../../lib/site-reach.ts'
import { formatEventWhen, plural } from '../../lib/format.ts'
import { FrontPageSwitch } from '../../owner/OwnerSettings.tsx'
import { useEditorActions, syncAfterChange, type Actions, type GuideFor } from './useEditorActions.ts'
import { sendOn, useManageShown, useOldLinkOn, useShownStatus, useStopUnsent } from './linkStatus.ts'
import { BusyLabel, LinkState, SyncStatus } from './LinkState.tsx'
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
  // (The example is in the line under the field, which stays.)
  if (!d.name.trim()) e.name = 'Give the list a name.'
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
        // The example is a line under the field, which wraps at any text size. As a placeholder
        // it is cut in the middle at 200% text on a phone.
        hint="For example, Birthday 2027"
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
      focusFirstError('.list-form')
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

type Confirm = 'unpublish' | 'rotate' | 'delete' | null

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

function ConfirmSheets({
  confirm,
  setConfirm,
  actions,
  onDelete,
  linkOut = false,
  wishlist = false,
}: {
  confirm: Confirm
  setConfirm: (c: Confirm) => void
  actions: Actions
  onDelete?: () => void
  /** The list has a link of its own that a sync server has: deleting the list stops that link. */
  linkOut?: boolean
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
          description={`${linkOut ? 'Its own link stops working and the list is deleted.' : 'The list is deleted.'} Its wishes stay in your wishlist.`}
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

/** Stop sharing and a new link, for a link that was shared. */
function LinkManagement({ list, actions, setConfirm, entering = false }: { list: SharedList; actions: Actions; setConfirm: (c: Confirm) => void; entering?: boolean }) {
  // As the link's own part shows it: the buttons come with the link, not while it is being sent,
  // and "Stop sharing" stays, busy, until the stop has been sent.
  const status = useShownStatus(list, actions)
  const send = sendOn(list, actions)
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
        <Button variant="secondary" fullWidth icon={<Link2Off />} onClick={() => setConfirm('unpublish')} loading={send === 'unpublish'}>
          <BusyLabel busy={send === 'unpublish'}>Stop sharing</BusyLabel>
        </Button>
      </Unfold>
      <Button key="new" variant="secondary" fullWidth icon={<RefreshCw />} onClick={() => setConfirm('rotate')} loading={send === 'rotate'}>
        <BusyLabel busy={send === 'rotate'}>Make a new link</BusyLabel>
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

function ListEditor({ list, onDeleted }: { list: SharedList; onDeleted: (list: SharedList) => void }) {
  const core = useCore()
  const notify = useNotify()
  const [, navigate] = useLocation()
  const actions = useEditorActions(list)
  const { run, change } = actions
  const main = useMainList()
  const place = useListPlaceInWishlist(list.id)
  const { active, archivedOnList } = useActiveItems(list)
  useRepairOnOpen(list)
  // (A new link that no server has yet, while the one friends hold still opens the list.)
  const oldLinkOn = useOldLinkOn(list)
  // A stop that no sync server has taken: the link still opens the list.
  const stopUnsent = useStopUnsent(list, list.status, actions)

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
    if (Object.keys(errs).length > 0) return focusFirstError('.list-form')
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
  const sharingMain = actions.sendOf('main') === 'publish'
  // While the wishlist waits for the servers, the retry in the background keeps a steady short
  // pace, also where no part of this page says that it waits: its part may be folded away (a
  // list just taken off the wishlist is still shown to friends until that change is sent).
  const wishlistWaits = main?.syncPending === true || main?.linkPending === true
  useEffect(() => (wishlistWaits ? hurrySyncRetry() : undefined), [wishlistWaits])
  const mainNow = main === undefined ? undefined : (main?.status ?? 'draft')
  const [mainSettled, setMainSettled] = useState(mainNow)
  if (!sharingMain && mainSettled !== mainNow) setMainSettled(mainNow)
  const mainStatus = sharingMain ? mainSettled : mainNow

  const wishlistArea = useRef<HTMLElement>(null)
  // What "Show on your wishlist" brings: a part of its own inside the section, so that it can
  // unfold and fold away as one.
  const wishlistPart = useRef<HTMLDivElement>(null)
  const ownArea = useRef<HTMLDivElement>(null)
  const watchWishlist = useFocusAfterShare(wishlistArea, actions.sendOf('main'), main?.status === 'published', main?.linkPending === true)
  const watchOwn = useFocusAfterShare(ownArea, actions.sendOf('own'), list.status === 'published', list.linkPending === true)

  const shareInWishlist = async (before = '') => actions.sharedNotice(await watchWishlist(() => shareWishlist(core)), before)
  const shareOwn = async (before = '') => actions.sharedNotice(await watchOwn(() => publishList(core, list.id)), before)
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

  // Whether a link of this list still opens it: what the question before the delete says of the
  // link, and whether anything is said of the link after it. A link that is out, an old link
  // that is still on while a new one waits, or a stop that no sync server has taken yet.
  const linkNamed = (list.status === 'published' && (!list.linkPending || oldLinkOn)) || stopUnsent
  const remove = () =>
    run('delete', async () => {
      setConfirm(null)
      // The sheet said the link stops working. Where it has not stopped yet, that is said too,
      // when it is known: a send of the cut-off that no sync server took (refused, not reached,
      // or given up after the transport's 8.5 seconds). No clock of this page's own decides it:
      // the cut-off is several sends in a row, and a slow connection that answers each of them
      // is told nothing that would have to be taken back, however long all of them take. The
      // words give no reason (the servers may be slow, away or silent), and are true of each.
      // (A list whose link never reached a sync server has no cut-off to send here, so nothing
      // is said of a link: nobody has it, and the sheet did not speak of one. Nor is anything
      // said of the link of a list whose stop the servers took: `linkNamed`.)
      let said = false
      // (Offline the reason is known, and is given as everywhere on this page.)
      const offline = navigator.onLine === false
      const notYet = () => {
        if (said) return
        said = true
        notify(offline ? `Deleted ${list.name}. Its link stops working once you are back online.` : `Deleted ${list.name}. Its link has not stopped yet. Hippo keeps trying.`)
      }
      const r = await deleteSharedList(core, list.id, {
        // The page leaves when the list is off this device. The cut-off of its link is answered
        // by the sync servers later (after seconds on a slow connection), and the page would
        // have no list to show until then.
        removed: () => {
          onDeleted(list)
          // A new link that waits keeps the link before it on, and that one is cut off only
          // after the new link is out: this is known now, so it is not said as a correction.
          // So is a device that says it is offline (the cut-off cannot go out now), and a stop
          // that no sync server has taken (the page said so a moment ago, and the cut-off is
          // that stop sent again).
          if (linkNamed && (offline || stopUnsent || (list.linkPending === true && oldLinkOn))) notYet()
          else notify(`Deleted ${list.name}. Wishes stay in your wishlist.`)
          navigate('/lists')
        },
        sent: (ok) => {
          if (!ok && linkNamed) notYet()
        },
      })
      if (r.wishlistPending) void syncAfterChange(core, list.id).then((rs) => rs.every((x) => x.ok) || nudgeSyncRetry())
      // (A cut-off that is not through: each send that failed was said as it did, or it was
      // known at the press. The retry in the background takes it from here.)
      if (r.cutOff !== null && !r.cutOff.ok) nudgeSyncRetry()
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
  const showOnWishlist = (on: boolean) => {
    const turn = ++offTurn.current
    setTakingOff(!on)
    // A change that could not be stored: the part is back, with the switch.
    // The part folds or unfolds with the press, and what follows moves once, for that: what
    // the part said of the wishlist's link is over with the press (`change`, `closes`).
    void change({ inWishlist: on }, on ? 'On your wishlist.' : 'Off your wishlist.', { closes: 'main' }).then(() => offTurn.current === turn && setTakingOff(false))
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
        {/* What is said of a send of the wishlist's link where its part is not on the page. */}
        {!wishlistLinkShown && main ? <SyncStatus list={main} actions={actions} area={wishlistArea} /> : null}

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
        <Button variant="danger" fullWidth icon={<Trash2 />} onClick={() => setConfirm('delete')} loading={actions.sendOf(null) === 'delete'}>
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
      <ConfirmSheets confirm={confirm} setConfirm={setConfirm} actions={actions} onDelete={() => void remove()} linkOut={linkNamed} />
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
  const { run, change } = actions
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
  const watchShare = useFocusAfterShare(area, actions.sendOf('main'), list.status === 'published', list.linkPending === true)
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
  const share = async (before = '') => actions.sharedNotice(await watchShare(async () => publishList(core, ensure ? (await ensure()).id : list.id)), before)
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
  const stored = useSharedList(id === 'main' ? undefined : id)
  // A list that was deleted on this page a moment ago is shown as it was until the page has left:
  // "Not found" is for a list this device never had, or one deleted elsewhere.
  const [deleted, setDeleted] = useState<SharedList | null>(null)
  const list = stored === null && deleted !== null && deleted.id === id ? deleted : stored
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
        <ListEditor key={list.id} list={list} onDeleted={setDeleted} />
      )}
    </AppScreen>
  )
}

export default ListEditorScreen

