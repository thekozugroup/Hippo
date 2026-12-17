import { useEffect, useRef, useState } from 'react'
import { Bookmark, ChevronDown, Copy, Download, ExternalLink, Globe, RotateCcw, ShieldCheck, Tags, Upload } from 'lucide-react'
import { Button, LinkButton, SectionHeader, TextField } from '../../../ui/index.ts'
import { Switch } from '../../../ui/components/Switch.tsx'
import { TextArea } from '../../../ui/components/TextArea.tsx'
import { SegmentedControl } from '../../../ui/components/SegmentedControl.tsx'
import {
  DEFAULT_RELAYS,
  isRelayUrl,
  LIMITS,
  listSharedLists,
  PAGE_LOOKUP_DISCLOSURE,
  setPageLookupEnabled,
  setOnboarding,
  setOwnerName,
  setRelayOverride,
  setTheme,
  type Theme,
} from '../../../core/index.ts'
import { useCore } from '../../core/context.ts'
import { usePageLookupEnabled, useSettings } from '../../core/data.ts'
import { useNotify } from '../../core/notify.ts'
import { applyTheme } from '../../core/theme.ts'
import { newFlow, toStored } from '../../core/onboarding.ts'
import { writeSetupHint } from '../../core/setupHint.ts'
import { useLocation } from 'wouter'
import { useSiteRole } from '../../owner/site-owner.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { downloadBackup } from '../../lib/backup-file.ts'
import { appBaseUrl, bookmarkletCode, shortcutScript } from '../../lib/capture-tools.ts'
import { possessive } from '../../lib/format.ts'
import { BackupImport } from '../../lib/BackupImport.tsx'
import { SiteReachNote } from '../../lib/SiteReach.tsx'
import { UPSTREAM_REPO_URL } from '../../lib/hosting.ts'
import { hostLabel, useSiteAddress } from '../../lib/site-reach.ts'
import { resyncLists } from '../../lib/sync.ts'
import { CategoriesSheet } from '../CategoriesSheet.tsx'
import { moveWishesNote, whyInstall } from '../../pwa/guide.ts'
import { InstallGuide } from '../../pwa/InstallGuide.tsx'
import { useInstallGuide } from '../../pwa/useInstall.ts'
import { DeploymentChecks } from './DeploymentChecks.tsx'
import { AccountSection } from '../account/AccountSection.tsx'
import { OwnerSection, WebLinkLookupSection } from '../../owner/OwnerSettings.tsx'
import { isNativeApp } from '../../native/platform.ts'
import './SettingsScreen.css'

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/** Relays end up in share links, so only public wss:// relays are allowed (same rule as core). */
function isRelayInput(s: string): boolean {
  return isRelayUrl(s)
}

/** The owner's name (shown to friends on shared lists) and a way to go through setup again. */
function ProfileSection() {
  const core = useCore()
  const notify = useNotify()
  const settings = useSettings()
  const [, navigate] = useLocation()
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const value = text ?? settings?.ownerName ?? ''
  const shown = value.replace(/\s+/g, ' ').trim()

  const save = async () => {
    if (saving) return
    if ([...shown].length > LIMITS.ownerName) {
      setError(`Use up to ${LIMITS.ownerName} characters.`)
      return
    }
    setError(undefined)
    setSaving(true)
    try {
      await setOwnerName(core.db, shown || undefined)
      setText(null)
      const said = shown ? `Saved. Friends see \u201c${possessive(shown)} list\u201d.` : 'Name removed.'
      notify(said)
      // Not sent: the toast that says so says the action's words again (it takes the place of
      // the first, which could not be read in that time). Not "Friends see…" beside "not sent":
      // the name is saved, and friends see it once it is sent.
      // (The lists as the device has them now, not as this page last read them: a name saved
      // in the page's first moment is sent like any other.)
      const shared = (await listSharedLists(core.db)).filter((l) => l.status === 'published').map((l) => l.id)
      resyncLists(
        core,
        shared,
        notify,
        shown ? 'Name saved.' : 'Name removed.',
      )
    } catch {
      setError('Could not save your name. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const replay = async () => {
    try {
      await setOnboarding(core.db, toStored(newFlow(settings?.ownerName ? { ownerName: settings.ownerName } : {}), Date.now()))
      writeSetupHint(false, core.db.name)
      navigate('/welcome/start')
    } catch {
      notify('Could not open setup. Please try again.')
    }
  }

  return (
    <section className="app-stack" aria-labelledby="set-profile">
      <h2 id="set-profile" className="app-section-title">
        You and setup
      </h2>
      <form
        className="app-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <TextField
          label="First name or nickname"
          value={value}
          autoComplete="given-name"
          maxLength={LIMITS.ownerName * 2}
          onChange={(e) => setText(e.target.value)}
          hint={shown ? `Friends see \u201c${possessive(shown)} list\u201d.` : 'Shown at the top of lists you share.'}
          {...(error ? { error } : {})}
        />
        {text !== null ? (
          <div>
            <Button type="submit" variant="secondary" size="md" loading={saving}>
              Save name
            </Button>
          </div>
        ) : null}
      </form>
      <div className="app-stack app-stack--tight" aria-labelledby="set-setup">
        <h3 id="set-setup" className="field__label">
          Setup
        </h3>
        <p className="app-note">Your name, an occasion and a first wish.</p>
        <div>
          <Button type="button" variant="secondary" size="md" icon={<RotateCcw />} onClick={() => void replay()}>
            Run setup again
          </Button>
        </div>
      </div>
    </section>
  )
}

function ThemeSection() {
  const { db } = useCore()
  const settings = useSettings()
  const theme = settings?.theme ?? 'system'
  const notify = useNotify()
  const change = async (t: Theme) => {
    applyTheme(t)
    try {
      await setTheme(db, t)
    } catch {
      notify('Theme not saved. It applies until you close Hippo.')
    }
  }
  return (
    <section className="app-stack" aria-labelledby="set-theme">
      <h2 id="set-theme" className="app-section-title">
        Appearance
      </h2>
      <SegmentedControl<Theme>
        label="Theme"
        value={theme}
        onChange={(t) => void change(t)}
        options={[
          { value: 'system', label: 'System' },
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' },
        ]}
      />
    </section>
  )
}

function BackupSection() {
  const core = useCore()
  const { db } = core
  const notify = useNotify()
  const settings = useSettings()
  const [exporting, setExporting] = useState(false)

  const doExport = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const outcome = await downloadBackup(db, core.now())
      if (outcome === 'saved') notify('Backup saved. Keep the file somewhere private.')
      else if (outcome === 'shared') notify('Backup file ready. Keep it somewhere private.')
    } catch {
      notify('The backup could not be saved. Please try again.')
    } finally {
      setExporting(false)
    }
  }

  const last = settings?.lastExportAt
  return (
    <section className="app-stack" aria-labelledby="set-backup">
      <h2 id="set-backup" className="app-section-title">
        Backup
      </h2>
      <p className="app-note">
        A backup file restores your wishes if every device and the sync servers lose them.
        {last ? ` Last backup: ${new Date(last).toLocaleDateString()}.` : ' No backup yet.'}
      </p>
      <p className="app-note">
        <strong>Keep the file private.</strong> It is not encrypted: anyone with it can read your wishes and change your lists.
      </p>
      <BackupImport>
        {(pick, busy) => (
          <div className="app-row app-row--fill">
            <Button variant="secondary" size="md" fullWidth icon={<Download />} loading={exporting} onClick={() => void doExport()}>
              Export backup
            </Button>
            <Button variant="secondary" size="md" fullWidth icon={<Upload />} disabled={busy} onClick={pick}>
              Import backup
            </Button>
          </div>
        )}
      </BackupImport>
    </section>
  )
}

/** Where everything is kept, in one line, with the way to the full picture. */
function DataSection() {
  const native = isNativeApp()
  return (
    <section className="app-stack" aria-labelledby="set-data">
      <h2 id="set-data" className="app-section-title">
        Your data
      </h2>
      <p className="app-note">
        {native ? 'Your wishes are kept on this phone.' : 'Your wishes are kept on this device.'} Shared lists and synced copies travel encrypted through public sync servers.
      </p>
      <div>
        <LinkButton href="#/data" variant="secondary" size="md" icon={<ShieldCheck />}>
          Where your data is
        </LinkButton>
      </div>
    </section>
  )
}

/** The Android app: which Hippo website its links point at. */
function SiteSection() {
  const site = useSiteAddress()
  return (
    <section className="app-stack" aria-labelledby="set-site">
      <h2 id="set-site" className="app-section-title">
        Hippo site
      </h2>
      <p className="app-note">{`Links you share open on ${hostLabel(site)}.`}</p>
      <SiteReachNote what="links you share" />
      <div>
        <LinkButton href="#/site" variant="secondary" size="md" icon={<Globe />}>
          Use my own Hippo site
        </LinkButton>
      </div>
    </section>
  )
}

/** On phones and tablets: this device's way to install Hippo (or that it is installed), and for Home Screen apps, how to move wishes across. */
function InstallSection() {
  const { guide, installedHere } = useInstallGuide()
  const move = moveWishesNote(guide)
  const installed = guide.kind === 'installed' || installedHere
  // Install steps are for phones and tablets. On a computer only an installed app with its own
  // storage (a Dock app) keeps the section, for how to move wishes into it.
  if (!guide.handheld && !(installed && move)) return null
  return (
    <section className="app-stack" aria-labelledby="set-install">
      <h2 id="set-install" className="app-section-title">
        Install Hippo
      </h2>
      {installed ? null : <p className="app-note">{whyInstall(guide)}</p>}
      <InstallGuide guide={guide} installed={installedHere}>
        {move ? <p className="install-guide__note">{move}</p> : null}
      </InstallGuide>
    </section>
  )
}

/** Inside the Android app, Hippo is in the share sheet; the bookmarklet and Shortcut are for other devices. */
function AppCaptureSection() {
  return (
    <section className="app-stack" aria-labelledby="set-capture">
      <h2 id="set-capture" className="app-section-title">
        Add from other apps
      </h2>
      <p className="app-note">In any shop, use Share and pick Hippo. Or paste a link into Add a wish.</p>
    </section>
  )
}

function CaptureSection() {
  const notify = useNotify()
  const appUrl = appBaseUrl()
  const bookmarklet = bookmarkletCode(appUrl)
  const script = shortcutScript(appUrl)
  const linkRef = useRef<HTMLAnchorElement>(null)

  // React refuses javascript: URLs in JSX, so the draggable bookmarklet's
  // href is set directly. Clicking it here does nothing (the CSP blocks it).
  useEffect(() => {
    linkRef.current?.setAttribute('href', bookmarklet)
  }, [bookmarklet])

  return (
    <section className="app-stack" aria-labelledby="set-capture">
      <h2 id="set-capture" className="app-section-title">
        Add from other apps
      </h2>
      <p className="app-note">
        On Android, once Hippo is installed, use Share in any shop and pick Hippo.
      </p>

      <details className="settings-deploy">
        <summary className="settings-deploy__summary">
          <span>On a computer, iPhone or iPad</span>
          <ChevronDown className="settings-deploy__chevron" aria-hidden="true" />
        </summary>
        <div className="app-stack settings-deploy__body">
      <div className="app-stack app-stack--tight">
        <SectionHeader title="Bookmarklet for computers" level={3} />
        <p className="app-note">Drag this button to your bookmarks bar, then click it on a shop page.</p>
        <div className="app-row">
          <a ref={linkRef} className="btn btn--primary btn--md settings-bookmarklet" draggable="true" onClick={(e) => e.preventDefault()} aria-describedby="bm-hint">
            <span className="btn__icon" aria-hidden="true">
              <Bookmark />
            </span>
            <span className="btn__label">Add to Hippo</span>
          </a>
          <Button
            variant="ghost"
            size="md"
            icon={<Copy />}
            onClick={() => void copyText(bookmarklet).then((ok) => notify(ok ? 'Copied. Paste it as a bookmark’s address.' : 'Copy did not work here.'))}
          >
            Copy code
          </Button>
        </div>
        <p id="bm-hint" className="app-note">
          Cannot drag? Copy the code and paste it as a new bookmark’s address.
        </p>
      </div>

      <div className="app-stack app-stack--tight">
        <SectionHeader title="Shortcut for iPhone and iPad" level={3} />
        <ol className="app-steps">
          <li>
            <span>
              In <strong>Shortcuts</strong>, tap <strong>+</strong> and name it <strong>Add to Hippo</strong>.
            </span>
          </li>
          <li>
            <span>
              Turn on <strong>Show in Share Sheet</strong> for <strong>Safari web pages</strong>.
            </span>
          </li>
          <li>
            <span>
              Add <strong>Run JavaScript on Web Page</strong> with the script below.
            </span>
          </li>
          <li>
            <span>
              Add <strong>Open URLs</strong> with <strong>JavaScript Result</strong> as input.
            </span>
          </li>
          <li>
            <span>
              In Safari, tap <strong>Share</strong>, then <strong>Add to Hippo</strong>. Allow it the first time.
            </span>
          </li>
        </ol>
        <pre className="app-code" tabIndex={0} role="region" aria-label="Shortcut script">
          {script}
        </pre>
        <div className="settings-after">
          <Button
            variant="secondary"
            size="md"
            icon={<Copy />}
            onClick={() => void copyText(script).then((ok) => notify(ok ? 'Script copied.' : 'Copy did not work. Select the script and copy it.'))}
          >
            Copy script
          </Button>
        </div>
      </div>
        </div>
      </details>
    </section>
  )
}

/** The Android app reads shop pages itself, on the phone. On by default; the sentence is core's, unchanged. */
function PageLookupSection() {
  const { db } = useCore()
  const notify = useNotify()
  const enabled = usePageLookupEnabled()
  const change = async (on: boolean) => {
    try {
      await setPageLookupEnabled(db, on)
    } catch {
      notify('Could not save this setting. Please try again.')
    }
  }
  return (
    <section className="app-stack" aria-labelledby="set-lookup">
      <h2 id="set-lookup" className="app-section-title">
        Shop pages
      </h2>
      <Switch
        label="Fill in the name, picture and price"
        description={PAGE_LOOKUP_DISCLOSURE}
        checked={enabled === true}
        disabled={enabled === undefined}
        onChange={(e) => void change(e.target.checked)}
      />
    </section>
  )
}

function RelaySection() {
  const core = useCore()
  const notify = useNotify()
  const settings = useSettings()
  const current = settings?.relays ?? [...DEFAULT_RELAYS]
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | undefined>()
  const value = text ?? current.join('\n')

  const [saving, setSaving] = useState(false)

  const save = async () => {
    if (saving) return
    const lines = value
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const bad = lines.filter((l) => !isRelayInput(l))
    if (bad.length > 0) {
      setError(`Not a sync server address: ${bad.slice(0, 2).join(', ')}. Use public wss:// addresses.`)
      return
    }
    if (lines.length === 0) {
      setError('Add at least one sync server, or reset to the defaults.')
      return
    }
    setError(undefined)
    setSaving(true)
    try {
      await setRelayOverride(core.db, lines)
      setText(null)
      notify('Sync servers saved.')
    } catch {
      setError('Could not save the sync servers. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const reset = async () => {
    if (saving) return
    setSaving(true)
    try {
      await setRelayOverride(core.db, undefined)
      setText(null)
      setError(undefined)
      notify('Back to the default sync servers.')
    } catch {
      setError('Could not reset the sync servers. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="settings-deploy">
      <summary className="settings-deploy__summary">
        <span id="set-relays">Sync servers</span>
        <ChevronDown className="settings-deploy__chevron" aria-hidden="true" />
      </summary>
      <section className="app-stack settings-deploy__body" aria-labelledby="set-relays">
      <p className="app-note">
        Your wishes travel encrypted through these public servers. Lists you share from now on use them, and sync uses them along with the default servers.{' '}
        <a className="app-text-link" href="#/data">
          Where your data is
        </a>
      </p>
      {core.forcedRelays ? (
        <p className="app-banner" role="note">
          {`Test mode: every list uses only ${core.forcedRelays.join(', ')}.`}
        </p>
      ) : null}
      <TextArea
        label="Sync server addresses, one per line"
        value={value}
        rows={6}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => setText(e.target.value)}
        {...(error ? { error } : {})}
      />
      <div className="app-row app-row--fill">
        <Button variant="secondary" size="md" fullWidth onClick={() => void save()} loading={saving} disabled={text === null}>
          Save servers
        </Button>
        <Button variant="ghost" size="md" fullWidth onClick={() => void reset()} disabled={!settings?.relays && text === null}>
          Reset to defaults
        </Button>
      </div>
      </section>
    </details>
  )
}

function AboutSection() {
  const owner = useSiteRole() === 'owner'
  return (
    <section className="app-stack" aria-labelledby="set-about">
      <h2 id="set-about" className="app-section-title">
        About and privacy
      </h2>
      <ul className="settings-facts">
        <li>No tracking, no ads. Free and open source (MIT licence).</li>
        <li>
          Shared lists and gifts are encrypted. Only people with the link can read them
          {owner ? ', except lists you show on your site’s front page, which anyone can read.' : '.'}
        </li>
        <li>Hippo hides gifts from you, but cannot stop you opening your own link elsewhere.</li>
        <li>Chipping in is a promise between friends. Hippo never handles money.</li>
      </ul>
      <div className="app-row">
        <a className="btn btn--secondary btn--md" href={UPSTREAM_REPO_URL} target="_blank" rel="noopener noreferrer">
          <span className="btn__icon" aria-hidden="true">
            <ExternalLink />
          </span>
          <span className="btn__label">
            Source code<span className="sr-only"> (opens in a new tab)</span>
          </span>
        </a>
      </div>
    </section>
  )
}

export default function SettingsScreen() {
  const [manage, setManage] = useState(false)
  return (
    <AppScreen nav="settings" title="Settings">
      <ProfileSection />
      <ThemeSection />
      <section className="app-stack" aria-labelledby="set-cats">
        <h2 id="set-cats" className="app-section-title">
          Categories
        </h2>
        <div>
          <Button variant="secondary" size="md" icon={<Tags />} onClick={() => setManage(true)}>
            Manage categories
          </Button>
        </div>
      </section>
      {/* Where data lives, the account and the backup: together */}
      <DataSection />
      <AccountSection />
      <BackupSection />
      {/* The site's owner: make this site mine, the owner id and passkeys */}
      <OwnerSection />
      {isNativeApp() ? <SiteSection /> : null}
      {/* Adding wishes */}
      {isNativeApp() ? null : <InstallSection />}
      {isNativeApp() ? <AppCaptureSection /> : <CaptureSection />}
      {isNativeApp() ? <PageLookupSection /> : <WebLinkLookupSection />}
      <AboutSection />
      {/* For whoever runs this copy: closed until opened */}
      <RelaySection />
      <DeploymentChecks />
      <CategoriesSheet open={manage} onClose={() => setManage(false)} />
    </AppScreen>
  )
}
