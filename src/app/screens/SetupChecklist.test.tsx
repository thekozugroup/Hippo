import { render } from '@testing-library/react'
import { createCore, MemoryTransport } from '../../core/index.ts'
import { CoreProvider } from '../core/CoreProvider.tsx'
import type { ChecklistTask } from '../core/onboarding.ts'
import { SetupChecklist } from './SetupChecklist.tsx'

const task = (id: ChecklistTask['id'], done: boolean) => ({ id, done }) as ChecklistTask

function show(tasks: ChecklistTask[], settled = true) {
  const core = createCore({ dbName: `checklist-${Math.random()}`, transport: new MemoryTransport() })
  const ui = (t: ChecklistTask[], s: boolean) => (
    <CoreProvider core={core}>
      <SetupChecklist tasks={t} wishes={1} lists={[]} settled={s} />
    </CoreProvider>
  )
  const view = render(ui(tasks, settled))
  return { ...view, update: (t: ChecklistTask[], s = true) => view.rerender(ui(t, s)) }
}

/** The ticks on screen, by whether they are shown without motion. */
const ticks = (root: HTMLElement) => [...root.querySelectorAll('.success-check')].map((el) => (el.classList.contains('success-check--still') ? 'still' : 'plays'))

// One file, one module: the checklist remembers what it has seen as done for the visit, so the
// tests run in order as one visit to the app.
describe('setup checklist ticks', () => {
  it('treats nothing as news while the tasks are still loading (the app has just opened)', () => {
    // The account has not loaded: a task that will turn out to be done long ago shows as not done.
    const { container, update } = show([task('wishes', true), task('recovery', false)], false)
    expect(ticks(container)).toEqual(['still'])
    // Loaded: it was done all along, so it is shown done without a confirmation.
    update([task('wishes', true), task('recovery', true)], true)
    expect(ticks(container)).toEqual(['still', 'still'])
  })

  it('plays nothing for what is already done when the checklist first shows', () => {
    const { container } = show([task('wishes', true), task('share', false)])
    expect(ticks(container)).toEqual(['still'])
  })

  it('plays the tick of a task finished while the checklist is open', () => {
    const { container, update } = show([task('wishes', true), task('share', false)])
    update([task('wishes', true), task('share', true)])
    expect(ticks(container)).toEqual(['still', 'plays'])
  })

  it('does not play that tick again on the next visit to Home', () => {
    const { container } = show([task('wishes', true), task('share', true)])
    expect(ticks(container)).toEqual(['still', 'still'])
  })

  it('plays the tick of a task finished on another screen, once', () => {
    const first = show([task('wishes', true), task('share', true), task('install', true)])
    expect(ticks(first.container)).toEqual(['still', 'still', 'plays'])
    first.unmount()
    const second = show([task('wishes', true), task('share', true), task('install', true)])
    expect(ticks(second.container)).toEqual(['still', 'still', 'still'])
  })

})
