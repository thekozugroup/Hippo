// The wish that was just added or changed, remembered for the moment it takes to get back to the
// wishlist, so its row can be pointed out once there.

const FRESH_MS = 5000

let fresh: { id: string; at: number } | null = null

/** Remembers the wish just saved. */
export function markFresh(id: string): void {
  fresh = { id, at: Date.now() }
}

/** The wish saved a moment ago, once: a later visit to the wishlist points nothing out. */
export function takeFresh(): string | undefined {
  const f = fresh
  fresh = null
  return f && Date.now() - f.at < FRESH_MS ? f.id : undefined
}
