import { Plus, Share2, ShieldCheck } from 'lucide-react'
import { BigValue, LinkButton, List, ListRow, MoneyText, SectionHeader, Skeleton, Thumb, TwoTone } from '../../ui/index.ts'
import type { SharedList } from '../../core/index.ts'
import { useCore } from '../core/context.ts'
import { useAccountFlags, useGuestLists, useItems, useMainList, useSettings, useSharedLists } from '../core/data.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { setupChecklist } from '../core/onboarding.ts'
import { useInstallGuide } from '../pwa/useInstall.ts'
import { isNativeApp } from '../native/platform.ts'
import { HOME_ROUTE } from '../lib/app-route.ts'
import { offersOpenInApp, openInAppLink, useInstalledHere } from '../pwa/open-in-app.ts'
import { formatAdded, safeUrl } from '../lib/format.ts'
import { BackupReminder } from './BackupReminder.tsx'
import { heroLine } from './hero-line.ts'
import { GuestListRow, OwnedListRow } from './lists/ListRows.tsx'
import { SetupChecklist } from './SetupChecklist.tsx'
import './HomeScreen.css'
// Your Hippo account
import { SiteMovedNotice } from './account/SiteMovedNotice.tsx'
import { useSiteMoved } from './account/site-moved.ts'
import { useOwnerTasks } from '../owner/owner-tasks.ts'
import { useHasSiteKey, useSiteRole } from '../owner/site-owner.ts'

const RECENT_SHOWN = 4
const LISTS_SHOWN = 3

/** First run: what Hippo does in three short steps. */
function HowItWorks() {
  return (
    <section className="app-stack app-stack--tight" aria-labelledby="how-title">
      <SectionHeader title={<span id="how-title">How it works</span>} />
      <ol className="app-steps">
        <li>Add things you would love.</li>
        <li>Put some on a list and send the link.</li>
        <li>Friends mark gifts. You do not see who gets what.</li>
      </ol>
    </section>
  )
}

export function HomeScreen() {
  const core = useCore()
  const items = useItems()
  const lists = useSharedLists()
  const main = useMainList()
  const guests = useGuestLists()
  const settings = useSettings()
  const account = useAccountFlags()
  const loading = items === undefined || lists === undefined || guests === undefined
  const count = items?.length ?? 0
  const empty = !loading && count === 0
  const recent = [...(items ?? [])].sort((a, b) => b.createdAt - a.createdAt).slice(0, RECENT_SHOWN)
  const liveIds = new Set((items ?? []).map((i) => i.id))
  // Shared: a server has the list's link. One that still waits for its first send ("Not shared
  // yet" on its page) is not, here as there.
  const isShared = (l: SharedList) => l.status === 'published' && !l.linkPending
  const mainShared = main ? isShared(main) : false
  const anyShared = mainShared || (lists ?? []).some(isShared)
  const { guide, installedHere } = useInstallGuide()
  // On Android, Chrome can say whether Hippo is already installed here (pwa/open-in-app.ts).
  const here = useInstalledHere(offersOpenInApp(guide))
  const installed = guide.kind === 'installed' || installedHere || settings?.seen.appInstalled !== undefined || here?.webApp === true
  // Notices, at most one of them prominent: the address change first (wishes would stay behind at
  // the old address), then the backup reminder, as a plain line when the address notice shows. The checklist is not a notice, and the backup reminder waits until it is done. With
  // the recovery code saved and the account on, the wishlist is kept elsewhere: no backup reminder.
  const ownData = count + (lists?.length ?? 0) > 0
  const moved = useSiteMoved(!loading && ownData)
  const keptInStep = account?.signedIn === true && account.codeSaved
  const ownerTasks = useOwnerTasks()
  // The owner part-way through a change of owner id: the site does not report this device's id yet.
  const siteRole = useSiteRole()
  const hasSiteKey = useHasSiteKey()
  const pendingId = siteRole === 'visitor' && hasSiteKey === true
  const checklist =
    !loading && settings
      ? setupChecklist({
          stored: settings.onboarding,
          hiddenAt: settings.seen.setupChecklist,
          wishes: count,
          sharedLists: [...(lists ?? []), ...(main ? [main] : [])].filter(isShared).length,
          recoverySaved: account?.codeSaved === true,
          // Only phones and tablets are asked to install; the Android app is already installed.
          install: { possible: guide.canInstall && guide.handheld && !isNativeApp(), done: installed },
          ...(ownerTasks ? { owner: ownerTasks } : {}),
        })
      : null

  return (
    <AppScreen
      nav="home"
      width="wide"
      busy={loading}
      title={<TwoTone tone="on-hero" {...heroLine({ empty, known: !loading && account !== undefined, signedIn: account?.signedIn === true, syncOn: account?.syncOn === true, shared: anyShared })} />}
      intro={
        empty || loading ? undefined : (
          <a className="home-data-link frost frost--on-hero" href="#/data">
            <ShieldCheck aria-hidden="true" />
            <span>Where your data is</span>
          </a>
        )
      }
    >
      {moved ? <SiteMovedNotice moved={moved} /> : null}
      {pendingId ? (
        <p className="app-banner" role="note">
          This site does not report your owner id yet. <a href="#/owner/claim">Your owner id</a>
        </p>
      ) : null}

      <div className="home-layout">
      <section className="app-stack home-layout__main" aria-labelledby="home-wishlist">
        {empty ? (
          <h2 id="home-wishlist" className="sr-only">
            Wishlist
          </h2>
        ) : (
          <div>
            <SectionHeader title={<span id="home-wishlist">Wishlist</span>} action={{ label: 'See all', href: '#/wishlist' }} />
            {loading ? <Skeleton width={120} height={60} /> : <BigValue className="motion-reveal" value={String(count)} secondary={count === 1 ? ' wish' : ' wishes'} />}
          </div>
        )}
        <div className="app-row app-row--fill">
          {/* On wider windows the side navigation holds Add a wish; it is not offered twice. */}
          <LinkButton href="#/item/new" variant="primary" icon={<Plus />} fullWidth className={count > 0 ? 'app-hide-wide' : undefined}>
            Add a wish
          </LinkButton>
          {count > 0 ? (
            <LinkButton href="#/list/main" variant="secondary" icon={<Share2 />} fullWidth>
              Share your wishlist
            </LinkButton>
          ) : null}
        </div>
        {recent.length > 0 ? (
          <List aria-label="Recent wishes">
            {recent.map((item) => (
              <ListRow
                key={item.id}
                href={`#/item/${item.id}`}
                leading={<Thumb name={item.title} src={safeUrl(item.imageUrl)} size="sm" />}
                title={item.title}
                secondary={`Added ${formatAdded(item.createdAt)}`}
                trailing={item.price ? <MoneyText money={item.price} /> : undefined}
              />
            ))}
          </List>
        ) : null}
      </section>

      {checklist ? <SetupChecklist
          tasks={checklist}
          wishes={count}
          lists={lists ?? []}
          // Every task's state has loaded: the account, the wishlist's own sharing, and who owns this site.
          settled={account !== undefined && main !== undefined && siteRole !== undefined}
          install={{ guide, installed: installedHere, ...(here?.androidApp ? { openHref: openInAppLink(HOME_ROUTE) } : {}) }}
        /> : empty ? <HowItWorks /> : null}

      {!checklist && ownData && !keptInStep ? <BackupReminder lastExportAt={settings?.lastExportAt} quiet={moved !== null} /> : null}

      {lists && lists.length > 0 ? (
        <section aria-labelledby="home-lists">
          <SectionHeader
            title={<span id="home-lists">Your lists</span>}
            {...(lists.length > LISTS_SHOWN ? { action: { label: 'See all', href: '#/lists' } } : {})}
          />
          <List>
            {lists.slice(0, LISTS_SHOWN).map((list) => (
              <OwnedListRow key={list.id} list={list} liveCount={list.itemIds.filter((id) => liveIds.has(id)).length} mainShared={mainShared} />
            ))}
          </List>
        </section>
      ) : null}

      {guests && guests.length > 0 ? (
        <section aria-labelledby="home-guest">
          <SectionHeader
            title={<span id="home-guest">Shared with me</span>}
            {...(guests.length > LISTS_SHOWN ? { action: { label: 'See all', href: '#/lists' } } : {})}
          />
          <List>
            {guests.slice(0, LISTS_SHOWN).map((g) => (
              <GuestListRow key={g.topic} guest={g} />
            ))}
          </List>
        </section>
      ) : null}

      {core.forcedRelays ? (
        <p className="app-note" role="note">
          Test mode: sharing uses a local test server.
        </p>
      ) : null}
      </div>
    </AppScreen>
  )
}
