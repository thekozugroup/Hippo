// Settings keys the owner's features keep on this device. Signing out removes all of them, so a
// device that signs out is no longer the site's owner.

import { SITE_SETTING_KEY } from './site-key.ts'
import { PASSKEYS_SETTING_KEY } from './passkeys.ts'

/** What this device last published as the front page: hash, expiry and the key it was signed with. */
export const FRONT_STATE_KEY = 'frontState'
/** Per passkey: what this device last wrote into its locker and when that event expires. */
export const LOCKER_STATE_KEY = 'lockerState'
/** Lockers of removed passkeys whose emptying no relay has accepted yet (their signing keys). Kept across sign-out. */
export const LOCKER_CLEANUP_KEY = 'lockerCleanup'
/** The front page of a site key that was replaced, until its emptying is accepted (its secret key). Kept across sign-out. */
export const FRONT_CLEANUP_KEY = 'frontCleanup'
/** The owner's link lookup through the site's own function: absent means on, `false` means off. */
export const SITE_LOOKUP_SETTING_KEY = 'siteLookup'

/** This device's own claim lost to an earlier one from another device: { pubkey, kept, at }. */
export const SITE_KEY_LOST_KEY = 'siteKeyLost'

/** Removed on sign-out. The clean-up lists are not: they keep emptying what was removed until it lands. */
export const OWNER_DEVICE_SETTING_KEYS: readonly string[] = [SITE_SETTING_KEY, PASSKEYS_SETTING_KEY, FRONT_STATE_KEY, LOCKER_STATE_KEY, SITE_LOOKUP_SETTING_KEY, SITE_KEY_LOST_KEY]
