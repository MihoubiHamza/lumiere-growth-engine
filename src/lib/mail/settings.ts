// The connected mailbox: one per app. Provider-independent: Gmail (OAuth) or any
// mailbox with SMTP + IMAP and a password (a custom-domain host, for example).
// Switching mailboxes only changes these settings, never the application.
//
// The secret (Gmail refresh token or mailbox password) is stored encrypted
// (AES-256-GCM, src/lib/crypto.ts) in its own row and is never shown again.
//
// TEST MODE: while SAFETY.outreachEnabled is false, the mailbox sends only to
// the owner's own test addresses listed here. Sending to prospects is a later,
// separate change.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { normalizeEmail } from "@/lib/leads/normalize";

export const MAILBOX_KEY = "mailbox";
export const MAILBOX_SECRET_KEY = "mailboxSecret";
export const MAILBOX_STATE_KEY = "mailboxState";

export const GMAIL_SERVERS = { smtpHost: "smtp.gmail.com", smtpPort: 465, imapHost: "imap.gmail.com", imapPort: 993 } as const;

export class MailboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailboxError";
  }
}

const host = z.string().trim().min(3).max(253).regex(/^[a-z0-9.-]+$/i, "Use a host name such as smtp.example.com");
const port = z.coerce.number().int().min(1).max(65535);

export const mailboxSchema = z.object({
  kind: z.enum(["GMAIL_OAUTH", "PASSWORD"]),
  email: z.string().trim().toLowerCase().email(),
  smtpHost: host,
  smtpPort: port,
  imapHost: host,
  imapPort: port,
  /** Login name for PASSWORD mailboxes (usually the address). */
  username: z.string().trim().min(1).max(254),
  /** The owner's own addresses: the only recipients allowed while in test mode. */
  testRecipients: z.array(z.string().trim().toLowerCase().email()).max(10).default([]),
});
export type MailboxConfig = z.infer<typeof mailboxSchema>;

export interface MailboxState {
  uidValidity: string | null;
  lastUid: number | null;
  lastCheckAt: string | null;
  lastError: string | null;
  lastResult: string | null;
}

export async function getMailbox(db: Db | Tx): Promise<MailboxConfig | null> {
  const row = await db.appSetting.findUnique({ where: { key: MAILBOX_KEY } });
  const parsed = mailboxSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

/** The decrypted secret: a Gmail refresh token or a mailbox password. Server-side only. */
export async function getMailboxSecret(db: Db | Tx): Promise<string | null> {
  const row = await db.appSetting.findUnique({ where: { key: MAILBOX_SECRET_KEY } });
  const sealed = (row?.value as { sealed?: string } | undefined)?.sealed;
  return sealed ? decryptSecret(sealed) : null;
}

export async function getMailboxState(db: Db | Tx): Promise<MailboxState> {
  const row = await db.appSetting.findUnique({ where: { key: MAILBOX_STATE_KEY } });
  const v = (row?.value ?? {}) as Partial<MailboxState>;
  return { uidValidity: v.uidValidity ?? null, lastUid: v.lastUid ?? null, lastCheckAt: v.lastCheckAt ?? null, lastError: v.lastError ?? null, lastResult: v.lastResult ?? null };
}

export async function setMailboxState(db: Db | Tx, patch: Partial<MailboxState>) {
  const value = { ...(await getMailboxState(db)), ...patch } as unknown as Prisma.InputJsonValue;
  await db.appSetting.upsert({ where: { key: MAILBOX_STATE_KEY }, create: { key: MAILBOX_STATE_KEY, value }, update: { value } });
}

/** Saves the mailbox and its secret. A new mailbox starts reading from "now": older mail is never imported. */
export async function saveMailbox(db: Db, args: { config: z.input<typeof mailboxSchema>; secret: string; actorId: string }) {
  const config = mailboxSchema.parse(args.config);
  if (!args.secret.trim()) throw new MailboxError("The mailbox secret is missing.");
  const value = config as unknown as Prisma.InputJsonValue;
  const sealed = { sealed: encryptSecret(args.secret) } as unknown as Prisma.InputJsonValue;
  await db.$transaction(async (tx) => {
    await tx.appSetting.upsert({ where: { key: MAILBOX_KEY }, create: { key: MAILBOX_KEY, value, updatedById: args.actorId }, update: { value, updatedById: args.actorId } });
    await tx.appSetting.upsert({ where: { key: MAILBOX_SECRET_KEY }, create: { key: MAILBOX_SECRET_KEY, value: sealed, updatedById: args.actorId }, update: { value: sealed, updatedById: args.actorId } });
    await tx.appSetting.deleteMany({ where: { key: MAILBOX_STATE_KEY } });
    await audit(tx, { actorId: args.actorId, action: "mailbox.connect", entityType: "AppSetting", entityId: MAILBOX_KEY, data: { kind: config.kind, email: config.email } });
  });
  return config;
}

export async function setTestRecipients(db: Db, args: { recipients: string[]; actorId: string }) {
  const current = await getMailbox(db);
  if (!current) throw new MailboxError("Connect a mailbox first.");
  const recipients = [...new Set(args.recipients.map((r) => normalizeEmail(r)).filter((r): r is string => Boolean(r)))];
  const config = mailboxSchema.parse({ ...current, testRecipients: recipients });
  await db.appSetting.update({ where: { key: MAILBOX_KEY }, data: { value: config as unknown as Prisma.InputJsonValue, updatedById: args.actorId } });
  await audit(db, { actorId: args.actorId, action: "mailbox.test_recipients", entityType: "AppSetting", entityId: MAILBOX_KEY, data: { recipients } });
  return config;
}

export async function disconnectMailbox(db: Db, actorId: string) {
  await db.appSetting.deleteMany({ where: { key: { in: [MAILBOX_KEY, MAILBOX_SECRET_KEY, MAILBOX_STATE_KEY] } } });
  await audit(db, { actorId, action: "mailbox.disconnect", entityType: "AppSetting", entityId: MAILBOX_KEY });
}

/** True when this address is one of the owner's test addresses. */
export function isTestRecipient(config: Pick<MailboxConfig, "testRecipients">, to: string) {
  const n = normalizeEmail(to);
  return Boolean(n && config.testRecipients.includes(n));
}
