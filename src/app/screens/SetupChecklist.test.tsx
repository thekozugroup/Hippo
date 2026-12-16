import { render } from '@testing-library/react'
import { createCore, MemoryTransport } from '../../core/index.ts'
import { CoreProvider } from '../core/CoreProvider.tsx'
import type { ChecklistTask } from '../core/onboarding.ts'
import { SetupChecklist } from './SetupChecklist.tsx'
import { forgetSeen } from './setup-seen.ts'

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

// The checklist remembers what it has seen as done for the visit to the app. Each test starts a
// new visit, and says what was seen before it where that matters.
beforeEach(forgetSeen)

/** A visit to Home earlier in the same visit to the app, with these tasks done. */
function seenBefore(tasks: ChecklistTask[]) {
  show(tasks).unmount()
}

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
    const first = show([task('wishes', true), task('share', false)])
    first.update([task('wishes', true), task('share', true)])
    first.unmount()
    const { container } = show([task('wishes', true), task('share', true)])
    expect(ticks(container)).toEqual(['still', 'still'])
  })

  it('plays the tick of a task finished on another screen, once', () => {
    seenBefore([task('wishes', true), task('share', true), task('install', false)])
    const first = show([task('wishes', true), task('share', true), task('install', true)])
    expect(ticks(first.container)).toEqual(['still', 'still', 'plays'])
    first.unmount()
    const second = show([task('wishes', true), task('share', true), task('install', true)])
    expect(ticks(second.container)).toEqual(['still', 'still', 'still'])
  })

  it('shows a task that first appears already done without playing it', () => {
    // The task for this site's owner is known a moment after the others, and is already done.
    const { container, update } = show([task('wishes', true), task('share', false)])
    update([task('wishes', true), task('share', false), task('passkey', true)])
    expect(ticks(container)).toEqual(['still', 'still'])
  })

  it('keeps a tick playing through later updates of the checklist', () => {
    const { container, update } = show([task('wishes', true), task('share', false), task('recovery', false)])
    update([task('wishes', true), task('share', true), task('recovery', false)])
    expect(ticks(container)).toEqual(['still', 'plays'])
    // Another task changes while the first tick is still on its way: it is not cut short.
    update([task('wishes', true), task('share', true), task('recovery', true)])
    expect(ticks(container)).toEqual(['still', 'plays', 'plays'])
  })

  it('a visit that only loaded (never settled) is not a visit that saw anything', () => {
    show([task('wishes', true)], false).unmount()
    // First settled showing: everything done is old news.
    const { container } = show([task('wishes', true), task('share', true)])
    expect(ticks(container)).toEqual(['still', 'still'])
  })
})
