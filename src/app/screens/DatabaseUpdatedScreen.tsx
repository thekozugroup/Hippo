import { useEffect } from 'react'
import { RotateCw } from 'lucide-react'
import { Button } from '../../ui/index.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { ScreenMessage } from '../layout/ScreenMessage.tsx'
import { pageTitle } from '../layout/titles.ts'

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
          <Button variant="primary" icon={<RotateCw />} onClick={() =>
              // Loaded only when pressed: the start of the app stays small. A failed load still reloads.
              void import('../lib/reload-newest.ts').then((m) => m.reloadIntoNewest(), () => window.location.reload())
            }>
            Reload
          </Button>
        }
      >
        <p>Reload to continue. Your wishes are still saved on this device.</p>
      </ScreenMessage>
    </AppScreen>
  )
}
