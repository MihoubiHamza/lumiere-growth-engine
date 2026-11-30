// Reads new mail from the connected mailbox and files the replies.
//
// - Only mail that belongs to the sales pipeline is stored: a reply to one of our
//   messages, or mail from an address a lead uses. Everything else in the inbox
//   (the owner's personal mail) is skipped and never stored.
// - A new mailbox starts from "now": older mail is never imported.
// - A bounce notice that quotes one of our messages suppresses that address and
//   stops its sequences (the existing bounce rules).
// - The cursor (UIDVALIDITY + last UID) is saved after every message, so a crash
//   or restart never imports a message twice; ingestion is idempotent anyway.
// - Nothing is ever sent in response here.
import { simpleParser } from "mailparser";
import type { Db } from "@/lib/db";
import { normalizeEmail } from "@/lib/leads/normalize";
import { realDataGate } from "@/lib/real-data-gate";
import type { InboundEmail } from "@/lib/inbox/provider";
import { ingestInbound, matchInbound } from "@/lib/inbox/ingest";
import { handleProviderEvent, OUTBOUND_REF_DOMAIN } from "@/lib/outreach/messages";
import { imapOpener, mailboxAuth, type ImapOpener } from "./connector";
import type { Fetch } from "./google-oauth";
import { getMailbox, getMailboxState, setMailboxState } from "./settings";

export const MAILBOX_PROVIDER = "mailbox";
const BOUNCE_SENDER = /^(mailer-daemon|postmaster)@/i;
const OUR_REF = new RegExp(`<?(lge-msg-[A-Za-z0-9_-]+)@${OUTBOUND_REF_DOMAIN.replace(/\./g, "\\.")}>?`, "i");

/** Turns a raw RFC 5322 message into the provider-independent InboundEmail. */
export async function parseRawEmail(raw: Buffer | string, providerMessageId: string): Promise<InboundEmail & { rawText: string }> {
  const p = await simpleParser(raw);
  const addr = (v: typeof p.from | typeof p.to) => {
    const list = Array.isArray(v) ? v.flatMap((x) => x.value) : (v?.value ?? []);
    return list[0]?.address ?? "";
  };
  const refs = typeof p.references === "string" ? [p.references] : (p.references ?? []);
  const text = (p.text ?? (typeof p.html === "string" ? p.html.replace(/<[^>]+>/g, " ") : "")).trim();
  return {
    provider: MAILBOX_PROVIDER,
    providerMessageId,
    simulated: false,
    from: addr(p.from),
    to: addr(p.to),
    subject: p.subject ?? "",
    body: text,
    receivedAt: p.date && !Number.isNaN(p.date.getTime()) && p.date.getTime() <= Date.now() ? p.date : new Date(),
    messageRef: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    references: refs,
    threadRef: null,
    rawText: typeof raw === "string" ? raw : raw.toString("utf8"),
  };
}

export interface CheckResult {
  status: "ok" | "not-connected" | "real-data-off" | "started" | "error";
  imported: number;
  bounces: number;
  skipped: number;
  error?: string;
}

/** One pass over new mail. Safe to run every few minutes. */
export async function checkMailbox(db: Db, deps: { open?: ImapOpener; fetch?: Fetch } = {}): Promise<CheckResult> {
  const result: CheckResult = { status: "ok", imported: 0, bounces: 0, skipped: 0 };
  const config = await getMailbox(db);
  if (!config) return { ...result, status: "not-connected" };
  // Replies come from real salons: read them only while real data is on.
  if (!(await realDataGate(db)).open) return { ...result, status: "real-data-off" };

  let session;
  try {
    session = await (deps.open ?? imapOpener)(config, await mailboxAuth(db, config, deps.fetch));
  } catch (err) {
    const error = (err as Error).message.slice(0, 300);
    await setMailboxState(db, { lastCheckAt: new Date().toISOString(), lastError: error });
    return { ...result, status: "error", error };
  }
  try {
    const state = await getMailboxState(db);
    if (state.uidValidity !== session.uidValidity || state.lastUid === null) {
      // First check (or the server renumbered the mailbox): start from now.
      await setMailboxState(db, { uidValidity: session.uidValidity, lastUid: session.uidNext - 1, lastCheckAt: new Date().toISOString(), lastError: null, lastResult: "Started reading new mail from now on." });
      return { ...result, status: "started" };
    }
    let lastUid = state.lastUid;
    for await (const msg of session.fetchSince(lastUid + 1)) {
      if (msg.uid <= lastUid) continue; // "n:*" always returns the newest message
      try {
        const kind = await handleOne(db, config.email, msg.source, `${session.uidValidity}:${msg.uid}`);
        result[kind]++;
      } catch (err) {
        result.skipped++;
        console.error(`[mailbox] message ${msg.uid} skipped:`, (err as Error).message);
      }
      lastUid = msg.uid;
      await setMailboxState(db, { lastUid });
    }
    await setMailboxState(db, {
      lastCheckAt: new Date().toISOString(),
      lastError: null,
      lastResult: `${result.imported} reply(ies) filed, ${result.bounces} bounce(s), ${result.skipped} unrelated message(s) skipped.`,
    });
    return result;
  } catch (err) {
    const error = (err as Error).message.slice(0, 300);
    await setMailboxState(db, { lastCheckAt: new Date().toISOString(), lastError: error });
    return { ...result, status: "error", error };
  } finally {
    await session.close().catch(() => undefined);
  }
}

async function handleOne(db: Db, ownAddress: string, source: Buffer, providerMessageId: string): Promise<"imported" | "bounces" | "skipped"> {
  const email = await parseRawEmail(source, providerMessageId);
  const from = normalizeEmail(email.from);
  if (!from || from === normalizeEmail(ownAddress)) return "skipped"; // our own messages

  if (BOUNCE_SENDER.test(from)) {
    const ref = OUR_REF.exec(email.rawText)?.[1];
    const sent = ref ? await db.outreachMessage.findFirst({ where: { idempotencyKey: ref, status: "SENT" } }) : null;
    if (!sent?.providerMessageId) return "skipped";
    await handleProviderEvent(db, { providerMessageId: sent.providerMessageId, type: "BOUNCED", occurredAt: email.receivedAt, detail: email.subject.slice(0, 200), simulated: false, provider: MAILBOX_PROVIDER }, null);
    return "bounces";
  }

  // Privacy: only pipeline mail is stored. Unknown senders stay in the mailbox, untouched.
  const match = await matchInbound(db, email);
  if (!match.businessId && !match.knownAddress) return "skipped";
  if (!email.body) email.body = "(no text)";
  const r = await ingestInbound(db, email, { actorId: null });
  return r.duplicate ? "skipped" : "imported";
}

