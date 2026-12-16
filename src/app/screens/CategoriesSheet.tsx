import { useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { Button, IconButton, TextField } from '../../ui/index.ts'
import { BottomSheet } from '../../ui/components/BottomSheet.tsx'
import {
  createCategory,
  deleteCategory,
  isHippoError,
  LIMITS,
  reorderCategories,
  updateCategory,
  type Category,
} from '../../core/index.ts'
import { useCore } from '../core/context.ts'
import { resyncLists } from '../lib/sync.ts'
import { useCategories } from '../core/data.ts'
import { useNotify } from '../core/notify.ts'
import './CategoriesSheet.css'

function CategoryRow({ category, index, total, all }: { category: Category; index: number; total: number; all: Category[] }) {
  const core = useCore()
  const { db } = core
  const notify = useNotify()
  const [name, setName] = useState(category.name)
  // The name as this field loaded it: a rename elsewhere replaces an untouched field, and only a
  // name typed here is saved.
  const [base, setBase] = useState(category.name)
  if (category.name !== base && name === base) {
    setBase(category.name)
    setName(category.name)
  }
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  /** Runs one change at a time and reports failures instead of leaving them unhandled. */
  const once = async (fn: () => Promise<void>, failure: string) => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
    } catch {
      notify(failure)
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    const trimmed = name.trim()
    if (trimmed === base || trimmed === category.name) return
    if (!trimmed) {
      setError('A category needs a name.')
      return
    }
    try {
      await updateCategory(db, category.id, { name: trimmed })
      setBase(trimmed)
      setError(undefined)
      notify(`Renamed to ${trimmed}.`)
    } catch (e) {
      setError(isHippoError(e, 'invalid-input') ? `Use up to ${LIMITS.categoryName} characters.` : 'Could not rename this category.')
    }
  }

  const move = async (delta: -1 | 1) => {
    const ids = all.map((c) => c.id)
    const j = index + delta
    const other = ids[j]
    if (other === undefined) return
    ids[j] = category.id
    ids[index] = other
    await once(async () => {
      await reorderCategories(db, ids)
      // The row moves; the words are for screen readers.
      notify(`${category.name} moved ${delta < 0 ? 'up' : 'down'}.`, { quiet: true })
    }, `Could not move ${category.name}. Please try again.`)
  }

  const remove = () =>
    once(async () => {
      await deleteCategory(db, category.id, core.now())
      notify(`Deleted ${category.name}. Its wishes stay.`)
      // Lists by category that changed with it update for friends.
      const due = (await db.sharedLists.toArray()).filter((l) => l.status === 'published' && l.syncPending === true)
      resyncLists(
        core,
        due.map((l) => l.id),
        notify,
        `Deleted ${category.name}. Its wishes stay.`,
      )
    }, `Could not delete ${category.name}. Please try again.`)

  return (
    <li className="cat-row">
      <TextField
        label={`Category ${index + 1}`}
        value={name}
        maxLength={LIMITS.categoryName}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void save()
          }
        }}
        {...(error ? { error } : {})}
      />
      <div className="cat-row__actions">
        <IconButton aria-label={`Move ${category.name} up`} icon={<ArrowUp />} disabled={index === 0 || busy} onClick={() => void move(-1)} />
        <IconButton aria-label={`Move ${category.name} down`} icon={<ArrowDown />} disabled={index === total - 1 || busy} onClick={() => void move(1)} />
        <IconButton aria-label={`Delete ${category.name}`} icon={<Trash2 />} disabled={busy} onClick={() => void remove()} />
      </div>
    </li>
  )
}

/** FR-3: create, rename, reorder and delete categories. */
export function CategoriesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { db } = useCore()
  const notify = useNotify()
  const categories = useCategories() ?? []
  const [name, setName] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [adding, setAdding] = useState(false)

  const add = async (e: FormEvent) => {
    e.preventDefault()
    if (adding) return
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Type a name for the new category.')
      return
    }
    if (categories.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) {
      setError('You already have a category with this name.')
      return
    }
    setAdding(true)
    try {
      await createCategory(db, trimmed)
      setName('')
      setError(undefined)
      // The new row shows; the words are for screen readers.
      notify(`${trimmed} added.`, { quiet: true })
    } catch (err) {
      setError(isHippoError(err, 'invalid-input') ? `Use up to ${LIMITS.categoryName} characters.` : 'Could not add this category.')
    } finally {
      setAdding(false)
    }
  }

  return (
    <BottomSheet open={open} onClose={onClose} title="Categories" description="Group your wishes. Deleting a category keeps its wishes.">
      <form className="cat-add" onSubmit={(e) => void add(e)} noValidate>
        <TextField
          label="New category"
          placeholder="Books, Kitchen, Outdoors"
          value={name}
          maxLength={LIMITS.categoryName}
          onChange={(e) => setName(e.target.value)}
          {...(error ? { error } : {})}
        />
        <Button type="submit" variant="secondary" size="md" loading={adding}>
          Add category
        </Button>
      </form>
      {categories.length === 0 ? (
        <p className="app-note">No categories yet.</p>
      ) : (
        <ul className="cat-list">
          {categories.map((c, i) => (
            <CategoryRow key={c.id} category={c} index={i} total={categories.length} all={categories} />
          ))}
        </ul>
      )}
    </BottomSheet>
  )
}
