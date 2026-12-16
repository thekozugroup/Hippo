import { createContext, useContext } from 'react'

export interface NotifyOptions {
  /**
   * Said to screen readers, not shown: for an action whose own control already shows that it
   * worked (a copy button that turns into a check), so sighted people are not told twice, and
   * for news nobody acted for ("ready to work offline"), which must never sit over a control.
   */
  quiet?: boolean
  /**
   * With `quiet`: the words answer a press whose result the page itself now shows. A toast still
   * showing is about what was there before, and is taken away with them. With no words (the
   * press has only begun, and the page shows that), the toast is taken away and nothing is said.
   * Given as words: only a toast that shows these words is taken away (news that a toast gave
   * has been overtaken, and another toast that came since is none of its business).
   */
  replace?: boolean | string
  /**
   * With `quiet`: words said a moment ago that these overtake (a change said as "not sent" that
   * went out a blink later). Where they have not been begun on yet (`SAID_TOGETHER_MS`), they
   * are taken back, and only the new words are said: not both, one after the other.
   */
  unsay?: string
}

/**
 * Words that come this soon after others are said with them, not in their place: a screen reader
 * has not begun on the first ones yet, and would only say the last.
 */
export const SAID_TOGETHER_MS = 500

export interface Notify {
  /** Shows a short message in the toast, which is also the polite live region. A newer message replaces the one showing. With `quiet` it is only said. */
  (message: string, options?: NotifyOptions): void
}

export const NotifyContext = createContext<Notify>(() => undefined)

export function useNotify(): Notify {
  return useContext(NotifyContext)
}
