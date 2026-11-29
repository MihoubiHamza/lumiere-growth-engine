// Inbound email, provider-independent. Phase 4 ships ONLY the fake inbound
// provider: it builds messages in memory from what the owner types or picks.
// Nothing is fetched from a mailbox and no webhook exists.
//
// A future live provider implements InboundProvider:
//  - parse(): turn the provider's webhook payload into InboundEmail;
//  - verifySignature(): check the webhook's signature BEFORE parsing (a request
//    that fails it is dropped);
//  - providerMessageId: the provider's own id, used for idempotent ingestion
//    (duplicate or retried deliveries record nothing new).
// A live provider needs a separate, explicit approval (see docs/providers/).
import crypto from "node:crypto";

export interface InboundEmail {
  provider: string;
  /** The provider's own message id. Ingestion is idempotent on (provider, providerMessageId). */
  providerMessageId: string;
  /** true = made up on this computer, never received. */
  simulated: boolean;
  from: string;
  to: string;
  subject: string;
  body: string;
  receivedAt: Date;
  /** RFC 5322 Message-ID of this message. */
  messageRef?: string | null;
  /** RFC 5322 In-Reply-To. */
  inReplyTo?: string | null;
  /** RFC 5322 References, oldest first. */
  references?: string[];
  /** The provider's thread id, if it has one. */
  threadRef?: string | null;
}

export interface InboundProvider {
  readonly name: string;
  readonly simulated: boolean;
  /** Webhook signature check. A live provider must implement it; it runs before parse(). */
  verifySignature(headers: Record<string, string>, rawBody: string): boolean;
  parse(payload: unknown): InboundEmail;
}

export class InboundRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboundRejected";
  }
}

export interface SimulatedInbound {
  from: string;
  to: string;
  subject: string;
  body: string;
  receivedAt?: Date;
  providerMessageId?: string;
  messageRef?: string | null;
  inReplyTo?: string | null;
  threadRef?: string | null;
}

export class FakeInboundProvider implements InboundProvider {
  readonly name = "fake-inbound";
  readonly simulated = true;

  /** The fake provider has no webhooks, so no request can ever pass this check. */
  verifySignature(): boolean {
    return false;
  }

  parse(payload: unknown): InboundEmail {
    const p = payload as SimulatedInbound;
    return this.simulate(p);
  }

  /** Builds a simulated incoming message (labelled simulated; never received). */
  simulate(input: SimulatedInbound): InboundEmail {
    const id = input.providerMessageId?.trim() || `fake-in-${crypto.randomUUID()}`;
    return {
      provider: this.name,
      providerMessageId: id,
      simulated: true,
      from: input.from,
      to: input.to,
      subject: input.subject,
      body: input.body,
      receivedAt: input.receivedAt ?? new Date(),
      messageRef: input.messageRef?.trim() || `<${id}@inbound.lumiere-growth.invalid>`,
      inReplyTo: input.inReplyTo?.trim() || null,
      references: input.inReplyTo?.trim() ? [input.inReplyTo.trim()] : [],
      threadRef: input.threadRef?.trim() || null,
    };
  }
}

/** The only inbound provider in Phase 4. Live providers are deliberately not wired. */
export function getInboundProvider(): FakeInboundProvider {
  return fakeInbound;
}
const fakeInbound = new FakeInboundProvider();

export { FAKE_REPLIES } from "./fixtures";
