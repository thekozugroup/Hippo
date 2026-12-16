import { useEffect, useState } from 'react'

/**
 * True once `on` has been true for `ms` without a break: for a line that is about a wait, and
 * must not flash for something that is simply done a moment later.
 */
export function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false)
  if (!on && held) setHeld(false)
  useEffect(() => {
    if (!on) return
    const t = setTimeout(() => setHeld(true), ms)
    return () => clearTimeout(t)
  }, [on, ms])
  return on && held
}
