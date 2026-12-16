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

/**
 * Which of my gifts say "Not sent yet" on their line. A gift made a moment ago says it only once
 * it has been on its way for `LATE_SEND_MS`, when the screen's line for waiting gifts appears
 * too. A send is usually answered sooner, also on a slow connection, and then nothing is shown:
 * no words that read as a failure and flash, and no card that grows by a line and shrinks again.
 * A gift that was already waiting when the list opened (`opened`: the list has shown what this
 * device saved of it), and any gift while the browser is offline, says so at once.
 *
 * `held`: gifts that have gone out while the list is read again before "Sent." is said
 * (`useSentWatch`). One that says "Not sent yet" keeps saying it until then, as the screen's
 * line does, so the card and the line never disagree; one that never said it does not start to.
 *
 * The list holds this, not each line: the words add a line to a card, so the change is a render
 * of the list, and the cards below glide to their new place (`useListMotion`).
 */
export function useNotSent(pending: readonly string[], opened = true, held: readonly string[] = []): readonly string[] {
  const online = useBrowserOnline()
  const [late, setLate] = useState<ReadonlySet<string>>(() => new Set(pending))
  // The screen is there a moment before what this device saved of the list (`opened`): the gifts
  // that come with it were waiting already, and say so from the first time the cards are seen.
  const [open, setOpen] = useState(opened)
  if (!open) {
    if (pending.some((id) => !late.has(id))) setLate(new Set([...late, ...pending]))
    if (opened) setOpen(true)
  }
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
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
      timers.current.set(
        id,
        setTimeout(() => setLate((prev) => (prev.has(id) ? prev : new Set(prev).add(id))), LATE_SEND_MS),
      )
    }
  }, [key])
  useEffect(() => {
    const all = timers.current
    return () => {
      for (const t of all.values()) clearTimeout(t)
      all.clear()
    }
  }, [])
  // What the cards said at the last render: a held gift keeps its words, and gets none anew.
  const [said, setSaid] = useState<readonly string[]>([])
  const waiting = online ? pending.filter((id) => late.has(id)) : pending
  const kept = held.filter((id) => said.includes(id) && !waiting.includes(id))
  const now = kept.length > 0 ? [...waiting, ...kept] : waiting
  if (now.length !== said.length || now.some((id) => !said.includes(id))) setSaid(now)
  return now
}
