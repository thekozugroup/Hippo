// Moving the owner between the website and the Android app (PRD FR-34, PROTOCOL.md section 13.5).
//
// WebAuthn does not run in the app's WebView for the site's host, so passkey steps happen in the
// browser, at the site's canonical address, and the account crosses with the existing device link
// (PROTOCOL.md section 12.6: single use, 15 minutes, confirmed with a tap on the receiving side):
//
// - Browser to app ("I'm the owner" in the app): the app opens <site>#/owner/app in the browser.
//   There the person uses their passkey (or is already signed in) and taps "Open the Hippo app".
//   The link is an Android intent link that names the app's package and carries the device link as
//   hippo://open/t/<payload>. Android hands an intent with a package only to that package, so
//   another app that registers the hippo: scheme cannot receive it. (A verified https App Link is
//   not used for this: Chrome does not hand a link to an app when the page that opens it is on the
//   same site, which this always is.)
// - App to browser (adding a passkey from the app): the app makes a device link for the site and
//   opens <site>#/owner/from-app/<payload> in the browser itself (never in an app, see the Browser
//   plugin). The page takes the payload out of the address before anything renders, the person
//   confirms the sign-in, and the passkey screen opens.
//
// The canonical address: a passkey belongs to one host (rp.id). When the website runs at another
// address of the same Hippo (a vercel.app address next to a custom domain), passkey steps send the
// person to the address the site was built for.

import { builtSiteAddress } from '../screens/account/address.ts'
import { siteAddress } from '../lib/site-address.ts'
import { isNativeApp } from '../native/platform.ts'

/** The site's own address (ends in `/`): built in on the website (or the loopback stand-in), the app's site in the app. */
export function canonicalSite(): string {
  return isNativeApp() ? siteAddress() : builtSiteAddress()
}

export type PasskeyPlace =
  /** Passkeys work on this page, for this host. */
  | { kind: 'here'; rpId: string }
  /** This page is another address of the site: passkey steps happen at `url`. */
  | { kind: 'elsewhere'; url: string; host: string }

/** Where passkeys for this site work, judged from this page's address. Pure. */
export function passkeyPlace(pageHref: string, site: string): PasskeyPlace {
  const page = new URL(pageHref)
  if (site) {
    try {
      const s = new URL(site)
      if (s.origin !== page.origin) return { kind: 'elsewhere', url: s.href, host: s.host }
    } catch {
      // No usable site address: this page decides.
    }
  }
  return { kind: 'here', rpId: page.hostname }
}

/** Where to go once the person is signed in as the owner (set before a sign-in that leaves the screen). */
let afterSignIn: string | undefined

export function setAfterSignIn(path: string | undefined): void {
  afterSignIn = path
}

export function takeAfterSignIn(): string | undefined {
  const p = afterSignIn
  afterSignIn = undefined
  return p
}

export function peekAfterSignIn(): string | undefined {
  return afterSignIn
}

/** The app's site page that confirms the owner in the browser (opened from the app). */
export function ownerConfirmUrl(site: string = canonicalSite()): string {
  return `${site}#/owner/app`
}

/** The site page that takes a device link from the app and continues to adding a passkey. */
export function addPasskeyUrl(payload: string, site: string = canonicalSite()): string {
  return `${site}#/owner/from-app/${payload}`
}

/**
 * Before anything renders: a page opened at `#/owner/from-app/<payload>` keeps the payload in memory
 * (as a device link), replaces the address with the receive screen, and remembers to open the
 * passkey screen after the sign-in. Returns the payload, if any. The caller holds it.
 */
export function takeFromAppLink(loc: Location = window.location, history: History = window.history): string | undefined {
  const m = /^#\/owner\/from-app\/([A-Za-z0-9_-]{1,4096})/.exec(loc.hash)
  if (!m?.[1]) return undefined
  const url = new URL(loc.href)
  url.hash = '/move/receive'
  history.replaceState(history.state, '', url.href)
  afterSignIn = '/owner/passkeys'
  return m[1]
}
