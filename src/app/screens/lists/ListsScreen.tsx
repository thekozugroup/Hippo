import { useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { useLocation } from 'wouter'
import { Button, Chip, IconLink, LinkButton, List, SectionHeader, Skeleton, TextField } from '../../../ui/index.ts'
import { useGuestLists, useItems, useMainList, useSharedLists } from '../../core/data.ts'
import { AppScreen } from '../../layout/AppScreen.tsx'
import { GuestListRow, MainListRow, OwnedListRow } from './ListRows.tsx'
import { payloadFromPastedLink } from '../../lib/site-address.ts'
import { isNativeApp } from '../../native/platform.ts'
import './ListsScreen.css'

/** One tap starts a list with this name (the new-list form reads `?name=`). */
const OCCASION_STARTS = ['Birthday', 'Christmas', 'Wedding', 'Graduation'] as const

/**
 * Android app only: a list link received in a chat may open in the browser (Android opens links to
 * the website in the app only after the person allows it), so it can also be pasted here.
 */
function OpenFromLink() {
  const [, navigate] = useLocation()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | undefined>()
  const open = (e: FormEvent) => {
    e.preventDefault()
    const payload = payloadFromPastedLink(value)
    if (!payload) {
      setError('Not a Hippo list link. Paste the whole link.')
      return
    }
    setError(undefined)
    setValue('')
    navigate(`/l/${payload}`)
  }
  return (
    <form className="app-stack app-stack--tight" onSubmit={open} noValidate>
      <TextField
        label="Open a list from a link"
        type="url"
        inputMode="url"
        autoComplete="off"
        placeholder="https://"
        value={value}
        onChange={(e) => {
          setValue(e.target.value)
          setError(undefined)
        }}
        {...(error ? { error } : {})}
      />
      <div>
        <Button type="submit" variant="secondary" size="md">
          Open list
        </Button>
      </div>
    </form>
  )
}

export function ListsScreen() {
  const lists = useSharedLists()
  const main = useMainList()
  const guests = useGuestLists()
  const items = useItems()
  const live = new Set((items ?? []).map((i) => i.id))
  const hasLists = (lists?.length ?? 0) > 0
  // Before it is first shared the wishlist has no list of its own yet: it holds every wish.
  const mainShared = main?.status === 'published' && !main.linkPending
  const wishlistCount = main ? main.itemIds.filter((id) => live.has(id)).length : live.size

  return (
    <AppScreen
      nav="lists"
      width="wide"
      title="Lists"
      // With no lists yet, the empty state below offers the same action, so the icon is left out.
      actions={hasLists ? <IconLink href="#/list/new" variant="frost" aria-label="Make a list" icon={<Plus />} /> : undefined}
      busy={lists === undefined || guests === undefined || main === undefined}
    >
      {/* The row says "Your wishlist"; a visible header over it would say it twice. */}
      <section aria-label="Your wishlist" className="app-stack">
        {main === undefined || items === undefined ? (
          <Skeleton height={64} shape="tile" />
        ) : (
          <List layout="cards">
            <MainListRow list={main} liveCount={wishlistCount} />
          </List>
        )}
      </section>

      <section aria-labelledby="lists-mine" className="app-stack">
        <SectionHeader title={<span id="lists-mine">Lists</span>} />
        {lists === undefined ? (
          <Skeleton height={64} shape="tile" />
        ) : lists.length === 0 ? (
          <>
            <p className="app-note">A list groups some of your wishes for one occasion, like a birthday.</p>
            <ul className="lists-occasions" aria-label="Start a list for">
              {OCCASION_STARTS.map((name) => (
                <li key={name}>
                  <Chip href={`#/list/new?name=${encodeURIComponent(name)}`}>{name}</Chip>
                </li>
              ))}
            </ul>
            <div>
              <LinkButton href="#/list/new" variant="secondary" icon={<Plus />}>
                Make a list
              </LinkButton>
            </div>
          </>
        ) : (
          <List layout="cards">
            {lists.map((l) => (
              <OwnedListRow key={l.id} list={l} liveCount={l.itemIds.filter((id) => live.has(id)).length} mainShared={mainShared} />
            ))}
          </List>
        )}
      </section>

      <section aria-labelledby="lists-guest" className="app-stack">
        <SectionHeader title={<span id="lists-guest">Shared with me</span>} />
        {guests === undefined ? (
          <Skeleton height={64} shape="tile" />
        ) : guests.length === 0 ? (
          <p className="app-note">Lists and wishlists friends send you appear here once you open their link.</p>
        ) : (
          <List layout="cards">
            {guests.map((g) => (
              <GuestListRow key={g.topic} guest={g} />
            ))}
          </List>
        )}
        {isNativeApp() ? <OpenFromLink /> : null}
      </section>
    </AppScreen>
  )
}
