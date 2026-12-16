import { useEffect, useRef, useState } from 'react'
import { LATE_SEND_MS } from './giverText.ts'

/** Whether the browser says it has a connection, kept current. */
export function useBrowserOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine !== false)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return online
}

/** What the giver screen says of my gifts that have not been sent, in both places that say it. */
export interface NotSent {
  /**
   * My gifts that say "Not sent yet" on their line. The screen's line for waiting gifts
   * (`SendingNote`) shows exactly while this holds a gift, so the two never disagree.
   */
  claimIds: readonly string[]
  /** The screen's line gives no connection as the reason, and not a send that is taking long. */
  offline: boolean
}

export interface NotSentOptions {
  /** The list has shown what this device saved of it. */
  opened?: boolean
  /**
   * Gifts that have gone out while the list is read again before "Sent." is said
   * (`useSentWatch`). One that says "Not sent yet" keeps saying it until then; one that never
   * said it does not start to.
   */
  held?: readonly string[]
  /** Gifts an action was told are not sent (`useSentWatch`): they say so at once. */
  told?: readonly string[]
  /**
   * My gifts that do not count (someone else's came first). They are never said to wait: what
   * the giver needs to know of such a gift is that it lost, and "not sent yet, Hippo keeps
   * trying" beside that would read as if it might still win.
   */
  lost?: readonly string[]
  /**
   * How long ago, in ms, the person made or last changed a gift, where that is known
   * (`sinceChanged`); `Infinity` where it is not. A gift found waiting when the list opens says
   * so at once, unless this says its send began less than `LATE_SEND_MS` ago: then it gets the
   * rest of that time, as it would have on the list it was made on.
   */
  age?: (claimId: string) => number
}

const unknown = (): number => Infinity

/**
 * Which of my gifts are said to be not sent, on their cards and in the screen's line: one answer
 * for both. A gift made a moment ago says it only once it has been on its way for
 * `LATE_SEND_MS`. A send is usually answered sooner, also on a slow connection, and then nothing
 * is shown: no words that read as a failure and flash, and no card that grows by a line and
 * shrinks again. Three kinds of gift say it at once: one that was already waiting when the list
 * opened (`opened`; not one made less than `LATE_SEND_MS` before, `age`), one whose action was
 * told it is not sent (`told`), and any gift while the browser is offline. A gift that does not
 * count (`lost`) never says it.
 *
 * Going offline is said at once. Coming back is not: the gifts are sent in that moment, and
 * what is said stays as it is until they have gone out, or have still not after `LATE_SEND_MS`.
 *
 * The list holds this, not each line: the words add a line to a card, so the change is a render
 * of the list, and the cards below glide to their new place (`useListMotion`).
 */
export function useNotSent(pending: readonly string[], { opened = true, held = [], told = [], lost = [], age = unknown }: NotSentOptions = {}): NotSent {
  const browserOnline = useBrowserOnline()
  const [online, setOnline] = useState(browserOnline)
  if (!browserOnline && online) setOnline(false)
  // Back online with nothing that waited through it: the next gift gets its moment to go out.
  const none = pending.length === 0 && held.length === 0
  if (browserOnline && !online && none) setOnline(true)
  useEffect(() => {
    if (!browserOnline || online) return
    const t = setTimeout(() => setOnline(true), LATE_SEND_MS)
    return () => clearTimeout(t)
  }, [browserOnline, online])

  // A gift that is waiting when the list opens has waited long enough, unless it is known to
  // have been made a moment ago (a list opened again right after a gift).
  const old = (id: string) => age(id) >= LATE_SEND_MS
  const [late, setLate] = useState<ReadonlySet<string>>(() => new Set(pending.filter(old)))
  // The screen is there a moment before what this device saved of the list (`opened`): the gifts
  // that come with it were waiting already, and say so from the first time the cards are seen.
  const [open, setOpen] = useState(opened)
  if (!open) {
    const more = pending.filter((id) => !late.has(id) && old(id))
    if (more.length > 0) setLate(new Set([...late, ...more]))
    if (opened) setOpen(true)
  }
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // The gifts that waited when the list opened have got their timers: a gift that waits from now
  // on was changed here, now.
  const shown = useRef(false)
  const key = pending.join('\n')
  // Sent: the next change to that gift gets the same moment to go out.
  const stays = (id: string) => pending.includes(id) || held.includes(id)
  if ([...late].some((id) => !stays(id))) setLate(new Set([...late].filter(stays)))
  useEffect(() => {
    const waiting = new Set(key ? key.split('\n') : [])
    for (const [id, t] of timers.current) {
      if (waiting.has(id)) continue
      clearTimeout(t)
      timers.current.delete(id)
    }
    for (const id of waiting) {
      if (timers.current.has(id)) continue
      // A gift changed on this list now gets the whole time, whatever was done to it before (a
      // gift taken back a minute after it was made is a new send); one that came with a list
      // opened again gets what is left of it.
      const since = shown.current ? 0 : age(id)
      timers.current.set(
        id,
        setTimeout(() => setLate((prev) => (prev.has(id) ? prev : new Set(prev).add(id))), Number.isFinite(since) ? Math.max(0, LATE_SEND_MS - since) : LATE_SEND_MS),
      )
    }
    if (open) shown.current = true
  }, [key, age, open])
  useEffect(() => {
    const all = timers.current
    return () => {
      for (const t of all.values()) clearTimeout(t)
      all.clear()
    }
  }, [])
  // What was said at the last render: a held gift keeps its words, and gets none anew; and while
  // only held gifts are left (they have gone out), the reason given does not change either.
  const [said, setSaid] = useState<NotSent>({ claimIds: [], offline: !online })
  const counts = (id: string) => !lost.includes(id)
  const waiting = (online ? pending.filter((id) => late.has(id) || told.includes(id)) : pending).filter(counts)
  const kept = held.filter((id) => said.claimIds.includes(id) && !waiting.includes(id) && counts(id))
  const claimIds = kept.length > 0 ? [...waiting, ...kept] : waiting
  const offline = waiting.length > 0 ? !online : said.offline
  const same = offline === said.offline && claimIds.length === said.claimIds.length && claimIds.every((id) => said.claimIds.includes(id))
  if (same) return said
  const now = { claimIds, offline }
  setSaid(now)
  return now
}
