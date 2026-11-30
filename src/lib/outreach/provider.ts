// Provider-independent email interface. Phase 3 ships ONLY the fake provider:
// it never opens a network connection and records what would have been sent.
// A future live provider implements the same interface (send + event parsing)
// after a separate, explicit approval (see docs/providers/email-providers.md).
import crypto from "node:crypto";
import { SAFETY } from "@/lib/safety";

export interface OutgoingEmail {
  messageId: string;
  to: string;
  from: { name: string; email: string };
  replyTo: string;
  subject: string;
  text: string;
  /** RFC 8058 one-click unsubscribe and List-Unsubscribe; no tracking pixels, plain text only. */
  headers: Record<string, string>;
  dataOrigin: "FICTIONAL" | "TEST" | "REAL";
  /**
   * Stable per message. A future provider must pass it as its idempotency key, so a
   * retried request is not sent twice. This is only as strong as the provider's own
   * idempotency guarantee: it is not a promise of exactly-once delivery.
   */
  idempotencyKey: string;
}

export interface SendResult {
  providerMessageId: string;
  acceptedAt: Date;
}

export type ProviderEventType = "DELIVERED" | "BOUNCED" | "REPLIED" | "UNSUBSCRIBED" | "COMPLAINED";

export interface ProviderEvent {
  providerMessageId: string;
  type: ProviderEventType;
  occurredAt: Date;
  detail?: string;
  /** true when the event was simulated, not reported by a real provider. */
  simulated: boolean;
  provider: string;
}

export interface EmailProvider {
  readonly name: string;
  /** true = nothing leaves this computer. */
  readonly simulated: boolean;
  /** true = the owner sent it from their own mailbox; the app only records it. */
  readonly manual?: boolean;
  /**
   * Set on the connected mailbox while it is in test mode: the only recipients it
   * may send to (the owner's own addresses). Absent on every other provider.
   */
  readonly testRecipients?: string[];
  send(email: OutgoingEmail): Promise<SendResult>;
}

export class ProviderRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderRefused";
  }
}

export class FakeEmailProvider implements EmailProvider {
  readonly name = "fake";
  readonly simulated = true;
  readonly outbox: OutgoingEmail[] = [];

  async send(email: OutgoingEmail): Promise<SendResult> {
    if (email.dataOrigin === "REAL") throw new ProviderRefused("The fake provider only handles fictional and test records.");
    if (/<img|<html/i.test(email.text)) throw new ProviderRefused("Plain-text only: no HTML or tracking images.");
    this.outbox.push(email);
    return { providerMessageId: `fake-${crypto.randomUUID()}`, acceptedAt: new Date() };
  }

  /** Builds a simulated provider event (delivery, bounce, reply…). */
  simulate(providerMessageId: string, type: ProviderEventType, detail?: string): ProviderEvent {
    return { providerMessageId, type, occurredAt: new Date(), detail, simulated: true, provider: this.name };
  }
}

/**
 * Records an email the owner sent from their own mailbox. Nothing is sent and no
 * network connection is opened: it returns a local reference for the record.
 */
export class ManualSendProvider implements EmailProvider {
  readonly name = "manual";
  readonly simulated = false;
  readonly manual = true;
  async send(): Promise<SendResult> {
    return { providerMessageId: `manual-${crypto.randomUUID()}`, acceptedAt: new Date() };
  }
}
export const manualSendProvider = new ManualSendProvider();

/** The only provider available in Phase 3. Live providers are deliberately not wired. */
export function getEmailProvider(): FakeEmailProvider {
  return fakeProvider;
}
const fakeProvider = new FakeEmailProvider();

export class SendingDisabled extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SendingDisabled";
  }
}

/**
 * The one gate every send passes, before any provider is called. A provider that
 * isn't simulated (a real one) is refused while SAFETY.outreachEnabled is false;
 * that constant can only change through a reviewed code change. Simulated sending
 * is a separate, explicitly labelled path.
 */
export function assertProviderAllowed(provider: Pick<EmailProvider, "name" | "simulated" | "manual" | "testRecipients">) {
  // A real mailbox is allowed in test mode only (it then sends to the owner's own addresses).
  if (!provider.simulated && !provider.manual && !provider.testRecipients && !SAFETY.outreachEnabled) {
    throw new SendingDisabled(`Live sending is disabled (SAFETY.outreachEnabled is false): provider "${provider.name}" was refused.`);
  }
}
