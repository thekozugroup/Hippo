import { createContext, useContext } from 'react'

export interface NotifyOptions {
  /**
   * Low priority: never replaces a message that is showing (a person may be reading it); it waits
   * until that one has gone. For news nobody acted for, such as "ready to work offline".
   */
  whenFree?: boolean
  /**
   * Said to screen readers, not shown: for an action whose own control already shows that it
   * worked (a copy button that turns into a check), so sighted people are not told twice.
   */
  quiet?: boolean
}

export interface Notify {
  /** Shows a short message in the toast, which is also the polite live region. A newer message replaces the one showing. With `quiet` it is only said. */
  (message: string, options?: NotifyOptions): void
}

export const NotifyContext = createContext<Notify>(() => undefined)

export function useNotify(): Notify {
  return useContext(NotifyContext)
}
