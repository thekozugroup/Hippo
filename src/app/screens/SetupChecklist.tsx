import { lazy, Suspense, useEffect, useState } from 'react'
import { Circle } from 'lucide-react'
import { List, ListRow, SectionHeader, SuccessCheck } from '../../ui/index.ts'
import { markSeen, type SharedList } from '../../core/index.ts'
import { useCore } from '../core/context.ts'
import { CHECKLIST_WISHES, type ChecklistTask } from '../core/onboarding.ts'
import { installTaskName, type InstallGuide } from '../pwa/guide.ts'

const InstallSheet = lazy(() => import('../pwa/InstallSheet.tsx'))

/**
 * Tasks already seen as done in this visit to the app. A task is confirmed once, when it is first
 * found done after that (it was finished on another screen): Home is opened many times, and a tick
 * that plays on every visit would say nothing. Null until the checklist first shows.
 */
const seen: { done: Set<string> | null } = { done: null }

/**
 * "Get set up" on Home after first-run setup: tasks that track real state (Hippo installed where
 * that is possible, wishes on the device, a shared list, a saved recovery code). It goes away when all are
 * done or when hidden. The install task opens this device's steps in a sheet.
 */
export function SetupChecklist({
  tasks,
  wishes,
  lists,
  install,
  settled = true,
}: {
  tasks: ChecklistTask[]
  wishes: number
  lists: readonly SharedList[]
  /** `openHref`: the Hippo Android app is installed here; the task opens it instead of the install steps. */
  install?: { guide: InstallGuide; installed: boolean; openHref?: string }
  /** False while some task's state is still loading (the account): nothing found done then is confirmed as new. */
  settled?: boolean
}) {
  const core = useCore()
  // null until first opened, so the sheet's code loads on first use and then stays mounted (focus returns to the row on close).
  const [sheet, setSheet] = useState<boolean | null>(null)
  const done = tasks.filter((t) => t.done).length
  // Ticks that play nothing: what was already seen as done (null until the tasks' state is known,
  // and until then every tick is still, so a state that is still loading never reads as news).
  const [quiet, setQuiet] = useState<Set<string> | null>(null)
  const doneKey = tasks.filter((t) => t.done).map((t) => t.id).join(' ')
  if (settled && quiet === null) {
    const ids = doneKey ? doneKey.split(' ') : []
    const before = seen.done
    setQuiet(new Set(before ? ids.filter((id) => before.has(id)) : ids))
  }
  useEffect(() => {
    if (!settled) return
    seen.done ??= new Set()
    for (const id of doneKey ? doneKey.split(' ') : []) seen.done.add(id)
  }, [doneKey, settled])
  const draft = lists.find((l) => l.status !== 'published')
  const text: Record<ChecklistTask['id'], { title: string; secondary?: string; href?: string }> = {
    install: install?.openHref
      ? { title: 'Open Hippo in the app', secondary: 'It is on this phone', href: install.openHref }
      : {
          title: install ? installTaskName(install.guide) : 'Install Hippo',
          secondary: install?.guide.kind === 'in-app' ? `Open Hippo in ${install.guide.realBrowser} first` : 'Opens like an app',
        },
    wishes: { title: 'Add three wishes', secondary: `${Math.min(wishes, CHECKLIST_WISHES)} of ${CHECKLIST_WISHES}`, href: '#/item/new' },
    // A list made during setup and not shared yet is shared from its page (with the wishlist).
    share: { title: 'Share your wishlist', secondary: 'Friends get a private link', href: draft ? `#/list/${draft.id}` : '#/list/main' },
    recovery: { title: 'Save your recovery code', secondary: 'Signs you in on other devices', href: '#/account/code' },
    claim: { title: 'Set your owner id', secondary: 'On your site, then redeploy', href: '#/owner/claim' },
    passkey: { title: 'Add a passkey', secondary: 'Sign in on a new browser', href: '#/owner/passkeys' },
  }
  return (
    <section className="app-stack app-stack--tight" aria-labelledby="setup-checklist">
      <SectionHeader
        title={<span id="setup-checklist">{`Get set up · ${done} of ${tasks.length}`}</span>}
        action={{ label: 'Hide', onClick: () => void markSeen(core.db, 'setupChecklist', Date.now()) }}
      />
      <List aria-label="Setup tasks">
        {tasks.map((t) => {
          const d = text[t.id]
          return (
            <ListRow
              key={t.id}
              {...(t.done ? {} : d.href ? { href: d.href } : { onClick: () => setSheet(true) })}
              leading={
                <span className={t.done ? 'setup-task__icon is-done' : 'setup-task__icon'} aria-hidden="true">
                  {t.done ? <SuccessCheck ring still={quiet === null || quiet.has(t.id)} /> : <Circle />}
                </span>
              }
              title={
                <>
                  {d.title}
                  {t.done ? <span className="sr-only"> (done)</span> : null}
                </>
              }
              {...(t.done ? { secondary: 'Done' } : d.secondary ? { secondary: d.secondary } : {})}
            />
          )
        })}
      </List>
      {install && sheet !== null ? (
        <Suspense fallback={null}>
          <InstallSheet open={sheet} onClose={() => setSheet(false)} guide={install.guide} installed={install.installed} />
        </Suspense>
      ) : null}
    </section>
  )
}
