// The owner's background work, as far as the first screen needs it: a few bytes that check whether
// this device holds a site key, and load the runtime (owner-runtime.ts) only then.

import type { Core } from '../../core/index.ts'

export function startOwnerSync(core: Core): void {
  void import('./owner-runtime.ts').then((m) => m.startOwnerRuntime(core)).catch(() => undefined)
}

/** At app start: only a device that holds a site key loads the runtime. */
export function bootOwner(core: Core): void {
  void core.db.settings
    .get('site')
    .then((row) => (row ? startOwnerSync(core) : undefined))
    .catch(() => undefined)
}
