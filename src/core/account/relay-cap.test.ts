// @vitest-environment node
// "Your Hippo account" over real sockets, against relays that cap how many events one request
// returns (PROTOCOL.md section 12.5): an account larger than every cap is still read whole.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
// Renamed: the `use` prefix makes the React hooks lint rule treat it as a hook.
import { useWebSocketImplementation as setWebSocketImplementation } from 'nostr-tools/pool'
import WebSocket from 'ws'
import { randomId } from '../crypto/bytes.ts'
import { openDb } from '../db/schema.ts'
import { setOnboarding } from '../db/settings.ts'
import type { CoreDeps } from '../services/deps.ts'
import { createItem, listItems } from '../services/wishlist.ts'
import { startMockRelay, type MockRelay } from '../testing/mock-relay.ts'
import { createNostrTransportProvider } from '../transport/nostr.ts'
import { ensureAccount, signInToAccount } from './service.ts'
import { runAccountSync } from './sync.ts'

// See nostr.test.ts: Node's own WebSocket recurses on a refused connection.
setWebSocketImplementation(WebSocket)

const CAPS = [100, 150]
let relays: MockRelay[] = []

beforeAll(async () => {
  relays = await Promise.all(CAPS.map((maxLimit) => startMockRelay(0, { maxLimit })))
})
afterAll(async () => {
  await Promise.all(relays.map((r) => r.close()))
})

const OPTS = { fetchTimeoutMs: 3000 }
const ids = (r: MockRelay) => new Set(r.events.map((e) => e.id))

describe('an account larger than every relay cap', () => {
  it('a device signing in receives every record, and no device sends any again', async () => {
    const { provider, close } = createNostrTransportProvider({ publishTimeoutMs: 3000, fetchTimeoutMs: 3000, eoseTimeoutMs: 3000 })
    try {
      // Loopback relays cannot be account relays; route every relay set to the mock relays.
      const transports = () => provider(relays.map((r) => r.url))
      // Device A writes in batches a minute apart, so fewer events than a page share one `created_at`.
      let clock = Date.now() - 60 * 60_000
      const a: CoreDeps = { db: openDb(`hippo-test-a-${randomId()}`), transports, now: () => clock }
      const secret = await ensureAccount(a)
      // Signing in marks setup done; done here too, so B has nothing of its own to send.
      await setOnboarding(a.db, { status: 'completed', step: 0, answers: {}, updatedAt: a.now() })
      const WISHES = 320
      for (let batch = 0; batch < 4; batch++) {
        for (let i = 0; i < WISHES / 4; i++) await createItem(a.db, { title: `Wish ${batch}-${i}` }, a.now())
        expect(await runAccountSync(a, OPTS)).toMatchObject({ state: 'ok', pending: false })
        clock += 60_000
      }
      const held = ids(relays[0]!)
      expect(held.size).toBeGreaterThan(WISHES)
      expect(held.size).toBeGreaterThan(Math.max(...CAPS))
      expect(ids(relays[1]!)).toEqual(held)

      const b: CoreDeps = { db: openDb(`hippo-test-b-${randomId()}`), transports, now: () => Date.now() }
      await signInToAccount(b, secret)
      expect(await runAccountSync(b, OPTS)).toMatchObject({ state: 'ok', pending: false, published: 0 })
      expect(await listItems(b.db, { includeArchived: true })).toHaveLength(WISHES)
      // Both relays were asked for older pages.
      for (const r of relays) expect(r.filters.some((f) => typeof f.until === 'number')).toBe(true)

      // A full fetch on the settled account, on either device, finds every record and sends nothing.
      expect(await runAccountSync(b, { ...OPTS, fetch: 'full' })).toMatchObject({ state: 'ok', published: 0 })
      expect(await runAccountSync(a, { ...OPTS, fetch: 'full' })).toMatchObject({ state: 'ok', published: 0 })
      for (const r of relays) expect(ids(r)).toEqual(held)

      // Relays that ignore `until` stop the paging early: what they did not send is not taken as lost.
      for (const r of relays) r.setIgnoreUntil(true)
      try {
        expect(await runAccountSync(a, { ...OPTS, fetch: 'full' })).toMatchObject({ state: 'ok', published: 0 })
        for (const r of relays) expect(ids(r)).toEqual(held)
      } finally {
        for (const r of relays) r.setIgnoreUntil(false)
      }
    } finally {
      close()
    }
  }, 60_000)
})
