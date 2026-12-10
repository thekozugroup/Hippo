import { useEffect } from 'react'
import { RotateCw } from 'lucide-react'
import { Button } from '../../ui/index.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { ScreenMessage } from '../layout/ScreenMessage.tsx'
import { pageTitle } from '../layout/titles.ts'

/**
 * Reloads into the newest version. If a newer service worker is waiting (the other tab may have
 * loaded the new code without it), it takes over first: otherwise the reload would bring back this
 * older code, which cannot open the upgraded database, and the screen would come back.
 */
async function reloadIntoNewest(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    const waiting = reg?.waiting
    if (waiting && navigator.serviceWorker) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 3000)
        navigator.serviceWorker.addEventListener(
          'controllerchange',
          () => {
            window.clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
        waiting.postMessage({ type: 'SKIP_WAITING' })
      })
    }
  } catch {
    // No service worker here (the Android app, or a browser without one): a plain reload is right.
  }
  window.location.reload()
}

/**
 * Shown when a newer Hippo in another tab upgraded the on-device database: this page's code is
 * older and has let go of it. Nothing is wrong with storage; reloading loads the new version.
 */
export function DatabaseUpdatedScreen() {
  useEffect(() => {
    document.title = pageTitle('Updated in another tab')
  }, [])
  return (
    <AppScreen title="Hippo was updated in another tab">
      <ScreenMessage
        actions={
          <Button variant="primary" icon={<RotateCw />} onClick={() => void reloadIntoNewest()}>
            Reload
          </Button>
        }
      >
        <p>Reload to continue. Your wishes are still saved on this device.</p>
      </ScreenMessage>
    </AppScreen>
  )
}
