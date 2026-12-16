// Settings for the site owner (PRD FR-31, FR-35): "Make this site mine" on a person's own website
// without an owner, the owner id and passkeys for the owner, and the truth about where a link is
// sent when Hippo looks it up.

import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Globe, KeyRound } from 'lucide-react'
import { LinkButton } from '../../ui/index.ts'
import { Switch } from '../../ui/components/Switch.tsx'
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
            ? 'Set your owner id on the site to finish.'
            : 'Make this copy of Hippo yours, so only you can add wishes.'}
        </p>
        <div>
          <LinkButton href="#/owner/claim" variant="secondary" size="md" icon={<Globe />}>
            {hasKey ? 'Show owner id' : 'Make this site mine'}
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
      <p className="app-note">You are the owner. Visitors see the lists on your front page.</p>
      <p className="app-note">
        Owner id: <code className="owner-id" translate="no">{id}</code>
      </p>
      <p className="app-note">{passkeys && passkeys.length > 0 ? `${passkeys.length === 1 ? 'One passkey' : `${passkeys.length} passkeys`} can sign you in as the owner.` : 'No passkey yet.'}</p>
      <div className="app-row">
        <LinkButton href="#/owner/passkeys" variant="secondary" size="md" icon={<KeyRound />}>
          Passkeys
        </LinkButton>
        <LinkButton href="#/owner/claim" variant="ghost" size="md">
          Owner id
        </LinkButton>
      </div>
      <p className="app-note">If someone else had access, use Lock everyone else out under Owner id.</p>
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
          description={`Your site (${host}) reads the shop page through its function on Vercel. The shop sees a request from Vercel, and Vercel sees the link. Nothing goes to anyone else.`}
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
        label="Look up link titles and pictures"
        description={LINK_PREVIEW_DISCLOSURE}
        aria-describedby="set-lookup-limits"
        checked={microlink === true}
        disabled={microlink === undefined}
        onChange={(e) => void change(e.target.checked)}
      />
      <p id="set-lookup-limits" className="app-note">
        The free service allows a few lookups a day, and gives no price.
      </p>
    </section>
  )
}

/** What a list that is not shown yet waits for. */
const WAITING = {
  list: 'Shows once the list is shared.',
  wishlist: 'Shows once your wishlist is shared.',
  wish: 'Shows once the list has a wish.',
} as const

/**
 * On the list page, for the site's owner: whether this list is on the site's front page (off by
 * default). `prepare` runs before turning it on (a list on the wishlist shares the wishlist first)
 * and says whether that worked; it is turned on either way. `wishlist`: the wishlist's own page.
 * `waiting`: what a list that is not `shared` waits for, when there is no `prepare`.
 */
export function FrontPageSwitch({
  listId,
  shared,
  prepare,
  wishlist = false,
  waiting,
}: {
  listId: string
  shared: boolean
  prepare?: () => Promise<boolean>
  wishlist?: boolean
  waiting?: keyof typeof WAITING
}) {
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
  const what = wishlist ? 'your wishlist' : 'this list'
  const wait = WAITING[waiting ?? (wishlist ? 'wishlist' : 'list')]
  const change = async (next: boolean) => {
    setPending(next)
    try {
      // Shown now only if it is shared (or a share just went through).
      const ready = next && prepare ? await prepare() : shared
      await setOnFrontPage(core.db, listId, next)
      notify(
        !next
          ? 'Off the front page. The link still works.'
          : ready
            ? `Anyone who opens ${host} can now see ${what}.`
            : prepare
              ? 'Turned on. It shows once the wishlist is shared.'
              : `Turned on. It ${wait.charAt(0).toLowerCase()}${wait.slice(1)}`,
      )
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
      description={`Anyone who opens ${host} can see ${what}, without a link, and so can the sync servers.${shared ? '' : prepare ? ' Turning this on shares your wishlist.' : ` ${wait}`}`}
      checked={pending ?? on}
      onChange={(e) => void change(e.target.checked)}
      data-testid="front-page-switch"
    />
  )
}
