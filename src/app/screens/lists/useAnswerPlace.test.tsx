import { useRef } from 'react'
import { render } from '@testing-library/react'
import { ANSWER_DRAWN_MS, useAnswerPlace } from './useAnswerPlace.ts'
import type { Actions } from './useEditorActions.ts'

type Answer = NonNullable<Actions['answer']>

function Part({ answer, give, shown, leaving = false }: { answer: Answer | null; give: Actions['giveAnswer']; shown: boolean; leaving?: boolean }) {
  const area = useRef<HTMLDivElement>(null)
  useAnswerPlace(area, 'own', { answer, giveAnswer: give })
  return (
    <div ref={area}>
      {/* (A result that is being wiped away: its part is inert for the time of the fold.) */}
      {leaving ? (
        <div inert>
          <p id="old" data-link-result="own" />
        </div>
      ) : null}
      {shown ? <p id="new" data-link-result="own" /> : null}
    </div>
  )
}

const frames = () => new Promise((resolve) => setTimeout(resolve, 60))

describe('useAnswerPlace', () => {
  const tops = new Map<string, number>()
  beforeEach(() => {
    tops.clear()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = tops.get(this.id) ?? 0
      return { top, bottom: top + 40, height: 40 } as DOMRect
    })
  })
  afterEach(() => vi.restoreAllMocks())

  it('says that the result is in view once it is drawn there, and that it is not when it is outside the window', async () => {
    const give = vi.fn()
    const answer: Answer = { part: 'own', words: 'Sharing stopped.' }
    tops.set('new', 100)
    const { rerender } = render(<Part answer={answer} give={give} shown />)
    await frames()
    expect(give.mock.calls).toEqual([[answer, true]])
    give.mockClear()
    const next: Answer = { part: 'own', words: 'New link ready.' }
    tops.set('new', window.innerHeight + 10)
    rerender(<Part answer={next} give={give} shown />)
    await frames()
    expect(give.mock.calls).toEqual([[next, false]])
  })

  it('waits a moment for a result that is not drawn yet, and gives the answer as not seen when none comes', async () => {
    const give = vi.fn()
    const answer: Answer = { part: 'own', words: 'Sharing stopped.' }
    const { rerender } = render(<Part answer={answer} give={give} shown={false} />)
    await frames()
    expect(give).not.toHaveBeenCalled()
    // It comes a commit later, in view.
    rerender(<Part answer={answer} give={give} shown />)
    await frames()
    expect(give.mock.calls).toEqual([[answer, true]])
    give.mockClear()
    const next: Answer = { part: 'own', words: 'New link ready.' }
    rerender(<Part answer={next} give={give} shown={false} />)
    await new Promise((resolve) => setTimeout(resolve, ANSWER_DRAWN_MS + 60))
    expect(give.mock.calls).toEqual([[next, false]])
  })

  it('a result that is being wiped away is the result of the send before: it is not where this answer is', async () => {
    const give = vi.fn()
    const answer: Answer = { part: 'own', words: 'Sharing stopped.' }
    // The old result is in view, in a part that is leaving; the new one has not come.
    tops.set('old', 100)
    const { rerender } = render(<Part answer={answer} give={give} shown={false} leaving />)
    await frames()
    expect(give).not.toHaveBeenCalled()
    // The new one comes below the window while the old one is still leaving.
    tops.set('new', window.innerHeight + 10)
    rerender(<Part answer={answer} give={give} shown leaving />)
    await frames()
    expect(give.mock.calls).toEqual([[answer, false]])
  })

  it('an answer for the page\'s other link is left to that link\'s part', async () => {
    const give = vi.fn()
    render(<Part answer={{ part: 'main', words: 'Sharing stopped.' }} give={give} shown />)
    await new Promise((resolve) => setTimeout(resolve, ANSWER_DRAWN_MS + 60))
    expect(give).not.toHaveBeenCalled()
  })
})
