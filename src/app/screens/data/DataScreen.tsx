// "Your data": every place Hippo keeps something, what is there, who can read it and how to remove
// it, with live numbers from this device and a read-only check of the sync servers. Every sentence
// here must stay true: change it together with the code it describes (docs/PROTOCOL.md).

import { useEffect, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowRight, Globe, Monitor, ServerCog, ShieldCheck, Smartphone, Users } from 'lucide-react'
import { LinkButton } from '../../../ui/index.ts'
import { accountSummary } from '../../../core/account/service.ts'
import { useCore } from '../../core/context.ts'
import { useAllSharedLists, useCategories, useItems, useLinkPreviewEnabled, usePageLookupEnabled } from '../../core/data.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { isNativeApp } from '../../native/platform.ts'
import { useSiteRole } from '../../owner/site-owner.ts'
import { plural } from '../../lib/format.ts'
import { ServerCheck } from './ServerCheck.tsx'
import './data.css'

interface Fact {
  term: string
  text: ReactNode
}

function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className="data-facts">
      {facts.map((f) => (
        <div key={f.term} className="data-facts__row">
          <dt>{f.term}</dt>
          <dd>{f.text}</dd>
        </div>
      ))}
    </dl>
  )
}

function Place({ id, icon, title, live, children }: { id: string; icon: ReactNode; title: string; live?: ReactNode; children: ReactNode }) {
  return (
    <section className="data-place" aria-labelledby={id}>
      <div className="data-place__head">
        <span className="data-place__icon" aria-hidden="true">
          {icon}
        </span>
        <h2 id={id} className="app-section-title">
          {title}
        </h2>
      </div>
      {live ? <p className="data-place__live">{live}</p> : null}
      {children}
    </section>
  )
}

function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

/** What the browser reports for this site: space used, and whether it promised to keep the data. */
function useDeviceStorage(): { usage?: number; persisted?: boolean } {
  const [state, setState] = useState<{ usage?: number; persisted?: boolean }>({})
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined
      const out: { usage?: number; persisted?: boolean } = {}
      try {
        const e = await storage?.estimate?.()
        if (typeof e?.usage === 'number') out.usage = e.usage
      } catch {
        // Not available here: the line is left out.
      }
      try {
        const p = await storage?.persisted?.()
        if (typeof p === 'boolean') out.persisted = p
      } catch {
        // Not available here.
      }
      if (!cancelled) setState(out)
    })()
    return () => {
      cancelled = true
    }
  }, [])
  return state
}

/** On the website, does the owner's own site look up links (the function exists and is switched on)? */
function useSiteLookup(owner: boolean): boolean | undefined {
  const core = useCore()
  const asks = owner && !isNativeApp()
  const [on, setOn] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    if (!asks) return
    let cancelled = false
    void (async () => {
      const site = await import('../../owner/site-lookup.ts')
      const result = (await site.siteHasPreview()) && (await site.getSiteLookupEnabled(core.db))
      if (!cancelled) setOn(result)
    })().catch(() => {
      if (!cancelled) setOn(false)
    })
    return () => {
      cancelled = true
    }
  }, [core, asks])
  return asks ? on : false
}

export default function DataScreen() {
  const core = useCore()
  const native = isNativeApp()
  const items = useItems(true)
  const categories = useCategories()
  const lists = useAllSharedLists()
  const summary = useLiveQuery(() => accountSummary(core.db), [core])
  const lookupWeb = useLinkPreviewEnabled()
  const lookupNative = usePageLookupEnabled()
  const storage = useDeviceStorage()
  const owner = useSiteRole() === 'owner'
  const siteLookup = useSiteLookup(owner)

  const synced = summary !== undefined && summary.phase !== 'none'
  const shared = (lists ?? []).filter((l) => l.status === 'published')
  const Device = native ? Smartphone : Monitor

  const counts =
    items && categories && lists
      ? `${plural(items.length, 'wish', 'wishes')}, ${plural(lists.length, 'list', 'lists')} and ${plural(categories.length, 'category', 'categories')}`
      : undefined

  const serversLive = !synced
    ? shared.length === 0
      ? 'Nothing yet. Hippo uses them when you share a list or add a device.'
      : `Encrypted copies of the ${plural(shared.length, 'list', 'lists')} you shared. Your whole wishlist is not synced.`
    : summary?.phase === 'off'
      ? 'An encrypted copy of your wishlist. Sync is off on this device, so this device sends nothing new.'
      : 'An encrypted copy of your whole wishlist, so your other devices get it.'

  return (
    <AppScreen area="settings" title="Your data" back="#/settings" backLabel="Back to Settings" intro="Where Hippo keeps your wishes, and who can read them.">
      <ol className="data-map" aria-label="How your wishes travel">
        <li className="data-map__node">
          <span className="data-map__icon" aria-hidden="true">
            <Device />
          </span>
          <span className="data-map__label">{native ? 'This phone' : 'This device'}</span>
          <span className="data-map__note">Everything, readable</span>
        </li>
        <li className="data-map__arrow" aria-hidden="true">
          <ArrowRight />
        </li>
        <li className="data-map__node">
          <span className="data-map__icon" aria-hidden="true">
            <ServerCog />
          </span>
          <span className="data-map__label">Sync servers</span>
          <span className="data-map__note">Encrypted copies</span>
        </li>
        <li className="data-map__arrow" aria-hidden="true">
          <ArrowRight />
        </li>
        <li className="data-map__node">
          <span className="data-map__icon" aria-hidden="true">
            <Users />
          </span>
          <span className="data-map__label">Your devices and friends</span>
          <span className="data-map__note">Read with your code or a link</span>
        </li>
      </ol>

      <Place id="data-device" icon={<Device />} title={native ? 'On this phone' : 'On this device'} live={counts ? `${counts[0]?.toUpperCase()}${counts.slice(1)}.` : undefined}>
        <Facts
          facts={[
            {
              term: 'What',
              text: synced
                ? 'Everything you make in Hippo: wishes, lists, categories and settings, the keys that open your shared lists, and your recovery code.'
                : 'Everything you make in Hippo: wishes, lists, categories and settings, and the keys that open your shared lists.',
            },
            {
              term: 'Where',
              text: native
                ? 'In the Hippo app’s own storage on this phone.'
                : `In this browser’s storage for this site${storage.usage !== undefined ? `, about ${megabytes(storage.usage)} with the app itself` : ''}.`,
            },
            {
              term: 'Who can read it',
              text: native ? 'Anyone who can unlock this phone and open Hippo.' : 'Anyone who can use this browser and open Hippo.',
            },
            {
              term: 'How long',
              text: native
                ? 'Until you remove it or uninstall the app.'
                : storage.persisted === false
                  ? 'Until you remove it. This browser may also clear it when space runs low, so keep a backup.'
                  : 'Until you remove it or clear this site’s data in your browser.',
            },
            {
              term: 'Remove it',
              text: synced ? 'Settings, Your devices, Sign out, then Sign out and remove. A few display settings, such as the theme, stay.' : native ? 'Uninstall the app, or clear its storage in Android settings.' : 'Clear this site’s data in your browser settings.',
            },
          ]}
        />
      </Place>

      <Place id="data-servers" icon={<ServerCog />} title="Sync servers" live={serversLive}>
        <Facts
          facts={[
            {
              term: 'What',
              text: 'Public servers that pass data between devices, run by independent people and companies, not by Hippo. They hold copies of each list you share, the gifts friends mark on them, and your whole wishlist once you open your recovery code or add a device.',
            },
            {
              term: 'Who can read it',
              text: owner
                ? 'Everything is encrypted on your device first. Your devices read your wishlist with your recovery code; friends read a list with its link. Lists you show on your site’s front page are readable by anyone, the servers too. The servers see scrambled data, its size, when it changed, and your device’s internet address.'
                : 'Everything is encrypted on your device first. Your devices read your wishlist with your recovery code; friends read a list with its link. The servers see scrambled data, its size, when it changed, and your device’s internet address.',
            },
            {
              term: 'How long',
              text: 'Each copy expires about 13 to 15 months after it was last sent. While a device syncs, Hippo sends it again before then.',
            },
            {
              term: 'Remove it',
              text: 'Deleting a list, or stopping sharing, replaces its copies with empty ones. A wish taken off a shared list stays there, encrypted, until it expires. Hippo cannot make a server erase what it already kept.',
            },
          ]}
        />
        <ServerCheck />
      </Place>

      <Place
        id="data-people"
        icon={<Users />}
        title="People with your link"
        live={lists === undefined ? undefined : shared.length === 0 ? 'You have not shared a list yet.' : `You share ${plural(shared.length, 'list', 'lists')}.`}
      >
        <Facts
          facts={[
            {
              term: 'What',
              text: 'The wishes on a list you share, with their pictures, prices and links (notes only if you show them), your name, and the list’s name, message and date.',
            },
            {
              term: 'Who can read it',
              text: 'Anyone who has the link, including the app you send it with, so send it only to people you trust. Friends see what each other marked; Hippo hides it from you.',
            },
            {
              term: 'Remove it',
              text: 'Stop sharing or delete the list: its link stops working. Someone who already opened it may still have what they saw.',
            },
          ]}
        />
      </Place>

      <Place id="data-other" icon={<Globe />} title="Other services">
        <ul className="settings-facts">
          <li>Wish pictures load from the shop’s website, which sees your device’s internet address.</li>
          <li>{native ? 'The Hippo website sees the phone’s internet address when the app checks the time and the site’s settings. It never receives your wishes.' : 'The website that serves Hippo sees your internet address when you open it, like any website. It never receives your wishes.'}</li>
          {native ? (
            <li>
              {lookupNative === false
                ? 'Reading shop pages is off.'
                : 'To fill in a wish, this phone opens the shop page itself, so the shop sees a visit from your phone. The link is not sent to anyone else.'}
            </li>
          ) : (
            <li>
              {siteLookup
                ? 'Link lookup goes through your own site on Vercel: Vercel sees each link you add and reads the shop page for you.'
                : lookupWeb
                  ? 'Link lookup is on: each link you add is sent to Microlink (api.microlink.io), which also sees your internet address.'
                  : 'Link lookup is off: links you add are not sent anywhere.'}
            </li>
          )}
          {native ? <li>The app reads the current time from the Hippo website, so gift dates are right.</li> : null}
          <li>A backup file is not encrypted: it holds your whole wishlist and the keys to your lists. Keep it private.</li>
          {owner ? <li>Passkeys for your site are kept by your device’s password manager.</li> : null}
        </ul>
      </Place>

      <Place id="data-never" icon={<ShieldCheck />} title="What Hippo does not do">
        <ul className="settings-facts">
          <li>No sign-up with an email address or password.</li>
          <li>No tracking, analytics or ads.</li>
          <li>No Hippo server that keeps your wishes: only your devices and the encrypted copies above.</li>
        </ul>
        <div>
          <LinkButton href="#/settings" variant="ghost" size="md">
            Back to Settings
          </LinkButton>
        </div>
      </Place>
    </AppScreen>
  )
}
