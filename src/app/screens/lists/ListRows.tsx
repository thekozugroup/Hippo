import { Gift } from 'lucide-react'
import { ListRow, StatusPill, Thumb } from '../../../ui/index.ts'
import type { GuestListSummary, SharedList } from '../../../core/index.ts'
import { eventShort, listPlaceLabel, listStatusLabel, plural } from '../../lib/format.ts'

/** A list I made. Never shows claim state (FR-17). `mainShared`: the wishlist is shared. */
export function OwnedListRow({ list, liveCount, mainShared }: { list: SharedList; liveCount: number; mainShared: boolean }) {
  return (
    <ListRow
      href={`#/list/${list.id}`}
      leading={<Thumb name={list.name} size="sm" />}
      title={list.name}
      // Where friends see the list is what this line is read for, and a cut changes what it
      // says ("On your wishlist, not…"): it is shown whole at every text size.
      secondaryLines="full"
      secondary={[plural(liveCount, 'wish', 'wishes'), list.eventDate ? eventShort(list.eventDate) : null, listPlaceLabel(list, mainShared)].filter(Boolean).join(' · ')}
      trailing={list.status === 'unpublished' ? <StatusPill status="draft" label="Sharing stopped" /> : undefined}
    />
  )
}

/** The wishlist itself: every wish, shared through one link. Shown before it is first shared, too. */
export function MainListRow({ list, liveCount }: { list: SharedList | null; liveCount: number }) {
  const shared = list?.status === 'published' && !list.linkPending
  return (
    <ListRow
      href="#/list/main"
      leading={<Gift aria-hidden="true" />}
      title="Your wishlist"
      secondary={shared ? `${plural(liveCount, 'wish', 'wishes')} · Shared` : plural(liveCount, 'wish', 'wishes')}
      trailing={shared ? undefined : <StatusPill status="draft" label={list ? listStatusLabel(list) : 'Not shared yet'} />}
    />
  )
}

/** A list someone shared with me. */
export function GuestListRow({ guest }: { guest: GuestListSummary }) {
  const name = guest.name ?? 'Shared list'
  const secondary = guest.eventDate ? eventShort(guest.eventDate) : guest.nickname ? `You appear as ${guest.nickname}` : undefined
  return (
    <ListRow
      href={`#/g/${guest.topic}`}
      leading={<Thumb name={name} size="sm" shape="round" />}
      title={name}
      {...(secondary ? { secondary } : {})}
      trailing={guest.unpublished ? <StatusPill status="removed" label="No longer shared" /> : undefined}
    />
  )
}
