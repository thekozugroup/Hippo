import { useEffect } from 'react'
import { RotateCw } from 'lucide-react'
import { Button } from '../../ui/index.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { ScreenMessage } from '../layout/ScreenMessage.tsx'
import { pageTitle } from '../layout/titles.ts'

/** Shown when the on-device database cannot be opened, so nothing could be saved. */
export function StorageUnavailableScreen() {
  useEffect(() => {
    document.title = pageTitle('Cannot save on this device')
  }, [])
  return (
    <AppScreen title="Hippo cannot save on this device">
      <ScreenMessage
        actions={
          <Button variant="primary" icon={<RotateCw />} onClick={() => window.location.reload()}>
            Try again
          </Button>
        }
      >
        <p>This browser is not letting Hippo save right now.</p>
      </ScreenMessage>
      <section className="app-stack app-stack--tight" aria-labelledby="storage-help">
        <h2 id="storage-help" className="app-section-title">
          Things to try
        </h2>
        <ul className="app-steps">
          <li>Leave private or incognito browsing.</li>
          <li>Allow site data for this site.</li>
          <li>Close other Hippo tabs.</li>
          <li>Free up space on your device.</li>
        </ul>
      </section>
    </AppScreen>
  )
}
