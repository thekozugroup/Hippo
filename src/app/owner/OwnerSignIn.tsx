// "Owner sign in" (PRD FR-33): how the site's owner signs in on a new browser or device.
//
// - With a passkey (the website, at the site's own address): the passkey's PRF output opens the
//   locker on the relays; its site key must be this site's owner id; then the browser signs in to
//   the account and stays signed in until "Sign out on this device".
// - With the recovery code: checked on the device, then the account's site record is read from the
//   relays first, and only an account that owns this site signs in.
// - With a device link from another signed-in device (the existing "Add a device").
// - In the Android app: confirmed once in the phone's browser (handoff.ts).
//
// Nothing is written before every check passes.

import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'wouter'
import { ExternalLink, KeyRound, Link2, LogIn } from 'lucide-react'
import { Button, LinkButton, TextArea } from '../../ui/index.ts'
import { parseRecoveryCode } from '../../core/account/recovery-code.ts'
import { accountSummary, isAccountError, signOutOfAccount } from '../../core/account/service.ts'
import { openLocker, peekAccountSite, signInAsOwner } from '../../core/owner/service.ts'
import { useCore } from '../core/context.ts'
import { useNotify } from '../core/notify.ts'
import { startAccountSync } from '../core/account.ts'
import { writeSetupHint } from '../core/setupHint.ts'
import { peekCaptureDraft } from '../core/capture.ts'
import { codeProblemText } from '../screens/account/account-text.ts'
import { downloadBackup } from '../lib/backup-file.ts'
import { isNativeApp, openSiteInBrowser } from '../native/index.ts'
import { canonicalSite, ownerConfirmUrl, passkeyPlace, setAfterSignIn, takeAfterSignIn } from './handoff.ts'
import { startOwnerSync } from './owner-boot.ts'
import { getPasskeyPrf, passkeyErrorText, PasskeyError, passkeysAvailable } from './passkey.ts'
import { configuredOwnerPubkey } from './site-owner.ts'
import './owner.css'

const OTHER_ACCOUNT = 'This browser is signed in to a different Hippo. Sign out of it here first. Its wishes stay in that Hippo and on its other devices, and are removed from this browser.'

type Pending = { account: string; site: Parameters<typeof signInAsOwner>[2]; message: string }

export function OwnerSignIn({ after }: { after?: string }) {
  const core = useCore()
  const notify = useNotify()
  const [, navigate] = useLocation()
  const [busy, setBusy] = useState<'none' | 'passkey' | 'code' | 'signout' | 'browser'>('none')
  const [error, setError] = useState<string | undefined>()
  const [otherAccount, setOtherAccount] = useState(false)
  const [showCode, setShowCode] = useState(false)
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState<string | undefined>()
  // A sign-in that found wishes or lists already in this browser: it waits for the person's choice.
  const [pending, setPending] = useState<Pending | null>(null)
  const [unsentWarning, setUnsentWarning] = useState(false)
  const codeField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (showCode) codeField.current?.focus()
  }, [showCode])
  const [captureWaiting] = useState(() => {
    const waiting = peekCaptureDraft() !== null
    if (waiting) setAfterSignIn('/item/new')
    return waiting
  })
  const native = isNativeApp()
  const place = native ? null : passkeyPlace(window.location.href, canonicalSite())
  const owner = configuredOwnerPubkey()

  // The question about wishes kept here takes focus once it is on the page.
  const asking = pending !== null
  useEffect(() => {
    if (asking) document.getElementById('owner-local')?.focus()
  }, [asking])

  const done = async (message: string) => {
    writeSetupHint(true, core.db.name)
    await startAccountSync(core)
    startOwnerSync(core)
    notify(message)
    navigate(takeAfterSignIn() ?? after ?? '/', { replace: true })
  }

  /** Signs in; returns false when it stopped (an error, or wishes here that need the person's choice). */
  const signIn = async (account: string, site: Parameters<typeof signInAsOwner>[2], message: string, localData?: 'merge' | 'remove') => {
    try {
      await signInAsOwner(core, account, site, localData ? { localData } : {})
      return true
    } catch (e) {
      if (isAccountError(e, 'local-data')) {
        setPending({ account, site, message })
      } else if (isAccountError(e, 'other-account')) {
        setOtherAccount(true)
        setError(OTHER_ACCOUNT)
      } else setError('Signing in did not work. Please try again.')
      return false
    }
  }

  const finishPending = async (choice: 'merge' | 'remove') => {
    if (!pending) return
    setBusy('passkey')
    try {
      if (choice === 'remove') {
        const outcome = await downloadBackup(core.db, core.now())
        if (outcome === 'cancelled') return
      }
      if (await signIn(pending.account, pending.site, pending.message, choice)) {
        const message = pending.message
        setPending(null)
        await done(message)
      }
    } catch {
      setError('The backup could not be saved, so nothing was removed. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  const withPasskey = async () => {
    if (busy !== 'none' || !owner || place?.kind !== 'here') return
    setBusy('passkey')
    setError(undefined)
    try {
      const { prf } = await getPasskeyPrf(place.rpId)
      const opened = await openLocker(core, prf, owner)
      if (opened.kind === 'not-found') setError('This passkey is not set up for this Hippo. Use the passkey you added under Settings, Passkeys, or your recovery code.')
      else if (opened.kind === 'offline') setError('Hippo cannot reach its sync servers right now. Check the connection and try again.')
      else if (opened.kind === 'other-site') setError('This passkey belongs to a different Hippo, not to the owner of this site. Nothing was changed.')
      else if (await signIn(opened.account, opened.site, 'Signed in as the owner. This browser stays signed in.')) await done('Signed in as the owner. This browser stays signed in.')
    } catch (e) {
      setError(passkeyErrorText(e instanceof PasskeyError ? e.reason : 'failed'))
    } finally {
      setBusy('none')
    }
  }

  const withCode = async () => {
    if (busy !== 'none' || !owner) return
    const r = parseRecoveryCode(code)
    if (!r.ok) {
      setCodeError(codeProblemText(r))
      return
    }
    setCodeError(undefined)
    setError(undefined)
    setBusy('code')
    try {
      const peek = await peekAccountSite(core, r.secret)
      if (peek.kind === 'offline') setCodeError('Hippo cannot reach its sync servers right now. Check the connection and try again.')
      else if (peek.kind === 'no-site' || peek.site.pubkey !== owner) setCodeError('This recovery code belongs to a Hippo that does not own this site. Nothing was changed.')
      else if (await signIn(r.secret, peek.site, 'Signed in as the owner.')) await done('Signed in as the owner.')
    } finally {
      setBusy('none')
    }
  }

  const signOutOther = async () => {
    // Changes this browser made that the other Hippo has not received would be lost: say so first.
    if (!unsentWarning && (await accountSummary(core.db)).unsent > 0) {
      setUnsentWarning(true)
      return
    }
    setBusy('signout')
    try {
      // Its wishes are removed from this browser, so nothing of the other Hippo is merged into the owner's.
      await signOutOfAccount(core.db, { removeData: true })
      setOtherAccount(false)
      setUnsentWarning(false)
      setError(undefined)
      notify('Signed out of the other Hippo and removed its wishes from this browser. Now sign in as the owner.')
    } catch {
      setError('Signing out did not work. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  const confirmInBrowser = async () => {
    setBusy('browser')
    const ok = await openSiteInBrowser(ownerConfirmUrl())
    setBusy('none')
    if (!ok) setError('The browser could not be opened. Open your Hippo site in a browser and choose Owner sign in there.')
  }

  return (
    <div className="app-stack owner-signin">
      {captureWaiting ? (
        <p className="app-banner" role="note">
          Only the owner of this Hippo can add wishes. Sign in as the owner to add what you shared.
        </p>
      ) : null}

      {native ? (
        <section className="app-stack" aria-labelledby="owner-app">
          <h2 id="owner-app" className="app-section-title">
            Confirm with your passkey
          </h2>
          <p className="app-note">The owner confirms this app once, in the phone&apos;s browser. There, use your passkey, then tap Open the Hippo app. This app then stays signed in.</p>
          <div>
            <Button variant="primary" icon={<ExternalLink />} loading={busy === 'browser'} onClick={() => void confirmInBrowser()}>
              Confirm in the browser
            </Button>
          </div>
        </section>
      ) : place?.kind === 'elsewhere' ? (
        <section className="app-stack" aria-labelledby="owner-elsewhere">
          <h2 id="owner-elsewhere" className="app-section-title">
            Passkeys work at {place.host}
          </h2>
          <p className="app-note">{`A passkey belongs to one web address. This Hippo's address is ${place.host}; sign in there.`}</p>
          <div>
            <LinkButton href={`${place.url}#/owner`} variant="primary" icon={<ExternalLink />}>
              {`Go to ${place.host}`}
            </LinkButton>
          </div>
        </section>
      ) : (
        <section className="app-stack" aria-labelledby="owner-passkey">
          <h2 id="owner-passkey" className="app-section-title">
            Use your passkey
          </h2>
          <p className="app-note">Use the passkey you added for this Hippo. Your phone or computer asks for your fingerprint, face or screen lock. This browser then stays signed in until you sign out on it.</p>
          <div>
            <Button variant="primary" icon={<KeyRound />} loading={busy === 'passkey'} disabled={!passkeysAvailable()} onClick={() => void withPasskey()} data-testid="owner-passkey">
              Sign in with my passkey
            </Button>
          </div>
          {passkeysAvailable() ? null : <p className="app-note">{passkeyErrorText('unsupported')}</p>}
        </section>
      )}

      {pending ? (
        <section className="app-stack owner-local" aria-labelledby="owner-local">
          <h2 id="owner-local" className="app-section-title" tabIndex={-1}>
            This browser has wishes or lists of its own
          </h2>
          <p className="app-note">Before you sign in as the owner, choose what happens to them. Hippo does not add them to your Hippo unless you say so.</p>
          <div className="owner-choices">
            <Button variant="secondary" fullWidth loading={busy === 'passkey'} onClick={() => void finishPending('remove')} data-testid="owner-local-remove">
              Save a backup and remove them
            </Button>
            <p className="app-note">Choose this on a browser someone else used: their wishes leave this browser, in a file you can give them.</p>
            <Button variant="secondary" fullWidth disabled={busy === 'passkey'} onClick={() => void finishPending('merge')} data-testid="owner-local-merge">
              Add them to my Hippo
            </Button>
            <p className="app-note">Only if they are yours: they join your wishlist on all your devices.</p>
            <Button variant="ghost" fullWidth disabled={busy === 'passkey'} onClick={() => setPending(null)}>
              Cancel
            </Button>
          </div>
        </section>
      ) : null}

      {error ? (
        <div className="app-stack app-stack--tight">
          <p className="field__error" role="alert" data-testid="owner-error">
            {error}
          </p>
          {otherAccount ? (
            <div className="app-stack app-stack--tight">
              {unsentWarning ? <p className="app-note app-note--warning">Some changes made in this browser have not reached that Hippo yet. Signing out removes them. Press again to sign out anyway.</p> : null}
              <div>
                <Button variant="secondary" size="md" loading={busy === 'signout'} onClick={() => void signOutOther()}>
                  Sign out of the other Hippo
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <section className="app-stack" aria-labelledby="owner-other">
        <h2 id="owner-other" className="app-section-title">
          Other ways
        </h2>
        {showCode ? (
          <form
            className="app-stack"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              void withCode()
            }}
          >
            <TextArea
              ref={codeField}
              label="Recovery code"
              value={code}
              rows={4}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              translate="no"
              hint="Hippo first checks that this code belongs to the owner of this site."
              onChange={(e) => {
                setCode(e.target.value)
                if (codeError) setCodeError(undefined)
              }}
              {...(codeError ? { error: codeError } : {})}
            />
            <div>
              <Button type="submit" variant="secondary" icon={<LogIn />} loading={busy === 'code'}>
                Check and sign in
              </Button>
            </div>
          </form>
        ) : (
          <div>
            <Button variant="ghost" size="md" icon={<LogIn />} onClick={() => setShowCode(true)}>
              Use my recovery code
            </Button>
          </div>
        )}
        <div>
          <Button variant="ghost" size="md" icon={<Link2 />} onClick={() => navigate('/move/receive')}>
            I have a link from my other device
          </Button>
        </div>
        <p className="app-note">Anyone who has your recovery code can sign in as the owner. Keep it private.</p>
      </section>
    </div>
  )
}
