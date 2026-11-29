// Inbound ingestion: provider-independent and idempotent.
//
// Matching, in order. A match must agree with the sender's own address; a name
// is never used, contacts are never created and leads are never merged.
//  1. A reference (In-Reply-To / References) to one of our sent messages, whose
//     recipient is the sender.
//  2. A reference or thread id of a message already in the inbox, whose
//     conversation belongs to the sender.
//  3. The exact, normalised sender address: contacts, sent messages and matched
//     conversations must point at exactly one lead.
// Anything else (unknown sender, several possible leads, a reference that points
// at someone else) goes to the Unmatched queue for a manual, audited decision.
import type { Db, Tx } from "@/lib/db";
import { normalizeEmail } from "@/lib/leads/normalize";
import { outreachEvent } from "@/lib/outreach/campaigns";
import { applyReplyHold, moveToStage, OUTBOUND_REF_DOMAIN } from "@/lib/outreach/messages";
import { ActivityType, type MatchMethod } from "@/generated/prisma/enums";
import { InboundRejected, type InboundEmail } from "./provider";

export const MAX_BODY = 50_000;
export const MAX_SUBJECT = 300;
/** A received time more than this far in the future is refused (it would pin the conversation to the top). */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;

export interface MatchResult {
  method: MatchMethod;
  detail: string;
  businessId: string | null;
  contactId: string | null;
  campaignId: string | null;
  enrollmentId: string | null;
  relatedMessageId: string | null;
  /** The address appears on more than one lead (an email-level hold still applies). */
  knownAddress: boolean;
  unmatchedReason: string | null;
}

/** Strips angle brackets and spaces from a Message-ID. */
export function cleanRef(ref: string | null | undefined): string | null {
  const v = ref?.trim().replace(/^<|>$/g, "").trim();
  return v ? v.slice(0, 500) : null;
}

/** Our own outbound Message-ID → the message's idempotency key ("lge-msg-…"), or null. */
export function outboundKeyFromRef(ref: string): string | null {
  const v = cleanRef(ref);
  if (!v) return null;
  const at = v.lastIndexOf("@");
  if (at < 0 || v.slice(at + 1).toLowerCase() !== OUTBOUND_REF_DOMAIN) return null;
  const key = v.slice(0, at);
  return /^lge-msg-[A-Za-z0-9_-]{5,100}$/.test(key) ? key : null;
}

const unmatched = (reason: string, detail: string, knownAddress = false): MatchResult => ({
  method: "NONE",
  detail,
  businessId: null,
  contactId: null,
  campaignId: null,
  enrollmentId: null,
  relatedMessageId: null,
  knownAddress,
  unmatchedReason: reason,
});

/** Follows merges: a lead that was merged counts as the lead it was merged into. */
export async function survivingLead(db: Db | Tx, businessId: string): Promise<string> {
  let id = businessId;
  for (let i = 0; i < 10; i++) {
    const b = await db.business.findUnique({ where: { id }, select: { mergedIntoId: true } });
    if (!b?.mergedIntoId) return id;
    id = b.mergedIntoId;
  }
  return id;
}

/** The contact id, only if that contact still exists on this lead. */
async function contactIfStillOn(db: Db | Tx, contactId: string | null, businessId: string) {
  if (!contactId) return null;
  const c = await db.contact.findUnique({ where: { id: contactId }, select: { businessId: true } });
  return c?.businessId === businessId ? contactId : null;
}

/** Message-ID without angle brackets, trimmed, lower-case (how duplicates are found). */
export function messageRefKey(ref: string | null | undefined) {
  return cleanRef(ref)?.toLowerCase() ?? null;
}

/** Works out which lead (if any) an incoming message belongs to. Pure reads. */
export async function matchInbound(db: Db | Tx, email: Pick<InboundEmail, "provider" | "from" | "inReplyTo" | "references" | "threadRef">): Promise<MatchResult> {
  const from = normalizeEmail(email.from);
  if (!from) return unmatched("The sender address isn't a valid email address", "invalid sender");

  const refs = [...new Set([email.inReplyTo, ...(email.references ?? [])].map(cleanRef).filter((r): r is string => Boolean(r)))];
  const notes: string[] = [];

  // 1. References to our sent messages.
  for (const ref of refs) {
    const key = outboundKeyFromRef(ref);
    const sent = await db.outreachMessage.findFirst({
      where: { OR: [...(key ? [{ idempotencyKey: key }] : []), { providerMessageId: ref }], status: "SENT" },
    });
    if (!sent) continue;
    if (normalizeEmail(sent.toEmail) !== from) {
      return unmatched("The reply points at a message we sent to a different address", `reference ${ref} belongs to another recipient`, true);
    }
    const survivor = await survivingLead(db, sent.businessId);
    return {
      method: "REFERENCE",
      detail: `In reply to our message ${ref}${survivor !== sent.businessId ? " (that lead was merged; filed under the lead it was merged into)" : ""}`,
      businessId: survivor,
      contactId: await contactIfStillOn(db, sent.contactId, survivor),
      campaignId: sent.campaignId,
      enrollmentId: sent.enrollmentId,
      relatedMessageId: sent.id,
      knownAddress: true,
      unmatchedReason: null,
    };
  }

  // 2. References or thread ids of messages already in the inbox.
  const threadRef = cleanRef(email.threadRef);
  const refKeys = refs.map((r) => r.toLowerCase());
  const earlier = refs.length || threadRef
    ? await db.inboundMessage.findFirst({
        where: { OR: [...(refKeys.length ? [{ messageRefKey: { in: refKeys } }] : []), ...(threadRef ? [{ provider: email.provider, threadRef }] : [])] },
        include: { conversation: true },
        orderBy: { receivedAt: "desc" },
      })
    : null;
  if (earlier) {
    if (earlier.conversation.email !== from) {
      return unmatched("The reply's thread belongs to a different address", `thread of ${earlier.conversation.email}`, true);
    }
    if (earlier.conversation.businessId) {
      const survivor = await survivingLead(db, earlier.conversation.businessId);
      return {
        method: "THREAD",
        detail: "Same thread as an earlier message",
        businessId: survivor,
        contactId: await contactIfStillOn(db, earlier.conversation.contactId, survivor),
        campaignId: earlier.conversation.campaignId,
        enrollmentId: null,
        relatedMessageId: null,
        knownAddress: true,
        unmatchedReason: null,
      };
    }
  }
  if (refs.length) notes.push(`reference not recognised: ${refs.join(", ")}`);

  // 3. Exact sender address.
  const [contacts, sent, convs] = await Promise.all([
    db.contact.findMany({ where: { type: "EMAIL", normalizedValue: from, business: { mergedIntoId: null } }, select: { id: true, businessId: true } }),
    db.outreachMessage.findMany({ where: { toEmail: from, status: "SENT" }, orderBy: { sentAt: "desc" }, select: { id: true, businessId: true, contactId: true, campaignId: true, enrollmentId: true } }),
    db.conversation.findMany({ where: { email: from, businessId: { not: null } }, select: { businessId: true, contactId: true, campaignId: true } }),
  ]);
  // Merged leads count as the lead they were merged into.
  const survivorOf = new Map<string, string>();
  for (const id of new Set([...contacts.map((c) => c.businessId), ...sent.map((m) => m.businessId), ...convs.map((c) => c.businessId as string)])) {
    survivorOf.set(id, await survivingLead(db, id));
  }
  const businesses = new Set<string>(survivorOf.values());
  if (businesses.size === 1) {
    const businessId = [...businesses][0];
    const latest = sent.find((m) => survivorOf.get(m.businessId) === businessId) ?? null;
    const contactId = contacts.find((c) => c.businessId === businessId)?.id ?? (await contactIfStillOn(db, latest?.contactId ?? null, businessId));
    return {
      method: "EMAIL",
      detail: ["Exact sender address", ...notes].join("; "),
      businessId,
      contactId,
      campaignId: latest?.campaignId ?? convs[0]?.campaignId ?? null,
      enrollmentId: latest?.enrollmentId ?? null,
      relatedMessageId: latest?.id ?? null,
      knownAddress: true,
      unmatchedReason: null,
    };
  }
  if (businesses.size > 1) return unmatched(`${businesses.size} leads use this address: choose the right one`, ["several leads", ...notes].join("; "), true);
  return unmatched("Unknown sender: no lead or sent message uses this address", ["unknown sender", ...notes].join("; "));
}

function preview(body: string) {
  return body.replace(/\s+/g, " ").trim().slice(0, 160);
}

/**
 * Stores one incoming message and files it in a conversation. Idempotent: the
 * same (provider, providerMessageId) — or the same Message-ID from the same
 * provider, whatever its brackets or case — returns the stored message and
 * records nothing new. Both rules are unique indexes, so concurrent deliveries
 * store one message.
 *
 * A matched reply places the Phase 3 reply hold (address and business) and stops
 * every active campaign for them. Nothing is ever sent in response.
 */
export async function ingestInbound(db: Db, email: InboundEmail, opts: { actorId: string | null }) {
  const providerMessageId = email.providerMessageId?.trim();
  if (!email.provider || !providerMessageId) throw new InboundRejected("An incoming message needs a provider and a provider message id.");
  if (!email.body?.trim()) throw new InboundRejected("The message has no text.");
  if (Number.isNaN(email.receivedAt?.getTime())) throw new InboundRejected("The received time isn't valid.");
  if (email.receivedAt.getTime() > Date.now() + MAX_CLOCK_SKEW_MS) throw new InboundRejected("The received time is in the future.");
  const messageRef = email.messageRef?.trim().slice(0, 500) || null;
  const refKey = messageRefKey(messageRef);

  const existing = await db.inboundMessage.findFirst({
    where: { provider: email.provider, OR: [{ providerMessageId }, ...(refKey ? [{ messageRefKey: refKey }] : [])] },
  });
  if (existing) return { duplicate: true as const, message: existing, conversationId: existing.conversationId };

  const match = await matchInbound(db, email);
  const from = normalizeEmail(email.from) ?? (email.from.trim().toLowerCase().slice(0, 254) || "(no sender)");
  const subject = (email.subject?.trim() || "(no subject)").slice(0, MAX_SUBJECT);
  const body = email.body.slice(0, MAX_BODY);
  const label = email.simulated ? " (simulated)" : "";

  try {
    const result = await db.$transaction(async (tx) => {
      // One writer per address at a time, so two messages can't open two conversations.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inbox:${from}`}))`;
      let conv = await tx.conversation.findFirst({ where: { email: from, businessId: match.businessId, mergedIntoId: null } });
      if (!conv) {
        conv = await tx.conversation.create({
          data: {
            businessId: match.businessId,
            contactId: match.contactId,
            email: from,
            subject,
            campaignId: match.campaignId,
            lastMessageAt: email.receivedAt,
            unmatchedReason: match.unmatchedReason,
            simulated: email.simulated,
          },
        });
      }
      const message = await tx.inboundMessage.create({
        data: {
          conversationId: conv.id,
          provider: email.provider,
          providerMessageId,
          messageRef,
          messageRefKey: refKey,
          inReplyTo: email.inReplyTo?.trim().slice(0, 500) || null,
          threadRef: email.threadRef?.trim().slice(0, 500) || null,
          fromEmail: from,
          toEmail: (email.to ?? "").trim().toLowerCase().slice(0, 254),
          subject,
          body,
          receivedAt: email.receivedAt,
          simulated: email.simulated,
          matchMethod: match.method,
          matchDetail: match.detail.slice(0, 500),
          relatedMessageId: match.relatedMessageId,
        },
      });
      const newer = !conv.lastInboundAt || email.receivedAt >= conv.lastInboundAt;
      conv = await tx.conversation.update({
        where: { id: conv.id },
        data: {
          unread: true,
          archivedAt: null, // a new message reopens an archived conversation
          status: conv.status === "NEEDS_REPLY" ? "NEEDS_REPLY" : "NEW",
          // An earlier classification no longer describes the latest message: it needs another look.
          classificationStale: conv.classification ? true : conv.classificationStale,
          contactId: conv.contactId ?? match.contactId,
          campaignId: conv.campaignId ?? match.campaignId,
          ...(newer ? { lastInboundAt: email.receivedAt, lastPreview: preview(body) } : {}),
          lastMessageAt: email.receivedAt > conv.lastMessageAt ? email.receivedAt : conv.lastMessageAt,
        },
      });
      await outreachEvent(tx, {
        type: "INBOUND_RECEIVED",
        summary: `Reply ${email.simulated ? "simulated" : "received"} from ${from}${match.businessId ? "" : " (unmatched)"}`,
        campaignId: match.campaignId,
        messageId: match.relatedMessageId,
        enrollmentId: match.enrollmentId,
        businessId: match.businessId,
        conversationId: conv.id,
        simulated: email.simulated,
        provider: email.provider,
        actorId: opts.actorId,
        data: { inboundMessageId: message.id, matchMethod: match.method },
      });

      let stopped = 0;
      if (match.businessId) {
        if (match.campaignId) {
          await outreachEvent(tx, {
            type: "REPLIED",
            summary: `Reply received${label}`,
            campaignId: match.campaignId,
            messageId: match.relatedMessageId,
            enrollmentId: match.enrollmentId,
            businessId: match.businessId,
            conversationId: conv.id,
            simulated: email.simulated,
            provider: email.provider,
            actorId: opts.actorId,
          });
        }
        stopped = await applyReplyHold(tx, { email: from, businessId: match.businessId, enrollmentId: match.enrollmentId, source: `${email.provider} reply${label}`, simulated: email.simulated, actorId: opts.actorId });
        await tx.activity.create({
          data: {
            businessId: match.businessId,
            type: ActivityType.OUTREACH_REPLY,
            summary: `Reply${label} from ${from} — outreach on hold (${stopped} sequence(s) stopped)`,
            data: { conversationId: conv.id, inboundMessageId: message.id },
            actorId: opts.actorId,
          },
        });
      } else if (match.knownAddress && normalizeEmail(from)) {
        // Several leads share the address: hold the address everywhere until a person decides.
        stopped = await applyReplyHold(tx, { email: from, businessId: null, source: `${email.provider} reply${label} (unmatched)`, simulated: email.simulated, actorId: opts.actorId });
      }
      return { conversation: conv, message, stopped };
    });
    if (match.businessId) await moveToStage(db, match.businessId, "REPLIED", opts.actorId, `Reply${label}`);
    return { duplicate: false as const, message: result.message, conversationId: result.conversation.id, match, stopped: result.stopped };
  } catch (err) {
    // A concurrent delivery of the same message: report it as the duplicate it is.
    if ((err as { code?: string }).code === "P2002") {
      const again = await db.inboundMessage.findFirst({ where: { provider: email.provider, OR: [{ providerMessageId }, ...(refKey ? [{ messageRefKey: refKey }] : [])] } });
      if (again) return { duplicate: true as const, message: again, conversationId: again.conversationId };
    }
    throw err;
  }
}
