import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Toast } from '../../ui/index.ts'
import { NotifyContext, type NotifyOptions } from './notify.ts'

/** How long a message that is only said stays in its live region (milliseconds). */
const SAID_MS = 3000

/** One toast for the whole app. Status changes are announced through its live region. */
export function NotifyProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; n: number } | null>(null)
  /** The message on screen, if any (read by notify and dismiss without re-rendering). */
  const showing = useRef<string | null>(null)
  /** A low-priority message waiting for the toast to be free. */
  const waiting = useRef<string | null>(null)
  const show = useCallback((message: string) => {
    showing.current = message
    setToast((prev) => ({ message, n: (prev?.n ?? 0) + 1 }))
  }, [])
  /** A message that is said and not shown. The count makes the same words a change, so they are said again. */
  const [said, setSaid] = useState<{ message: string; n: number } | null>(null)
  useEffect(() => {
    if (!said) return
    // Said once; it does not stay in the page for someone reading through it later.
    const id = window.setTimeout(() => setSaid(null), SAID_MS)
    return () => window.clearTimeout(id)
  }, [said])
  const notify = useCallback(
    (message: string, options?: NotifyOptions) => {
      if (options?.quiet) setSaid((prev) => ({ message, n: (prev?.n ?? 0) + 1 }))
      else if (options?.whenFree && showing.current !== null) {
        if (showing.current !== message) waiting.current = message
      } else show(message)
    },
    [show],
  )
  const dismiss = useCallback(() => {
    const next = waiting.current
    waiting.current = null
    if (next !== null) show(next)
    else {
      showing.current = null
      setToast(null)
    }
  }, [show])
  return (
    <NotifyContext value={notify}>
      {children}
      <Toast open={toast !== null} message={toast?.message ?? ''} onDismiss={dismiss} />
      {/* A live region of its own (no role, so the toast stays the page's one status). */}
      <p className="sr-only" aria-live="polite" aria-atomic="true" data-notify-quiet="">
        {said ? `${said.message}${said.n % 2 === 0 ? '\u00a0' : ''}` : ''}
      </p>
    </NotifyContext>
  )
}
