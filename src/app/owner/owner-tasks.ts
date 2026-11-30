// The owner's tasks on Home's "Get set up" checklist: finish the claim while the site does not report
// the owner id yet, then add a passkey. Nothing on a site without an owner and no site key here.

import { useLiveQuery } from 'dexie-react-hooks'
import { useCore } from '../core/context.ts'
import { useSiteRole } from './site-owner.ts'

export function useOwnerTasks(): { claim?: boolean; passkey?: boolean } | undefined {
  const { db } = useCore()
  const role = useSiteRole()
  const state = useLiveQuery(async () => {
    const [site, passkeys] = await db.settings.bulkGet(['site', 'passkeys'])
    return { hasKey: site !== undefined, passkeys: Array.isArray(passkeys?.value) ? passkeys.value.length : 0 }
  }, [db])
  if (!state || role === undefined) return undefined
  if (role === 'owner') return { passkey: state.passkeys > 0 }
  if (role === 'unowned' && state.hasKey) return { claim: true }
  return undefined
}
