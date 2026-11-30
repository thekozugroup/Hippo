import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import './index.css'
import App from './App.tsx'
import { startBoot } from './app/core/boot.ts'
import { getAppCore } from './app/core/core.ts'
import { handleStartupCapture } from './app/core/capture.ts'
import { applyTheme, readStoredTheme } from './app/core/theme.ts'
import { blockIfFramed } from './core/services/frame-guard.ts'
import { isNativeApp, startNativeShell } from './app/native/index.ts'
import { startStatusArea } from './app/layout/statusArea.ts'
import { holdTransferPayload, takeTransferFromLocation } from './app/lib/transfer-inbox.ts'
import { takeFromAppLink } from './app/owner/handoff.ts'
import { configuredOwnerId } from './app/owner/site-owner.ts'

// GitHub Pages cannot send frame-ancestors, so refuse to run inside another
// site's frame: show a message and start nothing (no database, no relays).
// The Android app's WebView is never framed, so the check is skipped there.
if (isNativeApp() || !blockIfFramed(window, document, window.location.href)) {
  // Before the first render: pinned theme (no flash), relay override, then
  // share-target / deep-link capture, which also strips the query string.
  applyTheme(readStoredTheme())
  // A transfer link (#/t/...): its secret leaves the address bar before anything else runs.
  takeTransferFromLocation()
  // The Android app handing the owner to the browser to add a passkey (#/owner/from-app/...): the
  // same device link, held the same way, with the passkey screen next.
  // Only on a site with an owner; elsewhere the address is left alone and leads nowhere.
  const fromApp = configuredOwnerId() ? takeFromAppLink() : undefined
  if (fromApp) holdTransferPayload(fromApp)
  const core = getAppCore()
  handleStartupCapture()
  // Likely a first run: paint the setup's background from the first frame and fetch setup now. Not on
  // a site with an owner, where a new visitor gets the owner's front page, never setup.
  if (!configuredOwnerId() && startBoot(core.db.name)) void import('./app/screens/onboarding/OnboardingScreen.tsx')

  const root = document.getElementById('root')
  if (!root) throw new Error('Missing #root element')

  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
  // Inside the Android app: back button, system bars, share target and the rest (src/app/native/).
  startNativeShell()
  // Under a top inset (the app, a Home Screen web app): the fade behind the status bar.
  startStatusArea()
}
