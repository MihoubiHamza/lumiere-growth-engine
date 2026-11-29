// Conversations: the inbox views, read state, status, classification and its
// operational effects, manual linking, internal notes, unsent drafts and tasks.
// Classification is manual (no AI). It never lifts a reply hold or a
// suppression, and never sends anything.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ActivityType, type ConversationStatus, type ReplyCategory, type TaskPriority } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { normalizeEmail } from "@/lib/leads/normalize";
import { OutreachError, outreachEvent, stopAllOutreachFor } from "@/lib/outreach/campaigns";
import { changeStage } from "@/lib/leads/service";
import { applyReplyHold, applyUnsubscribe, moveToStage } from "@/lib/outreach/messages";
import { findSuppressions } from "@/lib/outreach/suppression";

export class InboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboxError";
  }
}

// ─── Views, search and sorting ─────────────────────────────────────────

export const VIEWS = {
  all: "All conversations",
  unread: "Unread",
  needs_review: "Needs review",
  needs_reply: "Needs reply",
  interested: "Interested",
  questions: "Questions",
  objections: "Objections",
  not_interested: "Not interested",
  unsubscribed: "Unsubscribed",
  unmatched: "Unmatched",
  archived: "Archived",
} as const;
export type InboxView = keyof typeof VIEWS;
export const SORTS = { newest: "Newest first", oldest: "Oldest first", business: "Business name" } as const;
export type InboxSort = keyof typeof SORTS;

/** Suppression reasons that mean "don't contact me" (permanent). A reply hold is not one of them. */
export const OPT_OUT_REASONS = ["UNSUBSCRIBED", "COMPLAINT", "DO_NOT_CONTACT", "PREVIOUSLY_SUPPRESSED"] as const;

/** Addresses and leads that have opted out, used to keep the views honest. */
export interface OptOuts {
  emails: string[];
  businessIds: string[];
}

export async function loadOptOuts(db: Db): Promise<OptOuts> {
  const rows = await db.suppressionEntry.findMany({
    where: { liftedAt: null, reason: { in: [...OPT_OUT_REASONS] }, kind: { in: ["EMAIL", "BUSINESS"] } },
    select: { kind: true, value: true },
  });
  return { emails: rows.filter((r) => r.kind === "EMAIL").map((r) => r.value), businessIds: rows.filter((r) => r.kind === "BUSINESS").map((r) => r.value) };
}

/** True when this recipient has opted out (unsubscribed, complained or asked not to be contacted). */
export async function isOptedOut(db: Db, c: { email: string; businessId: string | null }) {
  const hits = await findSuppressions(db, { email: c.email, businessId: c.businessId });
  return hits.some((h) => (OPT_OUT_REASONS as readonly string[]).includes(h.reason));
}

export function viewWhere(view: InboxView, optOuts: OptOuts = { emails: [], businessIds: [] }): Prisma.ConversationWhereInput {
  const open = { archivedAt: null, mergedIntoId: null };
  const optedOut: Prisma.ConversationWhereInput = {
    OR: [{ classification: "UNSUBSCRIBE" }, { email: { in: optOuts.emails } }, { businessId: { in: optOuts.businessIds } }],
  };
  // The complement, written NULL-safely (a NOT over nullable columns would drop
  // unclassified or unmatched conversations, because NULL comparisons are unknown).
  const notOptedOut: Prisma.ConversationWhereInput = {
    AND: [
      { OR: [{ classification: null }, { classification: { not: "UNSUBSCRIBE" } }] },
      ...(optOuts.emails.length ? [{ email: { notIn: optOuts.emails } }] : []),
      ...(optOuts.businessIds.length ? [{ OR: [{ businessId: null }, { businessId: { notIn: optOuts.businessIds } }] }] : []),
    ],
  };
  // The category views show only current classifications of people who haven't opted out.
  const category = (classification: ReplyCategory): Prisma.ConversationWhereInput => ({ ...open, classification, classificationStale: false, ...notOptedOut });
  switch (view) {
    case "all":
      return open;
    case "unread":
      return { ...open, unread: true };
    case "needs_review":
      return { ...open, OR: [{ classification: null }, { classificationStale: true }] };
    case "needs_reply":
      return { ...open, status: "NEEDS_REPLY", ...notOptedOut };
    case "interested":
      return category("INTERESTED");
    case "questions":
      return category("QUESTION");
    case "objections":
      return category("OBJECTION");
    case "not_interested":
      return category("NOT_INTERESTED");
    case "unsubscribed":
      return { mergedIntoId: null, ...optedOut };
    case "unmatched":
      return { ...open, businessId: null };
    case "archived":
      return { archivedAt: { not: null }, mergedIntoId: null };
  }
}

export const inboxQuerySchema = z.object({
  view: z.enum(Object.keys(VIEWS) as [InboxView, ...InboxView[]]).catch("all"),
  q: z.string().trim().max(200).optional().catch(undefined),
  campaignId: z.string().trim().max(50).optional().catch(undefined),
  sort: z.enum(Object.keys(SORTS) as [InboxSort, ...InboxSort[]]).catch("newest"),
});
export type InboxQuery = z.infer<typeof inboxQuerySchema>;

export async function listConversations(db: Db, query: InboxQuery, take = 200) {
  const q = query.q?.trim();
  const optOuts = await loadOptOuts(db);
  const where: Prisma.ConversationWhereInput = {
    AND: [
      viewWhere(query.view, optOuts),
      query.campaignId ? { campaignId: query.campaignId } : {},
      q
        ? {
            OR: [
              { email: { contains: q, mode: "insensitive" } },
              { subject: { contains: q, mode: "insensitive" } },
              { lastPreview: { contains: q, mode: "insensitive" } },
              { business: { name: { contains: q, mode: "insensitive" } } },
              { messages: { some: { body: { contains: q, mode: "insensitive" } } } },
            ],
          }
        : {},
    ],
  };
  const orderBy: Prisma.ConversationOrderByWithRelationInput[] =
    query.sort === "oldest" ? [{ lastMessageAt: "asc" }, { id: "asc" }] : query.sort === "business" ? [{ business: { name: "asc" } }, { lastMessageAt: "desc" }] : [{ lastMessageAt: "desc" }, { id: "desc" }];
  return db.conversation.findMany({
    where,
    orderBy,
    take,
    include: {
      business: { select: { id: true, name: true } },
      contact: { select: { personName: true, kind: true, verification: true } },
      campaign: { select: { id: true, name: true } },
    },
  });
}

export async function viewCounts(db: Db) {
  const views = Object.keys(VIEWS) as InboxView[];
  const optOuts = await loadOptOuts(db);
  const counts = await Promise.all(views.map((v) => db.conversation.count({ where: viewWhere(v, optOuts) })));
  return Object.fromEntries(views.map((v, i) => [v, counts[i]])) as Record<InboxView, number>;
}

/** The contact's first name only when it is a verified, named person (same rule as personalisation). */
export function verifiedContactName(c: { personName: string | null; kind: string; verification: string } | null) {
  return c && c.kind === "NAMED_PERSON" && c.verification === "VERIFIED" && c.personName?.trim() ? c.personName.trim() : null;
}

// ─── Read state, archive, status ───────────────────────────────────────

export async function setRead(db: Db, args: { conversationId: string; read: boolean; actorId: string }) {
  await db.conversation.update({ where: { id: args.conversationId }, data: { unread: !args.read } });
  await audit(db, { actorId: args.actorId, action: args.read ? "inbox.mark_read" : "inbox.mark_unread", entityType: "Conversation", entityId: args.conversationId });
}

export async function setArchived(db: Db, args: { conversationId: string; archived: boolean; actorId: string }) {
  await db.conversation.update({ where: { id: args.conversationId }, data: { archivedAt: args.archived ? new Date() : null } });
  await audit(db, { actorId: args.actorId, action: args.archived ? "inbox.archive" : "inbox.reopen", entityType: "Conversation", entityId: args.conversationId });
}

export async function setStatus(db: Db, args: { conversationId: string; status: ConversationStatus; actorId: string }) {
  const c = await db.conversation.findUniqueOrThrow({ where: { id: args.conversationId } });
  if (args.status === "NEEDS_REPLY" && (await isOptedOut(db, c))) {
    throw new InboxError("This person has opted out (unsubscribed or asked not to be contacted), so the conversation can't be marked as needing a reply.");
  }
  await db.conversation.update({ where: { id: c.id }, data: { status: args.status } });
  await audit(db, { actorId: args.actorId, action: "inbox.status", entityType: "Conversation", entityId: c.id, data: { from: c.status, to: args.status } });
}

// ─── Classification ────────────────────────────────────────────────────

export const CATEGORY_LABEL: Record<ReplyCategory, string> = {
  INTERESTED: "Interested",
  QUESTION: "Question",
  OBJECTION: "Objection",
  NOT_INTERESTED: "Not interested",
  UNSUBSCRIBE: "Unsubscribe",
  OUT_OF_OFFICE: "Out of office",
  OTHER: "Other / needs review",
};

const CATEGORY_STATUS: Record<ReplyCategory, ConversationStatus> = {
  INTERESTED: "NEEDS_REPLY",
  QUESTION: "NEEDS_REPLY",
  OBJECTION: "NEEDS_REPLY",
  NOT_INTERESTED: "CLOSED",
  UNSUBSCRIBE: "CLOSED",
  OUT_OF_OFFICE: "WAITING",
  OTHER: "NEW",
};

/** A suggested next step, shown with a button that creates the task only when clicked. */
export const SUGGESTED_ACTION: Partial<Record<ReplyCategory, { title: string; days: number; priority: TaskPriority }>> = {
  INTERESTED: { title: "Follow up with the interested salon: offer a short demo call", days: 1, priority: "HIGH" },
  QUESTION: { title: "Prepare an answer to their question", days: 1, priority: "NORMAL" },
  OBJECTION: { title: "Review the objection and prepare a response", days: 2, priority: "NORMAL" },
  OUT_OF_OFFICE: { title: "Contact them again after the out-of-office period", days: 7, priority: "LOW" },
};

/** Categories that need a lead: they change the lead's pipeline or campaigns. */
const NEEDS_LEAD: ReplyCategory[] = ["INTERESTED", "QUESTION", "OBJECTION", "NOT_INTERESTED", "OUT_OF_OFFICE"];

/**
 * Classifies a conversation by hand and applies the category's effect:
 *  - Interested: the lead moves to Interested; a follow-up task is suggested.
 *  - Question / Objection: needs a reply; the objection is recorded.
 *  - Not interested: follow-ups stop (every campaign); the reason is recorded;
 *    the lead moves to Lost. It is NOT an unsubscribe.
 *  - Unsubscribe: the existing permanent suppression and global stop.
 *  - Out of office: waiting; nothing is sent; a reminder can be created by hand.
 *  - Other: left for review.
 * The reply hold placed when the reply arrived stays in force in every case.
 *
 * Reclassifying is consistent with the new category:
 *  - Not interested / Unsubscribe cancel the conversation's open follow-up tasks.
 *  - Leaving Not interested (for Interested, Question…) brings the lead back from
 *    Lost, unless the person has opted out.
 *  - Someone who has opted out (unsubscribed, complained, do-not-contact) stays
 *    Closed with no suggestion, whatever the category: classification never
 *    lifts a hold or a suppression, and never re-opens outreach.
 */
export async function classifyConversation(db: Db, args: { conversationId: string; category: ReplyCategory; note?: string | null; actorId: string }) {
  const c = await db.conversation.findUniqueOrThrow({ where: { id: args.conversationId } });
  const note = args.note?.trim().slice(0, 2000) || null;
  if (!c.businessId && NEEDS_LEAD.includes(args.category)) throw new InboxError("Link this conversation to a lead first: this category changes the lead's pipeline.");
  if (args.category === "OBJECTION" && !note) throw new InboxError("Record the objection in a few words.");
  const suggestion = SUGGESTED_ACTION[args.category];
  const prior = c.classification;

  const { stopped, cancelledTasks } = await db.$transaction(async (tx) => {
    let stopped = 0;
    let cancelledTasks = 0;
    await tx.conversation.update({
      where: { id: c.id },
      data: {
        classification: args.category,
        classificationNote: note,
        classifiedAt: new Date(),
        classifiedById: args.actorId,
        classificationStale: false,
        status: CATEGORY_STATUS[args.category],
        suggestedAction: suggestion?.title ?? null,
      },
    });
    if (args.category === "NOT_INTERESTED" || args.category === "UNSUBSCRIBE") {
      const open = await tx.reminder.findMany({ where: { conversationId: c.id, status: "OPEN" } });
      for (const t of open) {
        await tx.reminder.update({ where: { id: t.id }, data: { status: "CANCELLED", completedAt: new Date() } });
        await tx.activity.create({
          data: { businessId: t.businessId, type: ActivityType.REMINDER_CANCELLED, summary: `Cancelled: ${t.title} (reply classified as ${CATEGORY_LABEL[args.category].toLowerCase()})`, data: { reminderId: t.id }, actorId: args.actorId },
        });
        await audit(tx, { actorId: args.actorId, action: "reminder.cancelled", entityType: "Reminder", entityId: t.id, data: { reason: `classified ${args.category}` } });
      }
      cancelledTasks = open.length;
    }
    const latest = await tx.inboundMessage.findFirst({ where: { conversationId: c.id }, orderBy: { receivedAt: "desc" } });
    if (latest) await tx.inboundMessage.update({ where: { id: latest.id }, data: { classification: args.category } });

    if (args.category === "NOT_INTERESTED") {
      stopped = await stopAllOutreachFor(tx, { email: c.email, businessId: c.businessId, why: "Not interested", actorId: args.actorId, simulated: false });
    }
    if (args.category === "UNSUBSCRIBE") {
      const r = await applyUnsubscribe(tx, {
        email: c.email,
        businessId: c.businessId,
        source: "inbox: reply asked to unsubscribe",
        simulated: false,
        actorId: args.actorId,
        event: { summary: "Unsubscribe requested in a reply (classified by hand)", campaignId: c.campaignId, conversationId: c.id, provider: "inbox" },
      });
      stopped = r.stopped;
    }
    await outreachEvent(tx, {
      type: "CLASSIFIED",
      summary: `Reply classified as ${CATEGORY_LABEL[args.category].toLowerCase()}${note ? `: ${note.slice(0, 140)}` : ""}`,
      campaignId: c.campaignId,
      businessId: c.businessId,
      conversationId: c.id,
      simulated: false,
      actorId: args.actorId,
      data: { from: c.classification, to: args.category },
    });
    if (c.businessId) {
      await tx.activity.create({
        data: { businessId: c.businessId, type: ActivityType.CONVERSATION_CLASSIFIED, summary: `Reply classified: ${CATEGORY_LABEL[args.category]}`, data: { conversationId: c.id }, actorId: args.actorId },
      });
    }
    await audit(tx, { actorId: args.actorId, action: "inbox.classify", entityType: "Conversation", entityId: c.id, data: { from: c.classification, to: args.category, note } });
    return { stopped, cancelledTasks };
  });

  const optedOut = await isOptedOut(db, c);
  if (optedOut && args.category !== "UNSUBSCRIBE") {
    // An opted-out person is never presented as someone to follow up.
    await db.conversation.update({ where: { id: c.id }, data: { status: "CLOSED", suggestedAction: null } });
  }
  if (c.businessId) {
    const b = await db.business.findUniqueOrThrow({ where: { id: c.businessId } });
    const reopening = prior === "NOT_INTERESTED" && args.category !== "NOT_INTERESTED" && args.category !== "UNSUBSCRIBE";
    if (reopening && !optedOut && b.stage === "LOST") {
      await changeStage(db, b.id, args.category === "INTERESTED" ? "INTERESTED" : "REPLIED", args.actorId, `Reply re-classified from not interested to ${CATEGORY_LABEL[args.category].toLowerCase()}`);
    } else if (args.category === "INTERESTED" && !optedOut) await moveToStage(db, c.businessId, "INTERESTED", args.actorId, "Reply classified as interested");
    if (args.category === "NOT_INTERESTED") await moveToStage(db, c.businessId, "LOST", args.actorId, `Not interested${note ? `: ${note}` : ""}`);
    if (args.category === "UNSUBSCRIBE") await moveToStage(db, c.businessId, "SUPPRESSED", args.actorId, "Asked to unsubscribe in a reply");
  }
  return { stopped, cancelledTasks, optedOut };
}

/** What still blocks outreach to this conversation's recipient (holds and suppressions are never lifted here). */
export async function outreachBlocks(db: Db, c: { email: string; businessId: string | null }) {
  return findSuppressions(db, { email: c.email, businessId: c.businessId });
}

// ─── Manual matching ───────────────────────────────────────────────────

/**
 * Leads the owner can choose from by searching (name, city or address). This is
 * the owner's own decision, recorded in the audit log; nothing is ever linked
 * automatically by name.
 */
export async function searchLeadsForLinking(db: Db, q: string) {
  const term = q.trim().slice(0, 100);
  if (term.length < 2) return [];
  return db.business.findMany({
    where: {
      mergedIntoId: null,
      OR: [
        { name: { contains: term, mode: "insensitive" } },
        { city: { contains: term, mode: "insensitive" } },
        { contacts: { some: { type: "EMAIL", normalizedValue: { contains: term.toLowerCase() } } } },
      ],
    },
    select: { id: true, name: true, city: true },
    orderBy: { name: "asc" },
    take: 10,
  });
}

/** Possible leads for an unmatched conversation: exact address, or the business's own domain. Never by name. */
export async function matchCandidates(db: Db, conversationId: string) {
  const c = await db.conversation.findUniqueOrThrow({ where: { id: conversationId } });
  const email = normalizeEmail(c.email);
  if (!email) return [];
  const domain = email.split("@")[1];
  const shared = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|mail|btinternet|sky|talktalk|virginmedia|ntlworld|zoho|yandex)\./.test(domain);
  const [exact, byDomain] = await Promise.all([
    db.contact.findMany({ where: { type: "EMAIL", normalizedValue: email, business: { mergedIntoId: null } }, include: { business: { select: { id: true, name: true, city: true } } } }),
    shared
      ? Promise.resolve([])
      : db.business.findMany({
          where: { mergedIntoId: null, OR: [{ websiteDomain: domain }, { contacts: { some: { type: "EMAIL", normalizedValue: { endsWith: `@${domain}` } } } }] },
          select: { id: true, name: true, city: true },
          take: 10,
        }),
  ]);
  const out = new Map<string, { businessId: string; name: string; city: string | null; contactId: string | null; reason: string }>();
  for (const x of exact) out.set(x.businessId, { businessId: x.businessId, name: x.business.name, city: x.business.city, contactId: x.id, reason: "Has this exact email address" });
  for (const b of byDomain) if (!out.has(b.id)) out.set(b.id, { businessId: b.id, name: b.name, city: b.city, contactId: null, reason: `Uses the domain ${domain} (check before linking)` });
  return [...out.values()];
}

/**
 * Links an unmatched conversation to a lead (and optionally one of its email
 * contacts). The decision is audited. No contact is created and no lead is
 * merged. Linking places the reply hold for that lead.
 */
export async function linkConversation(db: Db, args: { conversationId: string; businessId: string; contactId?: string | null; actorId: string }) {
  const c = await db.conversation.findUniqueOrThrow({ where: { id: args.conversationId } });
  if (c.businessId) throw new InboxError("This conversation is already linked to a lead.");
  const b = await db.business.findUnique({ where: { id: args.businessId } });
  if (!b || b.mergedIntoId) throw new InboxError("Choose an existing lead that hasn't been merged.");
  if (args.contactId) {
    const contact = await db.contact.findUnique({ where: { id: args.contactId } });
    if (!contact || contact.businessId !== b.id) throw new InboxError("That contact doesn't belong to this lead.");
    if (contact.type !== "EMAIL") throw new InboxError("Choose an email contact.");
    if (normalizeEmail(contact.value) !== normalizeEmail(c.email)) throw new InboxError("That contact has a different address from the sender. Link to the lead without a contact instead.");
  }
  if (await db.conversation.findFirst({ where: { businessId: b.id, email: c.email } })) {
    throw new InboxError("This lead already has a conversation with this address. Open that conversation instead.");
  }
  const candidates = await matchCandidates(db, c.id);
  const wasCandidate = candidates.some((x) => x.businessId === b.id);
  await db.$transaction(async (tx) => {
    await tx.conversation.update({ where: { id: c.id }, data: { businessId: b.id, contactId: args.contactId ?? null, unmatchedReason: null } });
    // Notes written while it was unmatched now belong to the lead too.
    await tx.note.updateMany({ where: { conversationId: c.id, businessId: null }, data: { businessId: b.id } });
    await outreachEvent(tx, { type: "CONVERSATION_LINKED", summary: `Linked by hand to ${b.name}`, businessId: b.id, conversationId: c.id, simulated: false, actorId: args.actorId });
    await tx.activity.create({ data: { businessId: b.id, type: ActivityType.CONVERSATION_LINKED, summary: `Inbox conversation with ${c.email} linked to this lead`, data: { conversationId: c.id }, actorId: args.actorId } });
    await audit(tx, {
      actorId: args.actorId,
      action: "inbox.conversation_linked",
      entityType: "Conversation",
      entityId: c.id,
      data: {
        businessId: b.id,
        contactId: args.contactId ?? null,
        email: c.email,
        wasUnmatchedBecause: c.unmatchedReason,
        wasSuggestedCandidate: wasCandidate,
        candidates: candidates.map((x) => ({ businessId: x.businessId, reason: x.reason })),
      },
    });
    await applyReplyHold(tx, { email: c.email, businessId: b.id, source: "inbox: linked by hand", simulated: c.simulated, actorId: args.actorId });
    if (c.classification === "UNSUBSCRIBE" && normalizeEmail(c.email)) {
      await applyUnsubscribe(tx, { email: c.email, businessId: b.id, source: "inbox: reply asked to unsubscribe", simulated: false, actorId: args.actorId, event: { summary: "Unsubscribe applied to the linked lead", conversationId: c.id } });
    }
  });
  await moveToStage(db, b.id, c.classification === "UNSUBSCRIBE" ? "SUPPRESSED" : "REPLIED", args.actorId, "Reply linked by hand");
}

// ─── Notes ─────────────────────────────────────────────────────────────

export async function addConversationNote(db: Db, args: { conversationId: string; body: string; actorId: string }) {
  const body = args.body.trim();
  if (body.length < 2) throw new InboxError("Write the note first.");
  const c = await db.conversation.findUniqueOrThrow({ where: { id: args.conversationId } });
  return db.$transaction(async (tx) => {
    // An unmatched conversation's note has no lead yet; linking attaches it to the lead.
    const n = await tx.note.create({ data: { businessId: c.businessId, conversationId: c.id, authorId: args.actorId, body: body.slice(0, 5000) } });
    if (c.businessId) {
      await tx.activity.create({ data: { businessId: c.businessId, type: ActivityType.NOTE_ADDED, summary: "Note added in the inbox", data: { noteId: n.id, conversationId: c.id }, actorId: args.actorId } });
    }
    await audit(tx, { actorId: args.actorId, action: "inbox.note", entityType: "Conversation", entityId: c.id });
    return n;
  });
}

// ─── Drafts (never sent) ───────────────────────────────────────────────

export const draftSchema = z.object({
  subject: z.string().trim().min(1, "Write a subject.").max(300),
  body: z.string().trim().min(1, "Write the reply.").max(10_000),
});

/** Creates or updates an internal draft. There is no function that sends a draft. */
export async function saveDraft(db: Db, args: { conversationId: string; draftId?: string | null; subject: string; body: string; inReplyToId?: string | null; actorId: string }) {
  const v = draftSchema.parse({ subject: args.subject, body: args.body });
  const c = await db.conversation.findUniqueOrThrow({ where: { id: args.conversationId } });
  if (args.inReplyToId) {
    const m = await db.inboundMessage.findUnique({ where: { id: args.inReplyToId } });
    if (!m || m.conversationId !== c.id) throw new InboxError("That message isn't part of this conversation.");
  }
  if (args.draftId) {
    const d = await db.replyDraft.findUnique({ where: { id: args.draftId } });
    if (!d || d.conversationId !== c.id) throw new InboxError("That draft isn't part of this conversation.");
    if (d.status !== "DRAFT") throw new InboxError("A discarded draft can't be edited.");
    const updated = await db.replyDraft.update({ where: { id: d.id }, data: { subject: v.subject, body: v.body } });
    await audit(db, { actorId: args.actorId, action: "inbox.draft_update", entityType: "ReplyDraft", entityId: d.id });
    return updated;
  }
  const d = await db.replyDraft.create({ data: { conversationId: c.id, inReplyToId: args.inReplyToId ?? null, subject: v.subject, body: v.body, createdById: args.actorId } });
  await audit(db, { actorId: args.actorId, action: "inbox.draft_create", entityType: "ReplyDraft", entityId: d.id });
  return d;
}

export async function discardDraft(db: Db, args: { draftId: string; actorId: string }) {
  const r = await db.replyDraft.updateMany({ where: { id: args.draftId, status: "DRAFT" }, data: { status: "DISCARDED", discardedAt: new Date() } });
  if (!r.count) throw new InboxError("Only an open draft can be discarded.");
  await audit(db, { actorId: args.actorId, action: "inbox.draft_discard", entityType: "ReplyDraft", entityId: args.draftId });
}

// ─── Tasks (the existing reminders, with a priority and a conversation) ─

export const taskSchema = z.object({
  title: z.string().trim().min(2, "Give the task a title.").max(200),
  notes: z.string().trim().max(2000).optional().transform((v) => v || undefined),
  dueAt: z.coerce.date({ message: "Pick a due date." }),
  priority: z.enum(["LOW", "NORMAL", "HIGH"]).default("NORMAL"),
});

/** Creates a task from a conversation. Only ever on an explicit request; nothing is scheduled to be sent. */
export async function createConversationTask(db: Db, args: { conversationId: string; input: z.input<typeof taskSchema>; actorId: string }) {
  const v = taskSchema.parse(args.input);
  const c = await db.conversation.findUniqueOrThrow({ where: { id: args.conversationId } });
  if (!c.businessId) throw new InboxError("Link this conversation to a lead before adding a task.");
  if (await isOptedOut(db, c)) throw new InboxError("This person has opted out (unsubscribed or asked not to be contacted): no follow-up tasks.");
  return db.$transaction(async (tx) => {
    const r = await tx.reminder.create({
      data: { businessId: c.businessId as string, conversationId: c.id, title: v.title, notes: v.notes ?? null, dueAt: v.dueAt, priority: v.priority, createdById: args.actorId },
    });
    await tx.activity.create({
      data: { businessId: c.businessId as string, type: ActivityType.REMINDER_CREATED, summary: `Task set: ${v.title}`, data: { reminderId: r.id, conversationId: c.id, dueAt: v.dueAt.toISOString() }, actorId: args.actorId },
    });
    await audit(tx, { actorId: args.actorId, action: "reminder.create", entityType: "Reminder", entityId: r.id, data: { conversationId: c.id, priority: v.priority } });
    return r;
  });
}

/** Edits an open task (title, notes, due date, priority). */
export async function updateTask(db: Db, args: { taskId: string; input: z.input<typeof taskSchema>; actorId: string }) {
  const v = taskSchema.parse(args.input);
  const r = await db.reminder.updateMany({
    where: { id: args.taskId, status: "OPEN" },
    data: { title: v.title, notes: v.notes ?? null, dueAt: v.dueAt, priority: v.priority, dueNotifiedAt: null },
  });
  if (!r.count) throw new InboxError("Only open tasks can be edited.");
  await audit(db, { actorId: args.actorId, action: "reminder.update", entityType: "Reminder", entityId: args.taskId });
}

export { OutreachError };
