import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Toast } from '../../ui/index.ts'
import { NotifyContext, SAID_TOGETHER_MS, type NotifyOptions } from './notify.ts'

/** How long a message that is only said stays in its live region (milliseconds). */
const SAID_MS = 3000
const SAID_TOGETHER_MAX = 3

/** One toast for the whole app. Status changes are announced through its live region. */
export function NotifyProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; n: number } | null>(null)
  const show = useCallback((message: string) => {
    setToast((prev) => ({ message, n: (prev?.n ?? 0) + 1 }))
  }, [])
  /** A message that is said and not shown. The count makes the same words a change, so they are said again. */
  const [said, setSaid] = useState<{ messages: readonly string[]; n: number; at: number } | null>(null)
  useEffect(() => {
    if (!said) return
    // Said once; it does not stay in the page for someone reading through it later. (Only these
    // words are taken away: others may have been said in the moment before this effect is
    // cleaned up for them, and they have their own time.)
    const id = window.setTimeout(() => setSaid((now) => (now === said ? null : now)), SAID_MS)
    return () => window.clearTimeout(id)
  }, [said])
  const notify = useCallback(
    (message: string, options?: NotifyOptions) => {
      if (!options?.quiet) return show(message)
      if (message) {
        const at = Date.now()
        setSaid((prev) => {
          const n = (prev?.n ?? 0) + 1
          if (prev === null || at - prev.at >= SAID_TOGETHER_MS) return { messages: [message], n, at }
          // (Words that are among them already stay where they are: the others are not dropped
          // for them, and the count makes the region change so that all are said.)
          // (Words these overtake are taken back: they have not been begun on.)
          const before = options.unsay === undefined ? prev.messages : prev.messages.filter((m) => m !== options.unsay)
          if (before.includes(message)) return { ...prev, messages: before, n }
          return { messages: [...before, message].slice(-SAID_TOGETHER_MAX), n, at: prev.at }
        })
      }
      const { replace } = options
      if (replace) setToast((prev) => (prev !== null && (replace === true || prev.message === replace) ? null : prev))
    },
    [show],
  )
  const dismiss = useCallback(() => setToast(null), [])
  return (
    <NotifyContext value={notify}>
      {children}
      <Toast open={toast !== null} message={toast?.message ?? ''} again={toast?.n ?? 0} onDismiss={dismiss} />
      {/* A live region of its own (no role, so the toast stays the page's one status). */}
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-notify-quiet="">
        {said ? `${said.messages.join(' ')}${said.n % 2 === 0 ? '\u00a0' : ''}` : ''}
      </p>
    </NotifyContext>
  )
}
