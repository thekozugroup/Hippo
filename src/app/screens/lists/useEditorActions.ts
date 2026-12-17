import { useCallback, useEffect, useRef, useState } from 'react'
import {
  isHippoError,
  isMainList,
  LIMITS,
  oldLinkStaysOn,
  resendUnpublished,
  retryPendingSync,
  rotateList,
  stopStaysUnsent,
  syncList,
  TIMED_OUT_MESSAGE,
  lastSendAnswerAt,
  unpublishList,
  updateSharedList,
  addWishToList,
  removeWishFromList,
  type Core,
  type Item,
  type SharedList,
  type SharedListPatch,
  type SyncReport,
} from '../../../core/index.ts'
import { useCore } from '../../core/context.ts'
import { nudgeSyncRetry } from '../../core/core.ts'
import { requestPersistentStorage } from '../../core/storage.ts'
import { useNotify, type NotifyOptions } from '../../core/notify.ts'
import { summariseSync, type SyncSummary } from '../../lib/format.ts'
import type { FeedbackKind } from './SyncFeedback.tsx'
import { keepsResult, type LinkFact, type LinkPart } from './linkStatus.ts'
import { LINK_WORDS, notSentWords } from './useLinkWords.ts'
import { useUnsentAnswer } from './useUnsentAnswer.ts'

/** Sends this list's change, and every other shared list it changed (the wishlist showing it). */
export async function syncAfterChange(core: Core, id: string): Promise<SyncReport[]> {
  return Promise.all((await dueAfterChange(core, id)).map((due) => syncList(core, due)))
}

/** The lists a change to this one has to be sent for: itself, and every other shared list that waits. */
async function dueAfterChange(core: Core, id: string): Promise<string[]> {
  return (await core.db.sharedLists.toArray()).filter((l) => l.status === 'published' && (l.id === id || l.syncPending === true)).map((l) => l.id)
}

/**
 * What a page says of the last send of one of its links, where that link is. `summary`: the
 * result it shows (none: nothing is shown). `kind`: what was sent. `at`: its turn among the
 * page's results (a later one is larger).
 */
export interface SendResult {
  summary: SyncSummary | null
  kind: FeedbackKind
  at: number
}

const NO_RESULT: SendResult = { summary: null, kind: 'sent', at: 0 }

/** The words that answer a press whose result shows with a link, until the page has drawn it. */
interface LinkAnswer {
  part: LinkPart
  words: string
}

/** Given the lists that wait after a change, the ones the change's answer is about (`aboutChange`). */
type About = (due: readonly string[]) => Promise<string[]>

/** A result that says no server took what was sent. */
export function notSent(summary: SyncSummary): boolean {
  return summary.accepted === 0 && !summary.empty
}

/**
 * The result of a send that is known to have got through. One whose answers all came late
 * says "not sent" of every server: it is no result to show, now or under the next send.
 */
export function through(summary: SyncSummary): SyncSummary | null {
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
/**
 * How many more tries follow one that gave up on sends while a server answered others. (A run
 * of sends ends at the first that nobody answers: on servers that take ten seconds per answer,
 * each try gets one batch further.)
 */
const MORE_TRIES = 3

/** Whether a send in these reports gave up waiting for a server's answer. */
function timedOut(reports: readonly SyncReport[]): boolean {
  return reports.some((r) => r.events.some((e) => e.result.relays.some((x) => !x.ok && x.message === TIMED_OUT_MESSAGE)))
}

export type GuideFor = 'own' | 'wishlist' | null

/**
 * What a list editor needs to run one action at a time and report how sending went. `ensure`: the
 * list is not stored yet (the wishlist before the owner first acts on it); it is made first.
 */
export function useEditorActions(list: SharedList, ensure?: () => Promise<SharedList>) {
  const core = useCore()
  const notify = useNotify()
  // The action on a link that is under way (or deleting the list), by its label.
  const [busy, setBusy] = useState<string | null>(null)
  // What the page says of the last send of each of its links, where that link is. Each link
  // keeps its own until a result of its own takes its place: a send of the other link, or a
  // change to the list, takes nothing away from it (it is in another place on the page, and
  // what is between the two would move). A change to the list shows no result of its own: its
  // control shows it, and its words are a toast.
  const [results, setResults] = useState<Partial<Record<LinkPart, SendResult>>>({})
  const resultCount = useRef(0)
  // What the last send said of a list's link. It is known before the list is read again from the
  // device, so the page never shows the list as still waiting for a link a server just took.
  const [linkSent, setLinkSent] = useState<{ id: string; ok: boolean } | null>(null)
  // What a stop found of a list's link as it ended (whether no server has it), and when it
  // asked: the page's own answer from the device can be a moment older (`useStopUnsent`).
  const [stopEnded, setStopEnded] = useState<Record<string, LinkFact>>({})
  /** Whether the stop of this list is with no server, as the send of it ends. */
  const stopStillUnsent = async (): Promise<boolean> => {
    const at = performance.now()
    const fact = await stopStaysUnsent(core.db, list.id)
    setStopEnded((all) => ({ ...all, [list.id]: { fact, at } }))
    return fact
  }
  // Which link the action under way is on (none: no action, or one that is on no link).
  const [acting, setActing] = useState<LinkPart | null>(null)
  // The lists that the last change left waiting when its send ended: the line that says so comes
  // at once for them (`LinkState`), and an entry goes when its list is sent after all.
  const [changeUnsent, setChangeUnsent] = useState<readonly string[]>([])
  // The lists of which the page says so while the change's send is still under way: a change
  // made offline, whose send is known at the press not to get through (`answerWaiting`).
  const [waitNow, setWaitNow] = useState<readonly string[]>([])
  const forgetUnsent = useCallback((id: string) => {
    const without = (ids: readonly string[]) => (ids.includes(id) ? ids.filter((x) => x !== id) : ids)
    setChangeUnsent(without)
    setWaitNow(without)
  }, [])
  const partOf = (id: string): LinkPart => (id === list.id && !isMainList(list) ? 'own' : 'main')
  /**
   * The parts of this page that are about these lists: the list's own link, and the wishlist's
   * for the wishlist. A list with no part on this page (another list whose changes wait, sent
   * in the same pass) is left out: what the page says of its links is not about that list.
   */
  const partsOf = (lists: readonly (SharedList | undefined)[]): LinkPart[] => lists.flatMap((l) => (l === undefined ? [] : isMainList(l) ? ['main' as const] : l.id === list.id ? ['own' as const] : []))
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
  /** Puts the result of a send with its link (`s` none: what was said of that link is over). */
  const setSummary = (s: SyncSummary | null, kind: FeedbackKind, part: LinkPart) => {
    const at = ++resultCount.current
    setResults((now) => (s === null && (now[part]?.summary ?? null) === null && now[part]?.kind === kind ? now : { ...now, [part]: { summary: s, kind, at } }))
  }
  /** What the page says of these links' last sends is over. */
  const clearResults = (...parts: LinkPart[]) => setResults((now) => (parts.every((p) => (now[p]?.summary ?? null) === null) ? now : Object.fromEntries(Object.entries(now).map(([p, r]) => [p, parts.includes(p as LinkPart) ? { ...r, summary: null } : r]))))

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
    setActing(part)
    // A new send of a link, or its end: what the last one said of this link is over, also if
    // this one never answers. The page does not go on saying "Sent." of a link that is being
    // replaced, and a toast about the last one goes too.
    setLinkSent(null)
    // (Not "Sharing stopped." under "Share again", nor what is said under a link that is being
    // stopped: each stays true until the send is over, and what the send brings takes its place
    // then, in one change, so what follows does not move up and down again.)
    // (And only a result that says something was sent: "Not sent yet" is not said of a link
    // while it is being sent, and a send whose answer came late left a result that says so.)
    // What the page says of the other link, or of a change, is not this send's to take away,
    // with the press or with its result: it is in another place on the page, and the pressed
    // button would move for it. It stays true, and stays.
    const last = part === null ? undefined : results[part]
    if (part !== null && last?.summary != null && !(keepsResult(label, last.kind) && !notSent(last.summary))) clearResults(part)
    notify('', { quiet: true, replace: true })
    try {
      await fn()
    } catch (e) {
      failed(e)
    } finally {
      sends.current.running = false
      setBusy(null)
      setActing(null)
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
   * there is nothing left waiting, and "not sent" is not said of it (it would be taken back a
   * moment later).
   */
  const sentNow = async (reports: SyncReport[], said = reports.every((r) => r.ok)): Promise<{ said: boolean; ok: boolean; lists: (SharedList | undefined)[] }> => {
    const lists = said ? [] : await core.db.sharedLists.bulkGet(reports.map((r) => r.listId))
    return { said, ok: said || lists.every((l) => l !== undefined && !l.syncPending && !l.linkPending), lists }
  }
  /**
   * The send of a link is over: its result is shown with that link. Returns whether all is sent.
   * (A send that was answered late, or that the pass in the background got through: its report
   * says "not sent" of something that is sent. Nothing is shown for it, and what the send
   * before said of this link is over.)
   */
  const showSent = async (reports: SyncReport[], kind: FeedbackKind, part: LinkPart): Promise<boolean> => {
    const { said, ok } = await sentNow(reports)
    setSummary(said || !ok ? summariseSync(reports) : null, kind, part)
    return ok
  }
  /**
   * The send of a change to the list is over. A change shows no result of its own on the page:
   * its control shows it, and its words are a toast. One that still waits is said by the line
   * about changes that wait, where the link is, in words that give the reason (offline, or the
   * servers): that line comes at once for these lists (`changeUnsent`), and "Sent." does not
   * stay with the link of a list whose changes now wait (unless a link's send was under way
   * meanwhile, `shown`: what is said of that send stays). Returns whether all is sent.
   */
  const changeSent = async (reports: SyncReport[], shown: () => boolean): Promise<boolean> => {
    // (A send that found nothing to send: the pass in the background had taken the change
    // already, and the change is with friends once nothing waits.)
    const { ok, lists } = await sentNow(reports, reports.every((r) => r.ok) && !summariseSync(reports).empty)
    const waiting = ok ? [] : lists.filter((l) => l !== undefined && l.syncPending === true)
    setChangeUnsent(waiting.flatMap((l) => (l ? [l.id] : [])))
    if (shown() && !ok) clearResults(...partsOf(waiting))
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
   *
   * A try ends at the first sends that no server answers, as every run of sends does. One that
   * gave up on sends while a server answered others met servers that answer slowly: what it
   * did not get to is due an answer as well, and another try follows (`MORE_TRIES` at most).
   * A try that the servers refused, or that heard nothing, is not followed by one here.
   */
  const heardLate = async (reports: readonly SyncReport[], beganOffline: boolean, stillWaits: () => Promise<boolean>, began: number = sends.current.began): Promise<void> => {
    if (navigator.onLine === false) return
    // Nothing was sent by this send: the pass in the background had taken the change, and may
    // still be sending it.
    const overtaken = reports.length > 0 && reports.every((r) => r.events.length === 0)
    if (!overtaken && reports.every((r) => r.ok)) return
    if ((!timedOut(reports) && !beganOffline && !overtaken) || !(await stillWaits())) return
    const attempt = () => {
      const now = { began: Date.now(), over: false, gaveUp: false }
      void retryPendingSync(core)
        .then(
          (r) => {
            now.gaveUp = timedOut(r.reports)
          },
          () => undefined,
        )
        .then(() => (now.over = true))
      return now
    }
    let again = attempt()
    let more = 0
    const from = Date.now()
    for (;;) {
      await new Promise((resolve) => window.setTimeout(resolve, 100))
      if (!(await stillWaits())) return
      const heard = lastSendAnswerAt()
      // (What a try gave up on is known when it has ended.)
      if (again.gaveUp && heard >= again.began && more < MORE_TRIES) {
        more += 1
        again = attempt()
        continue
      }
      const slow = !again.over && heard >= began
      // (Servers that answer slowly are waited for from their last answer on.)
      if (slow ? Date.now() - Math.max(from, Math.min(heard, Date.now())) >= SLOW_ANSWER_MS : Date.now() - from >= LATE_ANSWER_MS) return
    }
  }
  const { sayUnsent, takeUnsent } = useUnsentAnswer(core.db, say)
  /**
   * Whether the page says already that this list is not with the servers, with no send of a
   * link under way that may change that: a warning stands in its link's place ("Not shared
   * yet"), or a change before this one ended unsent and still waits (the line about changes
   * that wait). Also while the browser is offline: the words that answer give that reason.
   */
  const knownToWait = async (id: string): Promise<boolean> => {
    if (sends.current.running) return false
    const l = await core.db.sharedLists.get(id)
    return l !== undefined && l.status === 'published' && (l.linkPending === true || (l.syncPending === true && changeUnsent.includes(id)))
  }
  /**
   * A change (stored already) to a list of which the page says that it is not with the servers
   * (`knownToWait`). It is answered at once, in those words (`unsent`; `sent` where it has gone
   * out meanwhile), and is not held until its own send has given up as well: that send waits
   * its turn behind the try under way, and the two can take eight seconds. The send is still
   * made. When it gets through, the page says so where it said that changes wait: the line
   * folds away and its toast goes, or the link takes the warning's place.
   */
  const answerWaiting = async (id: string, unsent: string, sent: string, shown: () => boolean, about: About): Promise<void> => {
    const sending = syncAfterChange(core, id)
    sending.catch(() => undefined)
    const due = await dueAfterChange(core, id)
    // Offline, the page may not say yet that these lists wait (a first change): the line about
    // changes that wait comes now, with the answer, and not when the send has given up.
    if (navigator.onLine === false) {
      setWaitNow((now) => [...new Set([...now, ...due])])
      if (shown()) clearResults(...partsOf(await core.db.sharedLists.bulkGet(due)))
    }
    await sayUnsent(unsent, sent, await about(due))
    if (!(await changeSent(await sending, shown))) nudgeSyncRetry()
  }
  /**
   * Which of the lists that wait after a change the change's answer is about (`About`), asked
   * for before the change is stored. The line about changes that wait of one of those lists, in
   * view, is the answer; the line of another list is not: it was there before the press and
   * speaks of another link (the list's own link has a line, and the wishlist's switch is
   * pressed: the toast answers, with the servers away and offline alike).
   * The lists are the changed one and every list that waits because of this change (the
   * wishlist that shows it). `wishlistOnly`: the change is whether the wishlist shows the list,
   * which is about the wishlist alone.
   */
  const aboutChange = async (id: string, wishlistOnly: boolean): Promise<About> => {
    const waited = new Set((await core.db.sharedLists.toArray()).flatMap((l) => (l.syncPending === true ? [l.id] : [])))
    return async (due) => {
      const main = (await core.db.sharedLists.bulkGet([...due])).find((l) => l !== undefined && isMainList(l))?.id
      const own = due.filter((d) => (wishlistOnly ? d === main : d === id || !waited.has(d)))
      const fallback = due.filter((d) => d === id || d === main)
      return own.length > 0 ? own : fallback.length > 0 ? fallback : [...due]
    }
  }
  /**
   * Whether a change (stored already) to this list cannot be sent now, and is answered at once
   * (`answerWaiting`): the page says already that the list waits (`waited`, asked before the
   * change was stored), or the browser is offline and the change has something to send. An
   * offline send takes a second to give up, and what it will say is known at the press.
   */
  const answeredNow = async (id: string, waited: boolean, offline: boolean): Promise<boolean> => waited || (offline && (await dueAfterChange(core, id)).length > 0)
  /** After "Saved." for a change that no server has yet. */
  const changeUnsentWords = () => (navigator.onLine === false ? 'Friends see the change once you are back online.' : 'Not sent to friends yet. Hippo keeps trying.')
  // What is said after "not yet": the page says the same where the link is, in more words.
  const trying = () => (navigator.onLine === false ? 'Hippo tries again when you are back online.' : 'Hippo keeps trying.')

  /**
   * A change to the list. It is stored first and shown by its own control; then it is sent, and
   * answered in words: a toast, once it is with the servers or is known to wait.
   * `closes`: the change folds that link's part away with the press (the wishlist's switch):
   * what the part said of its link's last send is over with it, and is not there again when the
   * part comes back.
   */
  const change = (patch: SharedListPatch, message?: string, { closes }: { closes?: LinkPart } = {}) =>
    update(async (shown) => {
      const offline = navigator.onLine === false
      const began = Date.now()
      if (closes !== undefined && shown()) clearResults(closes)
      const id = ensure ? (await ensure()).id : list.id
      const waited = await knownToWait(id)
      const about = await aboutChange(id, Object.keys(patch).every((k) => k === 'inWishlist'))
      await updateSharedList(core, id, patch)
      const sentWords = message ? `${message} Friends will see the update.` : 'Updated for friends.'
      if (await answeredNow(id, waited, offline)) return answerWaiting(id, `${message ?? 'Saved.'} ${changeUnsentWords()}`, sentWords, shown, about)
      const reports = await syncAfterChange(core, id)
      if (reports.length === 0) {
        if (message) say(message)
        return
      }
      await heardLate(reports, offline, () => anyWaits(reports), began)
      const ok = await changeSent(reports, shown)
      if (!ok) nudgeSyncRetry()
      const words = !ok ? `${message ?? 'Saved.'} ${changeUnsentWords()}` : sentWords
      // A link's send was under way meanwhile: what is said of the link stays on the page, and
      // its toast is not replaced by this one a moment later. The change's words are only said.
      if (!shown()) return say(words, { quiet: true })
      // Sent: one toast says so. (The control that was pressed shows the change itself.)
      if (ok) return say(words)
      // Not sent: answered once this change is over, by the line about changes that wait or,
      // where that is not in view, by a toast (`useUnsentAnswer`).
      return async () => sayUnsent(words, sentWords, await about(reports.map((r) => r.listId)))
    })

  /** Puts a wish on the list or takes it off (picks, or added and left out for a list with a rule). */
  const setWish = (item: Item, on: boolean) =>
    update(async (shown) => {
      const offline = navigator.onLine === false
      const began = Date.now()
      const id = ensure ? (await ensure()).id : list.id
      const waited = await knownToWait(id)
      const about = await aboutChange(id, false)
      await (on ? addWishToList(core, id, item.id) : removeWishFromList(core, id, item.id))
      // The wish's own control shows the change; the words are for screen readers.
      const words = isMainList(list) ? (on ? `${item.title} is back on your wishlist.` : `${item.title} left out of your wishlist.`) : on ? `${item.title} added to the list.` : `${item.title} taken off the list.`
      if (await answeredNow(id, waited, offline)) return answerWaiting(id, `${words} ${changeUnsentWords()}`, `${words} Friends will see the update.`, shown, about)
      const reports = await syncAfterChange(core, id)
      await heardLate(reports, offline, () => anyWaits(reports), began)
      const ok = reports.length === 0 || (await changeSent(reports, shown))
      if (!ok) nudgeSyncRetry()
      if (ok || !shown()) return notify(ok ? words : `${words} ${changeUnsentWords()}`, { quiet: true })
      // A change that no server has yet is answered as it is for a switch: the row is gone as
      // if all were well, so where the line about changes that wait is not in view, a toast says it.
      const unsent = `${words} ${changeUnsentWords()}`
      return async () => sayUnsent(unsent, `${words} Friends will see the update.`, await about(reports.map((r) => r.listId)))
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
    // The wishlist was shared from a list's page, and the list was taken off the wishlist while
    // that was sent: the page has no part for the wishlist's link any more. A result there
    // ("Sent. Friends with the link can see it.") would read as being about this list, and
    // "Copy the link" would speak of a link the page does not show. One toast says what is so.
    if (partOf(r.listId) === 'main' && !isMainList(list) && (await core.db.sharedLists.get(list.id))?.inWishlist !== true) {
      const { ok } = await sentNow([r])
      clearResults('main')
      setLinkSent({ id: r.listId, ok })
      void requestPersistentStorage()
      if (!ok) nudgeSyncRetry()
      if (before) notify(before)
      return say(ok ? 'Your wishlist is shared. This list is not on it.' : `Your wishlist is not shared yet. ${trying()} This list is not on it.`, before ? { quiet: true } : undefined)
    }
    const ok = await showSent([r], 'sent', partOf(r.listId))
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
        if (await stopStillUnsent()) {
          clearResults(partOf(list.id))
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
        if (await stopStillUnsent()) {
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

  /**
   * The action under way on one link, by its label (`null`: on no link, which is deleting the
   * list). None when no action is under way, or when it is on the page's other link. Whatever a
   * link's part shows goes by this, and nothing outside this hook reads which action is under
   * way in any other way: a send of one link changes nothing in what the other link's part says.
   */
  const sendOf = (part: LinkPart | null): string | null => (acting === part ? busy : null)

  /** What the page says of the last send of one link, where that link is. */
  const resultOf = (part: LinkPart): SendResult => results[part] ?? NO_RESULT

  return { sendOf, resultOf, updating: updates > 0, linkSent, stopEnded, changeUnsent, waitNow, forgetUnsent, takeUnsent, answer, giveAnswer, run, change, setWish, sharedNotice, retry, retryStop, unpublish, rotate }
}

export type Actions = ReturnType<typeof useEditorActions>
