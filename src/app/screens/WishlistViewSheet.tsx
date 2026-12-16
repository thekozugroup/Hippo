import { BottomSheet, Button, Chip, Select, Switch } from '../../ui/index.ts'
import { IMPORTANCE_LEVELS, type Importance, type ItemSort } from '../../core/index.ts'
import { IMPORTANCE_LABEL } from '../lib/format.ts'

const SORTS: ReadonlyArray<{ value: ItemSort; label: string }> = [
  { value: 'importance', label: 'Most wanted first' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'price-asc', label: 'Price: low to high' },
  { value: 'price-desc', label: 'Price: high to low' },
]

const IMPORTANCE_ORDER: readonly Importance[] = [...IMPORTANCE_LEVELS].reverse()

function isSort(v: string): v is ItemSort {
  return SORTS.some((s) => s.value === v)
}

export interface WishlistViewSheetProps {
  open: boolean
  onClose: () => void
  sort: ItemSort
  onSort: (sort: ItemSort) => void
  importance: Importance | undefined
  onImportance: (importance: Importance | undefined) => void
  showArchived: boolean
  onShowArchived: (show: boolean) => void
  archivedCount: number
}

/**
 * The wishlist's less used view choices (order, importance, archived wishes) in one place, so the
 * screen itself shows the wishes. Every choice applies at once; the list behind the sheet updates.
 */
export function WishlistViewSheet({ open, onClose, sort, onSort, importance, onImportance, showArchived, onShowArchived, archivedCount }: WishlistViewSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} title="Sort and filter">
      <div className="app-stack">
        <Select
          label="Sort"
          value={sort}
          onChange={(e) => {
            const v = e.target.value
            if (isSort(v)) onSort(v)
          }}
        >
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>
        <div className="app-stack app-stack--tight">
          <span className="t-label" id="wishlist-view-importance">
            Importance
          </span>
          <div className="app-chips app-chips--wrap" role="group" aria-labelledby="wishlist-view-importance">
            <Chip selected={importance === undefined} onClick={() => onImportance(undefined)}>
              Any importance
            </Chip>
            {IMPORTANCE_ORDER.map((level) => (
              <Chip key={level} selected={importance === level} onClick={() => onImportance(importance === level ? undefined : level)}>
                {IMPORTANCE_LABEL[level]}
              </Chip>
            ))}
          </div>
        </div>
        {archivedCount > 0 || showArchived ? (
          <Switch label={`Show archived wishes (${archivedCount})`} checked={showArchived} onChange={(e) => onShowArchived(e.target.checked)} />
        ) : null}
        <Button variant="primary" fullWidth onClick={onClose}>
          Done
        </Button>
      </div>
    </BottomSheet>
  )
}
