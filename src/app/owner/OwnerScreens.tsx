// The site owner's screens (PRD FR-31 to FR-35), loaded on first use:
//
// - FrontPageScreen: what a visitor sees at the site's address.
// - OwnerSignInScreen (#/owner, and in place of any owner screen a visitor opens).
// - ClaimScreen (#/owner/claim): "Make this site mine", the owner id and how to set it.
// - PasskeysScreen (#/owner/passkeys): add, rename and remove passkeys.
// - OwnerAppScreen (#/owner/app): the browser side of confirming the Android app as the owner.
// - AppChoiceScreen: the Android app's first question on an owned site.

import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation } from 'wouter'
import { useLiveQuery } from 'dexie-react-hooks'
import { Check, Copy, Download, ExternalLink, KeyRound, LogIn, Pencil, Plus, RefreshCw, Smartphone, Trash2, Users } from 'lucide-react'
import { BottomSheet, Button, EmptyState, LinkButton, List, ListRow, SectionHeader, Skeleton, TextField, TwoTone } from '../../ui/index.ts'
import { addGuestListFromLink, isHippoError, watchTransfer, type OutgoingTransfer } from '../../core/index.ts'
import { encodeOwnerId } from '../../core/owner/owner-id.ts'
import { fetchFrontPage, type FrontPayload } from '../../core/owner/front-page.ts'
import { ownerRelays } from '../../core/owner/owner-sync.ts'
import { addPasskey, claimSite, removePasskey, replaceOwnerId } from '../../core/owner/service.ts'
import { sanitizeSiteKey, SITE_SETTING_KEY } from '../../core/owner/site-key.ts'
import { cleanPasskeyLabel, listPasskeys, PASSKEY_LABEL_MAX, renamePasskey } from '../../core/owner/passkeys.ts'
import { useCore } from '../core/context.ts'
import { useItems, useSharedLists } from '../core/data.ts'
import { useNotify } from '../core/notify.ts'
import { startAccountSync } from '../core/account.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { ScreenMessage } from '../layout/ScreenMessage.tsx'
import { downloadBackup } from '../lib/backup-file.ts'
import { formatAdded } from '../lib/format.ts'
import { openInAppHref } from '../lib/app-route.ts'
import { isNativeApp, openSiteInBrowser } from '../native/index.ts'
import { makeDeviceLink } from '../screens/account/device-link.ts'
import { GiverPlaceContext } from '../screens/giver/place.ts'
import { addPasskeyUrl, canonicalSite, ownerConfirmUrl, passkeyPlace } from './handoff.ts'
import { OwnerSignIn } from './OwnerSignIn.tsx'
import { startOwnerSync } from './owner-boot.ts'
import { createPasskey, passkeyErrorText, PasskeyError, passkeysAvailable } from './passkey.ts'
import { setAppChoice } from './app-choice.ts'
import { configuredOwnerId, configuredOwnerPubkey, useConfiguredOwner, useSiteRole } from './site-owner.ts'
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

/** For a browser that had its own wishes here before the site had an owner: they stay, and can be saved. */
function KeptDataNote() {
  const core = useCore()
  const notify = useNotify()
  const items = useItems(true)
  const lists = useSharedLists()
  const [busy, setBusy] = useState(false)
  if (!items || !lists || items.length + lists.length === 0) return null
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
        Your own wishlist on this browser
      </h2>
      <p className="app-note">This browser has a wishlist that was made here before this site had an owner. It is still on this device, but this site no longer opens it. Save a backup to keep it, then import it into a Hippo of your own.</p>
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

type FrontState = { kind: 'loading' } | { kind: 'offline' } | { kind: 'none' } | { kind: 'found'; payload: FrontPayload } | { kind: 'single'; topic: string; ownerName?: string } | { kind: 'broken' }

/** Fetches the front page and, for a single list, adds it as a list shared with this device. */
async function readFront(core: ReturnType<typeof useCore>): Promise<FrontState> {
  const pub = configuredOwnerPubkey()
  if (!pub) return { kind: 'none' }
  const transport = core.transports(await ownerRelays(core.db))
  const got = await fetchFrontPage(transport, pub, core.now)
  if (got.kind !== 'found') return { kind: got.kind }
  if (got.payload.lists.length !== 1) return { kind: 'found', payload: got.payload }
  try {
    const g = await addGuestListFromLink(core, got.payload.lists[0]?.link ?? '')
    return { kind: 'single', topic: g.topic, ...(got.payload.ownerName ? { ownerName: got.payload.ownerName } : {}) }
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

  const open = async (link: string) => {
    if (opening) return
    setOpening(link)
    try {
      const g = await addGuestListFromLink(core, link)
      navigate(`/g/${g.topic}`)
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
          <GiverScreen topic={state.topic} />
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
            <EmptyState title={<TwoTone muted="Nothing" bright="shared here yet" />} description="The owner has not put a list on this site yet. Check back later." />
          ) : (
            <List aria-label="Lists on this site">
              {state.payload.lists.map((l) => (
                <ListRow key={l.link} onClick={() => void open(l.link)} title={l.name} secondary={opening === l.link ? 'Opening…' : 'Open the list'} leading={<Users aria-hidden="true" />} />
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
            ? 'So the lists on this site cannot open right now. Check the connection and try again.'
            : state.kind === 'broken'
              ? 'The owner may have stopped sharing it. Try again later.'
              : 'The owner of this Hippo has not put a list on its front page yet. If they sent you a link, open that link instead.'}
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
        <p>If you replaced your owner id, set the new one on your site and redeploy. Until then this site does not know this device as its owner.</p>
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
          <p>This device is signed in as the owner of this Hippo.</p>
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
              Go to home
            </LinkButton>
          }
        >
          <p>Anyone who opens this Hippo keeps a wishlist of their own here. To make it yours, open Settings and choose Make this site mine.</p>
        </ScreenMessage>
      </AppScreen>
    )
  }
  return (
    <AppScreen title="Owner sign in" back="#/" backLabel="Back to the lists">
      <p className="app-note">Only the owner of this Hippo can add and change wishes and lists. Everyone else can see the lists on its front page and say what they will get.</p>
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
    const res = await fetch(new URL('hippo.json', window.location.href).href, { cache: 'no-store', credentials: 'omit' })
    if (!res.ok) return false
    const text = await res.text()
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
  const [busy, setBusy] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const [sheet, setSheet] = useState(false)
  const ownerId = site ? encodeOwnerId(site.pubkey) : undefined
  const configured = configuredOwnerId()
  const deployed = useDeployedOwner(role === 'owner' ? undefined : ownerId)
  const yours = role === 'owner' || deployed.matches

  const claim = async () => {
    setBusy(true)
    try {
      await claimSite(core)
      await startAccountSync(core)
      startOwnerSync(core)
    } catch {
      notify('Could not make the owner id. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const replace = async () => {
    setReplacing(true)
    try {
      await replaceOwnerId(core)
      startOwnerSync(core)
      setSheet(false)
      notify('New owner id made. Set it on your site, then redeploy.')
    } catch {
      notify('Could not make a new owner id. Please try again.')
    } finally {
      setReplacing(false)
    }
  }

  if (site === undefined || role === undefined) return <Loading title="Make this site mine" />

  return (
    <AppScreen area="settings" title={yours ? 'This site is yours' : 'Make this site mine'} back="#/settings" backLabel="Back to Settings">
      {!site ? (
        <section className="app-stack" aria-labelledby="claim-how">
          <h2 id="claim-how" className="app-section-title">
            What changes
          </h2>
          <ul className="settings-facts">
            <li>Everyone who opens this site sees the lists you choose and can say what they will get. They cannot add or change anything.</li>
            <li>Only you can add wishes, on any device where you sign in as the owner.</li>
            <li>Hippo makes an owner id for you. You put it into your site&apos;s settings once.</li>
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
            <h2 id="claim-id" className="app-section-title">
              Your owner id
            </h2>
            <p className="app-code owner-id" translate="no" data-testid="owner-id">
              {ownerId}
            </p>
            <div>
              <Button variant="secondary" size="md" icon={<Copy />} onClick={() => void copyText(ownerId ?? '').then((ok) => notify(ok ? 'Owner id copied.' : 'Copy did not work here. Select the id and copy it.'))}>
                Copy owner id
              </Button>
            </div>
            <p className="owner-status" role="status" data-testid="claim-status">
              {yours ? (
                <>
                  <Check aria-hidden="true" size={18} /> This site reports your owner id. Visitors now see your front page.
                </>
              ) : configured && configured !== ownerId ? (
                'This site reports a different owner id. Set the one above, then redeploy.'
              ) : deployed.checking ? (
                'Checking the site…'
              ) : (
                'Waiting for the site to report this owner id. Hippo checks every few seconds while this page is open.'
              )}
            </p>
          </section>

          {yours ? null : (
            <section className="app-stack" aria-labelledby="claim-set">
              <h2 id="claim-set" className="app-section-title">
                Set it on your site
              </h2>
              <p className="app-note">Choose one way.</p>
              <h3 className="field__label">On Vercel</h3>
              <ol className="app-steps">
                <li>In Vercel, open your project, then Settings, then Environment Variables.</li>
                <li>
                  Add a variable named <code>HIPPO_OWNER</code> with your owner id as its value, for Production.
                </li>
                <li>Open Deployments, open the menu next to the latest one and choose Redeploy.</li>
              </ol>
              <h3 className="field__label">In your copy of the repository</h3>
              <ol className="app-steps">
                <li>
                  Add a file named <code>hippo.config.json</code> at the top of your repository.
                </li>
                <li>
                  Put this in it: <code translate="no">{`{ "owner": "${ownerId ?? ''}" }`}</code>
                </li>
                <li>Commit it. Your host builds and publishes the site again. Updates from Hippo keep this file.</li>
              </ol>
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
                ? `You have ${passkeys.length === 1 ? 'one passkey' : `${passkeys.length} passkeys`}. With a passkey you sign in as the owner on a new browser with your fingerprint, face or screen lock.`
                : 'With a passkey you sign in as the owner on a new browser with your fingerprint, face or screen lock. Without one, you need your recovery code or another signed-in device.'}
            </p>
            <div>
              <LinkButton href="#/owner/passkeys" variant={passkeys && passkeys.length > 0 ? 'secondary' : 'primary'} icon={<KeyRound />}>
                {passkeys && passkeys.length > 0 ? 'Your passkeys' : 'Add a passkey'}
              </LinkButton>
            </div>
          </section>

          <section className="app-stack" aria-labelledby="claim-replace">
            <h2 id="claim-replace" className="app-section-title">
              If your owner id may have leaked
            </h2>
            <p className="app-note">The owner id itself is public. What makes you the owner is the key behind it, which your devices keep. If someone may have that key (a lost backup file, a device you no longer control), make a new owner id and set it on your site.</p>
            <div>
              <Button variant="ghost" size="md" icon={<RefreshCw />} onClick={() => setSheet(true)}>
                Replace owner id
              </Button>
            </div>
          </section>
        </>
      )}

      <BottomSheet open={sheet} onClose={() => setSheet(false)} title="Replace your owner id?">
        <div className="app-stack">
          <p className="app-note">Your site stops recognising this device as the owner until you set the new id on the site and redeploy. Your front page is published again under the new id; the old one is emptied. Your passkeys keep working.</p>
          <div className="app-row app-row--fill">
            <Button variant="danger" fullWidth loading={replacing} onClick={() => void replace()}>
              Make a new owner id
            </Button>
            <Button variant="secondary" fullWidth disabled={replacing} onClick={() => setSheet(false)}>
              Cancel
            </Button>
          </div>
        </div>
      </BottomSheet>
    </AppScreen>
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
      notify(result.kind === 'ready' ? `Passkey added. Use it to sign in as the owner on a new browser.` : 'Passkey added. Hippo is still sending it to the sync servers; it works once they have it.')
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
      if (!payload || !(await openSiteInBrowser(addPasskeyUrl(payload)))) setError('The browser could not be opened. Open your Hippo site in a browser, sign in, and add the passkey there.')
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
      notify(`${removing.label} removed. It can no longer sign anyone in.`)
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
          <p>Passkeys sign you in as the owner of your Hippo site. Make the site yours first.</p>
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
          <p className="app-note">No passkeys yet. Add one so you can sign in as the owner on a new browser without your recovery code.</p>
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
            <p className="app-note">Passkeys for your Hippo are made in the phone&apos;s browser. The browser signs in with a link from this app (you confirm it there), then asks you to make the passkey.</p>
            <div>
              <Button variant="primary" icon={<ExternalLink />} loading={busy === 'app'} onClick={() => void addInBrowser()}>
                Add a passkey in the browser
              </Button>
            </div>
          </>
        ) : place?.kind === 'elsewhere' ? (
          <>
            <p className="app-note">{`A passkey belongs to one web address. Add it at ${place.host}.`}</p>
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
            <TextField label="Name for this passkey" value={label} maxLength={PASSKEY_LABEL_MAX * 2} onChange={(e) => setLabel(e.target.value)} hint="For example, where it is saved: Google Password Manager, iCloud Keychain, a security key." />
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
        <ul className="settings-facts">
          <li>A passkey is saved by your passkey provider (Google Password Manager, iCloud Keychain, a security key) and syncs across the devices that provider covers. Add one per provider you use.</li>
          <li>Each passkey signs a browser in once. That browser then stays signed in until you sign out on it.</li>
          <li>Your recovery code and Add a device also sign you in as the owner. Anyone who has your recovery code is the owner.</li>
        </ul>
      </section>

      <BottomSheet open={renaming !== null} onClose={() => setRenaming(null)} title="Rename this passkey">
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
          <p className="app-note">It can no longer sign anyone in as the owner. Browsers already signed in stay signed in. Remove it from your passkey provider too.</p>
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
  useEffect(() => {
    if (!transfer) return
    return watchTransfer(core, transfer, (p) => {
      if (p === 'moved') setPhase('moved')
      else if (p === 'cancelled') setPhase('cancelled')
    })
  }, [core, transfer])
  if (role === undefined) return <Loading title="Open the Hippo app" />
  if (role !== 'owner') {
    return (
      <AppScreen title="Confirm the Hippo app" back="#/" backLabel="Home">
        <p className="app-note">Sign in as the owner here first. Then this page hands your Hippo to the app on this phone.</p>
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
          <p className="app-note">The app opens and asks you to confirm. This link works once, for 15 minutes, and only the Hippo app can open it.</p>
          <div>
            <a className="btn btn--primary btn--lg" href={openInAppHref({ kind: 'transfer', payload }, ownerConfirmUrl())} data-testid="owner-open-app">
              <span className="btn__icon" aria-hidden="true">
                <Smartphone />
              </span>
              <span className="btn__label">Open the Hippo app</span>
            </a>
          </div>
        </section>
      ) : phase === 'moved' ? null : (
        <section className="app-stack" aria-labelledby="owner-make">
          <h2 id="owner-make" className="app-section-title">
            You are signed in as the owner
          </h2>
          <p className="app-note">Hippo makes a one-time link that signs the app on this phone in to your Hippo. The app then stays signed in.</p>
          <div>
            <Button variant="primary" icon={<Smartphone />} loading={phase === 'making'} onClick={() => void make()}>
              Make the link
            </Button>
          </div>
        </section>
      )}
    </AppScreen>
  )
}

// ------------------------------------------------------------------ the app's first question on an owned site

export function AppChoiceScreen({ onChoose }: { onChoose: () => void }) {
  return (
    <AppScreen title={<TwoTone tone="on-hero" muted="Welcome to" bright="this Hippo" />}>
      <section className="app-stack" aria-labelledby="choice-who">
        <h2 id="choice-who" className="app-section-title">
          Who are you here?
        </h2>
        <div className="app-stack">
          <Button
            variant="primary"
            fullWidth
            icon={<KeyRound />}
            onClick={() => {
              setAppChoice('owner')
              onChoose()
            }}
          >
            This is my Hippo
          </Button>
          <p className="app-note">You are the owner. You confirm the app once with your passkey, in the phone&apos;s browser.</p>
          <Button
            variant="secondary"
            fullWidth
            icon={<Users />}
            onClick={() => {
              setAppChoice('visitor')
              onChoose()
            }}
          >
            I&apos;m here to see the list
          </Button>
          <p className="app-note">See the owner&apos;s list and say what you will get or chip in.</p>
        </div>
      </section>
    </AppScreen>
  )
}
