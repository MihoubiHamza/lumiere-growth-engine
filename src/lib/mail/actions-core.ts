// Mailbox operations used by the Settings page (kept free of Next.js so they are testable).
import crypto from "node:crypto";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { connectedMailboxProvider, type TransportFactory } from "./connector";
import type { Fetch } from "./google-oauth";
import { getMailbox, isTestRecipient, MailboxError, saveMailbox } from "./settings";

/** Connects a mailbox that uses a password (a custom-domain host, for example). */
export async function connectPasswordMailbox(
  db: Db,
  args: { email: string; username?: string; password: string; smtpHost: string; smtpPort: number; imapHost: string; imapPort: number; actorId: string },
) {
  return saveMailbox(db, {
    config: {
      kind: "PASSWORD",
      email: args.email,
      username: args.username?.trim() || args.email,
      smtpHost: args.smtpHost,
      smtpPort: args.smtpPort,
      imapHost: args.imapHost,
      imapPort: args.imapPort,
      testRecipients: [args.email],
    },
    secret: args.password,
    actorId: args.actorId,
  });
}

/** Sends a short test email to one of the owner's own test addresses. */
export async function sendMailboxTest(db: Db, args: { to: string; actorId: string; fetch?: Fetch; transport?: TransportFactory }) {
  const config = await getMailbox(db);
  if (!config) throw new MailboxError("Connect a mailbox first.");
  if (!isTestRecipient(config, args.to)) throw new MailboxError("Test emails go only to your own test addresses.");
  const provider = await connectedMailboxProvider(db, { fetch: args.fetch, transport: args.transport });
  const id = crypto.randomUUID();
  const r = await provider!.send({
    messageId: id,
    to: args.to,
    from: { name: "Lumière Growth Engine", email: config.email },
    replyTo: config.email,
    subject: "Lumière Growth Engine: mailbox test",
    text: `This is a test from your Lumière Growth Engine. If you can read it, sending through ${config.email} works.\n\nSent at ${new Date().toISOString()}.`,
    headers: { "Message-ID": `<lge-test-${id}@outreach.lumiere-growth.invalid>` },
    dataOrigin: "TEST",
    idempotencyKey: `lge-test-${id}`,
  });
  await audit(db, { actorId: args.actorId, action: "mailbox.test_send", entityType: "AppSetting", entityId: "mailbox", data: { to: args.to } });
  return r;
}
