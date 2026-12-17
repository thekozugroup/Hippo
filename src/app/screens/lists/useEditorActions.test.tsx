// What a stop found of the list's link as it ended is kept with the time it was asked for: the
// page's own answer from the device can be a moment older (`useStopUnsent`).
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { createCore, createItem, createSharedList, MemoryTransport, publishList } from '../../../core/index.ts'
import { CoreContext } from '../../core/context.ts'
import { useEditorActions } from './useEditorActions.ts'

describe('a stop that has ended', () => {
  it('records whether no server has it, for its list, with the time it asked', async () => {
    const transport = new MemoryTransport()
    const core = createCore({ dbName: `editor-actions-${Math.random()}`, transport })
    const wrapper = ({ children }: { children: ReactNode }) => <CoreContext.Provider value={core}>{children}</CoreContext.Provider>
    const item = await createItem(core.db, { title: 'Kite' })
    const made = await createSharedList(core, { name: 'Kites', itemIds: [item.id] })
    expect((await publishList(core, made.id)).ok).toBe(true)
    const list = (await core.db.sharedLists.get(made.id))!
    const { result } = renderHook(() => useEditorActions(list), { wrapper })
    expect(result.current.stopEnded).toEqual({})
    const before = performance.now()
    await act(async () => {
      await result.current.unpublish()
    })
    const taken = result.current.stopEnded[list.id]
    expect(taken?.fact).toBe(false)
    expect(taken!.at).toBeGreaterThanOrEqual(before)
    expect(taken!.at).toBeLessThanOrEqual(performance.now())
    expect(Object.keys(result.current.stopEnded)).toEqual([list.id])
  })
})
