import { useCallback, useEffect, useState } from 'react'

/** How long a copy button shows that it worked. */
const SHOWN_MS = 2000

/**
 * The "it was copied" state of a copy button. `copied` is 0 while the button is at rest and a
 * rising count while it shows the confirmation: each copy counts up, so a second one within the
 * time plays the check again (use the count as its `key`) and starts the time over.
 */
export function useCopied(): [copied: number, markCopied: () => void] {
  const [copied, setCopied] = useState(0)
  useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => setCopied(0), SHOWN_MS)
    return () => window.clearTimeout(id)
  }, [copied])
  const markCopied = useCallback(() => setCopied((n) => n + 1), [])
  return [copied, markCopied]
}
