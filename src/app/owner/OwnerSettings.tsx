// Settings for the site owner (PRD FR-31, FR-35): "Make this site mine" on a person's own website
// without an owner, the owner id and passkeys for the owner, and the truth about where a link is
// sent when Hippo looks it up.

import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Globe, KeyRound } from 'lucide-react'
import { LinkButton, Switch } from '../../ui/index.ts'
import { LINK_PREVIEW_DISCLOSURE, setLinkPreviewEnabled } from '../../core/index.ts'
import { encodeOwnerId } from '../../core/owner/owner-id.ts'
import { setOnFrontPage } from '../../core/owner/site-key.ts'
import { listPasskeys } from '../../core/owner/passkeys.ts'
import { useCore } from '../core/context.ts'
import { useLinkPreviewEnabled } from '../core/data.ts'
import { useNotify } from '../core/notify.ts'
import { isNativeApp } from '../native/index.ts'
import { canonicalSite } from './handoff.ts'
import { getSiteLookupEnabled, setSiteLookupEnabled, siteHasPreview } from './site-lookup.ts'
import { useHasSiteKey, useSiteRole } from './site-owner.ts'
import './owner.css'

/** "Your site": claim it (website, no owner yet), or the owner's id and passkeys. Nothing for anyone else. */
export function OwnerSection() {
  const { db } = useCore()
  const role = useSiteRole()
  const hasKey = useHasSiteKey()
  const site = useLiveQuery(async () => (await db.settings.get('site'))?.value as { pubkey?: string } | undefined, [db])
  const passkeys = useLiveQuery(() => listPasskeys(db), [db])
  const native = isNativeApp()
  if (role === undefined || hasKey === undefined) return null
  // The app on a site without an owner: claiming is done on the website.
  if (role === 'unowned' && native) return null

  if (role === 'unowned') {
    return (
      <section className="app-stack" aria-labelledby="set-owner">
        <h2 id="set-owner" className="app-section-title">
          Your site
        </h2>
        <p className="app-note">
          {hasKey
            ? 'You started making this site yours. Set your owner id on the site to finish.'
            : 'If this is your own copy of Hippo, make it yours: visitors then see the lists you choose, and only you can add wishes.'}
        </p>
        <div>
          <LinkButton href="#/owner/claim" variant="secondary" size="md" icon={<Globe />}>
            {hasKey ? 'Finish making this site yours' : 'Make this site mine'}
          </LinkButton>
        </div>
      </section>
    )
  }

  if (role !== 'owner') return null
  const id = typeof site?.pubkey === 'string' ? encodeOwnerId(site.pubkey) : ''
  return (
    <section className="app-stack" aria-labelledby="set-owner">
      <h2 id="set-owner" className="app-section-title">
        Your site
      </h2>
      <p className="app-note">You are the owner of this Hippo. Visitors see the lists you put on the front page; only you can add and change wishes.</p>
      <p className="app-note">
        Owner id: <code className="owner-id" translate="no">{id}</code>
      </p>
      <p className="app-note">{passkeys && passkeys.length > 0 ? `${passkeys.length === 1 ? 'One passkey' : `${passkeys.length} passkeys`} can sign you in as the owner.` : 'No passkey yet: add one so a new browser can sign in as the owner without your recovery code.'}</p>
      <div className="app-row">
        <LinkButton href="#/owner/passkeys" variant="secondary" size="md" icon={<KeyRound />}>
          Passkeys
        </LinkButton>
        <LinkButton href="#/owner/claim" variant="ghost" size="md">
          Owner id
        </LinkButton>
      </div>
      <p className="app-note">If someone else may have had your recovery code, a device link or one of your signed-in devices, open Owner id and use Lock everyone else out.</p>
    </section>
  )
}

/**
 * Link lookup on the website. For the owner of a site that has Hippo's link preview function
 * (Vercel), the site itself reads the page: on by default, with the truth about who sees the link.
 * Everywhere else, the opt-in Microlink lookup with its disclosure, unchanged.
 */
export function WebLinkLookupSection() {
  const core = useCore()
  const notify = useNotify()
  const role = useSiteRole()
  const microlink = useLinkPreviewEnabled()
  const [probed, setHasFunction] = useState<boolean | undefined>()
  const hasFunction = role === 'owner' ? probed : false
  const [siteOn, setSiteOn] = useState<boolean | undefined>()
  useEffect(() => {
    if (role !== 'owner') return
    let live = true
    void siteHasPreview().then((v) => {
      if (live) setHasFunction(v)
    })
    void getSiteLookupEnabled(core.db).then((v) => {
      if (live) setSiteOn(v)
    })
    return () => {
      live = false
    }
  }, [role, core])

  if (hasFunction === true) {
    const host = window.location.host
    const change = async (on: boolean) => {
      try {
        await setSiteLookupEnabled(core.db, on)
        setSiteOn(on)
      } catch {
        notify('Could not save this setting. Please try again.')
      }
    }
    return (
      <section className="app-stack" aria-labelledby="set-lookup">
        <h2 id="set-lookup" className="app-section-title">
          Link lookup
        </h2>
        <Switch
          label="Fill in the name, picture and price"
          description={`When you add a link, your Hippo site (${host}) opens the shop page and reads its name, picture and price. The page is fetched by your site's function on Vercel: the shop sees a request from Vercel, and Vercel's logs can show the link. Nothing is sent to anyone else.`}
          checked={siteOn === true}
          disabled={siteOn === undefined}
          onChange={(e) => void change(e.target.checked)}
        />
      </section>
    )
  }

  const change = async (on: boolean) => {
    try {
      await setLinkPreviewEnabled(core.db, on)
    } catch {
      notify('Could not save this setting. Please try again.')
    }
  }
  return (
    <section className="app-stack" aria-labelledby="set-lookup">
      <h2 id="set-lookup" className="app-section-title">
        Link lookup
      </h2>
      <Switch
        label="Look up the title and picture of links"
        description={LINK_PREVIEW_DISCLOSURE}
        aria-describedby="set-lookup-limits"
        checked={microlink === true}
        disabled={microlink === undefined}
        onChange={(e) => void change(e.target.checked)}
      />
      <p id="set-lookup-limits" className="app-note">
        The free service only handles a few lookups a day, and it returns a title and a picture, not a price.
      </p>
    </section>
  )
}

/** On the list page, for the site's owner: whether this list is on the site's front page (off by default). */
export function FrontPageSwitch({ listId, shared }: { listId: string; shared: boolean }) {
  const core = useCore()
  const notify = useNotify()
  const role = useSiteRole()
  const on = useLiveQuery(async () => {
    const v = (await core.db.settings.get('site'))?.value as { front?: unknown } | undefined
    return Array.isArray(v?.front) && v.front.includes(listId)
  }, [core, listId])
  const [pending, setPending] = useState<boolean | null>(null)
  if (role !== 'owner' || on === undefined) return null
  const host = isNativeApp() ? new URL(canonicalSite() || 'https://example.invalid/').host : window.location.host
  const change = async (next: boolean) => {
    setPending(next)
    try {
      await setOnFrontPage(core.db, listId, next)
      notify(next ? `On the front page. Anyone who opens ${host} can see this list.` : 'Taken off the front page. People with the link can still open it.')
      // The stored value takes over once the change has gone through.
      window.setTimeout(() => setPending(null), 1000)
    } catch {
      setPending(null)
      notify('Could not change this. Please try again.')
    }
  }
  return (
    <Switch
      label="Show on this site's front page"
      description={`Anyone who opens ${host} can then see this list and say what they will get, without a link.${shared ? '' : ' It appears there once the list is shared.'}`}
      checked={pending ?? on}
      onChange={(e) => void change(e.target.checked)}
      data-testid="front-page-switch"
    />
  )
}
