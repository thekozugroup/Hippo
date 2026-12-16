import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Plus, Share2, SlidersHorizontal, Tags, X } from 'lucide-react'
import {
  Button,
  Chip,
  EmptyState,
  IconButton,
  IconLink,
  ImportanceMark,
  LinkButton,
  List,
  ListRow,
  MoneyText,
  Skeleton,
  Thumb,
  TwoTone,
} from '../../ui/index.ts'
import { filterAndSortItems, type Importance, type ItemSort } from '../../core/index.ts'
import { useCategories, useItems } from '../core/data.ts'
import { AppScreen } from '../layout/AppScreen.tsx'
import { IMPORTANCE_LABEL, importanceLevel, plural, safeUrl } from '../lib/format.ts'
import { takeFresh } from '../lib/fresh-item.ts'

// Managing categories (which updates lists by category) loads on first use, and so do the less
// used view choices (order, importance, archived wishes).
const CategoriesSheet = lazy(() => import('./CategoriesSheet.tsx').then((m) => ({ default: m.CategoriesSheet })))
const WishlistViewSheet = lazy(() => import('./WishlistViewSheet.tsx').then((m) => ({ default: m.WishlistViewSheet })))
import './WishlistScreen.css'

export function WishlistScreen() {
  const [showArchived, setShowArchived] = useState(false)
  const allItems = useItems(true)
  const categories = useCategories()
  const [categoryId, setCategoryId] = useState<string | undefined>()
  const [importance, setImportance] = useState<Importance | undefined>()
  const [sort, setSort] = useState<ItemSort>('importance')
  // The count is said only after the person filters or sorts, never when the screen opens. Each change
  // alters the text (a no-break space comes and goes), so the same count is said again.
  const [changes, setChanges] = useState(0)
  const view = (change: () => void) => {
    change()
    setChanges((n) => n + 1)
  }
  // null until first opened, so the sheet's code loads then and stays mounted (focus returns to the chip on close).
  const [manage, setManage] = useState<boolean | null>(null)
  const [viewSheet, setViewSheet] = useState<boolean | null>(null)
  // The wish saved a moment ago is pointed out once: its row is brought into view and tinted briefly.
  const [fresh] = useState(takeFresh)
  const freshRow = useRef<HTMLLIElement>(null)
  const freshShown = fresh !== undefined && allItems !== undefined
  useEffect(() => {
    if (freshShown) freshRow.current?.scrollIntoView?.({ block: 'nearest' })
  }, [freshShown])

  const pool = (allItems ?? []).filter((i) => (showArchived ? i.archivedAt !== undefined : i.archivedAt === undefined))
  const activeCount = (allItems ?? []).filter((i) => i.archivedAt === undefined).length
  const archivedCount = (allItems ?? []).length - activeCount
  const validCategory = categoryId && categories?.some((c) => c.id === categoryId) ? categoryId : undefined
  const shown = filterAndSortItems(pool, {
    ...(validCategory ? { categoryId: validCategory } : {}),
    ...(importance ? { importance } : {}),
    sort,
  })
  const catName = new Map((categories ?? []).map((c) => [c.id, c.emoji ? `${c.emoji} ${c.name}` : c.name]))
  const filtered = validCategory !== undefined || importance !== undefined
  // How many of the view choices differ from the screen as it opens; shown on the one control that holds them.
  const viewChanges = (importance ? 1 : 0) + (sort !== 'importance' ? 1 : 0) + (showArchived ? 1 : 0)

  return (
    <AppScreen
      nav="wishlist"
      width="wide"
      title="Wishlist"
      busy={allItems === undefined}
      // With nothing to share, the share icon is left out.
      actions={
        <>
          {activeCount > 0 ? <IconLink href="#/list/main" variant="frost" aria-label="Share your wishlist" icon={<Share2 />} /> : null}
        </>
      }
      // The action used most here sits by the thumb, above the navigation. Wider windows have it in
      // the side navigation, and an empty wishlist offers it in the empty state.
      fab={activeCount > 0 ? <IconLink href="#/item/new" variant="primary" size="xl" aria-label="Add a wish" icon={<Plus />} /> : undefined}
    >
      {(allItems?.length ?? 0) > 0 ? (
      <section className="wishlist-bar" aria-label="Filter and sort">
        <div className="app-chips" role="group" aria-label="Category">
          {/* A view choice made in the sheet shows here, and one tap takes it off again. */}
          {showArchived ? (
            <Chip selected avatar={<X size={16} />} onClick={() => view(() => setShowArchived(false))}>
              Archived
            </Chip>
          ) : null}
          {importance ? (
            <Chip selected avatar={<X size={16} />} onClick={() => view(() => setImportance(undefined))}>
              {IMPORTANCE_LABEL[importance]}
            </Chip>
          ) : null}
          <Chip selected={validCategory === undefined} onClick={() => view(() => setCategoryId(undefined))}>
            All categories
          </Chip>
          {(categories ?? []).map((c) => (
            <Chip key={c.id} selected={validCategory === c.id} onClick={() => view(() => setCategoryId(validCategory === c.id ? undefined : c.id))}>
              {catName.get(c.id)}
            </Chip>
          ))}
          <Chip onClick={() => setManage(true)} avatar={<Tags size={16} />}>
            {categories && categories.length > 0 ? 'Edit categories' : 'Add categories'}
          </Chip>
        </div>
        <span className="wishlist-view" data-on={viewChanges > 0 || undefined}>
          <IconButton
            aria-label={viewChanges > 0 ? `Sort and filter (${viewChanges} on)` : 'Sort and filter'}
            aria-haspopup="dialog"
            icon={<SlidersHorizontal />}
            onClick={() => setViewSheet(true)}
          />
        </span>
      </section>
      ) : null}

      <p className="sr-only" role="status">
        {changes > 0 && allItems !== undefined ? `${plural(shown.length, 'wish', 'wishes')} shown${changes % 2 === 0 ? '\u00a0' : ''}` : ''}
      </p>
      <section aria-label={showArchived ? 'Archived wishes' : 'Wishes'}>
        {allItems === undefined ? (
          <div className="app-stack">
            <Skeleton height={56} shape="tile" />
            <Skeleton height={56} shape="tile" />
          </div>
        ) : shown.length === 0 ? (
          filtered ? (
            <EmptyState
              title={<TwoTone muted="No matches." bright="Try another filter." />}
              description="Nothing fits both filters."
              action={
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() =>
                    view(() => {
                      setCategoryId(undefined)
                      setImportance(undefined)
                    })
                  }
                >
                  Clear filters
                </Button>
              }
            />
          ) : showArchived ? (
            <p className="app-note">Nothing is archived.</p>
          ) : (
            <EmptyState
              title={<TwoTone muted="Your wishlist is empty." bright="Add something you would love." />}
              description="Paste a shop link or type a name."
              action={
                <LinkButton href="#/item/new" variant="primary" icon={<Plus />}>
                  Add a wish
                </LinkButton>
              }
            />
          )
        ) : (
          <List layout="columns">
            {shown.map((item) => {
              const cats = item.categoryIds.map((id) => catName.get(id)).filter((n): n is string => Boolean(n))
              return (
                <ListRow
                  key={item.id}
                  {...(item.id === fresh ? { ref: freshRow, className: 'is-fresh' } : {})}
                  href={`#/item/${item.id}`}
                  leading={<Thumb name={item.title} src={safeUrl(item.imageUrl)} size="md" />}
                  title={item.title}
                  secondary={
                    <span className="wishlist-meta">
                      <ImportanceMark level={importanceLevel(item.importance)} />
                      {cats.length > 0 ? <span className="wishlist-cats">{cats.join(', ')}</span> : null}
                      {item.quantity > 1 ? <span>{`× ${item.quantity}`}</span> : null}
                    </span>
                  }
                  trailing={item.price ? <MoneyText money={item.price} /> : undefined}
                />
              )
            })}
          </List>
        )}
      </section>
      {manage !== null ? (
        <Suspense fallback={null}>
          <CategoriesSheet open={manage} onClose={() => setManage(false)} />
        </Suspense>
      ) : null}
      {viewSheet !== null ? (
        <Suspense fallback={null}>
          <WishlistViewSheet
            open={viewSheet}
            onClose={() => setViewSheet(false)}
            sort={sort}
            onSort={(v) => view(() => setSort(v))}
            importance={importance}
            onImportance={(v) => view(() => setImportance(v))}
            showArchived={showArchived}
            onShowArchived={(v) => view(() => setShowArchived(v))}
            archivedCount={archivedCount}
          />
        </Suspense>
      ) : null}
    </AppScreen>
  )
}
