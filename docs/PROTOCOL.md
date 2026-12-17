# Hippo — Data Model and Sync Protocol (v1)

This document is the contract for `src/core/`. Everything here is framework-free TypeScript.

## 1. Local data model

All ids are 16 random bytes, lowercase hex. Timestamps are milliseconds since epoch unless stated. Money is an integer in minor units plus an ISO 4217 code.

```ts
type Importance = 'nice' | 'want' | 'love';

interface Money { amount: number; currency: string }   // amount in minor units

interface Item {
  id: string;                    // local only; never sent (see section 2)
  title: string;
  url?: string;
  imageUrl?: string;
  price?: Money;
  quantity: number;              // >= 1
  importance: Importance;
  notes?: string;
  categoryIds: string[];
  allowContributions: boolean;   // givers may pledge partial amounts
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}

interface Category { id: string; name: string; emoji?: string; order: number }

interface SharedList {                 // a list I own
  id: string;
  name: string;
  message?: string;
  eventDate?: string;                  // YYYY-MM-DD
  itemIds: string[];                   // ordered links into Item (local ids); for a list by rule, the
                                       // resolved membership (kept up to date, see below)
  main?: true;                         // the wishlist itself (a random id like any list); scope is 'all'
  scope?: 'all' | 'categories';        // absent: picked by hand (itemIds are the picks)
  includeCategoryIds?: string[];       // scope 'categories': wishes in any of these
  excludeCategoryIds?: string[];       // scope 'categories': except wishes in any of these
  addedItemIds?: string[];             // a list by rule: wishes added by hand on top of the rule (at most 500)
  leftOutItemIds?: string[];           // a list by rule (the wishlist too): wishes taken off (at most 500)
  inWishlist?: boolean;                // shown inside the shared wishlist (section 4, highlights)
  showPrices: boolean;
  showNotes: boolean;
  ownerSecretKey: string;              // hex, secp256k1, per list
  listSecret: string;                  // hex, 32 bytes
  relays: string[];
  status: 'draft' | 'published' | 'unpublished';
  createdAt: number;
  updatedAt: number;
  publishedAt?: number;
  syncPending?: boolean;               // latest local state not yet accepted by any relay (section 8)
  linkPending?: boolean;               // current link never accepted by any relay: not shared yet
}

interface GuestList {                  // a list shared with me
  topic: string;                       // primary key
  ownerPubkey: string;
  listSecret: string;
  relays: string[];
  guestSecretKey: string;              // hex, secp256k1, per list per device
  nickname?: string;
  addedAt: number;
  lastOpenedAt: number;
  hiddenAt?: number;                   // removed from this device's list; key kept (section 10)
  claimTitles?: Record<string, string>; // shared item id -> last title seen, for items I claimed
}

interface RetiredList {                // a topic this device no longer owns (rotation or deletion)
  topic: string;                       // primary key
  ownerPubkey: string;
  listId: string;
  reason: 'rotated' | 'deleted';
  retiredAt: number;
  pending?: {                          // only until the old link is cut off (section 9)
    ownerSecretKey: string;
    listSecret: string;
    relays: string[];
    name: string;
    itemIds: string[];                 // shared item ids to tombstone
  };
}
```

The wishlist is shared as one `SharedList` with `main: true`. Its id is random like any list's; it is found by the flag, never by its id. It is made when the owner first acts on it (shares it, takes a wish off it, changes a setting on its page), not when its page is opened or the app starts: until then the page shows an unsaved draft. It cannot be deleted from its page, and never has a name, date or rule of its own: its scope is `'all'` and only `leftOutItemIds` applies.

Validation does not tie `main` to an id or to the other fields: any list may arrive with `main`, and `reconcileLists` settles the combinations. A device that holds more than one list with `main` (two devices each made one before they synced, or a backup was merged) keeps one, the same on every device (`mainListOf`): a shared (`published`) one before any other, between shared ones the earliest `publishedAt`; then the earliest `createdAt`, then the smaller id. Each other one is deleted (with a `RetiredList`, reason `deleted`) if it was never shared (`status: 'draft'`); if it was, it becomes an ordinary list (no `main`, scope `'all'`, not on the wishlist) that keeps its keys, status and link. A front-page choice of a removed or demoted one moves to the winner. The kept wishlist is then normalised: scope `'all'`, no category sets, no `addedItemIds`, no `inWishlist`, no date, the name "Wishlist".

`addedItemIds` and `leftOutItemIds` hold at most 500 ids each (`LIMITS.ruleIds`); a change that would go over is refused (`too-many-added`, `too-many-left-out`). `includeCategoryIds` and `excludeCategoryIds` hold at most 100 each. Switching a list to `'all'` clears its `addedItemIds`. Switching a list picked by hand to `'categories'` keeps its newest 500 picks (by the wish's `createdAt`) as `addedItemIds`. `reconcileLists` drops ids of wishes that no longer exist (deleted, or unknown to both this device and the account's records). So the largest `list` and `rule` records (section 12.3) still fit in one event.

Membership of a list by rule is resolved by a pure function of the list and the wishes: active (not archived) wishes, for `'categories'` those with a category in `includeCategoryIds` and none in `excludeCategoryIds`, then `addedItemIds` that are active, minus `leftOutItemIds`; ordered by the wish's `createdAt` ascending, then id; at most the 1000 newest. The result is stored in `itemIds`, so everything that reads `itemIds` (publishing, sync between devices, backups) works unchanged. Every device recomputes it after changes to wishes, categories or lists, after account sync, after an import and at start (`reconcileLists`); a published list whose membership changed gets a new `updatedAt` and `syncPending`. Two devices with the same data compute the same `itemIds`.

A cache table stores the latest verified event per `(topic, d-tag)` so giver views work offline and can be re-broadcast. A row may be marked `pending` (my event, no relay accepted it yet) and, for claims, `unsent` (no relay has ever accepted this claim's slot). Retired lists are kept for good, without secrets once cut off, so the device never opens them as a guest (section 10).

## 2. Keys

Per shared list the owner generates:

- `ownerSecretKey`: random secp256k1 key. Its x-only public key is `ownerPubkey`. Signs all list content. Never leaves the owner's device.
- `listSecret`: 32 random bytes. Travels in the share link.

Derived with HKDF-SHA256, `ikm = listSecret`, `salt = "hippo/v1"`, 32-byte output, `info` as below:

| Name | info | Use |
|---|---|---|
| `contentKey` | `content` | AEAD key for list meta and items |
| `claimsKey` | `claims` | AEAD key for claims |
| `topic` | `topic` | hex string; opaque routing tag relays can index |
| `slotKey` | `slot` | owner only: maps local item ids to shared item ids |

Shared item id: `hex(HMAC-SHA256(slotKey, localItemId bytes)[0..16])`. It is the item's only id in the shared space: in its `d` slot, `ItemPayload.id`, `ListMetaPayload.itemIds` and `ClaimPayload.itemId`. The same wish in two lists, or before and after a rotation, has unrelated ids. The owner maps back by recomputing it for the list's local item ids. Nothing else in a tag repeats across lists: claim ids are random, owner keys are per list, guest keys are per list per device.

Each giver device generates `guestSecretKey` (random secp256k1) per list. It signs that giver's claims.

Encryption: XChaCha20-Poly1305 (`@noble/ciphers`) with a random 24-byte nonce. Payload is `base64(nonce(24) || ciphertext)`. Plaintext is UTF-8 JSON, padded before encryption to the next multiple of 256 bytes (at least 256) by appending spaces, so sizes leak less. Associated data is the event's `d` tag value, which binds a ciphertext to its slot. Content longer than 65,536 base64 characters is rejected.

## 3. Share link

```
https://<host><base>/#/l/<payload>
https://<host><base>/#/l/<payload>/<highlight>     // one list inside a shared wishlist (section 4)
payload = base64url( 0x01 || ownerPubkey(32) || listSecret(32) )            // default relays
payload = base64url( 0x02 || ownerPubkey(32) || listSecret(32) || utf8(relays joined by ",") )
```

`<host><base>` is the address of the Hippo website that made the link. The Android app has no public address of its own (its pages come from `https://localhost` inside the APK), so links it makes use the public website it was built for (`HIPPO_SITE_URL`); the payload is the same. When Android opens such a link in the app, the app reads the payload only from a link to that website, and the same parsing rules apply.

`<highlight>` is the 16-byte hex id of one list inside the wishlist the payload opens (`highlights` in its meta). It is optional; a client that does not know it opens the whole wishlist; for an id the wishlist does not have, Hippo says the list is no longer shown and offers the whole wishlist. After opening, the remembered address is `#/g/<topic>/<highlight>`.

The payload is in the URL fragment, so it is never sent to the web host. Parsing must reject unknown versions, wrong lengths, non-canonical base64url, payloads over 4,096 characters, an `ownerPubkey` that is not a curve point, and a v2 relay list that is empty, has more than 20 entries, or has any entry that is not a public relay URL.

A public relay URL is `wss://` with no credentials or fragment, at most 200 characters, and a public hostname: not an IP literal in a loopback, private, carrier-grade NAT, link-local, benchmarking, multicast or reserved range (IPv6: only `2000::/3`), not `localhost`, and not a single-label name or one ending in `.localhost`, `.local`, `.localdomain`, `.internal`, `.intranet`, `.lan` or `.home.arpa`. The same rule applies to list relays, the relay setting and backups. `ws://` and loopback relays are allowed only through the developer override (section 7).

## 4. Events

All events are Nostr NIP-01 events of kind `30078` (NIP-78 application data, addressable by `pubkey + d`). Every event carries exactly these tags:

- `["d", <slot>]`
- `["t", <topic>]`
- `["expiration", <unix seconds>]` (NIP-40): `created_at` + 400 days, rounded up to 00:00 UTC on the first of the next month, plus 0 to 30 random whole days. It does not depend on the event date or anything else in the list.

| Event | Author | `d` slot | Plaintext |
|---|---|---|---|
| List meta | owner | `hippo:<topic>:meta` | `ListMetaPayload` |
| Item | owner | `hippo:<topic>:item:<sharedItemId>` | `ItemPayload` |
| Claim | giver | `hippo:<topic>:claim:<claimId>` | `ClaimPayload` |

```ts
interface ListMetaPayload {
  v: 1;
  name: string;
  message?: string;
  eventDate?: string;
  ownerName?: string;         // the owner's first name or nickname, max 40 chars; shown to givers
  itemIds: string[];          // shared item ids, in order; the set of live items
  showPrices: boolean;
  showNotes: boolean;
  status: 'published' | 'unpublished';
  updatedAt: number;
  highlights?: ListHighlight[];   // the wishlist only: lists inside it, at most 24
}

interface ListHighlight {
  id: string;                 // 16 bytes hex: HMAC-SHA256(slotKey of this list, local list id), first 16 bytes
                              // (derived like a shared item id, section 2)
  name: string;               // max 100
  eventDate?: string;         // YYYY-MM-DD
  message?: string;           // max 1000
  items: string;              // bitmap over this meta's itemIds: bit i is byte i >> 3, mask 1 << (i & 7),
                              // lowercase hex, exactly 2 * ceil(itemIds.length / 8) characters
}

interface ItemPayload {
  v: 1;
  id: string;                 // shared item id
  title: string;
  url?: string;
  imageUrl?: string;
  price?: Money;              // omitted when showPrices is false
  quantity: number;
  importance: Importance;
  notes?: string;             // omitted when showNotes is false
  allowContributions: boolean;
  updatedAt: number;
}

interface ClaimPayload {
  v: 1;
  id: string;
  itemId: string;             // shared item id
  kind: 'full' | 'pledge';
  quantity?: number;          // kind 'full', default 1
  amount?: Money;             // kind 'pledge'
  status: 'reserved' | 'purchased' | 'withdrawn';
  nickname?: string;          // max 40 chars
  createdAt: number;          // when the claim first reached a relay; kept across edits
  updatedAt: number;
}
```

Unknown payload fields are dropped by validation.

The owner publishes meta and items encrypted with `contentKey`. A sync sends the item events that changed at most four at a time (relays rate-limit bursts) and the meta event last, on its own, so a giver who sees the new item order can already fetch every item it names. A batch that no relay answered ends the sync there (section 9, "Runs of sends"): the meta is not sent, and the list waits for the retry (`syncPending`, and `linkPending` for a first share). Removing an item from a list removes its id from `itemIds`; the item event is left to expire (section 10).

Highlights. The shared wishlist's meta carries the lists the owner shows inside it (`inWishlist`, not the wishlist itself), oldest first (`createdAt`, then id), each as a bitmap over the meta's own `itemIds`: a giver needs no other event to show one list. A list with no wish in the wishlist is left out. At most 24 are sent; if the encrypted meta would be over the content limit (section 5), highlights are dropped from the end until it fits. Givers show them as choices on the wishlist and open one on its own from a link that names it (section 3). A highlight's id is derived from the wishlist's slot key, so it changes with the wishlist's link and says nothing about the local list id. A change to a highlight (name, date, message, membership, added or removed) marks the published wishlist `syncPending` (compared with the meta it last published), so it is sent like any other change. One pure function (`wishlistLayout`) gives the meta, the lists it carries and, for every other list, why it is not carried: `off` (not `inWishlist`), `empty` (no wish in the wishlist) or `limit` (past the 24, or dropped for size). Publishing, the front page (section 13.2) and the list editor (whether it shows the wishlist's link for a list) all use it, so they always agree. The same comparison repairs a meta another client published differently (for example a 0.2.2 device that republished the wishlist without highlights, section 12.3): when the cached meta of the published wishlist differs from what this device would publish, the wishlist is marked `syncPending`.

Givers publish claims encrypted with `claimsKey`. A claim is written to the device's cache (marked pending) and judged there with the receiving rules before it is sent, so the app can say what happened at once; whether a relay accepted it only decides if it stays pending and is retried. Versions of one claim are signed and cached one after another, each with a later `created_at`, but sending does not hold the next version up: a claim marked as bought straight after it was made is saved and judged while the first version is still on its way, and the relays keep the later one. A claim is edited by publishing a replacement in the same slot. Withdrawing sets `status: 'withdrawn'`.

## 5. Validation (receiving side)

An event is accepted only if all of these hold:

1. Its fields have NIP-01 shapes (at most 16 tags, at most 8 values each, values at most 512 characters), the signature and id verify (`verifyEvent`), and the event is copied into a fresh object first.
2. Kind is 30078 and there is exactly one `t` tag, equal to the list's `topic`.
3. There is exactly one `d` tag, and its slot has the expected shape for this topic.
4. At most one `expiration` tag, and the event has not expired (judged by the corrected clock).
5. Meta and item events: `pubkey === ownerPubkey`. Anything else in those slots is dropped.
6. Claim events: any pubkey, but the slot's `claimId` must equal the decrypted `payload.id`; `created_at`, `payload.createdAt` and `payload.updatedAt` may not be more than 10 minutes in the future of the receiving device's corrected clock (section 10, note 13); and a slot once seen from pubkey A is never overwritten by pubkey B (first author owns the slot; ties broken by lower `created_at`, then lower event id). At most 5,000 claim slots are kept per list; new slots beyond that are ignored.
7. Decryption succeeds with the right key and AAD, and the payload passes schema validation (types, lengths, non-negative integers, known enums, ids are 16 bytes hex). Strings are length-limited in code points: title 200, notes 2000, url 2000, nickname 40, ownerName 40, name 100, message 1000. Quantities are 1 to 9,999; money is at most 10^11 minor units. An item event with empty content is an owner tombstone. A meta's `highlights` is checked as a whole: an array of at most 24 objects, each with a 16-byte hex `id` (no duplicates), a valid `name`, optional `eventDate` and `message` as for the meta, and an `items` bitmap of lowercase hex of exactly the right length for `itemIds`, with no bit set past the last item. If any part fails, `highlights` is dropped and the rest of the meta is kept.
8. For the same slot and author, the event with the higher `created_at` wins; ties broken by lower event id.

URLs from payloads that are not `http:` or `https:` are dropped during validation, and are only rendered as links or images if their scheme is `http:` or `https:`. Expired events are also removed from the local cache when a list is opened.

## 6. Claim resolution

Pure function `resolveItemState(item, claims[])`, deterministic for all givers who hold the same claims:

1. Ignore claims that are withdrawn or reference a different item.
2. A claim's effective time is `min(payload.createdAt, event.created_at * 1000)`. Display order is by effective time, then by event id.
3. `pledged` = sum of `amount.amount` of pledge claims whose currency matches the item price currency. Pledges are only meaningful when the item has a price.
4. Full claims are granted in this order: purchased claims first, then reserved ones, each by effective time, then event id. Walk in that order, granting quantity while the granted total stays within `item.quantity`. Claims that do not fit are marked `conflict: true`. So a claim that is already marked purchased is never displaced by a reserved one, however it is dated.
5. State:
   - `claimed` when granted quantity equals `item.quantity`; `purchased` when all granted claims are purchased.
   - `funded` when the remaining amount is 0 and there is at least one counted pledge.
   - `partial` when some quantity is granted or some amount is pledged.
   - `available` otherwise.
6. Output includes `grantedQuantity`, `remainingQuantity`, `pledged`, `pledgeCount`, `target` (price × quantity), `remainingAmount = max(0, price × remainingQuantity − pledged)`, `surplus`, and per-claim rows (`mine`, `nickname`, `conflict`, `currencyMismatch`, effective `createdAt`) for display.

The giver client sets `createdAt` when the claim is first sent. If no relay accepts it (offline), the claim stays `unsent`, and repair re-stamps `createdAt` (and `updatedAt`) with the current time before sending it again. So a claim drafted offline is dated when it reaches the relays, not when it was written. A claim made while the browser reports that it is offline (`navigator.onLine === false`) is not sent in that moment at all: it is saved and judged on the device, stays `unsent`, and the first retry once the browser is back online stamps and sends it. `navigator.onLine` can be wrong (some networks, and app shells after a network change), so it decides only the moment of the press: a repair whose fetch got events back from the relays has proof that the device is online, and it stamps and sends the claim whatever the browser reports. A repair that gets nothing back leaves the claim waiting. Without the rule for the press, the first send would be handed to a socket with the date of the press and could still be delivered when the connection returns, ahead of a claim someone else made later while online. A claim whose send is still waiting for the relays' answer is not re-stamped: a relay may be about to accept it with the date it has. That holds across sessions in one tab (a list closed and opened again while the send is under way); another tab does not know of the send and goes by what the relays show it. The answer to a send can be lost after a relay stored the event, so evidence from the relays counts as much as the answer: when a subscription or a repair fetch returns a version of the giver's own claim, the slot is no longer `unsent` (the claim keeps the date it reached the relay with, and a later version is sent as an edit), and when it returns the very version held, that version is no longer `pending` either.

Clients stamp `created_at`, `createdAt` and `updatedAt` with the corrected clock (section 10, note 13), so an honest device with a wrong clock neither back-dates its claims nor has them dropped as future-dated. Before telling a giver a claim worked, the client runs these rules and sections 5 and 6 on its own event, on a fresh state built from everything it holds, the way another device would; it reports success only when the event would be accepted and counted, and otherwise says why (another claim was counted first, the wish is gone, or the event would be dropped).

Known limitation: there is no trusted clock among givers. A link holder can sign a claim with a `created_at` and `payload.createdAt` in the past (down to the event's ~400-day lifetime) and so rank ahead of honest reserved claims, or mark a claim purchased straight away. This is limited to people the owner gave the link to, and it cannot displace a claim that is already marked purchased by a reserved one.

## 7. Transport

```ts
interface Transport {
  publish(event: NostrEvent): Promise<PublishResult>;          // per-relay ok / error
  subscribe(filter: Filter, onEvent: (e: NostrEvent) => void, onEose?: (info: EoseInfo) => void, onStored?: () => void): Unsubscribe;
  fetch(filter: Filter, opts?: { timeoutMs?: number }): Promise<NostrEvent[]>;
  close(): void;
}
```

Implementations:

- `NostrTransport(relays)`: `nostr-tools` `SimplePool`, which verifies signatures. Publish succeeds if at least one relay accepts. Results list each relay. `fetch` keeps at most 10,000 events.
- `MemoryTransport`: in-process, for tests and the offline demo. Honours addressable replacement, NIP-40 expiration (an expired event is refused even if a copy is stored) and `#t`, `authors`, `kinds`, `#d` filters.

Owner filters: `{ kinds:[30078], authors:[ownerPubkey], '#t':[topic] }`.
Giver filters: `{ kinds:[30078], '#t':[topic] }` (owner events and all claims).
The owner app never subscribes without the `authors` restriction.

Default relays (config constant, overridable in settings): `wss://relay.primal.net`, `wss://relay.snort.social`, `wss://offchain.pub`, `wss://relay.nostr.net`, `wss://relay.damus.io`, `wss://nos.lol`.

Developer override (end-to-end tests): `?relays=<comma-separated URLs>` in the page URL, copied into sessionStorage `hippo:relays`, forces every transport onto those relays. Only loopback `ws://` or `wss://` URLs are honoured; it lasts for the browser tab, and `core.forcedRelays` tells the UI to show a notice.

Relay canaries (maintenance only, never sent by the app): `scripts/relay-health.mjs` publishes one kind `30078` event per week to each default relay and looks for the ones from 1, 4 and 12 weeks ago. The author key is `sha256("hippo-relay-canary-v1:<ISO week>:0")` (for example week `2026-W47`), so any run can recompute earlier keys. Tags: `["d", "hippo:hippo-canary-<week>:item:probe"]`, `["t", "hippo-canary-<week>"]` and a NIP-40 `expiration` 100 days after creation. Real topics are 64 hex characters and canary topics are not, so a canary can never match a real list, and apps that follow section 5 reject it anyway. Content is random base64 of about the size of an item.

## 8. Repair

Relays may drop events. On opening a list the client compares what the relays return with its local cache and republishes its own events that are missing: the owner republishes meta and items; a giver republishes their own claims. Clients may also republish other authors' cached, verified events unchanged (events are self-authenticating). Expired events are never republished.

Own events whose expiration is less than 60 days away are re-signed with a new `created_at` (same payload) by sync and repair, so a list or claim that does not change does not lapse: the owner does this for the meta and live items of a published list, a giver for their own claims that are not withdrawn. A giver's `unsent` claims are re-stamped as described in section 6.

The owner also retries cutting off retired topics (section 9) on repair and at app start. A list whose sharing was stopped while tombstones or the unpublished meta still wait (a stop that was cut short) has them sent by repair as well, before the sync state is recorded.

The owner's repair asks the relays before it takes the list's turn (sends of one list run one at a time): with the relays away the answer takes seconds, and a change made on a page that has just been opened would otherwise wait behind it for that long. The answer can be a moment old when the turn comes. It says nothing of an event a relay took after the question was put, so an event this device has sent since is not judged missing by it and is not sent a second time: one that is not pending now and was not held when the device asked, or was held as another event then, or was held and still pending then (it went out in between); and an answer about a link that has been replaced meanwhile is dropped, and the relays are asked again. Where no relay answered the question (none was reached, or none sent its end of stored events within the time), the answer is no answer: it holds no events, and that says nothing of what the relays hold. Nothing is judged missing by it and nothing is sent again for it (`fetchAnswered`, `askOwnEvents`); only events that are pending on this device are sent, as on any repair. So a list opened offline is not marked as waiting, and a list whose sharing was stopped does not show its stop as unsent, because of a question nobody heard.

A giver's client can also read the topic again without sending anything (`refresh`: the same fetch as repair, taken in, with no republishing). The app does this once after a claim that had been waiting is accepted, before it tells the giver "Sent.": a relay's acceptance says nothing about a claim for the same wish it already held, and the read brings that one in, so the giver is told which of the two counts and not that theirs was sent. The read is given at most 1.5 seconds.

Owner sync state: every local change to a published list (list fields, or a linked item) sets `syncPending` in the same transaction; publishing a draft or rotating also sets `linkPending`. After each sync the device clears `syncPending` once no event the list shows now is waiting for a relay (its meta event and the events of the wishes on it), and clears `linkPending` once a relay has accepted the meta event under the current link. A sync also sets `syncPending` itself, before its first event leaves, where no change had set it (an event that is re-signed because it is close to expiry), so a sync that is cut short is taken up again; a sync that finds nothing to send sets nothing, so a list that is with the relays is not marked as waiting for the length of a check. The cached event of a wish that was taken off the list, or deleted, while it waited is named by no meta event and is sent by no sync: it keeps its `pending` mark (the wish put back on the list is sent then) and does not keep the list `syncPending`. `retryPendingSync` resends whatever is pending (published lists, the cut-off of unpublished lists, retired topics). A resend the owner asks for ("Try again" on a list that is not shared yet) is the same pass for that one list (`syncList` with `pendingOnly`): it asks no relay when nothing of the list is pending any more, because the background retry may have sent it a moment before. The app runs it at start, on the browser's `online` event, when the page becomes visible, and on a backoff timer (8 seconds, doubling, at most 5 minutes) while anything is pending. Events closer together than 3 seconds share a pass, except `online` after a pass that began while the browser was offline: that pass could send nothing, so what waits is sent at once (again after it, when it is still under way). While a page is open that shows something waiting (a link that is not shared yet, a new link not sent, a stop not sent, changes that have not reached friends), the timer keeps a steady 5 seconds instead (`hurry`, sync-retry.ts): the person is watching for the result, and the backoff returns when the page is left. A wait that is under way when the page opens is cut to 5 seconds if more is left, and kept if less is. A list that newly becomes `syncPending`, by any route (a list made on a shared wishlist, which changes the wishlist's meta; a change that arrived from the account), also gets a pass 2 seconds later, one pass for changes a moment apart. The screen that made the change normally sends it itself at once, and then that pass finds nothing to do; the pass is what guarantees that nothing waits for the next start. A list that was already pending does not trigger it again, so it never shortens the backoff of a send that keeps failing. Creating a list that is shown on a shared wishlist sends the wishlist with the same press. A list with `linkPending` is shown as not shared yet and its link is not offered.

A giver's open list retries its own claims that no relay has accepted for as long as any is pending: 2 and 4 seconds after a failed send, then every 5 seconds, and at once on the browser's `online` event (each wait is counted from the start of the attempt before, the claim's own first send included, so an attempt that ran into the 8-second publish timeout is followed by the next at once; one attempt runs at a time). A publish to a relay ends, as failed, when that relay's connection is lost while it waits for the answer (the client looks every 200 ms), not only at the timeout: a connection that drops for a moment does not hold the next attempt up. While the browser reports that it is offline, an attempt ends as failed after 1 second, with the reason `offline`: no answer can come, and the person is told at once that the device is offline, not after the timeout that the servers have not answered. Once one send has waited that second out, the sends that follow within 4 seconds end at once while the browser still says so (`offlineKnownMs`), so an action that makes several sends in a row (a new link, a stop) is answered after one wait and not one per send; they are still tried, and a send after those 4 seconds is given its second again. A send that gave up at the timeout says `publish timed out` for that relay (`TIMED_OUT_MESSAGE`), which a client can tell from a refusal: the relay may have the event all the same. The retry on the browser's `online` event sends it. Whatever the client keeps for that publish (in this client, the transport library's pending entry and its timer for the event id) is ended with the connection, so that a retry of the same event, which has the same id, is not ended by what the first attempt left behind. At the timeout the attempt ends as failed, and the client still listens for that relay's answer for as long as the connection lasts, up to 20 seconds from the send (`lateAnswerMs`; the transport library's own shorter timer is replaced by this one). A retry of the same event in that time, which has the same id, is not sent a second time: it joins the send that is open and takes its answer. An answer that comes when no attempt is waiting any more is kept for that relay and event id (10 minutes, at most 200 answers) and is the answer of the next send of that event, once. So on a connection where every answer takes longer than the timeout, an event that the relay stored is found to be accepted by a later retry, and a list or a new link is not held back for ever by attempts that each give up too early. This holds for whatever is pending when the list is opened as well: every repair that leaves something pending schedules the next retry, so a version that was waiting from an earlier visit, or that an earlier session of the same tab was still sending when it closed, is retried by the open list, besides reconnecting when the relays come back. A list that does not reach the relays (opened while they are away, for example after a reload during an outage) asks them again 2, 4 and 8 seconds after a failed attempt, then every 15 seconds; with a claim pending, at the claim's own pace (2, 4, then every 5 seconds). These waits too count from the start of the attempt before, so an attempt that waited 8 seconds for an answer is followed at once. Such a late failure says little about the present (the relays may have come back while it waited), so after the first one the list is not yet shown as unreachable: the attempt that follows at once gets 2 seconds to answer before it is. A failure that comes quickly is shown at once. Every resend (a retry, a repair, a new nickname) takes the claim as it is when its turn comes, so it never sends a copy from before a change made in the meantime. A version that was replaced, here or by another device with the same key, is no longer pending and is never sent again.

## 9. Rotation, unpublish and delete

- Unpublish: publish an empty tombstone for every item slot (current items plus every item slot this device published) and meta with `status: 'unpublished'` and empty `itemIds`. This is idempotent: what is already cut off is not published again, and what no relay accepted is resent. The tombstones go out at most four at a time and the meta last, on its own.
- Runs of sends: a sync, an unpublish and a cut-off are runs of several sends, and each send is answered or given up within the transport's time limit (8.5 seconds). A batch that no relay answered ends the run: every send of it failed, and every relay's answer to every one of them was the time limit or "offline" (`noneHeard`). The relays are silent or away then, each further send would wait out the limit again (seven sends for a list of six wishes were a minute with the page's button busy), and nothing is lost by stopping: what was not sent waits as what no relay accepted does, and the retry sends it. A refusal is an answer, so a batch in which a relay refused, or of which one send was taken, does not end the run. A sync that ended this way is not followed by the extra round for a list that changed meanwhile (the retry sends the newer state).
- Rotate: create a new `listSecret` and owner key. In one database transaction the new keys are saved and the old ones are stored in a `RetiredList` with `pending` secrets. Then the list is published under the new topic and the old topic is unpublished as above. The old topic is unpublished only once a relay has accepted the meta event under the new link (`linkPending` cleared): while no relay has the new link, the old one is left on, so the people the list is shared with are at no time left with no link that opens it. `retryPendingSync` sends the list first and cuts the old link off in the same pass. There is no forwarding address (rotation exists to cut off holders of the old link). Claims are not migrated. An unpublished list stays unpublished under the new keys.
- Delete: the list record is removed and a `RetiredList` is stored in the same transaction, at once: the removal does not wait for a send of the list that is under way (such a send writes nothing to a list that is gone). A list that was ever published is then unpublished as above, after any send of it that is under way, so the unpublishing events are the newer ones. A list whose link no relay has accepted yet (`linkPending`) is not unpublished by the delete itself, because nobody can have opened it and there is nothing to wait for: its retired record stays `pending`, and the next retry pass (`repairRetiredLists`, which also takes its turn behind a send of the list) unpublishes whatever reached a relay. A list deleted while it was inside the shared wishlist also changes the wishlist's meta (its highlight goes): the delete reports that, and the app sends the wishlist at once. The caller is told as soon as the record is gone (`removed`, called after the delete's transaction and before anything is sent), so the app leaves the list's page then and does not wait for the relays.
- A list's link and the wishlist's link are separate. A new link for a list (rotate) changes only the list's own link: the list stays inside the wishlist, and anyone with the wishlist's link still sees it there (its highlight carries the list's wishes, not its link). To take a list away from holders of the wishlist's link, switch "Show on your wishlist" off (the highlight goes with the next wishlist meta), or make a new wishlist link.
- Change marks: a sync of a list notes a mark of the list's state (and, for the wishlist, the state of the lists inside it) when it starts. If the list changed while the sync ran, the list stays `syncPending` and the sync runs again (up to two more rounds, then repair takes over), so a change made during a slow publish is never taken as sent.
- Cut-off: once every tombstone and the unpublished meta for a retired topic have been accepted by at least one relay, the `pending` secrets are deleted and the topic's cache is cleared. Until then nothing is deleted, and repair retries. Where the unpublished meta is with a relay already (the list's sharing was stopped, and the stop was taken), a wish put on the list since then gets no tombstone: a list that is not shared sends nothing, so no relay holds anything of that wish, and the cut-off has nothing to send for it. A tombstone that still waits from before is sent as ever. A crash at any point leaves either the old list or the new keys plus a pending retired record, both recoverable.

## 10. Implementation notes (agreed refinements)

These were settled while implementing `src/core/` and are part of the protocol.

1. `subscribe`'s `onEose` receives `{ relaysReached, relaysAnswered, relaysTotal }`. `relaysAnswered` counts relays that sent EOSE; a relay that accepts the connection but never answers is reached but not answered. A client shows "nothing found" only when at least one relay answered, and "cannot reach the sync servers" when none did. `onStored` is called once, when the first relay that holds something for the filter has sent all it holds (its EOSE, after at least one event from it); `onEose` waits for every relay, for at most `eoseTimeoutMs` (6 seconds); the subscription stays open after that, and when `onEose` said that no relay had answered, the first one that answers after all is reported (`onLate`). A giver's client that was told so (relays reached, none answered) does not ask again at once, which would throw away the answer they may be about to give: the question stays asked for the session's own wait more at the least (`eoseTimeoutMs` of the giver's session, 8 seconds; so about 14 seconds in all), at every try that took the relays' time (not one whose connection opened and closed at once, which is asked again at the retries' pace) and whatever that pace is, the list is shown as "not heard back yet" (`silent` on the view) and not as unreachable, and a late answer is taken as the list. "Try again" in that state does not ask again either, while the relays still hold the question (they were reached and used up their time without a word): it keeps that question, shows the list as waiting, and says "not heard back" again after 2 seconds if nothing came; a second press during those 2 seconds changes nothing. Relays that closed the question within a moment (a `CLOSED` to the request: too busy, or sign-in wanted) hold none, so "Try again" asks them anew at once. A connection that comes back (the browser's `online` event) always asks anew, since a question asked over the old connection may never be answered. A giver's client that holds no copy of a list shows the list from that moment and not event by event: what has arrived by then is one relay's whole answer (`reading` on the view is true until then, or until `onEose`, or until the list was shown as not reached: a later try, by "Try again" or when the browser is back online, does not set it again).
2. An item tombstone is an owner-signed item event with empty content. Tombstones are sent on unpublish, rotation and delete only. Items removed from a live list are dropped from `itemIds` and left to expire, so givers who claimed them still see the title.
3. Expiration does not depend on the event date (section 4); re-signing near expiry (section 8) keeps live content available.
4. Funding counts granted full claims as covering their units: `remainingAmount = price * (quantity - granted) - pledged`.
5. Rotation and delete tombstone the old items as well as unpublishing the old meta.
6. A replacement event always carries a `created_at` greater than the version it replaces.
7. Money amounts are limited to 10^11 minor units so sums stay exact. Payload URLs that are not `http:` or `https:` are dropped during validation.
8. A full claim is refused on an item that already has pledges; clients offer "Cover the rest" instead. "Cover the rest" is a pledge, so like any new pledge it is refused (`contributions-disabled`) when the item does not allow contributions. Once contributions are off, a giver may still lower or withdraw an existing pledge but not raise it. A new pledge is refused (`item-unavailable`) when `remainingAmount` is 0: the item is fully covered or fully claimed, so nothing is left to pay for. This is a client rule for what a giver may start; a pledge that arrives anyway is still judged as section 6 says.
9. FR-25: a device refuses to add or open as a guest any list whose topic or owner key belongs to a list it owns, has rotated away from, or has deleted. Backups carry retired lists; importing refuses a file in which a guest list is one of the owned or retired lists (on the device or in the file), or a shared list is one the device holds as a guest.
10. Import in merge mode never replaces a shared, guest or retired list already on the device (matched by id, list secret or topic); items and categories in the file win. Replace mode records owned lists it drops as deleted retired lists. Imported keys must be valid secp256k1 keys, owner public keys must be curve points, and each guest list's topic must equal the topic derived from its secret.
11. Removing a list shared with me hides the guest record (`hiddenAt`) instead of deleting it. The guest key, nickname and cached events stay, so opening the same link again unhides it with the same identity and the giver's claims are still theirs. Hidden lists are not listed, not opened by topic and not synced; backups include them.
12. A giver remembers the title of each item they claimed (`claimTitles`), because tombstones carry no title. It is shown for claims on items the owner removed or after the owner stopped sharing.
13. Device clock. Every time a client writes (`created_at`, `createdAt`, `updatedAt`, the NIP-40 expiration) or judges (the future-dated check in section 5, expiry, re-signing near expiry) comes from one injected clock, `CoreDeps.now`, never from the device clock directly. The app's clock (`TimeSync`) is the device clock plus a measured offset. The offset comes from the `Date` header of a HEAD request to the app's own address with a fresh query string (on GitHub Pages, GitHub's servers; never a third party), corrected for half the round trip, the header's whole seconds and any `Age`; a sample with a round trip over 10 seconds is ignored. It is measured at start, every 30 minutes, when the page becomes visible again (at most every 5 minutes), when the browser comes back online, and when the wall clock and the monotonic clock (`performance.now`) drift more than 2 seconds apart (the device clock was changed, or the device slept). The last offset is kept in localStorage for at most 24 hours so a restart is corrected before the first answer. Relay data is never used as a time source: anyone with the link can write it. Without any measurement (offline on a first visit) the device clock is used as it is. A giver's list waits up to 3 seconds for the first measurement before judging events, and asks the relays again when the offset changes by more than a minute, so events judged with the wrong time are not lost. The correction is silent: the app shows no notice about the device clock. A claim refused as future-dated (section 5) is reported as an error after the action.

Known limitation: claim-slot ownership is "first author seen on this device". A giver who already holds the link could publish a backdated event into another giver's claim slot and win on a device that has not yet seen the original. The effect is limited to hiding or replacing one claim for some viewers, among people the owner already trusted with the link. Closing this would need claim ids bound to the author's key (for example `claimId = H(pubkey || nonce)`), which is planned for protocol v2.

## 11. Moving to another device (transfer link)

A one-time move of everything a backup file holds from one device to another, without a file. On its own it is not sync: afterwards each device keeps its own copy. With the account secret in its manifest it is a device link, which also signs the other device in (section 12.6). Code: `src/core/protocol/transfer.ts` (pure) and `src/core/services/transfer.ts`.

**Source.**

1. Generate a random 32-byte `transferSecret` and a fresh, random secp256k1 signing key `E` used for this transfer only.
2. Derive with HKDF-SHA256, `ikm = transferSecret`, `salt = "hippo-transfer/v1"`, 32-byte output: `contentKey` (`info = "content"`) and `topic` (`info = "topic"`, hex). The salt differs from the list derivations' (`"hippo/v1"`), so no transfer value equals a list value, and the slots below cannot be confused with list slots.
3. Take exactly the payload `exportData` produces (section "Backup" of `src/core/README.md`; it does not count as a backup for "last backup"), UTF-8 JSON. Refuse it when larger than 8 MiB. Compress it with gzip when the platform has `CompressionStream` (`encoding: "gzip"`, else `"none"`); refuse when the result is larger than 2 MiB (the person is told to move a file instead).
4. Split the result into chunks of `TRANSFER_CHUNK_BYTES` (24,536) bytes, so each event's content, `base64(nonce(24) || XChaCha20-Poly1305(chunk))`, is at most `TRANSFER_MAX_EVENT_CONTENT` (32,768) characters. The nonce is random; the associated data is the chunk's `d` slot, which binds the topic and the chunk index. At most 86 chunks.
5. Publish each chunk as a kind `30078` event signed by `E` with exactly the tags `["d", "hippo-transfer:<topic>:chunk:<i>"]` (decimal `i` from 0), `["t", <topic>]` and `["expiration", <unix seconds>]` (NIP-40), 15 minutes after creation. Then publish the manifest, `d = "hippo-transfer:<topic>:manifest"`, the same tags, content `encryptJson(contentKey, manifest, d)` (section 2's envelope, padded): `{ v: 1, kind: "manifest", chunks, length, sha256, encoding, key }`, where `length` is the byte length of the chunks together, `sha256` the hex SHA-256 of the backup JSON before compression, and `key` the hex secret of `E` (so the receiver can clear the chunks). The manifest goes last, so a device that finds it finds every chunk.
6. The link is `https://<site>/#/t/<payload>`, `payload = base64url(0x01 || transferSecret(32) || pubkey(E)(32) || expiresAt(uint32 big-endian, unix seconds) || utf8(relays joined by ","))`; the relay part is present only when the source does not use the default relays (as in section 3, public `wss://` relays only, 1 to 20). Parsing rejects any other version byte (as a newer version), wrong lengths, non-canonical base64url, payloads over 4,096 characters and a key that is not a curve point.

**Receiver.** Take the payload from a pasted link, from `#/t/<payload>` (removed from the address bar with `history.replaceState` before the app renders), or in the Android app from shared text or a link to the site. Refuse at once when `expiresAt` has passed (corrected clock). Subscribe with `{ kinds: [30078], authors: [pubkey(E)], "#t": [topic] }` and accept an event only if it passes section 5 rule 1 (shape, fresh copy, `verifyEvent`), is kind 30078 by `E`, has exactly one `t` equal to the topic and one `d` in one of the two slot shapes (chunk index without leading zeros, below the chunk limit), and carries an unexpired `expiration`. For each slot the newest valid event wins (section 5 rule 8); events that do not decrypt are never used. Then: the manifest must decrypt and validate (`chunks` 1..86, `length` consistent with `chunks`, `encoding` known, `publicKey(key) = pubkey(E)`); every chunk must be present, decrypt with its own slot as associated data and have the expected length; the concatenation must have `length` bytes; it is decompressed with an 8 MiB cap; its SHA-256 must equal `sha256`; the JSON goes through `parseExportFile`, exactly the validation of a backup file import. Each failure has its own reason (and `other-account` for a device link while this device is signed in to another account): `expired`, `not-found` (relays answered, nothing there), `offline` (no relay answered), `cancelled`, `used`, `missing`, `tampered`, `too-large`, `invalid-backup`, `unsupported-version`, `invalid-link`, `unsupported` (no `DecompressionStream`). Nothing is written until the person confirms. Writing is `importData(..., { mode: "merge" })` (lists already on the device are never replaced; there is no replace), and setup is marked done.

**Ending a transfer.** The receiver, after writing, signs with `key` (from the manifest): a manifest replacement `{ v: 1, kind: "done" }`, an empty tombstone in every chunk slot (each `created_at` greater than the original's), and NIP-09 deletion requests (kind 5, `["k","30078"]`, `["a","30078:<pubkey(E)>:<chunk slot>"]`, at most 12 per event, with the same expiration). The source watches the manifest slot with the same filter and shows "Moved" when it sees `done`. Cancelling on the source publishes the same with `{ kind: "cancelled" }`. A later fetch then fails with `used` or `cancelled`; once relays drop the expired events, with `expired` (from the link) or `not-found`.

**Security.** The transfer secret is treated like a share link's secret: it is only in the link, never logged, never in `document.title` or storage, removed from the address bar at once, and only derived values (the topic) are sent anywhere. Relays see a random one-time key, a random topic, sizes and timing, for 15 minutes. Anyone without the link sees nothing usable; an attacker who publishes on the topic cannot sign as `E` and is ignored, and a dishonest relay can only withhold or replay `E`'s own events, which fails as `missing` or `tampered`, never as wrong data. Anyone who has the link within the 15 minutes can read everything in it, like a backup file, and (holding `key` from the manifest) can also end or overwrite the transfer: the receiver's checks then refuse it.

## 12. Your Hippo account (sync between your devices)

A person's wishlist and lists follow them to every device and every web address they sign in on. There is no server and no password: the account is one random secret, held only in the IndexedDB of each signed-in device, and everything travels as encrypted addressable events on the same public relays. Code: `src/core/account/` (keys, records, recovery code, engine, service), wired into the app by `src/app/core/account.ts`.

### 12.1 Keys

- `accountSecret`: 16 random bytes (128 bits), made on the first device the first time the account is needed (showing the recovery code, adding a device, moving to a new address).
- HKDF-SHA256 with `ikm = accountSecret`, `salt = "hippo-account/v1"` (no list or transfer derivation uses this salt, so no value can collide with theirs), 32-byte outputs:

| Name | info | Use |
|---|---|---|
| `signKey` | `sign` (then `sign/1`, `sign/2`, ... in the negligible case the output is not a valid secp256k1 scalar) | signs every record event; its x-only public key is `accountPubkey` |
| `contentKey` | `content` | XChaCha20-Poly1305 key for record payloads (section 2's envelope, padded to 256 bytes) |
| `topic` | `topic` | hex; the `t` tag of every record |
| `slotKey` | `slot` | makes a record's slot: `slotId = hex(HMAC-SHA256(slotKey, utf8(type ":" id))[0..16])` |

Slots are opaque: a relay sees neither a record's type nor its id.

### 12.2 Recovery code

The secret is shown as 13 words from the BIP-39 English list: the 128 secret bits followed by a 15-bit checksum (the first 15 bits of `SHA-256("hippo-recovery/v1" || secret)`), read as thirteen 11-bit indexes. Thirteen is deliberately not a BIP-39 length, so no wallet takes the code. Parsing accepts any case, spacing, punctuation and numbering, and each word by its first four letters (unique in the list); it rejects the wrong number of words, unknown words, and any set whose checksum fails (a wrong or swapped word passes with probability 1 in 32,768). The list (6 kB compressed) is loaded only by the account screens.

Why words: they are read aloud without ambiguity (a base32 code is full of letters that sound alike: B, D, E, G, P, T, V, Z), survive handwriting, and can be typed as 52 letters; the checksum is stronger than two base32 check characters.

The secret is stored only in the device's database (settings key `account`, never in a backup file), never logged, and never put in a URL except inside a device link (12.6), which leaves the address bar before the app renders.

### 12.3 Records

| Type | Id | Fields (each synced separately) |
|---|---|---|
| `wish` | item id | every `Item` field but `id` |
| `category` | category id | `name`, `emoji`, `order` |
| `list` | list id | exactly the fields of 0.2.2: `name`, `message`, `eventDate`, `itemIds`, `showPrices`, `showNotes`, `keys` (`ownerSecretKey` and `listSecret` travelling together), `relays`, `status`, `createdAt`, `updatedAt`, `publishedAt`, `prev` (the newest 20 topics the list was rotated away from) |
| `rule` | list id | `main`, `scope`, `includeCategoryIds`, `excludeCategoryIds`, `addedItemIds`, `leftOutItemIds`, `inWishlist` (new after 0.2.2) |
| `retired` | topic | every `RetiredList` field but `topic` (with `pending` secrets until the old link is cut off) |
| `guest` | topic | `ownerPubkey`, `listSecret`, `relays`, `nickname`, `hiddenAt`, `claimTitles`, and `identity = { guestSecretKey, addedAt }` (so the gifts a person said they would get stay theirs on every device); `lastOpenedAt` stays on the device |
| `profile` | `profile` | `ownerName`, `linkPreview`, `relays`, `setupDone`, `recoverySavedAt` |
| `site` | `site` | `key` (`{ secretKey, createdAt }`, travelling together) and `front` (ids of lists I own on the front page), section 13 |
| `passkey` | 16 bytes hex | `label`, `createdAt`, `credentialId`, `prf` (section 13.3) |

The fields of lists by rule and of the wishlist (section 1) travel in a separate `rule` record with the list's id, merged field by field like any other record, so the `list` record stays exactly as 0.2.2 writes and reads it (0.2.2 rejects a record with a field it does not know, and ignores a record type it does not know). Every device recomputes `itemIds` from the rule (`reconcileLists`) and sends what changed. Deleting a list deletes both records. A `list` record without its `rule` record (not arrived yet, or the list was made on 0.2.2) is a list picked by hand, with its `itemIds` as received, until the rule arrives and is applied. A `rule` record without its list waits for the list. A `list` record written by a build between 0.2.2 and this change, with the rule fields inside it, is still read: the fields are taken as the rule and the record is rewritten without them.

What a device on 0.2.2 sees and can do:

- Every list, the wishlist included, as an ordinary list picked by hand, with its resolved `itemIds`. The wishlist is a list named "Wishlist" with no highlights.
- It can edit such a list. Its picks for a list by rule or for the wishlist are not kept: the next device on this version recomputes `itemIds` from the rule and sends the list again. Its edits to the name, message, date or show settings of an ordinary list are kept.
- When a wish changes, it may republish the wishlist's meta as an ordinary list (no highlights). A device on this version repairs that at start (it fetches its own published events, compares them with what it would publish and sends the wishlist again) and when the wishlist's page is opened (repair, section 8).
- It can delete, rotate or unpublish the wishlist like any list. A delete is final: devices on this version then have no wishlist until the owner acts on it again (a new one, with a new link).

The wishlist made on two devices before they first synced has two different ids. Both reach every device, and `reconcileLists` keeps one (section 1), the same on every device, so they converge in either order of arrival.

Backups and transfer links (section 11) carry `SharedList` as it is locally, rule fields included. A file from this version opens on 0.2.2: 0.2.2's validator takes each list and drops the rule fields, so lists by rule become lists picked by hand with their resolved wishes, and the wishlist an ordinary list "Wishlist". A file from 0.2.2 opens here, its lists picked by hand. Merged into a device, nothing of the device's is lost. In replace mode the device keeps its own wishlist when the file has none; its other lists by rule are replaced by the file's lists, which are picked by hand.

`rule` is new after 0.2.2; 0.2.2 ignores its events.

`site` and `passkey` are new in 0.2.0. A device older than 0.2.0 does not know these types and ignores their events (section 12.5's validation rejects an unknown type), which changes nothing else for it. A device never deletes the `site` record because it has no site key itself (like the profile, it is only ever replaced).

Not synced: theme, install hints, the Android app's site address and shop-page setting, the device id, relay caches, what this device last published as the front page and the lockers.

Payload (encrypted with `contentKey`, associated data = the event's `d`):

```ts
interface RecordPayload {
  v: 1
  type: 'wish' | 'category' | 'list' | 'rule' | 'retired' | 'guest' | 'profile' | 'site' | 'passkey'
  id: string
  data: Record<string, unknown>      // field values; a field without a value is absent
  f: Record<string, [number, string]> // per field: [ms on the corrected clock, device id]
  del?: [number, string]              // deleted: data and f are empty
}
```

The device id is 16 random bytes made once per device (settings key `deviceId`), never synced except inside stamps.

Event: kind `30078`, exactly the tags `["d", "hippo-acct:<topic>:<slotId>"]`, `["t", <topic>]` and `["expiration", ...]` (section 4's rule: 400 days, rounded to a month, plus 0 to 30 random days), signed by `signKey`. Content larger than 65,536 base64 characters is not sent (the record stays on the device).

### 12.4 Merge rules

A device keeps, per slot, the merged state of every version it has seen or written (`accountRecords` table, database version 3).

- Local writes: the fields that differ from the held state get the stamp `[max(now, newest stamp in the record + 1), deviceId]`, so a later edit always wins on the device that makes it, even after a stamp from a fast clock.
- Merging two states: deletion wins and is final; otherwise each field takes the value with the greater stamp (time, then device id). For `guest.identity`, the earliest `addedAt` wins (then the smaller key), so every device keeps one giver key. Merging is commutative, associative and idempotent, so devices that have seen the same versions hold the same state whatever the order. A wish edited on two devices while both were offline keeps the edits to different fields; for the same field, the later edit wins.
- A merged state that does not validate as a whole (fields from two versions that do not fit) is replaced by the newer version whole.
- First merge after signing in: for a record both sides hold, a field that differs takes the account's value and a field the account never had keeps this device's value; records only on this device are added. Duplicates by id collapse; nothing is lost.
- A device publishes a record only when its merged state differs from what it received for that slot, so two devices that agree stop writing. A replayed older event is ignored, except in a full fetch, where it shows a relay rolled back: then the newer version is sent again.
- Each event's `created_at` is greater than the newest one this device has seen for the slot.

Applying a merged record to the local tables uses the checks a backup import applies (section 10, notes 9 and 10): valid keys and public keys, a guest list's topic equal to its secret's topic, and a list cannot be both owned and shared with me. In addition:

- A list's keys are never swapped by the network. A record whose keys differ from the device's is applied only as a rotation made by the account (the device's current topic is in the record's `prev`, or already retired for that list); the old keys are then kept as a retired list, so the old link is still cut off. Otherwise (both devices rotated the same list) the device keeps its own version as a separate list with a new id: both links keep working and both sets of keys are kept.
- A deleted list's keys are kept as a retired list before the list is removed.
- An owned or retired list removes any guest record for the same topic or owner key on the device, together with its cached events (claims): the owner's devices never keep who is getting what. A guest record for a list the device owns or retired is refused and never applied.
- `setupDone` and `recoverySavedAt` never go back once set.

After a list comes from the account, the device fetches the events its owner key already published (owner filter, no claims key) and caches the newest verified ones, so its own next sync of the list replaces them instead of undercutting them. An owner device never publishes a list or item payload whose `updatedAt` is older than the cached one (another device published a newer one).

### 12.5 Sync engine

Local-first: every screen reads the local database, and the engine only moves changes in the background. A pass:

1. Fetches `{ kinds: [30078], authors: [accountPubkey], "#t": [topic] }`, with `since` = the cursor minus 10 minutes, or without `since` (a full fetch) at sign-in, once a day, and when the person asks ("Check now" in Settings). A live subscription with the same filter delivers other devices' changes as they happen. A fetch counts as having heard the account only when at least half of the relays answered it (EOSE). The cursor is the newest `created_at` received in such a fetch, never later than this device's clock; live events and an incremental fetch fewer relays answered do not move it. A full fetch fewer relays answered is merged (it still completes a sign-in, and moves the cursor), but does not count as the day's full fetch: it is repeated on the next three passes, then after 15 minutes, 1 hour, 6 hours and then daily, with incremental passes in between. After any fetch fewer relays answered, Settings says that some wishes may be missing instead of "Up to date".
2. In one database transaction: stamps local changes, merges every valid remote record (ordered: profile, retired lists, lists, categories, wishes, lists shared with me), writes what changed, and stamps what the merge itself changed (a forked list, a wish taken off a list). Slots the full fetch did not return, and records whose event expires within 60 days, are marked to send again; tombstones are kept on the relays for 2 years after deletion. A record counts as sent once one relay accepted it, so relays can hold different parts of an account. After a full fetch that at least half of the relays answered, a slot is also marked to send again when some relay that answered, and that sent at least one event, did not send the slot's newest event. A relay that sent 100 events or more may have capped its answer to the newest, so it is judged only on events newer than the oldest it sent. A relay that sent nothing is not judged. A device sends a slot again for this reason at most once in 7 days (a relay that keeps refusing a record must not make every device send it daily), at most 200 slots in a pass, and whenever the person asks for the check.
3. Publishes every record whose version the relays do not have, at most four at a time.

Passes never overlap. They run at start, after local changes (coalesced, 1.5 seconds), when live records arrive, and on the list-sync retry schedule (start, `online`, page visible, backoff from 8 seconds to 5 minutes while anything is unsent, and for up to three passes in a row whose fetch fewer than half of the relays answered). Until the first merge after signing in has read the account, nothing is sent. Bounds: at most 30,000 records per account, 60,000 events and 32 MiB of content per fetch, 1,000 buffered live events.

Every received event is hostile until it passes: NIP-01 shape on a fresh copy, kind 30078, the account's key, exactly one `t` equal to the topic and one `d` of the account slot shape, at most one unexpired `expiration`, content of at most 65,536 characters, a valid signature, decryption with the slot as associated data, a payload that validates strictly (known type, id shape, only that type's fields, every value through the backup validators and limits, stamps no more than a day ahead of the corrected clock), and a slot equal to the one derived from the payload's own type and id.

Relays: the default relays always (so a recovery code alone finds the account) plus the relays set in Settings, at most 20.

### 12.6 Signing in

Three ways, all ending in the same state (the secret stored, the account's records merged with what the device holds, setup marked done):

- **Recovery code**: typed or pasted; checked on the device before anything is sent.
- **Device link**: section 11's transfer, with the account secret added to the encrypted manifest (`"account": <hex>`), so the link still works once, for 15 minutes, and its snapshot makes the new device usable before its first sync. Opening it on the new device, pasting it, sharing it into the Android app, or handing it to the Android app from a browser (`hippo://open/t/<payload>`, the only account route that address accepts) shows what will come in; the device signs in only after the person confirms (a sign-in nobody asked for, into someone else's account, would send them your later wishes). A link from an older Hippo without `account` still copies once.
- **New address**: when the website runs at an origin other than the one it was built for (`site` in `hippo.json`, embedded at build time), and this browser holds the person's own wishes or lists, Home shows "This Hippo site now lives at <host>". One tap turns the account on if needed, makes a device link for the new address and goes there. Never without the tap, and never for someone who only opened a shared list. (End-to-end tests serve one build on two loopback origins; on a loopback page only, `?site=<loopback url>` stands in for the built-in address for that tab.)

A device signed in to one account refuses a device link for another (`other-account`) until it signs out.

### 12.7 Changing the recovery code, signing out

- **Change**: a new secret; every record keeps its data and stamps and is sent again under the new keys (the "code saved" mark is cleared). Under the old key the device then publishes a marker (`{ type: "account", id: "status", retiredAt }`) and an empty event over every old slot, retried until they land. A device still on the old code that sees the marker stops syncing, keeps its data and asks the person to sign in with the new code.
  - **What it revokes**: the old code, any device link made before, and every device signed in with the old code lose the account from then on: they can no longer read or change it, and the passkey lockers written after the change are sealed to the passkeys, not to anything the account holds (13.3), so an ex-holder cannot read the new code from them.
  - **What it does not revoke**: what an ex-holder already copied stays theirs. On a site with an owner they also still hold the site key and every passkey's locker signing key, so until the owner id is replaced they can act as the site's owner (sign link lookups, publish a front page) and overwrite lockers (the owner's devices write them back within an hour, 13.3, but a browser that signs in meanwhile may get their copy, which names the old account). Changing the code on a site with an owner therefore says so, and "Lock everyone else out" (13.1) changes the code and the owner id together. After that and the redeploy an ex-holder can do nothing: an overwritten locker names an owner id the site no longer has, and passkey sign-in refuses it.
  - **A change made on a device older than 0.2.0** does not carry the `site` and `passkey` records (that device never held them). A 0.2.0 device that still holds them (it keeps its data when it learns of the change) sends them again when it signs in with the new code: the first merge adds records only the device holds. If no 0.2.0 device signs in again, they are lost from the account; the site key then remains only on those devices and in backup files.
- **Sign out** (on this device): the secret and the record table are removed. The person chooses whether this device's wishes, lists and keys stay (they stop syncing) or are removed (from this device only; nothing is deleted on other devices or on the relays). On a device that holds the site key (the owner of a site, 13.1) they are always removed, with a warning first when changes have not been sent yet; the clean-up lists (lockers of removed passkeys, the front page of a replaced owner id) stay until they land.
- **Sync off on this device**: nothing is fetched or sent; changes stay here.

### 12.8 What relays and others can see

| Who | Can see | Cannot see |
|---|---|---|
| Relay operator | One more public key and topic per account, how many records it has, their sizes (padded to 256 bytes), when each changes, IP addresses | Any content, record types or ids, which records are wishes or lists. Event contents carry no shared identifiers, but a device carries every list, the account, lists it was given, the front page and lockers over one connection per relay, so an operator that logs connections or IP addresses can link them to one person |
| Someone who knows the topic only | The same | Anything else; they cannot sign as the account, so nothing they publish is accepted |
| Anyone with the recovery code (or an unused device link within 15 minutes) | Everything in the account, and they can change it | Claims on the person's own lists (owner devices never fetch them) |

Known limitations: relays keep the records only as long as they choose (a signed-in device or a backup file is the safety net); a device offline for longer than a tombstone lives (2 years) could bring back a deleted record; if the same shared list was opened separately on two devices before signing in, the earlier giver key is kept on both, and gifts marked with the other key stay counted but can no longer be changed; whoever had the old code still holds whatever a relay kept from before a code change.

## 13. The site's owner

From 0.2.0 a Hippo website can have an owner. Visitors see the lists the owner chooses and can say what they will get, as on a share link; only the owner can add or change anything. Without an owner everything works as in 0.1.6: every visitor keeps a wishlist of their own. There is still no server and no account in the usual sense: the owner is whoever holds the site key, and the site key travels inside the owner's Hippo account (section 12). Code: `src/core/owner/`, `src/server/`, `functions/`, `src/app/owner/`.

### 13.1 Owner id and site key

- The **site key** is a random secp256k1 key (32 bytes) made when the owner claims the site ("Make this site mine"). It is not derived from the recovery code, so changing the code (section 12.7) does not change the owner. It is stored as a setting (`site`: `{ secretKey, pubkey, createdAt, front }`, checked again on read), syncs as the account record `site` (section 12.3) and is in backup files (`site` in the export, from version 2; older versions ignore it). Merging a backup keeps a different site key already on the device; replacing takes the file's.
- The **owner id** is the site key's x-only public key written as bech32m (BIP-350) with the prefix `hippo`: `hippo1` and 58 more characters. It is copy-paste safe (one case, no look-alike characters) and its checksum rejects any typo of up to four characters, a swapped pair and a wrong length. Parsing accepts one case only and surrounding spaces, and rejects any other prefix, a character outside the alphabet, a failed checksum, the wrong length or a key that is not a curve point.
- **Where a site learns its owner**, in order: the build's environment variable `HIPPO_OWNER`, else the file `hippo.config.json` at the root of a copy of the repository: `{ "owner": "hippo1...", "android": { "package": "...", "certSha256": "..." } }` (both parts optional; `android` names the Android app for `/.well-known/assetlinks.json` when `HIPPO_ANDROID_PACKAGE` and `HIPPO_ANDROID_CERT_SHA256` are not set). The build refuses a malformed file or variable with one plain sentence. The original repository never contains this file; the copy updater never changes a copy's own (`scripts/hosting/README.md`).
- The site publishes its owner id as `owner` in `hippo.json`. The website build embeds it. The Android app is built for one site: it embeds the id when the build knew it, and also reads its site's `hippo.json` through native HTTP after start (cached on the device, read again when older than 6 hours, and at once for a site chosen under Settings, Hippo site), so an app built before the claim learns it without a rebuild. `hippo.json` is hostile input: only a valid owner id is taken.
- **Roles.** With no owner id, everyone is as before. With one, a device holding the site key whose public key is the owner id is the **owner**; every other device is a **visitor**. A visitor gets the front page at the site's address and the owner sign-in in place of every screen that adds or changes wishes, lists or settings. Share links (`#/l/...`) and lists shared with the visitor keep working. A wishlist made in the browser before the site was claimed stays on the device, with a way to save it as a backup file.
- **Replace owner id**: a new site key, for a key that may have leaked. The front page under the old id is emptied (an empty event over its slot, retried until a relay accepts), every locker is rewritten, and the owner sets the new id on the site. The old key's public key is added to the `site` record's `replaced` set, which only grows (union on merge, at most 50). It revokes the old site key once the site is redeployed with the new id; it does not revoke the account (the recovery code, device links, signed-in devices).
- **Lock everyone else out**: the recovery code change (12.7) and Replace owner id in one action, for when someone else may have had the recovery code, a device link or a signed-in device. After the redeploy with the new id, an ex-holder can do nothing: their account is retired, their site key is not the site's, and a locker they overwrite is refused at sign-in and written back by the owner's devices.
- **Merging the site record**: field by field as any record, except the key: a key in the `replaced` set never wins; between two keys neither replaced (two devices that claimed the site before they synced) the one made first wins, then the smaller public key. A device whose own claim lost is told so. A device that is signed in reads the account before claiming.
- **Backups**: an import never replaces a site key the device holds (merge or replace mode); it takes the file's only when the device has none, and says when the file's differs. A key the account replaced is refused again by the next sync.
- **Signing out** on a device (section 12.7) removes the site key, the passkey records and, on the owner's devices, the account's wishes, lists and keys: the owner's data never stays behind on a browser that signed out. The visitor's note about an old wishlist in the browser (FR-32) shows only on a device that holds no site key and is not signed in, so it only ever covers data that was never part of the owner's account.
- **Owner sign-in on a browser with its own wishes or lists** stops and asks: "Add to my Hippo" (explicit), "Back up and remove", or cancel. Nothing merges silently.
- End-to-end tests cannot rebuild for each case, so on a loopback page `?owner=<owner id>` (or `?owner=none`) stands in for the built-in id for that tab, like `?site=` and `?relays=`. Never inside the Android app, whose own origin is `https://localhost`.
- **After the redeploy**: the claim screen polls `hippo.json` about every 15 seconds. When the site reports the id but the page is the build from before, it loads the new build (a service worker update, then a reload; a Reload button if that does not happen), so every screen agrees. The Android app reads `hippo.json` again on the claim screen, on resume when its answer is more than 10 minutes old, and every 6 hours; every screen follows at once.

### 13.2 Front page

The owner's devices keep one addressable event that tells visitors who the owner is and which lists the site shows.

- Keys, from the owner id's public key with HKDF-SHA256, `salt = "hippo-front/v1"`, 32-byte outputs: `contentKey` (`info = "content"`) and `topic` (`info = "topic"`, hex). The slot is `d = "hippo-front:<topic>"`.
- Event: kind `30078`, signed by the site key, exactly the tags `["d", ...]`, `["t", <topic>]` and `["expiration", ...]` (section 4's rule), content `encryptJson(contentKey, payload, d)` (section 2's envelope, padded):

```ts
interface FrontPayload {
  v: 1
  ownerName?: string            // max 40 characters, from the profile
  lists: { name: string; link: string; highlight?: string }[]   // at most 20; `link` is a share payload (section 3)
  updatedAt: number
}
```

- `highlight` (optional, 16 bytes hex) names one list inside the wishlist that `link` opens (its id in the meta's `highlights`, section 4): a visitor's front page opens that entry as the list on its own (section 3's `<highlight>`), with a way to the whole wishlist. Its `name` is that list's name. A malformed `highlight` makes the payload invalid, like any other field; clients before it ignore the field (unknown fields are dropped) and open the wishlist. Entries are unique by `link` and `highlight` together.
- The `site` record's `front` keeps local list ids, the owner's choice ("Show on this site's front page", off by default, per list). Each id is resolved when the front page is written: the wishlist (`main`) is an entry with the wishlist's link, named "<ownerName>’s wishlist" (or "Wishlist"); a list shared with its own link keeps that link; otherwise a list the shared wishlist's meta carries (`wishlistLayout`'s carried set, section 4) becomes an entry with the wishlist's link and its `highlight`; a list on the wishlist that the meta does not carry (no wish there, or past the limit) is left out. Only a link that is shared and that a relay accepted goes in; an id that resolves to nothing is left out until it does. Turning the switch on for a list on the wishlist shares the wishlist first if it is not. Sharing the wishlist never puts it on the front page; only its switch does. The choice syncs in the `site` record (`front`).
- **This is not secrecy.** Anyone can compute the keys from the public owner id, which is the event's author, so every relay operator can decrypt the front page and then open its lists and their claims; the encryption only keeps list names out of plain-text indexes. A list on the front page can be opened by anyone who opens the site's address, as the owner was told when turning it on.
- A browser that has not chosen yet sees a welcome first (the owner's name from the front page, "See the list", and a smaller "Owner sign in"); nothing about claims is fetched or cached until "See the list" (the choice is remembered per browser; a share link opens directly). The owner's own way to sign in therefore never downloads claims.
- Visitors fetch `{ kinds: [30078], authors: [ownerPubkey], "#t": [topic] }` from the default relays and the device's own, and accept an event only if it passes section 5 rule 1 (shape, fresh copy, signature), is kind 30078 by the owner id, has exactly one `t` and one `d` with the values above, at most one unexpired `expiration`, content within 65,536 characters, decrypts with the slot as associated data, and validates strictly (every list link decodes exactly as a share link). The newest valid event wins (section 5 rule 8). An empty event means "no front page". No relay answering, relays answering with nothing, one list (the list is the page), several (a chooser) and none each have their own screen; the owner sign-in is always offered.
- Claims, chip-ins and "bought" on a front page list are ordinary giver actions (sections 4 to 6). The owner's devices own those lists, so they never fetch the claims (FR-25, FR-17).
- Upkeep: any device with the site key rewrites the event when its content changes (lists chosen, a list shared or stopped, the owner's name, a new owner id) and re-signs it when it expires within 60 days (section 8). It remembers what it last published (a hash, `created_at` and expiry) per device.

### 13.3 Passkeys and lockers

A passkey signs a new browser in as the owner without the recovery code and without a server.

- **The passkey**: WebAuthn, made in the browser at the site's own address, `rp.id` = the site's host (when the website runs at another address of the same site, passkey steps send the person to the site's address); discoverable (`residentKey: "required"`), `userVerification: "required"`, a random user handle per passkey (so a provider never replaces one Hippo passkey with another), and the PRF extension with Hippo's fixed salt `SHA-256("hippo-passkey-prf/v1")`.
- **PRF detection**: some authenticators return the PRF output when the passkey is made, some only report `prf.enabled` and return it on use, some have no PRF. Without an output at creation the new passkey is used once to get it. Without PRF either way the person is told plainly (without the word PRF), nothing is kept, and the browser is asked to forget the new passkey where it supports that (`PublicKeyCredential.signalUnknownCredential`).
- **Locker keys**, from the 32-byte PRF output with HKDF-SHA256, `salt = "hippo-locker/v2"`: a signing key (`info = "sign"`, then `sign/1`, ... as in section 12.1) and an X25519 private key (`info = "box"`). The locker's topic is `hex(SHA-256("hippo-locker-topic/v2" || signing public key))` and its slot `d = "hippo-locker:<topic>"`.
- **Asymmetric on purpose.** The account keeps, per passkey, only the signing key and the X25519 **public** key (the record `passkey`: `label`, `createdAt`, `credentialId`, `lockerKey`, `boxPub`; a record or row that carries `prf` is refused). The PRF output and the X25519 private key are never stored anywhere: they exist in memory only for the sign-in or the enrolment in progress. So whoever holds the account can write and re-sign a locker, but cannot open one.
- **The locker**: kind `30078`, signed by the locker key, the three usual tags plus `["auth", hex(HMAC-SHA256(HKDF(account secret, "hippo-locker-auth/v2", "auth"), content))]`, content = `base64(ephemeral X25519 public key(32) || nonce(24) || XChaCha20-Poly1305(padded JSON))` with the key `HKDF-SHA256(X25519(ephemeral, boxPub), salt "hippo-locker-seal/v2", info = ephemeral public key || boxPub)` and the slot as associated data. The JSON is `{ v: 1, account: <account secret, 16 bytes hex>, site: <site key, 32 bytes hex>, at: <ms> }`. Expiration and re-signing as sections 4 and 8.
- **Repair**: about once an hour each device that holds the site key and the current account fetches each locker and writes it again (with a later `created_at`) when the newest copy is not its account's (its `auth` tag does not verify with the current account secret: an overwrite by someone who once held the account, an emptied one, or none). An ex-holder can keep overwriting until the owner id is replaced; after "Lock everyone else out" and the redeploy, what they write names an old site key and sign-in refuses it.
- **Records and removal**: several passkeys are allowed (at most 20). Removing one deletes its record and replaces its locker with an empty event; every device that applies the deletion (and so still had the record) does the same with what it held, so a device that re-published the locker before it heard of the removal empties it again; pending clean-ups survive signing out until they land. What removal does not do: whoever already opened that passkey's locker, or kept a copy of it, and still has the passkey can read the account secret it held. Only a recovery code change (better, "Lock everyone else out") revokes that. Passkey records are not in backup files.
- **Signing in with a passkey**: the passkey's PRF output gives the locker keys; the device fetches the locker (author and topic filter), accepts it only after the same checks as 13.2 (with the locker key as author), opens it with the X25519 private key, checks that the site key's public key is this site's owner id, and only then signs in to the account (section 12.6; on a browser with its own wishes or lists only after the person chose, 13.1) and stores the site key, so the device is the owner before its first sync. A passkey without a locker, one for another Hippo's site key, or a device signed in to another account changes nothing and says so. The browser then stays signed in until "Sign out" in Settings; there is no per-session lock.
- **Other ways in**: the recovery code (the device first reads the account's `site` record from the relays and signs in only when it owns this site) and a device link from a signed-in device (section 12.6) also make a device the owner. Anyone who holds the recovery code is the owner.

### 13.4 The link preview function

A site on Vercel has one stateless function, `/api/preview` (source `src/server/preview.ts` and `functions/`, committed as one bundle `api/preview.js`). It fetches a shop page for the owner and returns its name, picture and price, read by the same code as the app (`metadataFromHtml` in `page-metadata.ts`, with a DOM-free reader, `html-lite.ts`, whose answers are tested equal to `DOMParser`'s on the fixtures).

- **Who it answers**: without an owner id (13.1; the function reads `HIPPO_OWNER`, else `hippo.config.json`) it answers 404 to everything. A `GET` answers `{ "service": "hippo-preview", "v": 1 }`, which is how the app knows the function is there (a static host answers something else, and the website then offers the opt-in Microlink lookup as before). A `POST` must carry `Authorization: Nostr <base64 of a signed event>`:

| Part | Rule |
|---|---|
| kind | `27235` (the NIP-98 HTTP Auth shape), empty content |
| author | the owner id's public key (the site key signs) |
| `u` tag | the function's address; its path must equal the request's (the host is not compared: one deployment answers on several hosts) |
| `method` tag | `POST` |
| `payload` tag | hex SHA-256 of the request body exactly as sent (`{"url": "<cleaned link>"}`), which binds the shop link |
| `created_at` | within 60 seconds of the function's clock, either way |

  Anything else is refused (401, or 403 for another author) without any fetch. A captured request can be replayed only for the same link within that minute.
- **What it fetches**: the link cleaned as for every lookup (https, public host, tracking parameters and fragment removed), then: https only, port 443, no user name or password; a public host name (no IP literal, no `localhost`, `.local` and similar); every address the name resolves to must be public (IPv4: no this-network, private, loopback, carrier-grade NAT, link-local including the cloud metadata address, IETF and documentation blocks, benchmarking, multicast, reserved or broadcast; IPv6: global unicast `2000::/3` only, without 6to4, Teredo, documentation, ORCHID and benchmarking, and a mapped or NAT64 address judged by its IPv4 part); the connection goes to the address that was checked (no second DNS lookup); at most 5 redirects, each checked the same way; 8 seconds for all of it; at most 1.5 MB read; only `text/html` or `application/xhtml+xml`; no cookies sent or kept; a fixed user agent (`HippoLinkPreview/1.0` with the project's address) that says nothing about the person.
- **What it answers**: the same result the app's own lookup gives (`found` with a patch, `nothing-found`, `invalid-url`, `failed` with a reason), `Cache-Control: no-store`. The browser checks it again like any other input and fills only the fields the person has not touched.

### 13.5 Between the browser and the Android app

WebAuthn does not run inside the app's WebView for the site's host, so passkey steps happen in the phone's browser, and the account crosses with the device link (section 12.6: one use, 15 minutes, confirmed with a tap on the receiving side).

- **Browser to app** ("This is my Hippo" or "Owner sign in" in the app): the app opens `<site>#/owner/app` in the browser (through a native call that hands the address only to a browser app, never back to Hippo; the native side opens only the host the app was built for, or a host it has itself checked answers as a Hippo site through its hardened fetch, never one the page merely names). There the person signs in with their passkey if needed and taps "Open the Hippo app". That is an Android intent link that names the app's package and carries `hippo://open/t/<payload>`; the app confirms and signs in, and stays signed in.
- **App to browser** (adding a passkey from the app): the app makes a device link for the site and opens `<site>#/owner/from-app/<payload>` in the browser. The page takes the payload out of the address before anything renders (as for `#/t/`), the person confirms the sign-in, and the passkey screen opens.
- **What another app could get.** Any app can register the `hippo:` scheme. A plain `hippo://open/t/...` link would let such an app receive the device link and, within 15 minutes, read and change the whole account and act as the owner. Hippo therefore never hands a device link to the app through a plain `hippo:` link: the hand-off is always an intent link with the package named, which Android delivers only to the installed app with that package (if it is not installed, the browser stays on the page). A verified https App Link would bind the app's signing certificate as well, but Chrome does not hand a link to an app when the page that opens it is on the same site, which this always is, so it is not used for the hand-off. The remaining limit: a different app installed under Hippo's package name (only possible when the real app is not installed) would receive it. In the other direction the app opens the site only in a browser (an intent with a browser selector), and an incoming `hippo://open/t/...` from another app still needs the person's confirmation before anything is written.

### 13.6 Who can see what

| Who | Can see or do | Cannot see or do |
|---|---|---|
| Relay operator | Everything in section 12.8; one more key per site (the front page's author, the owner id) and its encrypted front page; one key and topic per passkey locker, with padded ciphertext; when each changes. A relay can link a locker to the account and the site from timing and connections: the same device sends them in the same pass over the same connections, from the same address | Any locker's content |
| Anyone who knows the site's address | The owner id (in `hippo.json`); the front page: the owner's name, the names of the lists on it and those lists, with every claim and chip-in on them (as anyone with their links) | Lists that are not on the front page; the owner's wishlist; anything in the account |
| A visitor of the site | The same, and their own claims | Who they are to the owner, unless they give a nickname |
| Someone with the passkey (unlocked) | The account and the site key: they are the owner | Claims on the owner's lists (owner devices never fetch them) |
| Someone with the recovery code, a device link in its 15 minutes, or a signed-in device | The account and the site key: they are the owner. After a recovery code change: still the site key and the locker signing keys, so they can act as the site's owner and overwrite lockers until the owner id is replaced | After "Lock everyone else out" and the redeploy: anything at all |
| Someone with a backup file | The wishlist, the lists and their keys, and the site key (they can act as the site's owner until it is replaced) | The account secret; anything a passkey opens |
| Vercel and the shop, when the owner adds a link on the website | The shop link (Vercel: in its request logs), the request from Vercel's servers | The owner's wishlist, the account, anything else |
| The site's function | The shop link and the page | Anything else; it keeps nothing |
