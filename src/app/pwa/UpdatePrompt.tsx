import { useEffect, useRef } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { Button } from '../../ui/index.ts'
import { useNotify } from '../core/notify.ts'
import './UpdatePrompt.css'

/** How often an open Hippo asks for a new version. */
export const UPDATE_CHECK_MS = 60 * 60 * 1000

/**
 * Service worker registration with a "prompt" update flow: a new version
 * waits until the person chooses to reload, so an open session (a form
 * being filled in, a giver mid-claim) is never interrupted.
 */
export default function UpdatePrompt() {
  const notify = useNotify()
  // The hourly check, cleared when the prompt unmounts (a registration that answers later starts none).
  const timer = useRef<number | undefined>(undefined)
  const mounted = useRef(true)
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration || !mounted.current) return
      // Check for a new version every hour while the app stays open.
      window.clearInterval(timer.current)
      timer.current = window.setInterval(() => void registration.update().catch(() => undefined), UPDATE_CHECK_MS)
    },
  })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearInterval(timer.current)
      timer.current = undefined
    }
  }, [])

  useEffect(() => {
    if (!offlineReady) return
    // Never over a message someone may be reading (an import's result): after it.
    notify('Hippo is ready to work offline.', { whenFree: true })
    setOfflineReady(false)
  }, [offlineReady, notify, setOfflineReady])

  const reload = () => {
    updateServiceWorker(true).catch(() => notify('The new version did not load. Reload the page to get it.'))
  }

  // The live region is on the page before the banner appears, so screen readers announce it.
  return (
    <div aria-live="polite">
      {needRefresh ? (
        <div className="update-prompt frost frost--bar" role="region" aria-label="Update available">
          <p className="update-prompt__text">A new version of Hippo is ready.</p>
          <div className="update-prompt__actions">
            <Button variant="ghost" size="md" onClick={() => setNeedRefresh(false)}>
              Later
            </Button>
            <Button variant="primary" size="md" onClick={reload}>
              Reload
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
