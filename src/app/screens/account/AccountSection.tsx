// Settings, "Your devices": whether this device is signed in to your Hippo and in step, and every
// account action: add a device, show the recovery code, sync on this device, change the code, sign
// out. Wording is plain and honest: no accounts in the usual sense, nothing Hippo can reset.

import { useState, useSyncExternalStore } from 'react'
import { useLocation } from 'wouter'
import { useLiveQuery } from 'dexie-react-hooks'
import { KeyRound, Link2, LogIn, LogOut, RefreshCw, RotateCw, Smartphone } from 'lucide-react'
import { Button, LinkButton } from '../../../ui/index.ts'
import { BottomSheet } from '../../../ui/components/BottomSheet.tsx'
import { Switch } from '../../../ui/components/Switch.tsx'
import { accountSummary, changeRecoveryCode, setAccountSync, signOutOfAccount } from '../../../core/account/service.ts'
import { useCore } from '../../core/context.ts'
import { useNotify } from '../../core/notify.ts'
import { startAccountSync } from '../../core/account.ts'
import { accountEngine, syncAccountNow, type AccountSyncStatus } from '../../core/account-runtime.ts'
import { writeSetupHint } from '../../core/setupHint.ts'
import { checkResultText, statusLine } from './account-text.ts'
import { useHasSiteKey } from '../../owner/site-owner.ts'
import './account.css'

const OFF: AccountSyncStatus = { state: 'off' }
const noop = () => () => undefined

function useEngineStatus(): AccountSyncStatus {
  const engine = accountEngine()
  return useSyncExternalStore(engine?.subscribe ?? noop, engine?.getStatus ?? (() => OFF), () => OFF)
}

export function AccountSection() {
  const core = useCore()
  const notify = useNotify()
  const [, navigate] = useLocation()
  const summary = useLiveQuery(() => accountSummary(core.db), [core])
  // The site's owner (a device with the site key): sign-out always removes this device's copy, and
  // changing the code alone does not lock anyone out of the site (PROTOCOL.md 12.7, 13.1).
  const isOwner = useHasSiteKey() === true
  const live = useEngineStatus()
  const [sheet, setSheet] = useState<'none' | 'change' | 'signout'>('none')
  const [busy, setBusy] = useState<'none' | 'change' | 'keep' | 'remove' | 'sync' | 'check'>('none')

  if (!summary) return <section className="app-stack" aria-busy="true" aria-label="Your devices" />

  if (summary.phase === 'none') {
    return (
      <section className="app-stack" aria-labelledby="set-account">
        <h2 id="set-account" className="app-section-title">
          Your devices
        </h2>
        <p className="app-note">Sync your wishes, lists and settings across your phones and browsers. Only your devices can read them.</p>
        <div className="app-row app-row--fill">
          <LinkButton href="#/move" variant="secondary" size="md" fullWidth icon={<Smartphone />}>
            Add a device
          </LinkButton>
          <LinkButton href="#/account/sign-in" variant="secondary" size="md" fullWidth icon={<LogIn />}>
            Use recovery code
          </LinkButton>
        </div>
        <div>
          <LinkButton href="#/move/receive" variant="ghost" size="md" icon={<Link2 />}>
            Use a device link
          </LinkButton>
        </div>
      </section>
    )
  }

  const line = statusLine(summary, { offline: live.state === 'offline', syncing: live.state === 'syncing' })

  const toggle = async (on: boolean) => {
    setBusy('sync')
    try {
      await setAccountSync(core.db, on)
      if (on) {
        await startAccountSync(core)
        void syncAccountNow()
      }
    } catch {
      notify('Could not change this setting. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  // Asks every sync server for everything, and says how many answered: the way to find out why a
  // device shows less than another.
  const check = async () => {
    setBusy('check')
    try {
      await startAccountSync(core)
      notify(checkResultText(await syncAccountNow('full')))
    } catch {
      notify('Checking did not work. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  const changeCode = async () => {
    setBusy('change')
    try {
      await changeRecoveryCode(core)
      await startAccountSync(core)
      void syncAccountNow()
      setSheet('none')
      navigate('/account/code')
    } catch {
      notify('A new code could not be made. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  const signOut = async (removeData: boolean) => {
    setBusy(removeData ? 'remove' : 'keep')
    try {
      await signOutOfAccount(core.db, { removeData })
      void syncAccountNow()
      setSheet('none')
      if (removeData) {
        writeSetupHint(false, core.db.name)
        notify('Signed out. Your wishes were removed from this device only.')
        navigate('/', { replace: true })
      } else notify('Signed out. Your wishes stay here but stop syncing.')
    } catch {
      notify('Signing out did not work. Please try again.')
    } finally {
      setBusy('none')
    }
  }

  return (
    <section className="app-stack" aria-labelledby="set-account">
      <h2 id="set-account" className="app-section-title">
        Your devices
      </h2>
      <p className={`account-status account-status--${line.tone}`} role="status" data-testid="account-status">
        <span className="account-status__dot" aria-hidden="true" />
        <span>{line.text}</span>
      </p>
      {summary.phase === 'replaced' ? (
        <div>
          <LinkButton href="#/account/sign-in" variant="primary" size="md" icon={<LogIn />}>
            Sign in again
          </LinkButton>
        </div>
      ) : (
        <>
          {summary.phase === 'on' ? (
            <div>
              <Button variant="ghost" size="md" icon={<RotateCw />} loading={busy === 'check'} onClick={() => void check()}>
                Check now
              </Button>
            </div>
          ) : null}
          {summary.recoverySavedAt === undefined ? (
            <p className="app-note app-note--warning">Save your recovery code. Without it, no new device can sign in if you lose this one.</p>
          ) : null}
          <div className="app-row app-row--fill">
            <LinkButton href="#/move" variant="secondary" size="md" fullWidth icon={<Smartphone />}>
              Add a device
            </LinkButton>
            <LinkButton href="#/account/code" variant="secondary" size="md" fullWidth icon={<KeyRound />}>
              Show recovery code
            </LinkButton>
          </div>
          <Switch
            label="Sync on this device"
            description="When off, this device does not sync."
            checked={summary.phase === 'on'}
            disabled={busy === 'sync'}
            onChange={(e) => void toggle(e.target.checked)}
          />
        </>
      )}
      <ul className="settings-facts">
        <li>If you lose your recovery code, Hippo cannot recover it. Anyone with it can read and change your wishlist.</li>
        <li>Sync servers may drop your data: keep a backup too.</li>
      </ul>
      <div className="app-row">
        {summary.phase === 'replaced' ? null : (
          <Button variant="ghost" size="md" icon={<RefreshCw />} onClick={() => setSheet('change')}>
            Change recovery code
          </Button>
        )}
        <Button variant="ghost" size="md" icon={<LogOut />} onClick={() => setSheet('signout')}>
          Sign out
        </Button>
      </div>

      <BottomSheet open={sheet === 'change'} onClose={() => setSheet('none')} title="Change recovery code?">
        <div className="app-stack">
          <p className="app-note">The old code stops working, and your other devices stop syncing until you sign them in with the new one.</p>
          {isOwner ? (
            <p className="app-note app-note--warning">
              Your owner id stays the same: whoever had access can still act as owner and change what your passkeys open. To change both, use Lock everyone else out (Owner id).
            </p>
          ) : null}
          <div className="app-row app-row--fill">
            <Button variant="danger" fullWidth loading={busy === 'change'} onClick={() => void changeCode()}>
              Make a new code
            </Button>
            <Button variant="secondary" fullWidth disabled={busy === 'change'} onClick={() => setSheet('none')}>
              Cancel
            </Button>
          </div>
        </div>
      </BottomSheet>

      <BottomSheet open={sheet === 'signout'} onClose={() => setSheet('none')} title="Sign out on this device?">
        <div className="app-stack">
          {summary.unsent > 0 ? <p className="app-note app-note--warning">Some changes made here have not reached your other devices yet.</p> : null}
          <p className="app-note">Your other devices keep everything. To come back here, sign in with your recovery code.</p>
          {isOwner ? (
            <div className="account-choices">
              <p className="app-note">Signing out removes your wishes, lists and links from this device, and it is no longer the owner. Your other devices keep them.</p>
              <Button variant="danger" fullWidth loading={busy === 'remove'} onClick={() => void signOut(true)}>
                Sign out and remove
              </Button>
            </div>
          ) : (
            <div className="account-choices">
              <Button variant="secondary" fullWidth loading={busy === 'keep'} disabled={busy === 'remove'} onClick={() => void signOut(false)}>
                Sign out, keep wishes
              </Button>
              <p className="app-note">Wishes stay here but stop syncing.</p>
              <Button variant="danger" fullWidth loading={busy === 'remove'} disabled={busy === 'keep'} onClick={() => void signOut(true)}>
                Sign out and remove
              </Button>
              <p className="app-note">Removes wishes, lists and links from this device only. Encrypted copies stay on the sync servers until they expire, unless your other devices keep syncing them.</p>
            </div>
          )}
        </div>
      </BottomSheet>
    </section>
  )
}
