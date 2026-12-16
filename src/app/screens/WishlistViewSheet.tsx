import { useId } from 'react'
import { Button, Chip } from '../../ui/index.ts'
import { BottomSheet } from '../../ui/components/BottomSheet.tsx'
import { Select } from '../../ui/components/Select.tsx'
import { Switch } from '../../ui/components/Switch.tsx'
import { IMPORTANCE_LEVELS, type Importance, type ItemSort } from '../../core/index.ts'
import { IMPORTANCE_LABEL, plural, SORT_LABEL } from '../lib/format.ts'

const SORTS = Object.keys(SORT_LABEL) as ItemSort[]

const IMPORTANCE_ORDER: readonly Importance[] = [...IMPORTANCE_LEVELS].reverse()

function isSort(v: string): v is ItemSort {
  return v in SORT_LABEL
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
  /** How many wishes the choices leave on the screen; said on the button that closes the sheet. */
  shownCount: number
  /** Whether the person has categories yet (the link to them is worded for it). */
  hasCategories: boolean
  /** Closes this sheet and opens the categories. */
  onEditCategories: () => void
}

/**
 * The wishlist's less used view choices (order, importance, archived wishes) in one place, so the
 * screen itself shows the wishes. Every choice applies at once. The list is behind the sheet, so
 * the button that closes it says what the choices leave: "Show 3 wishes".
 */
export function WishlistViewSheet({
  open,
  onClose,
  sort,
  onSort,
  importance,
  onImportance,
  showArchived,
  onShowArchived,
  archivedCount,
  shownCount,
  hasCategories,
  onEditCategories,
}: WishlistViewSheetProps) {
  const importanceId = useId()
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
          {SORTS.map((value) => (
            <option key={value} value={value}>
              {SORT_LABEL[value]}
            </option>
          ))}
        </Select>
        <div className="app-stack app-stack--tight">
          <span className="t-label" id={importanceId}>
            Importance
          </span>
          <div className="app-chips app-chips--wrap" role="group" aria-labelledby={importanceId}>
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
          {`Show ${plural(shownCount, 'wish', 'wishes')}`}
        </Button>
        <Button variant="ghost" size="md" fullWidth onClick={onEditCategories}>
          {hasCategories ? 'Edit categories' : 'Add categories'}
        </Button>
      </div>
    </BottomSheet>
  )
}
