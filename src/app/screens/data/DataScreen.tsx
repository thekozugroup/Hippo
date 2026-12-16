// "Your data": every place Hippo keeps something, what is there, who can read it and how to remove
// it, with live numbers from this device and a read-only check of the sync servers. Every sentence
// here must stay true: change it together with the code it describes (docs/PROTOCOL.md).

import { useEffect, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowRight, Globe, Monitor, ServerCog, ShieldCheck, Smartphone, Users } from 'lucide-react'
import { LinkButton } from '../../../ui/index.ts'
import { accountSummary } from '../../../core/account/service.ts'
import { useCore } from '../../core/context.ts'
import { useAllSharedLists, useCategories, useGuestLists, useItems, useLinkPreviewEnabled, usePageLookupEnabled } from '../../core/data.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { isNativeApp } from '../../native/platform.ts'
import { useSiteRole } from '../../owner/site-owner.ts'
import { offlineFact, useKeptOffline } from '../../pwa/kept-offline.ts'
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

/**
 * How a link added on this device is looked up, chosen as the wish form chooses it: the phone itself
 * (Android app), the owner's own site function (website, owner, the function exists; its own switch
 * decides whether it runs), or the opt-in Microlink. Undefined until known.
 */
function useLookupWay(owner: boolean): { way: 'device' | 'microlink' } | { way: 'site'; on: boolean } | undefined {
  const core = useCore()
  const native = isNativeApp()
  const [site, setSite] = useState<{ way: 'site'; on: boolean } | { way: 'microlink' } | undefined>(undefined)
  useEffect(() => {
    if (native || !owner) return
    let cancelled = false
    void (async () => {
      const lookup = await import('../../owner/site-lookup.ts')
      const result: { way: 'site'; on: boolean } | { way: 'microlink' } = (await lookup.siteHasPreview()) ? { way: 'site', on: await lookup.getSiteLookupEnabled(core.db) } : { way: 'microlink' }
      if (!cancelled) setSite(result)
    })().catch(() => {
      if (!cancelled) setSite({ way: 'microlink' })
    })
    return () => {
      cancelled = true
    }
  }, [core, native, owner])
  if (native) return { way: 'device' }
  if (!owner) return { way: 'microlink' }
  return site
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
  const lookup = useLookupWay(owner)
  const guests = useGuestLists()
  const keptOffline = useKeptOffline(native)

  // A device whose code was changed elsewhere ("replaced") no longer syncs: it is not counted as synced.
  const synced = summary?.phase === 'on' || summary?.phase === 'off'
  const replaced = summary?.phase === 'replaced'
  const shared = (lists ?? []).filter((l) => l.status === 'published')
  const opened = guests?.length ?? 0
  const Device = native ? Smartphone : Monitor

  const counts =
    items && categories && lists
      ? `${plural(items.length, 'wish', 'wishes')}, ${plural(lists.length, 'list', 'lists')} and ${plural(categories.length, 'category', 'categories')}`
      : undefined

  const notSynced = [
    shared.length > 0 ? `the ${plural(shared.length, 'list', 'lists')} you shared` : '',
    opened > 0 ? 'anything you marked on lists friends shared with you' : '',
  ].filter(Boolean)
  const serversLive = replaced
    ? 'Your recovery code was changed on another device, so this device no longer syncs. Sign in with the new code to sync again.'
    : !synced
      ? notSynced.length === 0
        ? 'Nothing yet. Hippo uses them when you share a list, open a friend’s list or add a device.'
        : `Encrypted copies of ${notSynced.join(', and ')}. Your whole wishlist is not synced.`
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
              term: 'Offline',
              text: offlineFact(keptOffline),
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
              text: 'Public servers that pass data between devices, run by independent people and companies, not by Hippo. They hold copies of each list you share, the gifts friends mark on them, the gifts you mark on friends’ lists, and your whole wishlist once you open your recovery code or add a device.',
            },
            {
              term: 'Who can read it',
              text: owner
                ? 'Everything is encrypted on your device first. Your devices read your wishlist with your recovery code; friends read a list with its link. Lists you show on your site’s front page are readable by anyone, the servers too. The servers see scrambled data, its size, when it changed, and your device’s internet address.'
                : 'Everything is encrypted on your device first. Your devices read your wishlist with your recovery code; friends read a list with its link. The servers see scrambled data, its size, when it changed, and your device’s internet address.',
            },
            {
              term: 'How long',
              text: 'Each copy is marked to expire about 13 to 15 months after it was last sent, and a device that syncs sends it again before then. A server may also drop copies sooner, or keep them longer.',
            },
            {
              term: 'Remove it',
              text: 'Stopping sharing or deleting a list replaces its copies, so the link shows only the list’s name. Gifts friends marked, and a wish taken off a shared list, stay there encrypted until they expire. Hippo cannot make a server erase what it already kept.',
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
              text: owner
                ? 'Anyone who has the link, including the app you send it with, so send it only to people you trust. Lists you show on your site’s front page can be read by anyone who opens the site. Friends see what each other marked; Hippo hides it from you.'
                : 'Anyone who has the link, including the app you send it with, so send it only to people you trust. Friends see what each other marked; Hippo hides it from you.',
            },
            {
              term: 'Remove it',
              text: 'Stop sharing or delete the list: the link then shows only the list’s name. Someone who already opened it may still have what they saw.',
            },
          ]}
        />
      </Place>

      <Place id="data-other" icon={<Globe />} title="Other services">
        <ul className="settings-facts">
          <li>Wish pictures load from the shop’s website, which sees your device’s internet address.</li>
          <li>
            {native
              ? 'The Hippo website sees the phone’s internet address when the app checks the time and the site’s settings. It never receives your wishes.'
              : lookup?.way === 'site'
                ? 'The website that serves Hippo sees your internet address when you open it, like any website.'
                : 'The website that serves Hippo sees your internet address when you open it, like any website. It never receives your wishes.'}
          </li>
          {native ? (
            <li>
              {lookupNative === false
                ? 'Reading shop pages is off.'
                : 'To fill in a wish, this phone opens the shop page itself, so the shop sees a visit from your phone. The link is not sent to anyone else.'}
            </li>
          ) : lookup === undefined ? null : (
            <li>
              {lookup.way === 'site'
                ? lookup.on
                  ? 'Link lookup goes through your own site on Vercel: Vercel sees each link you add and reads the shop page for you.'
                  : 'Link lookup is off: links you add are not sent anywhere.'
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
