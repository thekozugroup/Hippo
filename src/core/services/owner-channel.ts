// The only way owner code talks to a transport. Every read is restricted to
// the owner's own pubkey, so the owner app never downloads claims (PRD
// FR-17, PROTOCOL.md section 7). Results are filtered again locally in case
// a relay ignores the `authors` restriction.

import type { Filter } from 'nostr-tools/filter'
import { HIPPO_KIND } from '../protocol/slots.ts'
import type { NostrEvent, PublishResult, Transport } from '../transport/types.ts'

export class OwnerChannel {
  readonly topic: string
  readonly ownerPubkey: string
  private readonly transport: Transport

  constructor(transport: Transport, topic: string, ownerPubkey: string) {
    this.transport = transport
    this.topic = topic
    this.ownerPubkey = ownerPubkey
  }

  /** `{ kinds:[30078], authors:[ownerPubkey], '#t':[topic] }` and nothing broader. */
  get filter(): Filter {
    return { kinds: [HIPPO_KIND], authors: [this.ownerPubkey], '#t': [this.topic] }
  }

  async fetchOwnEvents(timeoutMs?: number): Promise<NostrEvent[]> {
    return (await this.askOwnEvents(timeoutMs)).events
  }

  /**
   * The owner's events, and whether any relay answered. With no answer the events are none, and
   * that says nothing of what the relays hold: nothing may be judged missing by it.
   */
  async askOwnEvents(timeoutMs?: number): Promise<{ events: NostrEvent[]; answered: boolean }> {
    const opts = timeoutMs === undefined ? undefined : { timeoutMs }
    const { events, answered } = this.transport.fetchAnswered ? await this.transport.fetchAnswered(this.filter, opts) : { events: await this.transport.fetch(this.filter, opts), answered: true }
    return { events: events.filter((e) => e.pubkey === this.ownerPubkey), answered }
  }

  publish(event: NostrEvent): Promise<PublishResult> {
    return this.transport.publish(event)
  }
}
