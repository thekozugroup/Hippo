// What the transfer screens say: one plain sentence per outcome. Pure, for tests.

import { isTransferError, type TransferFailure } from '../../../core/index.ts'

/** Minutes left, rounded up ("Works for 14 more minutes"). */
export function timeLeftText(ms: number): string {
  if (ms <= 60_000) return 'Works for less than a minute more.'
  const min = Math.ceil(ms / 60_000)
  return `Works for ${min} more minutes.`
}

export function transferStartError(e: unknown): string {
  if (e instanceof Error && e.name === 'AccountError' && e.message === 'replaced') return 'Your recovery code changed on another device. Sign in with the new code first.'
  if (isTransferError(e, 'too-large')) return 'Your wishlist is too large for a link. Move a backup file instead.'
  if (isTransferError(e, 'offline')) return 'Hippo cannot reach its sync servers. Check the connection and try again.'
  return 'The link could not be made. Please try again.'
}

const MESSAGES: Record<TransferFailure, string> = {
  'invalid-link': 'This is not a device link. Copy the whole link.',
  'unsupported-version': 'This link is from a newer Hippo. Update Hippo here first.',
  expired: 'This link has expired. Make a new one on the other device.',
  'not-found': 'This link expired or was cancelled. Make a new one on the other device.',
  offline: 'Hippo cannot reach its sync servers. Check the connection and try again.',
  cancelled: 'This link was cancelled on the other device.',
  used: 'This link was already used. Make a new one.',
  missing: 'Part of the link data is missing, so nothing came in. Make a new link.',
  tampered: 'Part of it did not match, so nothing came in. Make a new link.',
  'too-large': 'This is too large to receive. Move a backup file instead.',
  'invalid-backup': 'The data that arrived is not valid, so nothing came in.',
  unsupported: 'This browser cannot open this link. Try another browser, or move a backup file.',
  'other-account': 'This device is signed in to another Hippo. Sign out in Settings first.',
}

export function transferErrorText(e: unknown): string {
  return isTransferError(e) ? MESSAGES[e.reason] : 'Something went wrong; nothing came in. Please try again.'
}

