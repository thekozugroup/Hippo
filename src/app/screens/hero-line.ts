/** The headline says, truthfully, where the wishlist is: on this device only, synced, or partly shared. */
export function heroLine(s: { empty: boolean; signedIn: boolean; syncOn: boolean; shared: boolean; known?: boolean }): { muted: string; bright: string } {
  if (s.empty) return { muted: 'Make a wishlist,', bright: 'share it with family and friends' }
  // Until the account state has loaded, say nothing about where the wishlist is.
  if (s.known === false) return { muted: 'Your', bright: 'wishlist' }
  if (s.signedIn && s.syncOn) return { muted: 'Your wishlist,', bright: 'synced and encrypted' }
  if (s.signedIn) return { muted: 'Your wishlist,', bright: 'not syncing on this device' }
  if (s.shared) return { muted: 'Your wishlist is on this device,', bright: 'shared lists are encrypted' }
  return { muted: 'Your wishlist,', bright: 'saved on this device only' }
}
