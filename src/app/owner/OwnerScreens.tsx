// The site owner's screens (PRD FR-31 to FR-35), loaded on first use:
//
// - FrontPageScreen: what a visitor sees at the site's address.
// - OwnerSignInScreen (#/owner, and in place of any owner screen a visitor opens).
// - ClaimScreen (#/owner/claim): "Make this site mine", the owner id and how to set it.
// - PasskeysScreen (#/owner/passkeys): add, rename and remove passkeys.
// - OwnerAppScreen (#/owner/app): the browser side of confirming the Android app as the owner.
// - WelcomeScreen: the first visit on an owned site (also the Android app's first question).

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation } from 'wouter'
import { useLiveQuery } from 'dexie-react-hooks'
import { Check, Copy, Download, ExternalLink, KeyRound, LogIn, Pencil, Plus, RefreshCw, Smartphone, Trash2, Users } from 'lucide-react'
import { Button, EmptyState, LinkButton, List, ListRow, SectionHeader, Skeleton, TextField, TwoTone } from '../../ui/index.ts'
import { BottomSheet } from '../../ui/components/BottomSheet.tsx'
import { StepScreen } from '../../ui/components/StepScreen.tsx'
import { addGuestListFromLink, isHippoError, watchTransfer, type OutgoingTransfer } from '../../core/index.ts'
import { encodeOwnerId } from '../../core/owner/owner-id.ts'
import { fetchFrontPage, type FrontList, type FrontPayload } from '../../core/owner/front-page.ts'
import { ownerRelays } from '../../core/owner/owner-sync.ts'
import { addPasskey, claimSite, lockEveryoneOut, removePasskey, replaceOwnerId } from '../../core/owner/service.ts'
import { SITE_KEY_LOST_KEY } from '../../core/owner/owner-state.ts'
import { sanitizeSiteKey, SITE_SETTING_KEY } from '../../core/owner/site-key.ts'
import { cleanPasskeyLabel, listPasskeys, PASSKEY_LABEL_MAX, renamePasskey } from '../../core/owner/passkeys.ts'
import { useCore } from '../core/context.ts'
import { useItems, useSharedLists } from '../core/data.ts'
import { useNotify } from '../core/notify.ts'
import { startAccountSync } from '../core/account.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { ScreenMessage } from '../layout/ScreenMessage.tsx'
import { downloadBackup } from '../lib/backup-file.ts'
import { formatAdded, possessive } from '../lib/format.ts'
import { openInAppHref } from '../lib/app-route.ts'
import { offersOpenInApp } from '../pwa/open-in-app.ts'
import { installGuideFor, readInstallEnv } from '../pwa/guide.ts'
import { isNativeApp, openSiteInBrowser, siteFileFetcher } from '../native/index.ts'
import { reloadIntoNewBuild } from '../pwa/reload.ts'
import { makeDeviceLink } from '../screens/account/device-link.ts'
import { GiverPlaceContext } from '../screens/giver/place.ts'
import { addPasskeyUrl, canonicalSite, ownerConfirmUrl, passkeyPlace } from './handoff.ts'
import { OwnerSignIn } from './OwnerSignIn.tsx'
import { startOwnerSync } from './owner-boot.ts'
import { createPasskey, passkeyErrorText, PasskeyError, passkeysAvailable } from './passkey.ts'
import { configuredOwnerId, configuredOwnerPubkey, refreshOwnerFromSite, useConfiguredOwner, useSiteRole } from './site-owner.ts'
import './owner.css'

const GiverScreen = lazy(() => import('../screens/giver/GiverScreen.tsx').then((m) => ({ default: m.GiverScreen })))

/** The payload of a device link (the part after #/t/). */
function transferPayloadOf(t: OutgoingTransfer): string {
  return /#\/t\/([A-Za-z0-9_-]{1,4096})$/.exec(t.url)?.[1] ?? ''
}

function Loading({ title }: { title: string }) {
  return (
    <AppScreen title={title} compactTitle busy>
      <div className="app-stack">
        <Skeleton height={120} shape="tile" />
      </div>
    </AppScreen>
  )
}

// ------------------------------------------------------------------ front page (visitors)

/**
 * For a browser that had its own wishes here before the site had an owner: they stay, and can be
 * saved. Never on a device that holds the site key or is signed in to an account: what it holds may
 * be the owner's (the owner's own sign-out removes the owner's data, PROTOCOL.md 13.1).
 */
function KeptDataNote() {
  const core = useCore()
  const notify = useNotify()
  const items = useItems(true)
  const lists = useSharedLists()
  const foreign = useLiveQuery(async () => {
    const [site, account] = await core.db.settings.bulkGet(['site', 'account'])
    return site === undefined && account === undefined
  }, [core])
  const [busy, setBusy] = useState(false)
  if (!items || !lists || !foreign || items.length + lists.length === 0) return null
  const save = async () => {
    setBusy(true)
    try {
      const outcome = await downloadBackup(core.db, core.now())
      if (outcome !== 'cancelled') notify('Backup saved. Keep the file somewhere private.')
    } catch {
      notify('The backup could not be saved. Please try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="app-stack app-stack--tight owner-kept" aria-labelledby="owner-kept">
      <h2 id="owner-kept" className="app-section-title">
        Your wishlist on this browser
      </h2>
      <p className="app-note">This browser has a wishlist from before this site had an owner. The site no longer opens it: save a backup to keep it.</p>
      <div>
        <Button variant="secondary" size="md" icon={<Download />} loading={busy} onClick={() => void save()}>
          Save a backup
        </Button>
      </div>
    </section>
  )
}

function FrontFooter() {
  return (
    <div className="app-stack app-stack--tight owner-front-footer">
      <KeptDataNote />
      <div>
        <LinkButton href="#/owner" variant="ghost" size="md" icon={<LogIn />}>
          Owner sign in
        </LinkButton>
      </div>
    </div>
  )
}

type FrontState = { kind: 'loading' } | { kind: 'offline' } | { kind: 'none' } | { kind: 'found'; payload: FrontPayload } | { kind: 'single'; topic: string; highlight?: string; ownerName?: string } | { kind: 'broken' }

/** One entry on the front page: a list's link, or the wishlist's link and one list inside it. */
const entryKey = (l: FrontList): string => (l.highlight ? `${l.link}/${l.highlight}` : l.link)

/** Fetches the front page and, for a single list, adds it as a list shared with this device. */
async function readFront(core: ReturnType<typeof useCore>): Promise<FrontState> {
  const pub = configuredOwnerPubkey()
  if (!pub) return { kind: 'none' }
  const transport = core.transports(await ownerRelays(core.db))
  const got = await fetchFrontPage(transport, pub, core.now)
  if (got.kind !== 'found') return { kind: got.kind }
  if (got.payload.lists.length !== 1) return { kind: 'found', payload: got.payload }
  try {
    const only = got.payload.lists[0]
    const g = await addGuestListFromLink(core, only?.link ?? '')
    return {
      kind: 'single',
      topic: g.topic,
      ...(only?.highlight ? { highlight: only.highlight } : {}),
      ...(got.payload.ownerName ? { ownerName: got.payload.ownerName } : {}),
    }
  } catch {
    return { kind: 'broken' }
  }
}

export function FrontPageScreen() {
  const core = useCore()
  const [, navigate] = useLocation()
  const owner = useConfiguredOwner()
  const [state, setState] = useState<FrontState>({ kind: 'loading' })
  const [opening, setOpening] = useState<string | null>(null)

  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    void readFront(core).then((next) => {
      if (live) setState(next)
    })
    return () => {
      live = false
    }
  }, [core, owner, attempt])
  const load = () => {
    setState({ kind: 'loading' })
    setAttempt((n) => n + 1)
  }

  const open = async (entry: FrontList) => {
    if (opening) return
    setOpening(entryKey(entry))
    try {
      const g = await addGuestListFromLink(core, entry.link)
      // A list inside the shared wishlist opens on its own, like its own link does.
      navigate(`/g/${g.topic}${entry.highlight ? `/${entry.highlight}` : ''}`)
    } catch {
      setOpening(null)
      setState({ kind: 'broken' })
    }
  }

  if (state.kind === 'loading') return <Loading title="Opening…" />

  if (state.kind === 'single') {
    return (
      <GiverPlaceContext value={{ canRemove: false, footer: <FrontFooter /> }}>
        <Suspense fallback={<Loading title="Opening list…" />}>
          <GiverScreen topic={state.topic} highlight={state.highlight} routed={false} />
        </Suspense>
      </GiverPlaceContext>
    )
  }

  if (state.kind === 'found') {
    const name = state.payload.ownerName
    return (
      <AppScreen title={name ? <TwoTone tone="on-hero" muted={`${name}'s`} bright="gift lists" /> : 'Gift lists'} width="wide">
        <section className="app-stack" aria-labelledby="front-lists">
          <SectionHeader title={<span id="front-lists">Choose a list</span>} />
          {state.payload.lists.length === 0 ? (
            <EmptyState title="Nothing is shared here yet" description="Check back later." />
          ) : (
            <List aria-label="Lists on this site">
              {state.payload.lists.map((l) => (
                <ListRow key={entryKey(l)} onClick={() => void open(l)} title={l.name} secondary={opening === entryKey(l) ? 'Opening…' : 'Open the list'} leading={<Users aria-hidden="true" />} />
              ))}
            </List>
          )}
        </section>
        <FrontFooter />
      </AppScreen>
    )
  }

  const offline = state.kind === 'offline'
  return (
    <AppScreen title={offline ? 'Hippo cannot reach its sync servers' : state.kind === 'broken' ? 'This list does not open' : 'Nothing shared here yet'} compactTitle>
      <ScreenMessage
        actions={
          <Button variant="secondary" size="md" icon={<RefreshCw />} onClick={load}>
            Try again
          </Button>
        }
      >
        <p>
          {offline
            ? 'Check the connection and try again.'
            : state.kind === 'broken'
              ? 'The owner may have stopped sharing it. Try again later.'
              : 'If the owner sent you a link, open that instead.'}
        </p>
      </ScreenMessage>
      <FrontFooter />
    </AppScreen>
  )
}

// ------------------------------------------------------------------ owner sign in

/** A device that holds a different owner id than the site reports (after "Replace owner id"). */
function OtherKeyNote() {
  const site = useSiteKeyLive()
  if (!site) return null
  return (
    <div className="app-banner" role="note">
      <div className="app-banner__body">
        <p className="app-banner__title">This device has a different owner id</p>
        <p>If you replaced your owner id, set the new one on your site and redeploy.</p>
        <div>
          <LinkButton href="#/owner/claim" variant="secondary" size="md">
            Your owner id
          </LinkButton>
        </div>
      </div>
    </div>
  )
}

export function OwnerSignInScreen({ after }: { after?: string }) {
  const role = useSiteRole()
  if (role === undefined) return <Loading title="Owner sign in" />
  if (role === 'owner') {
    return (
      <AppScreen title="You are the owner" compactTitle back="#/" backLabel="Home">
        <ScreenMessage
          actions={
            <LinkButton href={`#${after ?? '/'}`} variant="primary">
              Continue
            </LinkButton>
          }
        >
          <p>This device is signed in as the owner.</p>
        </ScreenMessage>
      </AppScreen>
    )
  }
  if (role === 'unowned') {
    return (
      <AppScreen title="This site has no owner" compactTitle back="#/" backLabel="Home">
        <ScreenMessage
          actions={
            <LinkButton href="#/" variant="primary">
              Go home
            </LinkButton>
          }
        >
          <p>To make it yours, open Settings and choose Make this site mine.</p>
        </ScreenMessage>
      </AppScreen>
    )
  }
  return (
    <AppScreen title="Owner sign in" back="#/" backLabel="Back to the lists">
      <p className="app-note">Only the owner can change wishes and lists.</p>
      <OtherKeyNote />
      <OwnerSignIn {...(after ? { after } : {})} />
    </AppScreen>
  )
}

// ------------------------------------------------------------------ make this site mine

function useSiteKeyLive() {
  const { db } = useCore()
  return useLiveQuery(async () => sanitizeSiteKey((await db.settings.get(SITE_SETTING_KEY))?.value) ?? null, [db])
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/** Does the site's hippo.json report `ownerId` (the redeploy finished)? Never throws. */
async function siteReports(ownerId: string): Promise<boolean> {
  try {
    // In the Android app the site is elsewhere: ask it through the app's hardened fetch.
    const nativeFetch = isNativeApp() ? siteFileFetcher() : undefined
    let text: string
    if (nativeFetch) {
      const file = await nativeFetch(`${canonicalSite()}hippo.json`)
      if (file.status < 200 || file.status >= 300) return false
      text = file.body
    } else {
      const res = await fetch(new URL('hippo.json', window.location.href).href, { cache: 'no-store', credentials: 'omit' })
      if (!res.ok) return false
      text = await res.text()
    }
    if (text.length > 16 * 1024) return false
    const info = JSON.parse(text) as { owner?: unknown }
    return typeof info.owner === 'string' && info.owner.trim().toLowerCase() === ownerId
  } catch {
    return false
  }
}

/** Polls the site's hippo.json every 15 seconds until it reports `ownerId`. */
function useDeployedOwner(ownerId: string | undefined): { matches: boolean; checking: boolean; check: () => void } {
  const [matches, setMatches] = useState(false)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    if (!ownerId || matches) return
    let live = true
    const probe = () =>
      void siteReports(ownerId).then((ok) => {
        if (live && ok) setMatches(true)
      })
    probe()
    const id = window.setInterval(probe, 15_000)
    return () => {
      live = false
      window.clearInterval(id)
    }
  }, [ownerId, matches])
  const check = () => {
    if (!ownerId) return
    setChecking(true)
    void siteReports(ownerId).then((ok) => {
      setMatches(ok)
      setChecking(false)
    })
  }
  return { matches, checking, check }
}

export function ClaimScreen() {
  const core = useCore()
  const notify = useNotify()
  const role = useSiteRole()
  const site = useSiteKeyLive()
  const passkeys = useLiveQuery(() => listPasskeys(core.db), [core])
  const lost = useLiveQuery(async () => (await core.db.settings.get(SITE_KEY_LOST_KEY))?.value as { pubkey?: string } | undefined, [core])
  const [busy, setBusy] = useState(false)
  const [working, setWorking] = useState(false)
  const [sheet, setSheet] = useState<'none' | 'replace' | 'lockout'>('none')
  const [lockedOut, setLockedOut] = useState(false)
  // The heading to focus once it is on the page: it appears a little after the action finishes
  // (the owner id comes from a live query), so focusing right away can miss it.
  const focusNext = useRef<'claim-id' | 'claim-locked' | null>(null)
  const ownerId = site ? encodeOwnerId(site.pubkey) : undefined
  const configured = configuredOwnerId()
  const deployed = useDeployedOwner(role === 'owner' ? undefined : ownerId)
  // The site reports this id, but this page is the build from before: load the new one.
  const olderBuild = deployed.matches && configured !== ownerId
  const yours = role === 'owner' || deployed.matches
  useEffect(() => {
    if (!olderBuild) return
    if (isNativeApp()) void refreshOwnerFromSite(siteFileFetcher(), Date.now(), true)
    else void reloadIntoNewBuild()
  }, [olderBuild])
  const hasSite = Boolean(site)
  const focusWhenShown = (id?: 'claim-id' | 'claim-locked') => {
    if (id) focusNext.current = id
    const el = focusNext.current ? document.getElementById(focusNext.current) : null
    if (!el) return
    el.focus()
    focusNext.current = null
  }
  useEffect(focusWhenShown, [hasSite, lockedOut])

  const claim = async () => {
    setBusy(true)
    try {
      // Another device may have claimed the site already: read the account first when signed in.
      if (await core.db.settings.get('account')) {
        await startAccountSync(core)
        const { syncAccountNow } = await import('../core/account-runtime.ts')
        await Promise.race([syncAccountNow(), new Promise((r) => setTimeout(r, 8000))])
      }
      await claimSite(core)
      await startAccountSync(core)
      startOwnerSync(core)
      focusWhenShown('claim-id')
    } catch {
      notify('Could not make the owner id. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const replace = async () => {
    setWorking(true)
    try {
      await replaceOwnerId(core)
      startOwnerSync(core)
      setSheet('none')
      notify('New owner id made. Set it on your site.')
    } catch {
      notify('Could not make a new owner id. Please try again.')
    } finally {
      setWorking(false)
    }
  }

  const lockOut = async () => {
    setWorking(true)
    try {
      await lockEveryoneOut(core)
      await startAccountSync(core)
      startOwnerSync(core)
      setSheet('none')
      setLockedOut(true)
      focusWhenShown('claim-locked')
    } catch {
      notify('That did not work. Nothing was changed.')
    } finally {
      setWorking(false)
    }
  }

  if (site === undefined || role === undefined) return <Loading title="Make this site mine" />
  const snippet = `{ "owner": "${ownerId ?? ''}" }`

  return (
    <AppScreen area="settings" title={yours ? 'This site is yours' : 'Make this site mine'} back="#/settings" backLabel="Back to Settings">
      {lockedOut ? (
        <div className="app-banner" role="status">
          <div className="app-banner__body">
            <p className="app-banner__title" id="claim-locked" tabIndex={-1}>
              Two things to do now
            </p>
            <ol className="app-steps">
              <li>Save your new recovery code. The old one no longer works.</li>
              <li>Set the new owner id (below) on your site and redeploy. Until then, this device is not its owner.</li>
            </ol>
            <div>
              <LinkButton href="#/account/code" variant="primary" size="md">
                Show new code
              </LinkButton>
            </div>
          </div>
        </div>
      ) : null}
      {lost?.pubkey && site ? (
        <p className="app-banner" role="note">
          Another of your devices made an owner id first. This device now uses that one.
        </p>
      ) : null}
      {!site ? (
        <section className="app-stack" aria-labelledby="claim-how">
          <h2 id="claim-how" className="app-section-title">
            What changes
          </h2>
          <ul className="owner-facts">
            <li>Visitors see the lists you choose.</li>
            <li>Only you can add or change wishes.</li>
            <li>You set an owner id on your site once.</li>
            <li>Sync turns on for your devices.</li>
          </ul>
          <div>
            <Button variant="primary" icon={<KeyRound />} loading={busy} onClick={() => void claim()} data-testid="claim-site">
              Make this site mine
            </Button>
          </div>
        </section>
      ) : (
        <>
          <section className="app-stack" aria-labelledby="claim-id">
            <h2 id="claim-id" className="app-section-title" tabIndex={-1}>
              Your owner id
            </h2>
            <p className="app-code owner-id" translate="no" data-testid="owner-id">
              {ownerId}
            </p>
            <div>
              <Button variant="secondary" size="md" icon={<Copy />} onClick={() => void copyText(ownerId ?? '').then((ok) => notify(ok ? 'Owner id copied.' : 'Copy did not work. Select the id and copy it.'))}>
                Copy owner id
              </Button>
            </div>
            <p className="owner-status" role="status" data-testid="claim-status">
              {olderBuild ? (
                <>
                  <Check aria-hidden="true" size={18} /> This site reports your owner id. Loading the new version…
                </>
              ) : yours ? (
                <>
                  <Check aria-hidden="true" size={18} /> This site reports your owner id. Visitors now see your front page.
                </>
              ) : configured && configured !== ownerId ? (
                'This site reports a different owner id. Set the one above, then redeploy.'
              ) : deployed.checking ? (
                'Checking the site…'
              ) : (
                'Waiting for the site to report this id. Checking every 15 seconds.'
              )}
            </p>
            {olderBuild && !isNativeApp() ? (
              <div>
                <Button variant="primary" size="md" icon={<RefreshCw />} onClick={() => void reloadIntoNewBuild()}>
                  Reload to finish
                </Button>
              </div>
            ) : null}
          </section>

          {yours ? null : (
            <section className="app-stack" aria-labelledby="claim-set">
              <h2 id="claim-set" className="app-section-title">
                Set it on your site
              </h2>
              <p className="app-note">Choose one way.</p>
              <h3 className="field__label">On Vercel</h3>
              <ol className="app-steps">
                <li>In your Vercel project, open Settings, Environment Variables.</li>
                <li>
                  Add <code>HIPPO_OWNER</code> with your owner id as the value, for Production.
                </li>
                <li>In Deployments, open the latest one&apos;s menu and choose Redeploy.</li>
              </ol>
              <h3 className="field__label">In your repository</h3>
              <ol className="app-steps">
                <li>
                  Add <code>hippo.config.json</code> at the top of the repository.
                </li>
                <li>Put this in it:</li>
              </ol>
              <pre className="app-code owner-config" translate="no" data-testid="owner-config">
                {snippet}
              </pre>
              <div>
                <Button variant="secondary" size="md" icon={<Copy />} onClick={() => void copyText(snippet).then((ok) => notify(ok ? 'File contents copied.' : 'Copy did not work. Select the text and copy it.'))}>
                  Copy file contents
                </Button>
              </div>
              <p className="app-note">Commit it. Your host redeploys, and Hippo updates keep this file.</p>
              <div>
                <Button variant="ghost" size="md" icon={<RefreshCw />} loading={deployed.checking} onClick={deployed.check}>
                  Check now
                </Button>
              </div>
            </section>
          )}

          <section className="app-stack" aria-labelledby="claim-next">
            <h2 id="claim-next" className="app-section-title">
              Next: add a passkey
            </h2>
            <p className="app-note">
              {passkeys && passkeys.length > 0
                ? `You have ${passkeys.length === 1 ? 'one passkey' : `${passkeys.length} passkeys`}.`
                : 'A passkey signs you in on a new browser with your fingerprint, face or screen lock.'}
            </p>
            <div>
              <LinkButton href="#/owner/passkeys" variant={passkeys && passkeys.length > 0 ? 'secondary' : 'primary'} icon={<KeyRound />}>
                {passkeys && passkeys.length > 0 ? 'Your passkeys' : 'Add a passkey'}
              </LinkButton>
            </div>
          </section>

          <LockOutSection onLockOut={() => setSheet('lockout')} onReplace={() => setSheet('replace')} />
        </>
      )}

      <BottomSheet open={sheet === 'lockout'} onClose={() => setSheet('none')} title="Lock everyone else out?">
        <div className="app-stack">
          <p className="app-note">{LOCK_OUT_EFFECT}</p>
          <div className="app-row app-row--fill">
            <Button variant="danger" fullWidth loading={working} onClick={() => void lockOut()} data-testid="lock-out-confirm">
              Lock everyone else out
            </Button>
            <Button variant="secondary" fullWidth disabled={working} onClick={() => setSheet('none')}>
              Cancel
            </Button>
          </div>
        </div>
      </BottomSheet>

      <BottomSheet open={sheet === 'replace'} onClose={() => setSheet('none')} title="Replace only your owner id?">
        <div className="app-stack">
          <p className="app-note">Until you set the new id on your site and redeploy, this device is not its owner. The front page moves to the new id; passkeys keep working.</p>
          <p className="app-note app-note--warning">Your recovery code stays the same: anyone who had it, a device link or one of your signed-in devices keeps access. If that may be so, use Lock everyone else out.</p>
          <div className="app-row app-row--fill">
            <Button variant="danger" fullWidth loading={working} onClick={() => void replace()}>
              Replace owner id
            </Button>
            <Button variant="secondary" fullWidth disabled={working} onClick={() => setSheet('none')}>
              Cancel
            </Button>
          </div>
        </div>
      </BottomSheet>
    </AppScreen>
  )
}

/** What "Lock everyone else out" does, in one place for the sheet and Settings. */
export const LOCK_OUT_EFFECT =
  'You get a new recovery code and owner id. The old code, device links and your other signed-in devices stop working. Then sign your devices in with the new code, and set the new owner id on your site and redeploy. Until you redeploy, this device is not the owner here, and whoever had access can still change what your passkeys open.'

/** "If someone else may have had access": the lock-out, and replacing only the owner id. */
function LockOutSection({ onLockOut, onReplace }: { onLockOut: () => void; onReplace: () => void }) {
  return (
    <section className="app-stack" aria-labelledby="claim-lockout">
      <h2 id="claim-lockout" className="app-section-title">
        If someone else had access
      </h2>
      <p className="app-note">Change both your recovery code and owner id: changing only one does not lock them out.</p>
      <div className="app-row">
        <Button variant="danger" size="md" onClick={onLockOut} data-testid="lock-out">
          Lock everyone else out
        </Button>
        <Button variant="ghost" size="md" icon={<RefreshCw />} onClick={onReplace}>
          Replace owner id only
        </Button>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ passkeys

function defaultLabel(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/iPhone|iPad/.test(ua)) return 'iPhone or iPad'
  if (/Android/.test(ua)) return 'Android phone'
  if (/Macintosh/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows computer'
  return 'This device'
}

export function PasskeysScreen() {
  const core = useCore()
  const notify = useNotify()
  const passkeys = useLiveQuery(() => listPasskeys(core.db), [core])
  const site = useSiteKeyLive()
  const [label, setLabel] = useState(defaultLabel)
  const [busy, setBusy] = useState<'none' | 'add' | 'rename' | 'remove' | 'app'>('none')
  const [error, setError] = useState<string | undefined>()
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null)
  const [removing, setRemoving] = useState<{ id: string; label: string } | null>(null)
  const native = isNativeApp()
  const place = native ? null : passkeyPlace(window.location.href, canonicalSite())

  const add = async () => {
    if (busy !== 'none' || place?.kind !== 'here') return
    const clean = cleanPasskeyLabel(label)
    if (!clean) {
      setError(`Give the passkey a name of up to ${PASSKEY_LABEL_MAX} characters.`)
      return
    }
    setBusy('add')
    setError(undefined)
    try {
      const made = await createPasskey(place.rpId, clean)
      const result = await addPasskey(core, { label: clean, credentialId: made.credentialId, prf: made.prf })
      await startAccountSync(core)
      startOwnerSync(core)
      notify(result.kind === 'ready' ? 'Passkey added.' : 'Passkey added. It works once it has synced.')
    } catch (e) {
      if (e instanceof PasskeyError) setError(passkeyErrorText(e.reason))
      else if (isHippoError(e)) setError('Could not add the passkey. Please try again.')
      else setError(e instanceof Error && /already/.test(e.message) ? 'This passkey is already on the list.' : 'Could not add the passkey. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  const addInBrowser = async () => {
    setBusy('app')
    setError(undefined)
    try {
      const transfer = await makeDeviceLink(core, canonicalSite())
      const payload = transferPayloadOf(transfer)
      if (!payload || !(await openSiteInBrowser(addPasskeyUrl(payload)))) setError('The browser did not open. Add the passkey on your Hippo site in a browser.')
    } catch {
      setError('Could not prepare the browser. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  const rename = async () => {
    if (!renaming) return
    setBusy('rename')
    try {
      await renamePasskey(core.db, renaming.id, renaming.label)
      setRenaming(null)
    } catch {
      notify(`Use a name of 1 to ${PASSKEY_LABEL_MAX} characters.`)
    } finally {
      setBusy('none')
    }
  }

  const remove = async () => {
    if (!removing) return
    setBusy('remove')
    try {
      await removePasskey(core, removing.id)
      notify(`${removing.label} removed.`)
      setRemoving(null)
    } catch {
      notify('Could not remove the passkey. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  if (passkeys === undefined || site === undefined) return <Loading title="Passkeys" />
  if (!site) {
    return (
      <AppScreen area="settings" title="Passkeys" back="#/settings" backLabel="Back to Settings">
        <ScreenMessage
          actions={
            <LinkButton href="#/owner/claim" variant="primary">
              Make this site mine
            </LinkButton>
          }
        >
          <p>Make this site yours first.</p>
        </ScreenMessage>
      </AppScreen>
    )
  }

  return (
    <AppScreen area="settings" title="Passkeys" back="#/settings" backLabel="Back to Settings">
      <section className="app-stack" aria-labelledby="pk-list">
        <h2 id="pk-list" className="app-section-title">
          Your passkeys
        </h2>
        {passkeys.length === 0 ? (
          <p className="app-note">No passkeys yet.</p>
        ) : (
          <List aria-label="Your passkeys" data-testid="passkey-list">
            {passkeys.map((p) => (
              <ListRow
                key={p.id}
                leading={<KeyRound aria-hidden="true" />}
                title={p.label}
                secondary={`Added ${formatAdded(p.createdAt)}`}
                trailing={
                  <span className="owner-row-actions">
                    <Button variant="ghost" size="md" icon={<Pencil />} aria-label={`Rename ${p.label}`} onClick={() => setRenaming({ id: p.id, label: p.label })}>
                      Rename
                    </Button>
                    <Button variant="ghost" size="md" icon={<Trash2 />} aria-label={`Remove ${p.label}`} onClick={() => setRemoving({ id: p.id, label: p.label })}>
                      Remove
                    </Button>
                  </span>
                }
              />
            ))}
          </List>
        )}
      </section>

      <section className="app-stack" aria-labelledby="pk-add">
        <h2 id="pk-add" className="app-section-title">
          Add a passkey
        </h2>
        {native ? (
          <>
            <p className="app-note">Passkeys are made in the phone&apos;s browser. Confirm there, then make the passkey.</p>
            <div>
              <Button variant="primary" icon={<ExternalLink />} loading={busy === 'app'} onClick={() => void addInBrowser()}>
                Open the browser
              </Button>
            </div>
          </>
        ) : place?.kind === 'elsewhere' ? (
          <>
            <p className="app-note">{`Passkeys work only at ${place.host}.`}</p>
            <div>
              <LinkButton href={`${place.url}#/owner/passkeys`} variant="primary" icon={<ExternalLink />}>
                {`Go to ${place.host}`}
              </LinkButton>
            </div>
          </>
        ) : (
          <form
            className="app-stack"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              void add()
            }}
          >
            <TextField label="Passkey name" value={label} maxLength={PASSKEY_LABEL_MAX * 2} onChange={(e) => setLabel(e.target.value)} hint="Where it is saved, such as iCloud Keychain." />
            <div>
              <Button type="submit" variant="primary" icon={<Plus />} loading={busy === 'add'} disabled={!passkeysAvailable()} data-testid="add-passkey">
                Add a passkey
              </Button>
            </div>
          </form>
        )}
        {error ? (
          <p className="field__error" role="alert" data-testid="passkey-error">
            {error}
          </p>
        ) : null}
        <ul className="owner-facts">
          <li>Add one per passkey provider you use.</li>
          <li>A browser stays signed in until you sign out.</li>
          <li>Anyone with your recovery code is the owner.</li>
        </ul>
      </section>

      <BottomSheet open={renaming !== null} onClose={() => setRenaming(null)} title="Rename passkey">
        <form
          className="app-stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void rename()
          }}
        >
          <TextField label="Name" value={renaming?.label ?? ''} maxLength={PASSKEY_LABEL_MAX * 2} onChange={(e) => setRenaming((r) => (r ? { ...r, label: e.target.value } : r))} />
          <Button type="submit" variant="primary" fullWidth loading={busy === 'rename'}>
            Save name
          </Button>
        </form>
      </BottomSheet>

      <BottomSheet open={removing !== null} onClose={() => setRemoving(null)} title={`Remove ${removing?.label ?? 'this passkey'}?`}>
        <div className="app-stack">
          <p className="app-note">A new browser can no longer sign in with it; signed-in browsers stay signed in. Remove it from your passkey provider too.</p>
          <p className="app-note app-note--warning">If someone else may have this passkey, removing it is not enough: they may keep a copy that opens your Hippo. Use Lock everyone else out (Settings, Owner id).</p>
          <div className="app-row app-row--fill">
            <Button variant="danger" fullWidth loading={busy === 'remove'} onClick={() => void remove()}>
              Remove passkey
            </Button>
            <Button variant="secondary" fullWidth disabled={busy === 'remove'} onClick={() => setRemoving(null)}>
              Keep it
            </Button>
          </div>
        </div>
      </BottomSheet>
    </AppScreen>
  )
}

// ------------------------------------------------------------------ confirming the Android app (browser side)

export function OwnerAppScreen() {
  const core = useCore()
  const role = useSiteRole()
  const [transfer, setTransfer] = useState<OutgoingTransfer | null>(null)
  const [phase, setPhase] = useState<'idle' | 'making' | 'waiting' | 'moved' | 'cancelled' | 'failed'>('idle')
  // Only an Android phone's browser can hand the account to the app.
  const [phone] = useState(() => offersOpenInApp(installGuideFor(readInstallEnv(false))))
  useEffect(() => {
    if (!transfer) return
    return watchTransfer(core, transfer, (p) => {
      if (p === 'moved') setPhase('moved')
      else if (p === 'cancelled') setPhase('cancelled')
    })
  }, [core, transfer])
  // On the phone the link is made as the page opens, so the one press is "Open the Hippo app"
  // (the app still asks the person to confirm before it signs in).
  const autoMake = phone && role === 'owner' && phase === 'idle'
  useEffect(() => {
    if (!autoMake) return
    let live = true
    void makeDeviceLink(core, canonicalSite()).then(
      (t) => {
        if (!live) return
        setTransfer(t)
        setPhase('waiting')
      },
      () => {
        if (live) setPhase('failed')
      },
    )
    return () => {
      live = false
    }
  }, [autoMake, core])
  if (role === undefined) return <Loading title="Open the Hippo app" />
  if (!phone) {
    return (
      <AppScreen title="Open the Hippo app" back="#/" backLabel="Home">
        <ScreenMessage>
          <p>Do this on your Android phone: in the Hippo app, choose This is my Hippo, then Confirm in the browser.</p>
        </ScreenMessage>
      </AppScreen>
    )
  }
  if (role !== 'owner') {
    return (
      <AppScreen title="Confirm the Hippo app" back="#/" backLabel="Home">
        <p className="app-note">Sign in as the owner here first.</p>
        {role === 'visitor' ? <OwnerSignIn after="/owner/app" /> : <p className="app-note">This site has no owner yet.</p>}
      </AppScreen>
    )
  }

  const make = async () => {
    setPhase('making')
    try {
      const t = await makeDeviceLink(core, canonicalSite())
      setTransfer(t)
      setPhase('waiting')
    } catch {
      setPhase('failed')
    }
  }

  const payload = transfer ? transferPayloadOf(transfer) : ''
  return (
    <AppScreen title="Open the Hippo app" back="#/" backLabel="Home">
      <p className="move-status" role="status" aria-live="polite">
        {phase === 'moved' ? 'The app is signed in as the owner. You can close this tab.' : phase === 'cancelled' ? 'The link was cancelled.' : phase === 'failed' ? 'The link could not be made. Check the connection and try again.' : ''}
      </p>
      {phase === 'waiting' && payload ? (
        <section className="app-stack" aria-labelledby="owner-open">
          <h2 id="owner-open" className="app-section-title">
            Hand your Hippo to the app
          </h2>
          <p className="app-note">The app asks you to confirm. The link works once, for 15 minutes.</p>
          <div>
            <a className="btn btn--primary btn--lg" href={openInAppHref({ kind: 'transfer', payload }, ownerConfirmUrl())} data-testid="owner-open-app">
              <span className="btn__icon" aria-hidden="true">
                <Smartphone />
              </span>
              <span className="btn__label">Open the Hippo app</span>
            </a>
          </div>
        </section>
      ) : phase === 'failed' || phase === 'cancelled' ? (
        <div>
          <Button variant="primary" icon={<Smartphone />} onClick={() => void make()}>
            Try again
          </Button>
        </div>
      ) : phase === 'moved' ? null : (
        <p className="app-note" role="status">
          Making the link…
        </p>
      )}
    </AppScreen>
  )
}

// ------------------------------------------------------------------ the welcome (first visit on an owned site)

/**
 * The first thing a browser (or the Android app) that has not chosen yet sees on an owned site: the
 * owner's name, one sentence, "See the list" and a smaller "Owner sign in". Only the front page is
 * read here (no claims): the giver view, which downloads who is getting what, opens only after "See
 * the list", so the owner's own way to sign in never passes through it. The choice to see the list
 * is remembered per browser; in the app, either choice is.
 */
export function WelcomeScreen({ onSeeList, onOwner }: { onSeeList: () => void; onOwner: () => void }) {
  const core = useCore()
  const [name, setName] = useState<string | undefined>()
  useEffect(() => {
    const pub = configuredOwnerPubkey()
    if (!pub) return
    let live = true
    void ownerRelays(core.db)
      .then((relays) => fetchFrontPage(core.transports(relays), pub, core.now, 4000))
      .then((got) => {
        if (live && got.kind === 'found' && got.payload.ownerName) setName(got.payload.ownerName)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [core])
  const native = isNativeApp()
  return (
    <StepScreen
      className="owner-welcome"
      title={name ? `${possessive(name)} gift list` : 'A gift list for you'}
      description={
        <p>{`Mark a gift or chip in toward one. ${name ?? 'The owner'} will not see who is getting what.`}</p>
      }
      continueLabel="See the list"
      onContinue={onSeeList}
      secondaryAction={{ label: native ? 'This is my Hippo' : 'Owner sign in', onClick: onOwner }}
    />
  )
}
