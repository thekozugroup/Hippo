import { useEffect, useId, useRef, useState, useSyncExternalStore, type ClipboardEvent, type Dispatch, type FormEvent, type SetStateAction } from 'react'
import { Archive, ArchiveRestore, ChevronDown, Plus, Trash2, X } from 'lucide-react'
import { useLocation } from 'wouter'
import { Button, Chip, EmptyState, LinkButton, motionOff, Skeleton, TextField, Thumb, TwoTone } from '../../ui/index.ts'
import { BottomSheet } from '../../ui/components/BottomSheet.tsx'
import { MoneyField } from '../../ui/components/MoneyField.tsx'
import { Select } from '../../ui/components/Select.tsx'
import { Switch } from '../../ui/components/Switch.tsx'
import { TextArea } from '../../ui/components/TextArea.tsx'
import { SegmentedControl } from '../../ui/components/SegmentedControl.tsx'
import { Unfold } from '../../ui/components/Unfold.tsx'
import {
  addWishToList,
  archiveItem,
  createCategory,
  createItem,
  deleteItem,
  fillEmptyFields,
  findFirstHttpUrl,
  getLinkPreviewEnabled,
  getPageLookupEnabled,
  getSettings,
  guessTitleFromUrl,
  IMPORTANCE_LEVELS,
  isHippoError,
  isKnownCurrency,
  LIMITS,
  lookupLinkPreview,
  markSeen,
  stripTrackingParams,
  mergeItemEdit,
  removeWishFromList,
  unarchiveItem,
  type SharedList,
  type DraftItem,
  type Importance,
  type Item,
  type ItemPatch,
  type Money,
} from '../../core/index.ts'
import { captureEpoch, clearCaptureDraft, peekCaptureDraft, subscribeCapture } from '../core/capture.ts'
import { useCore } from '../core/context.ts'
import { useCategories, useItem, useSharedLists } from '../core/data.ts'
import { useNotify } from '../core/notify.ts'
import { requestPersistentStorage } from '../core/storage.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { CURRENCIES, IMPORTANCE_LABEL, moneyInputValue, parseMoneyInput, priceExample, safeUrl } from '../lib/format.ts'
import { clearFormDraft, readFormDraft, writeFormDraft } from '../lib/form-draft.ts'
import { markFresh } from '../lib/fresh-item.ts'
import { isNativeApp, lookupOnDevice } from '../native/index.ts'
import { useSiteRole, type SiteRole } from '../owner/site-owner.ts'
import { previewRequestUrl } from '../../core/services/link-preview.ts'
import { resyncItem, resyncLists } from '../lib/sync.ts'
import './ItemEditorScreen.css'

const CURRENCY_KEY = 'hippo:currency'

function defaultCurrency(): string {
  try {
    const c = localStorage.getItem(CURRENCY_KEY)
    if (c && isKnownCurrency(c)) return c
  } catch {
    // ignore
  }
  return 'USD'
}

function rememberCurrency(c: string): void {
  try {
    localStorage.setItem(CURRENCY_KEY, c)
  } catch {
    // ignore
  }
}

interface FormState {
  title: string
  url: string
  imageUrl: string
  price: string
  currency: string
  quantity: string
  importance: Importance
  notes: string
  categoryIds: string[]
  allowContributions: boolean
}

type Errors = Partial<Record<keyof FormState | 'form', string>>

function initialState(item: Item | null, draft: DraftItem | null): FormState {
  const currency = item?.price?.currency ?? draft?.price?.currency ?? defaultCurrency()
  return {
    title: item?.title ?? draft?.title ?? '',
    url: item?.url ?? draft?.url ?? '',
    imageUrl: item?.imageUrl ?? draft?.imageUrl ?? '',
    price: moneyInputValue(item?.price ?? draft?.price),
    currency,
    quantity: String(item?.quantity ?? 1),
    importance: item?.importance ?? 'want',
    notes: item?.notes ?? draft?.notes ?? '',
    categoryIds: item?.categoryIds ?? [],
    allowContributions: item?.allowContributions ?? false,
  }
}

/** Whether a field under "More details" has a value (then the section opens by itself). */
function hasMoreDetails(f: FormState): boolean {
  return f.quantity.trim() !== '1' || f.allowContributions || f.notes.trim() !== '' || f.imageUrl.trim() !== ''
}

function isWebAddress(s: string): boolean {
  return safeUrl(s) !== undefined
}

function validate(f: FormState): { errors: Errors; price: Money | null; quantity: number } {
  const errors: Errors = {}
  if (!f.title.trim()) errors.title = 'Give this wish a name.'
  if (f.url.trim() && !isWebAddress(f.url.trim())) errors.url = 'Use a web address that starts with https://'
  if (f.imageUrl.trim() && !isWebAddress(f.imageUrl.trim())) errors.imageUrl = 'Use an image address that starts with https://'
  const price = parseMoneyInput(f.price, f.currency)
  if (price === undefined) errors.price = `Enter a price like ${priceExample(f.currency)}, or leave it empty.`
  const quantity = Number(f.quantity)
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > LIMITS.quantity) errors.quantity = `Enter a whole number from 1 to ${LIMITS.quantity}.`
  if (f.allowContributions && !price) errors.allowContributions = 'Add a price so friends see what is still needed.'
  return { errors, price: price ?? null, quantity }
}

/** The form as an item patch (what saving would write), or null when it does not validate. */
function toPatch(f: FormState, categoryIds: readonly string[]): ItemPatch | null {
  const { errors, price, quantity } = validate(f)
  if (Object.keys(errors).length > 0) return null
  return {
    title: f.title.trim(),
    quantity,
    importance: f.importance,
    categoryIds: f.categoryIds.filter((id) => categoryIds.includes(id)),
    allowContributions: f.allowContributions,
    url: f.url.trim() || null,
    imageUrl: f.imageUrl.trim() || null,
    notes: f.notes.trim() || null,
    price,
  }
}

const FIELD_WORDS: Record<keyof ItemPatch, string> = {
  title: 'name',
  url: 'shop link',
  imageUrl: 'picture link',
  price: 'price',
  quantity: 'number wanted',
  importance: 'how much you want it',
  notes: 'notes',
  categoryIds: 'categories',
  allowContributions: 'chipping in',
}

function joinWords(words: string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** What a saved draft holds: the form, the form as it was loaded (to tell what this tab changed), and whether the currency was picked by hand. */
interface ItemDraft {
  form: FormState
  base: FormState
  currencyPicked: boolean
}

function isFormState(v: unknown): v is FormState {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  const str = (k: string) => typeof o[k] === 'string'
  return (
    ['title', 'url', 'imageUrl', 'price', 'currency', 'quantity', 'notes'].every(str) &&
    (IMPORTANCE_LEVELS as readonly unknown[]).includes(o.importance) &&
    Array.isArray(o.categoryIds) &&
    o.categoryIds.every((x) => typeof x === 'string') &&
    typeof o.allowContributions === 'boolean' &&
    isKnownCurrency(String(o.currency))
  )
}

function parseItemDraft(v: unknown): ItemDraft | null {
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (!isFormState(o.form) || !isFormState(o.base) || typeof o.currencyPicked !== 'boolean') return null
  return { form: o.form, base: o.base, currencyPicked: o.currencyPicked }
}

function draftKeyFor(item: Item | null): string {
  return item ? `item:${item.id}` : 'item:new'
}

/**
 * The first field with something to fix takes focus, and is brought into the window together
 * with the words under it that say what is wrong. Focus alone brings in the field's own box: on
 * a short window that leaves a red field at the bottom edge with its reason below the edge. So
 * the page is moved by the field's whole part (label, control and error), to the middle of the
 * window, unless all of it shows already (above a toast, where one is showing).
 */
function focusFirstError(): void {
  window.requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>('.item-form [aria-invalid="true"], .item-form .field__error')
    if (!el) return
    el.focus({ preventScroll: true })
    const part = el.closest<HTMLElement>('.field') ?? el
    const box = part.getBoundingClientRect()
    const toast = document.querySelector('.toast-region:not(.toast-region--inline)')?.getBoundingClientRect()
    const floor = toast !== undefined && toast.height > 0 ? toast.top : window.innerHeight
    if (box.top >= 0 && box.bottom <= floor) return
    part.scrollIntoView?.({ block: 'center', behavior: motionOff() ? 'instant' : 'smooth' })
  })
}

type LookupNote = { kind: 'pending' | 'done'; text: string } | { kind: 'off-hint' }
/** Where the latest lookup is, on the form as data-lookup (read by the Android emulator check). */
type LookupPhase = 'idle' | 'off' | 'pending' | 'filled' | 'nothing' | 'failed'

const OFF_HINT = 'For pictures, turn on Link lookup in Settings.'
const FAILURE_TEXT: Record<'rate-limited' | 'other', string> = {
  'rate-limited': 'No lookups left for now. Add the title and picture yourself.',
  other: 'Could not look up this link. Add the details yourself.',
}

/** Inside the Android app the page is read on the phone; on the owner's site, by the site itself. Either way a price can come with it. */
const DEVICE_TEXT = {
  pending: 'Reading the shop page\u2026',
  nothing: 'Nothing found on this page. Add the details yourself.',
  failed: 'Could not read this page. Add the details yourself.',
} as const
const SITE_TEXT = {
  pending: 'Looking up the name, picture and price\u2026',
  nothing: DEVICE_TEXT.nothing,
  failed: 'Could not look up this page. Add the details yourself.',
} as const

/** Words for what a lookup filled in. */
function filledText(patch: { title?: string; imageUrl?: string; price?: Money }): string {
  const parts = [patch.title ? 'title' : '', patch.imageUrl ? 'picture' : '', patch.price ? 'price' : ''].filter(Boolean)
  if (parts.length === 0) return ''
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
  return `Filled in the ${list}. Check before saving.`
}

/** Which lookup this form uses: the phone (app), the owner's own site (website with the function), or the opt-in Microlink. */
type LookupWay = 'device' | 'site' | 'microlink'

async function lookupWay(role: SiteRole | undefined): Promise<LookupWay> {
  if (isNativeApp()) return 'device'
  if (role === 'owner') {
    const { siteHasPreview } = await import('../owner/site-lookup.ts')
    if (await siteHasPreview()) return 'site'
  }
  return 'microlink'
}

/**
 * A typed link is looked up only when it is a complete public https address (a host with a dot and
 * a top-level name of letters, as the lookup itself would accept), and only after a pause.
 */
function isCompleteShopLink(text: string): boolean {
  const cleaned = previewRequestUrl(text)
  if (!cleaned) return false
  try {
    return /\.[a-z]{2,63}$/i.test(new URL(cleaned).hostname)
  } catch {
    return false
  }
}

/** A typed link is looked up once the person stops typing for this long. */
const TYPED_LINK_DELAY_MS = 900

/**
 * Link lookup for the wish form, automatic where Hippo can do it without a third party: inside the
 * Android app the phone reads the shop page itself (on unless turned off in Settings); on the
 * website, for the site's owner, the site's own function reads it (on unless turned off); anywhere
 * else it is the opt-in Microlink lookup. `start` is called for a link the person pasted, typed or
 * was handed (never for one read from a saved wish). The result fills only the name, picture and
 * price, and only those the person has not touched and that are still empty. A newer link, an edit
 * of the link field or leaving the screen cancels the lookup (its answer is dropped); nothing is
 * retried. With the lookup off nothing is sent, and a pasted link without a picture gets one quiet
 * hint, once per device.
 */
function useLinkLookup(f: FormState, setF: Dispatch<SetStateAction<FormState>>, prefilled: boolean, touched: { current: Set<'title' | 'imageUrl' | 'price'> }) {
  const core = useCore()
  const role = useSiteRole()
  const [note, setNote] = useState<LookupNote | undefined>()
  const [phase, setPhase] = useState<LookupPhase>('idle')
  const run = useRef<{ id: number; url: string | undefined; controller?: AbortController }>({ id: 0, url: undefined })
  // The answer may arrive after the person kept typing: merge into what the form holds then.
  const latest = useRef(f)
  useEffect(() => {
    latest.current = f
  })
  const roleRef = useRef(role)
  useEffect(() => {
    roleRef.current = role
  })

  const cancel = () => {
    run.current.controller?.abort()
    run.current = { id: run.current.id + 1, url: undefined }
    setNote(undefined)
    setPhase('idle')
  }

  const start = (url: string, now: FormState, pasted: boolean) => {
    const titleOpen = !touched.current.has('title') && (!now.title.trim() || now.title === guessTitleFromUrl(url))
    const imageOpen = !touched.current.has('imageUrl') && !now.imageUrl.trim()
    const priceOpen = !touched.current.has('price') && !now.price.trim()
    if (!titleOpen && !imageOpen && !priceOpen) return
    if (run.current.url === url) return // one lookup per link, never a retry
    const id = run.current.id + 1
    run.current.controller?.abort()
    const controller = new AbortController()
    run.current = { id, url, controller }
    setNote(undefined)
    void (async () => {
      const way = await lookupWay(roleRef.current)
      if (run.current.id !== id) return
      const site = way === 'site' ? await import('../owner/site-lookup.ts') : undefined
      // Microlink is asked only for the title or picture; the phone and the site also read a price.
      if (way === 'microlink' && !titleOpen && !imageOpen) return
      const on = way === 'device' ? await getPageLookupEnabled(core.db) : site ? await site.getSiteLookupEnabled(core.db) : await getLinkPreviewEnabled(core.db)
      if (run.current.id !== id) return
      // Turned off in Settings: nothing is fetched and nothing is said.
      if (!on) setPhase('off')
      if (!on && way !== 'microlink') return
      if (!on) {
        if (pasted && !now.imageUrl.trim()) {
          const seen = await getSettings(core.db).then((st) => st.seen.linkPreviewHint !== undefined, () => true)
          if (run.current.id !== id || seen) return
          setNote({ kind: 'off-hint' })
          void markSeen(core.db, 'linkPreviewHint', core.now()).catch(() => undefined)
        }
        return
      }
      const words = way === 'device' ? DEVICE_TEXT : way === 'site' ? SITE_TEXT : null
      setNote({ kind: 'pending', text: words ? words.pending : 'Looking up the title and picture\u2026' })
      setPhase('pending')
      const result =
        way === 'device'
          ? await lookupOnDevice(url, { db: core.db, signal: controller.signal })
          : site
            ? await site.lookupViaSite(url, { db: core.db, now: core.now, signal: controller.signal })
            : await lookupLinkPreview(url, { db: core.db, signal: controller.signal })
      if (run.current.id !== id || result.kind === 'cancelled') return
      setPhase(result.kind === 'found' ? 'filled' : result.kind === 'nothing-found' ? 'nothing' : result.kind === 'disabled' ? 'off' : 'failed')
      if (result.kind === 'found') {
        const prev = latest.current
        const typedPrice = parseMoneyInput(prev.price, prev.currency)
        const patch = fillEmptyFields(
          {
            // A field the person touched counts as filled, whatever it holds.
            title: touched.current.has('title') ? (prev.title.trim() || ' ') : prev.title === guessTitleFromUrl(url) ? '' : prev.title,
            imageUrl: touched.current.has('imageUrl') ? (prev.imageUrl.trim() || ' ') : prev.imageUrl.trim(),
            price: touched.current.has('price') || prev.price.trim() ? (typedPrice ?? { amount: 1, currency: prev.currency }) : undefined,
          },
          result.patch,
        )
        setF((cur) => ({
          ...cur,
          ...(patch.title ? { title: patch.title } : {}),
          ...(patch.imageUrl ? { imageUrl: patch.imageUrl } : {}),
          ...(patch.price ? { price: moneyInputValue(patch.price), currency: patch.price.currency } : {}),
        }))
        const filled = filledText(patch)
        setNote(filled ? { kind: 'done', text: filled } : undefined)
      } else if (result.kind === 'nothing-found') {
        setNote({ kind: 'done', text: words ? words.nothing : 'Nothing found for this link. Add the details yourself.' })
      } else if (result.kind === 'failed') {
        setNote({ kind: 'done', text: words ? words.failed : FAILURE_TEXT[result.reason === 'rate-limited' ? 'rate-limited' : 'other'] })
      } else {
        setNote(undefined)
      }
    })()
  }

  // A link handed over by the share target or a deep link is looked up once, on arrival.
  useEffect(() => {
    if (prefilled) start(f.url, f, false)
    return () => {
      run.current.controller?.abort()
      run.current = { id: run.current.id + 1, url: undefined }
    }
    // Once per mount: later changes to the form never start a lookup by themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // What the link field promises depends on what is really on here.
  const [available, setAvailable] = useState<{ way: LookupWay; on: boolean } | undefined>()
  useEffect(() => {
    let live = true
    void (async () => {
      const way = await lookupWay(role)
      const on =
        way === 'device'
          ? await getPageLookupEnabled(core.db)
          : way === 'site'
            ? await (await import('../owner/site-lookup.ts')).getSiteLookupEnabled(core.db)
            : await getLinkPreviewEnabled(core.db)
      if (live) setAvailable({ way, on })
    })()
    return () => {
      live = false
    }
  }, [core, role])
  const idleHint = !available
    ? 'Paste a link to the shop page.'
    : available.on
      ? available.way === 'microlink'
        ? 'Paste a link and Hippo fills in the name and picture.'
        : 'Paste a link and Hippo fills in the name, picture and price.'
      : available.way === 'device'
        ? 'Hippo suggests a name. For picture and price, turn on Shop pages in Settings.'
        : 'Hippo suggests a name. For a picture, turn on Link lookup in Settings.'
  const hint = note?.kind === 'off-hint' ? OFF_HINT : note?.text
  return { start, cancel, hint, idleHint, phase, pending: phase === 'pending' && note?.kind === 'pending' }
}

/** The lists I made, as toggles: which of them this wish is on. Changes apply at once. */
function ItemLists({ item, lists }: { item: Item; lists: SharedList[] }) {
  const core = useCore()
  const notify = useNotify()
  const [busy, setBusy] = useState(false)
  const toggle = async (list: SharedList, on: boolean) => {
    if (busy) return
    setBusy(true)
    try {
      await (on ? addWishToList(core, list.id, item.id) : removeWishFromList(core, list.id, item.id))
      // The list's control shows the change; the words are for screen readers.
      notify(on ? `Added to ${list.name}.` : `Taken off ${list.name}.`, { quiet: true })
      // The list, and the shared wishlist showing it, update for friends.
      const due = (await core.db.sharedLists.toArray()).filter((l) => l.status === 'published' && (l.id === list.id || l.syncPending === true))
      resyncLists(
        core,
        due.map((l) => l.id),
        notify,
      )
    } catch (e) {
      const capped = isHippoError(e, 'too-many-added') ? `You can add up to ${LIMITS.ruleIds} wishes by hand.` : isHippoError(e, 'too-many-left-out') ? `You can leave out up to ${LIMITS.ruleIds} wishes.` : null
      notify(capped ?? 'Could not change this. Please try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="app-stack app-stack--tight" aria-labelledby="item-lists">
      <h2 id="item-lists" className="app-section-title">
        Lists
      </h2>
      <div className="item-lists" role="group" aria-labelledby="item-lists">
        {lists.map((l) => {
          const on = l.itemIds.includes(item.id)
          return (
            <Chip key={l.id} selected={on} onClick={() => void toggle(l, !on)}>
              {l.name}
            </Chip>
          )
        })}
      </div>
    </section>
  )
}

function ItemForm({ item, draft }: { item: Item | null; draft: DraftItem | null }) {
  const core = useCore()
  const notify = useNotify()
  const [, navigate] = useLocation()
  const categories = useCategories() ?? []
  const lists = useSharedLists() ?? []
  const draftKey = draftKeyFor(item)
  // A link handed over by the share sheet or a deep link starts a fresh form; otherwise an unsaved
  // draft from earlier in this tab comes back.
  const [start] = useState(() => {
    const saved = draft && !item ? null : parseItemDraft(readFormDraft(draftKey))
    if (draft && !item) clearFormDraft(draftKey)
    const loaded = initialState(item, draft)
    return saved ? { form: saved.form, base: saved.base, currencyPicked: saved.currencyPicked, restored: true } : { form: loaded, base: loaded, currencyPicked: false, restored: false }
  })
  const [f, setF] = useState<FormState>(start.form)
  const [base, setBase] = useState<FormState>(start.base)
  const [currencyPicked, setCurrencyPicked] = useState(start.currencyPicked)
  const [restored, setRestored] = useState(start.restored)
  // "More details" (how many, chipping in, notes, picture link) is closed on a fresh form. It opens by
  // itself when one of those fields has a value: an edited wish, a shared page, a restored draft, or a
  // picture a lookup found. Closing it again is the person's choice.
  const details = hasMoreDetails(f)
  const [moreOpen, setMoreOpen] = useState(details)
  const [hadDetails, setHadDetails] = useState(details)
  if (details !== hadDetails) {
    setHadDetails(details)
    if (details) setMoreOpen(true)
  }
  const saved = useRef(false)
  // Unsaved typing is kept for this tab only (sessionStorage), so Back or a reload does not lose it.
  useEffect(() => {
    if (saved.current) return
    if (JSON.stringify(f) === JSON.stringify(base)) clearFormDraft(draftKey)
    else writeFormDraft(draftKey, { form: f, base, currencyPicked } satisfies ItemDraft)
  }, [f, base, currencyPicked, draftKey])
  const startOver = () => {
    const fresh = initialState(item, null)
    clearFormDraft(draftKey)
    setF(fresh)
    setBase(fresh)
    setCurrencyPicked(false)
    setRestored(false)
    setErrors({})
  }
  const [errors, setErrors] = useState<Errors>({})
  const [saving, setSaving] = useState(false)
  const [newCat, setNewCat] = useState('')
  const [newCatError, setNewCatError] = useState<string | undefined>()
  // The field for a new category stays out of the way until asked for: most wishes use the chips.
  const [newCatOpen, setNewCatOpen] = useState(false)
  const newCatChip = useRef<HTMLButtonElement>(null)
  const newCatField = useRef<HTMLInputElement>(null)
  const newCatId = useId()
  const moreId = useId()
  // Focus follows the part that opened or closed, once it is on the page: into the field when it
  // opens, and back to the chip when a category has been added and the field is gone.
  const newCatAdded = useRef(false)
  useEffect(() => {
    if (newCatOpen) newCatField.current?.focus()
    else if (newCatAdded.current) newCatChip.current?.focus()
    newCatAdded.current = false
  }, [newCatOpen])
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState<'archive' | 'delete' | null>(null)

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setF((prev) => ({ ...prev, [key]: value }))
  // The name, picture and price the person typed or changed themselves: a lookup never replaces them.
  const touched = useRef(new Set<'title' | 'imageUrl' | 'price'>())
  const lookup = useLinkLookup(f, setF, !item && Boolean(draft?.url), touched)
  const startLookup = lookup.start
  // A link typed by hand is looked up once the person pauses (a paste is looked up at once).
  const typedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(typedTimer.current), [])

  /** FR-7: a pasted shop link fills the address and suggests a name. */
  const takeUrl = (text: string, pasted = false) => {
    const found = findFirstHttpUrl(text)
    if (!found) return false
    const url = stripTrackingParams(found)
    setF((prev) => ({ ...prev, url, title: prev.title.trim() ? prev.title : guessTitleFromUrl(url) }))
    startLookup(url, f, pasted)
    return true
  }

  const onPasteUrl = (e: ClipboardEvent<HTMLInputElement>) => {
    clearTimeout(typedTimer.current)
    if (takeUrl(e.clipboardData.getData('text'), true)) e.preventDefault()
  }

  /** A bare link pasted into the name field goes to the link field instead, and is looked up. */
  const onPasteName = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text').trim()
    if (!/^https?:\/\/\S+$/i.test(text) || f.url.trim()) return
    if (takeUrl(text, true)) e.preventDefault()
  }

  const onTypeUrl = (value: string) => {
    clearTimeout(typedTimer.current)
    const typed = value.trim()
    if (!isCompleteShopLink(typed) || typed === (item?.url ?? draft?.url ?? '')) return
    typedTimer.current = setTimeout(() => {
      const url = stripTrackingParams(typed)
      setF((prev) => ({ ...prev, title: prev.title.trim() ? prev.title : guessTitleFromUrl(url) }))
      startLookup(url, latestForm.current, false)
    }, TYPED_LINK_DELAY_MS)
  }
  const latestForm = useRef(f)
  useEffect(() => {
    latestForm.current = f
  })

  const [addingCat, setAddingCat] = useState(false)
  const addCategory = async () => {
    if (addingCat) return
    const name = newCat.trim()
    if (!name) {
      setNewCatError('Type a name first.')
      return
    }
    const existing = categories.find((c) => c.name.toLowerCase() === name.toLowerCase())
    setAddingCat(true)
    try {
      const cat = existing ?? (await createCategory(core.db, name))
      setF((prev) => ({ ...prev, categoryIds: prev.categoryIds.includes(cat.id) ? prev.categoryIds : [...prev.categoryIds, cat.id] }))
      setNewCat('')
      setNewCatError(undefined)
      // The field goes; focus returns to the chip that opened it (the effect above).
      newCatAdded.current = true
      setNewCatOpen(false)
      // The new chip shows as chosen; the words are for screen readers.
      notify(`${cat.name} added and selected.`, { quiet: true })
    } catch (e) {
      setNewCatError(isHippoError(e, 'invalid-input') ? `Use up to ${LIMITS.categoryName} characters.` : 'Could not add this category.')
    } finally {
      setAddingCat(false)
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    const { errors: errs, price, quantity } = validate(f)
    setErrors(errs)
    if (Object.keys(errs).length > 0) {
      // A field to fix under "More details" must be visible to take focus.
      if (errs.quantity || errs.allowContributions || errs.imageUrl) setMoreOpen(true)
      // The field shows what is wrong, takes focus and is brought into the window: the words are
      // only said. (A toast would sit over the last fields of the form, on the reason it announces.)
      notify(`Please check ${Object.keys(errs).length === 1 ? 'one field' : `${Object.keys(errs).length} fields`}.`, { quiet: true })
      focusFirstError()
      return
    }
    setSaving(true)
    const catIds = categories.map((c) => c.id)
    const fields = {
      title: f.title.trim(),
      quantity,
      importance: f.importance,
      categoryIds: f.categoryIds.filter((id) => catIds.includes(id)),
      allowContributions: f.allowContributions,
    }
    try {
      // The currency becomes the default for new wishes only when the person picked it in this form.
      if (price && currencyPicked) rememberCurrency(price.currency)
      if (item) {
        // Only what was changed in this form is written, onto the wish as it is stored now.
        const full = toPatch(f, catIds) ?? {}
        const loaded = toPatch(base, catIds)
        const patch: ItemPatch = {}
        const expected: ItemPatch = {}
        for (const k of Object.keys(full) as (keyof ItemPatch)[]) {
          if (loaded && JSON.stringify(full[k] ?? null) === JSON.stringify(loaded[k] ?? null)) continue
          Object.assign(patch, { [k]: full[k] })
          if (loaded) Object.assign(expected, { [k]: loaded[k] })
        }
        const r = await mergeItemEdit(core.db, item.id, patch, expected, core.now())
        saved.current = true
        clearFormDraft(draftKey)
        markFresh(item.id)
        if (Object.keys(patch).length > 0) resyncItem(core, item.id, notify)
        // The wishlist points the saved wish out (its row is tinted), so the plain confirmation is
        // only said to screen readers. An archived wish has no row there, and a replaced change is news.
        if (r.changedElsewhere.length > 0) notify(`Saved. Your ${joinWords(r.changedElsewhere.map((k) => FIELD_WORDS[k]))} replaced a change made elsewhere.`)
        else notify('Changes saved.', { quiet: item.archivedAt === undefined })
      } else {
        const created = await createItem(core.db, {
          ...fields,
          ...(f.url.trim() ? { url: f.url.trim() } : {}),
          ...(f.imageUrl.trim() ? { imageUrl: f.imageUrl.trim() } : {}),
          ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
          ...(price ? { price } : {}),
        }, core.now())
        saved.current = true
        clearFormDraft(draftKey)
        clearCaptureDraft()
        markFresh(created.id)
        // Shared lists that take every wish (the wishlist itself, too) show it to friends.
        resyncItem(core, created.id, notify)
        // Ask the browser to keep Hippo's data now that there is something worth keeping (never awaited).
        void requestPersistentStorage()
        notify(`Added ${fields.title}.`, { quiet: true })
      }
      navigate('/wishlist')
    } catch (err) {
      setSaving(false)
      setErrors({ form: isHippoError(err, 'invalid-input') ? `Something is too long or not valid: ${err.message}` : 'Could not save. Please try again.' })
      focusFirstError()
    }
  }

  const toggleArchive = async () => {
    if (!item || busy) return
    setBusy('archive')
    try {
      if (item.archivedAt === undefined) {
        await archiveItem(core.db, item.id, core.now())
        notify('Archived. It is left off shared lists.')
        resyncItem(core, item.id, notify, 'Archived.')
      } else {
        await unarchiveItem(core.db, item.id, core.now())
        notify('Back in your wishlist.')
        resyncItem(core, item.id, notify, 'Back in your wishlist.')
      }
    } catch {
      notify(item.archivedAt === undefined ? 'Could not archive this wish. Please try again.' : 'Could not unarchive this wish. Please try again.')
    } finally {
      setBusy(null)
    }
  }

  const remove = async () => {
    if (!item || busy) return
    setBusy('delete')
    try {
      const changed = await deleteItem(core.db, item.id, core.now())
      saved.current = true
      clearFormDraft(draftKey)
      resyncLists(core, changed, notify, `Deleted ${item.title}.`)
      setConfirmDelete(false)
      notify(`Deleted ${item.title}.`)
      navigate('/wishlist')
    } catch {
      setBusy(null)
      notify('Could not delete this wish. Please try again.')
    }
  }

  const err = (k: keyof Errors) => (errors[k] ? { error: errors[k] } : {})
  // The preview tile shows once there is a name or a picture, never as a placeholder.
  const picture = safeUrl(f.imageUrl.trim())

  return (
    <form className="item-form app-stack app-stack--loose" data-lookup={lookup.phase} onSubmit={(e) => void submit(e)} noValidate>
      {restored ? (
        <div className="item-form__restored" role="status">
          <p className="app-note">Your unsaved changes are back.</p>
          <Button variant="ghost" size="md" onClick={startOver}>
            Start over
          </Button>
        </div>
      ) : null}
      {draft && !item ? (
        <p className="app-banner" role="note">
          Filled in from the page. Check before saving.
        </p>
      ) : null}
      {errors.form ? (
        <p className="field__error" role="alert" tabIndex={-1}>
          {errors.form}
        </p>
      ) : null}

      <div className="app-stack">
        <TextField
          label="Shop link"
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://"
          hint={lookup.hint ?? lookup.idleHint}
          value={f.url}
          maxLength={LIMITS.url}
          aria-busy={lookup.pending || undefined}
          data-lookup-pending={lookup.pending ? '' : undefined}
          onChange={(e) => {
            lookup.cancel()
            set('url', e.target.value)
            onTypeUrl(e.target.value)
          }}
          onPaste={onPasteUrl}
          onBlur={() => {
            clearTimeout(typedTimer.current)
            const typed = f.url.trim()
            if (!typed) return
            if (!f.title.trim()) takeUrl(f.url)
            else if (typed !== (item?.url ?? draft?.url ?? '')) startLookup(typed, f, false)
          }}
          {...err('url')}
        />
        <span className="sr-only" role="status">
          {lookup.hint ?? ''}
        </span>
        <TextField
          label="Name"
          required
          aria-required="true"
          value={f.title}
          maxLength={LIMITS.title}
          onChange={(e) => {
            touched.current.add('title')
            set('title', e.target.value)
          }}
          onPaste={onPasteName}
          placeholder="What would you love?"
          {...err('title')}
        />
      </div>

      <div className="item-form__price">
        <MoneyField
          label="Price"
          currency={f.currency}
          value={f.price}
          placeholder="Optional"
          onChange={(e) => {
            touched.current.add('price')
            set('price', e.target.value)
          }}
          {...err('price')}
        />
        <Select
          label="Currency"
          value={f.currency}
          onChange={(e) => {
            set('currency', e.target.value)
            setCurrencyPicked(true)
          }}
        >
          {[...new Set([f.currency, ...CURRENCIES])].map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </div>

      <div className="app-stack app-stack--tight">
        <p className="field__label" aria-hidden="true">
          How much do you want it?
        </p>
        <SegmentedControl<Importance>
        label="How much do you want it?"
        value={f.importance}
        onChange={(v) => set('importance', v)}
        options={IMPORTANCE_LEVELS.map((l) => ({ value: l, label: IMPORTANCE_LABEL[l] }))}
        />
      </div>

      <fieldset className="item-form__group">
        <legend className="field__label">Categories</legend>
        <div className="app-row">
          {categories.map((c) => {
            const on = f.categoryIds.includes(c.id)
            return (
              <Chip
                key={c.id}
                selected={on}
                onClick={() => set('categoryIds', on ? f.categoryIds.filter((x) => x !== c.id) : [...f.categoryIds, c.id])}
              >
                {c.emoji ? `${c.emoji} ${c.name}` : c.name}
              </Chip>
            )
          })}
          <Chip
            ref={newCatChip}
            // Open, the chip looks chosen and its plus becomes a cross: a press closes the field again.
            className={newCatOpen ? 'is-selected' : undefined}
            avatar={newCatOpen ? <X size={16} /> : <Plus size={16} />}
            aria-expanded={newCatOpen}
            aria-controls={newCatId}
            onClick={() => {
              setNewCatOpen(!newCatOpen)
              if (newCatOpen) setNewCatError(undefined)
            }}
          >
            New category
          </Chip>
        </div>
        <Unfold open={newCatOpen} className="item-form__newcat" id={newCatId}>
          <TextField
            ref={newCatField}
            label="Category name"
            value={newCat}
            maxLength={LIMITS.categoryName}
            placeholder="Kitchen"
            onChange={(e) => setNewCat(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void addCategory()
              }
            }}
            {...(newCatError ? { error: newCatError } : {})}
          />
          {/* A short label leaves the room to the field on a narrow phone; the full name is for screen readers. */}
          <Button variant="secondary" size="md" icon={<Plus />} loading={addingCat} aria-label="Add category" onClick={() => void addCategory()}>
            Add
          </Button>
        </Unfold>
      </fieldset>

      {/* A part of several fields above the form's own button: it unfolds, and the button
          glides for it (a native disclosure would move it the whole way in one frame). */}
      <div className="item-more">
        <button type="button" className="item-more__summary" aria-expanded={moreOpen} aria-controls={moreId} onClick={() => setMoreOpen((open) => !open)}>
          <span>More details</span>
          <ChevronDown className="item-more__chevron" aria-hidden="true" />
        </button>
        <Unfold open={moreOpen} id={moreId} className="app-stack app-stack--loose item-more__body">
          <TextField
            label="How many?"
            type="number"
            inputMode="numeric"
            min={1}
            max={LIMITS.quantity}
            value={f.quantity}
            onChange={(e) => set('quantity', e.target.value)}
            hint="For things you want more than one of."
            {...err('quantity')}
          />

          <div className="app-stack">
            <Switch
              label="Let friends chip in"
              description="Friends can promise part of the price."
              checked={f.allowContributions}
              onChange={(e) => set('allowContributions', e.target.checked)}
              aria-invalid={errors.allowContributions ? true : undefined}
              aria-describedby={errors.allowContributions ? 'contrib-error' : undefined}
            />
            {errors.allowContributions ? (
              <p className="field__error" id="contrib-error">
                {errors.allowContributions}
              </p>
            ) : null}
          </div>

          <TextArea
            label="Notes"
            value={f.notes}
            maxLength={LIMITS.notes}
            placeholder="Size, colour, where to find it"
            hint="Friends see these unless a list hides notes."
            onChange={(e) => set('notes', e.target.value)}
          />

          <div className="item-form__image">
            <TextField
              label="Picture link"
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://"
              value={f.imageUrl}
              maxLength={LIMITS.url}
              onChange={(e) => {
                touched.current.add('imageUrl')
                set('imageUrl', e.target.value)
              }}
              hint="Optional."
              {...err('imageUrl')}
            />
            {f.title.trim() || picture ? <Thumb name={f.title} src={picture} size="lg" /> : null}
          </div>
        </Unfold>
      </div>

      {item && lists.length > 0 ? <ItemLists item={item} lists={lists} /> : null}

      <div className="item-form__actions">
        <Button type="submit" variant="primary" fullWidth loading={saving}>
          {item ? 'Save changes' : 'Add to wishlist'}
        </Button>
        {item ? (
          <div className="app-row app-row--fill">
            <Button
              variant="secondary"
              size="md"
              fullWidth
              icon={item.archivedAt === undefined ? <Archive /> : <ArchiveRestore />}
              loading={busy === 'archive'}
              disabled={busy === 'delete'}
              onClick={() => void toggleArchive()}
            >
              {item.archivedAt === undefined ? 'Archive wish' : 'Unarchive wish'}
            </Button>
            <Button variant="danger" size="md" fullWidth icon={<Trash2 />} disabled={busy !== null} onClick={() => setConfirmDelete(true)}>
              Delete wish
            </Button>
          </div>
        ) : null}
      </div>

      {item ? (
        <BottomSheet
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          title="Delete this wish?"
          description={`${item.title} leaves your wishlist and every shared list. This cannot be undone.`}
        >
          <div className="app-stack">
            <Button variant="danger" fullWidth loading={busy === 'delete'} onClick={() => void remove()}>
              Delete wish
            </Button>
            <Button variant="secondary" fullWidth onClick={() => setConfirmDelete(false)}>
              Keep it
            </Button>
          </div>
        </BottomSheet>
      ) : null}
    </form>
  )
}

/** A share that arrives while Add a wish is open (Android app) replaces the form with a fresh one. */
export function ItemEditorScreen({ id }: { id?: string }) {
  const epoch = useSyncExternalStore(subscribeCapture, captureEpoch, captureEpoch)
  return <ItemEditor key={id === undefined ? `new-${epoch}` : id} {...(id === undefined ? {} : { id })} />
}

function ItemEditor({ id }: { id?: string }) {
  const item = useItem(id)
  const [draft] = useState<DraftItem | null>(() => (id ? null : peekCaptureDraft()))

  // A captured draft is used once; leaving the form drops it.
  useEffect(() => {
    if (!id) return () => clearCaptureDraft()
    return undefined
  }, [id])

  const isNew = id === undefined
  const title = isNew ? 'Add a wish' : item ? 'Edit wish' : 'Wish'
  return (
    <AppScreen area="wishlist" title={title} back={isNew ? '#/' : '#/wishlist'} backLabel={isNew ? 'Back to home' : 'Back to wishlist'} busy={!isNew && item === undefined}>
      {isNew ? (
        <ItemForm item={null} draft={draft} />
      ) : item === undefined ? (
        <div className="app-stack">
          <Skeleton height={56} shape="tile" />
          <Skeleton height={56} shape="tile" />
        </div>
      ) : item === null ? (
        <EmptyState
          title={<TwoTone muted="Not found." bright="This wish is not on this device." />}
          description="It may have been deleted."
          action={
            <LinkButton href="#/wishlist" variant="secondary">
              Go to wishlist
            </LinkButton>
          }
        />
      ) : (
        <ItemForm key={item.id} item={item} draft={null} />
      )}
    </AppScreen>
  )
}

export default ItemEditorScreen
