import { useRef } from 'react'

/**
 * One action at a time until it is saved on this device. `begin()` takes the turn and returns how
 * to end it, or null while another action holds it (a double press is one action). Ending a turn
 * twice, or after a later action took the next one, does nothing: sending goes on behind the
 * turn, and its answer must not end a turn that is not its own.
 */
export function useTurn(): () => (() => void) | null {
  const holder = useRef<symbol | null>(null)
  return () => {
    if (holder.current) return null
    const mine = Symbol('turn')
    holder.current = mine
    return () => {
      if (holder.current === mine) holder.current = null
    }
  }
}
