import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { LinkPart } from './linkStatus.ts'
import type { Actions } from './useEditorActions.ts'

/** How long the words that answer a press wait for the page to draw its result. */
export const ANSWER_DRAWN_MS = 400

/**
 * A press made elsewhere on the page whose result is in this link's part: once the result is
 * drawn, says whether it is in view (`giveAnswer`; `answeredAt` then shows the words or only
 * says them).
 */
export function useAnswerPlace(area: RefObject<HTMLElement | null>, part: LinkPart, actions: Pick<Actions, 'answer' | 'giveAnswer'>): void {
  const { answer, giveAnswer } = actions
  const answerLate = useRef(0)
  const answerSeen = useRef(0)
  // (After every commit while an answer waits: the result can be drawn a commit after the answer
  // is known, when the list is read again. Once given, the answer is no longer `answer`.)
  useLayoutEffect(() => {
    if (answer?.part !== part) return
    window.clearTimeout(answerLate.current)
    window.cancelAnimationFrame(answerSeen.current)
    // (Not one that is being wiped away: that is the result of the send before.)
    const result = () => [...(area.current?.querySelectorAll(`[data-link-result="${part}"]`) ?? [])].find((el) => el.closest('[inert]') === null)
    if (!result()) {
      // Not drawn yet. The words wait for it a short while, and are shown if it does not come.
      answerLate.current = window.setTimeout(() => giveAnswer(answer, false), ANSWER_DRAWN_MS)
      return
    }
    // Where it is, is read once the window has come to rest: the page's parts move the window
    // in this same commit (a change above the window takes the window with it), after this.
    answerSeen.current = window.requestAnimationFrame(() => {
      const box = result()?.getBoundingClientRect()
      giveAnswer(answer, box !== undefined && box.top >= 0 && box.bottom <= window.innerHeight)
    })
  })
  useEffect(
    () => () => {
      window.clearTimeout(answerLate.current)
      window.cancelAnimationFrame(answerSeen.current)
    },
    [],
  )
}
