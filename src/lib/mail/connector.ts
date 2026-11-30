// The provider-independent mailbox connector: SMTP to send, IMAP to read.
// Works with Gmail (OAuth, XOAUTH2) and any mailbox with a password. The
// network layer (nodemailer transport, IMAP session) is injectable, so the tests
// never open a connection.
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import type { Db } from "@/lib/db";
import { SAFETY } from "@/lib/safety";
import type { EmailProvider, OutgoingEmail, SendResult } from "@/lib/outreach/provider";
import { ProviderRefused } from "@/lib/outreach/provider";
import { googleClient, refreshAccessToken, type Fetch } from "./google-oauth";
import { getMailbox, getMailboxSecret, isTestRecipient, MailboxError, type MailboxConfig } from "./settings";

export type MailAuth = { user: string; accessToken: string } | { user: string; pass: string };

/** Credentials for one connection: a fresh Gmail access token, or the stored password. */
export async function mailboxAuth(db: Db, config: MailboxConfig, f: Fetch = fetch): Promise<MailAuth> {
  const secret = await getMailboxSecret(db);
  if (!secret) throw new MailboxError("The mailbox has no stored credentials: connect it again.");
  if (config.kind === "PASSWORD") return { user: config.username, pass: secret };
  const client = googleClient();
  if (!client) throw new MailboxError("GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are not set in .env.");
  const { accessToken } = await refreshAccessToken({ refreshToken: secret, ...client }, f);
  return { user: config.email, accessToken };
}

// ─── Sending ───────────────────────────────────────────────────────────

export interface MailTransport {
  sendMail(options: {
    from: { name: string; address: string };
    to: string;
    replyTo: string;
    subject: string;
    text: string;
    messageId?: string;
    headers: Record<string, string>;
  }): Promise<{ messageId?: string }>;
}
export type TransportFactory = (config: MailboxConfig, auth: MailAuth) => MailTransport;

export const smtpTransport: TransportFactory = (config, auth) =>
  nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    requireTLS: config.smtpPort !== 465,
    auth: "accessToken" in auth ? { type: "OAuth2", user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass },
  }) as unknown as MailTransport;

/**
 * Sends through the connected mailbox. While SAFETY.outreachEnabled is false it
 * is in TEST MODE: it refuses any recipient that isn't one of the owner's own
 * test addresses (Settings → Mailbox), whatever the caller checked before.
 */
export class MailboxEmailProvider implements EmailProvider {
  readonly name = "mailbox";
  readonly simulated = false;
  constructor(
    readonly config: MailboxConfig,
    private readonly auth: MailAuth,
    private readonly transport: TransportFactory = smtpTransport,
  ) {}

  /** The only recipients allowed while in test mode. */
  get testRecipients(): string[] {
    return this.config.testRecipients;
  }

  async send(email: OutgoingEmail): Promise<SendResult> {
    if (!SAFETY.outreachEnabled && !isTestRecipient(this.config, email.to)) {
      throw new ProviderRefused(`Test mode: the mailbox only sends to your own test addresses (Settings → Mailbox), not ${email.to}.`);
    }
    const headers = { ...email.headers };
    const messageId = headers["Message-ID"];
    delete headers["Message-ID"];
    const info = await this.transport(this.config, this.auth).sendMail({
      // The mailbox's own address: providers such as Gmail send only from it.
      from: { name: email.from.name, address: this.config.email },
      to: email.to,
      replyTo: email.replyTo,
      subject: email.subject,
      text: email.text,
      messageId,
      headers,
    });
    return { providerMessageId: info.messageId ?? messageId ?? `mailbox-${Date.now()}`, acceptedAt: new Date() };
  }
}

/** The connected mailbox as a send provider, or null when none is connected. */
export async function connectedMailboxProvider(db: Db, deps: { fetch?: Fetch; transport?: TransportFactory } = {}) {
  const config = await getMailbox(db);
  if (!config) return null;
  return new MailboxEmailProvider(config, await mailboxAuth(db, config, deps.fetch), deps.transport);
}

// ─── Reading ───────────────────────────────────────────────────────────

export interface ImapSession {
  uidValidity: string;
  uidNext: number;
  /** Messages in INBOX with uid >= from, oldest first, with their raw source. */
  fetchSince(from: number): AsyncIterable<{ uid: number; source: Buffer }>;
  close(): Promise<void>;
}
export type ImapOpener = (config: MailboxConfig, auth: MailAuth) => Promise<ImapSession>;

export const imapOpener: ImapOpener = async (config, auth) => {
  const client = new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: true,
    auth: "accessToken" in auth ? { user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass },
    logger: false,
  });
  await client.connect();
  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  const mb = client.mailbox;
  if (!mb) {
    lock.release();
    await client.logout();
    throw new MailboxError("The mailbox's INBOX couldn't be opened.");
  }
  return {
    uidValidity: String(mb.uidValidity),
    uidNext: Number(mb.uidNext),
    async *fetchSince(from: number) {
      for await (const m of client.fetch(`${from}:*`, { uid: true, source: true }, { uid: true })) {
        if (m.source) yield { uid: m.uid, source: m.source };
      }
    },
    async close() {
      lock.release();
      await client.logout();
    },
  };
};
