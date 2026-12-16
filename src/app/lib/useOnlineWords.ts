import { useEffect, useState } from 'react'
import { useBrowserOnline } from './useBrowserOnline.ts'

/** How long a notice goes on saying "You are offline" after the browser is back online. */
export const BACK_ONLINE_MS = 2000

/**
 * Whether a notice about something that waits gives the sync servers as the reason (true), or
 * that the browser is offline. Offline is said at once. Back online, what waits is sent (or
 * asked for) at once and is usually gone within a moment: the words stay for `BACK_ONLINE_MS`,
 * and only a wait that outlasts them is put down to the servers.
 */
export function useOnlineWords(): boolean {
  const online = useBrowserOnline()
  const [said, setSaid] = useState(online)
  if (!online && said) setSaid(false)
  useEffect(() => {
    if (!online || said) return
    const t = window.setTimeout(() => setSaid(true), BACK_ONLINE_MS)
    return () => window.clearTimeout(t)
  }, [online, said])
  return online && said
}
