// Phase 4: reply inbox, against a real throwaway database.
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createLead, verifyLegalStatus } from "@/lib/leads/service";
import { resolveReminder } from "@/lib/reminders";
import { createCampaign, enrollLeads, setCampaignStatus } from "@/lib/outreach/campaigns";
import { approveMessage, draftStep, outboundMessageRef, sendMessageSimulated } from "@/lib/outreach/messages";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { CONSERVATIVE_DEFAULT_RULES, savePolicy } from "@/lib/outreach/policy";
import { FakeEmailProvider } from "@/lib/outreach/provider";
import { setKillSwitch, setSenderIdentity } from "@/lib/outreach/settings";
import { findSuppressions, liftSuppression } from "@/lib/outreach/suppression";
import { ingestInbound, matchInbound } from "@/lib/inbox/ingest";
import { FAKE_REPLIES, FakeInboundProvider, InboundRejected } from "@/lib/inbox/provider";
import {
  addConversationNote,
  classifyConversation,
  createConversationTask,
  discardDraft,
  InboxError,
  linkConversation,
  listConversations,
  matchCandidates,
  saveDraft,
  setArchived,
  setRead,
  setStatus,
  updateTask,
  viewCounts,
} from "@/lib/inbox/conversations";
import { conversationWorkspace } from "@/lib/inbox/timeline";
import { lead, makeUser, resetDb } from "./helpers";

let actorId: string;
const inbound = new FakeInboundProvider();
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
});

const SENDER = { senderName: "Sam Example", businessName: "Lumière Demo Ltd", postalAddress: "1 Example Street, Example Town, EX1 1EX", replyTo: "sam@lumiere.example" };

async function mkLead(name: string, email: string) {
  const slug = name.toLowerCase().replace(/[^a-z]+/g, "");
  const { business } = await createLead(prisma, {
    input: lead({ name, websiteUrl: `https://${slug}.example`, bookingPlatform: "Fresha" }),
    contacts: { emails: [{ value: email }] },
    source: { type: "MANUAL", sourceUrl: `https://directory.example/${slug}` },
    actorId,
  });
  await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "Fictional register check" }, actorId);
  return business;
}

let seq = 0;
/** A lead with one simulated sent message in an active campaign (step 2 drafted, waiting). */
async function sentTo(name = "Alpha Hair", email = "info@alphahair.example") {
  await savePolicy(prisma, { countryCode: "GB", scope: "DEMO", reviewed: true, rules: { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW" }, requireLegalBasis: false }, notes: "Fictional inbox test policy", actorId });
  await setSenderIdentity(prisma, SENDER, actorId);
  await setKillSwitch(prisma, false, actorId);
  const b = await mkLead(name, email);
  const c = await createCampaign(prisma, { name: `Inbox campaign ${++seq}`, countryCode: "GB" }, actorId, SAMPLE_STEPS);
  await enrollLeads(prisma, { campaignId: c.id, businessIds: [b.id], actorId });
  const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
  await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
  const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id, stepId: step1.id } });
  await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
  await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
  await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
  const provider = new FakeEmailProvider();
  const sent = await sendMessageSimulated(prisma, { messageId: m.id, actorId, provider });
  return { b, c, sent, messageId: provider.outbox[0].headers["Message-ID"] };
}

const reply = (over: Partial<Parameters<FakeInboundProvider["simulate"]>[0]> = {}) =>
  inbound.simulate({ from: "info@alphahair.example", to: SENDER.replyTo, subject: "Re: your note", body: FAKE_REPLIES.INTERESTED.body, ...over });

describe("ingestion and matching", () => {
  it("files a reply to our sent message under the right lead, campaign and message, labelled simulated", async () => {
    const { b, c, sent, messageId } = await sentTo();
    const r = await ingestInbound(prisma, reply({ inReplyTo: messageId }), { actorId });
    expect(r.duplicate).toBe(false);
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId } });
    expect(conv).toMatchObject({ businessId: b.id, campaignId: c.id, email: "info@alphahair.example", unread: true, status: "NEW", simulated: true });
    expect(r.message).toMatchObject({ matchMethod: "REFERENCE", relatedMessageId: sent.id, simulated: true });
    expect(await prisma.outreachEvent.count({ where: { conversationId: conv.id, type: "INBOUND_RECEIVED", simulated: true } })).toBe(1);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("REPLIED");
  });

  it("is idempotent: the same provider message id (or Message-ID) records nothing new", async () => {
    const { messageId } = await sentTo();
    const first = await ingestInbound(prisma, reply({ providerMessageId: "fake-dup-1", inReplyTo: messageId }), { actorId });
    const events = await prisma.outreachEvent.count();
    const again = await ingestInbound(prisma, reply({ providerMessageId: "fake-dup-1", inReplyTo: messageId }), { actorId });
    expect(again).toMatchObject({ duplicate: true, conversationId: first.conversationId });
    const sameRef = await ingestInbound(prisma, reply({ providerMessageId: "fake-dup-2", messageRef: first.message.messageRef }), { actorId });
    expect(sameRef.duplicate).toBe(true);
    // Simultaneous deliveries of one message: one is stored.
    const racing = await Promise.all([1, 2, 3].map(() => ingestInbound(prisma, reply({ providerMessageId: "fake-dup-3" }), { actorId })));
    expect(racing.filter((x) => !x.duplicate)).toHaveLength(1);
    expect(await prisma.inboundMessage.count()).toBe(2);
    expect(await prisma.outreachEvent.count()).toBeGreaterThan(events);
  });

  it("matches on the exact normalised sender address, ignoring case and spaces", async () => {
    const { b } = await sentTo();
    const r = await ingestInbound(prisma, reply({ from: "  INFO@AlphaHair.example " }), { actorId });
    expect(r.message.matchMethod).toBe("EMAIL");
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId } })).businessId).toBe(b.id);
  });

  it("puts an ambiguous sender in the unmatched queue, with candidates, and holds the address", async () => {
    await mkLead("Alpha Hair", "info@shared.example");
    await mkLead("Alpha Hair Studio", "info@shared.example");
    const r = await ingestInbound(prisma, reply({ from: "info@shared.example" }), { actorId });
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId } });
    expect(conv.businessId).toBeNull();
    expect(conv.unmatchedReason).toMatch(/2 leads use this address/);
    expect((await matchCandidates(prisma, conv.id)).map((x) => x.reason)).toEqual(["Has this exact email address", "Has this exact email address"]);
    expect((await findSuppressions(prisma, { email: "info@shared.example" })).map((s) => s.reason)).toEqual(["REPLIED"]);
  });

  it("never matches an unknown sender by business name; unknown senders are unmatched and held nowhere", async () => {
    await mkLead("Alpha Hair", "info@alphahair.example");
    const r = await ingestInbound(prisma, reply({ from: "owner@alpha-hair-salon.example", subject: "Alpha Hair here" }), { actorId });
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId } });
    expect(conv.businessId).toBeNull();
    expect(conv.unmatchedReason).toMatch(/Unknown sender/);
    expect(await prisma.suppressionEntry.count()).toBe(0);
    expect(await matchCandidates(prisma, conv.id)).toEqual([]);
  });

  it("refuses a reference that points at a message sent to someone else, and ignores unknown references", async () => {
    const { messageId } = await sentTo();
    const b2 = await mkLead("Beta Hair", "info@betahair.example");
    const conflict = await ingestInbound(prisma, reply({ from: "info@betahair.example", inReplyTo: messageId }), { actorId });
    const c1 = await prisma.conversation.findUniqueOrThrow({ where: { id: conflict.conversationId } });
    expect(c1.businessId).toBeNull();
    expect(c1.unmatchedReason).toMatch(/different address/);
    expect(b2.id).toBeTruthy();
    // A made-up reference falls back to the sender address.
    const unknownRef = await ingestInbound(prisma, reply({ inReplyTo: "<lge-msg-doesnotexist@outreach.lumiere-growth.invalid>" }), { actorId });
    expect(unknownRef.message.matchMethod).toBe("EMAIL");
    expect(unknownRef.message.matchDetail).toMatch(/reference not recognised/);
    expect(await matchInbound(prisma, { provider: "fake-inbound", from: "not an email", inReplyTo: null, references: [], threadRef: null })).toMatchObject({ method: "NONE" });
  });

  it("follows a thread only when it belongs to the sender", async () => {
    await sentTo();
    const first = await ingestInbound(prisma, reply({ threadRef: "thread-1" }), { actorId });
    const second = await ingestInbound(prisma, reply({ threadRef: "thread-1", inReplyTo: first.message.messageRef }), { actorId });
    expect(second.conversationId).toBe(first.conversationId);
    expect(second.message.matchMethod).toBe("THREAD");
    const intruder = await ingestInbound(prisma, reply({ from: "x@intruder.example", threadRef: "thread-1" }), { actorId });
    expect(intruder.conversationId).not.toBe(first.conversationId);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: intruder.conversationId } })).unmatchedReason).toMatch(/different address/);
  });

  it("rejects empty or broken messages", async () => {
    await expect(ingestInbound(prisma, { ...reply(), providerMessageId: " " }, { actorId })).rejects.toBeInstanceOf(InboundRejected);
    await expect(ingestInbound(prisma, { ...reply(), body: "   " }, { actorId })).rejects.toBeInstanceOf(InboundRejected);
    await expect(ingestInbound(prisma, { ...reply(), receivedAt: new Date("nope") }, { actorId })).rejects.toBeInstanceOf(InboundRejected);
  });
});

describe("reply holds across campaigns", () => {
  it("a reply stops every active campaign and pending follow-up for the lead; the hold is separate from unsubscribe", async () => {
    const { b, c, messageId } = await sentTo();
    const other = await createCampaign(prisma, { name: "Second campaign", countryCode: "GB" }, actorId, SAMPLE_STEPS);
    await enrollLeads(prisma, { campaignId: other.id, businessIds: [b.id], actorId });
    const s1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: other.id, position: 1 } });
    await draftStep(prisma, { campaignId: other.id, stepId: s1.id, actorId });
    expect(await prisma.outreachMessage.count({ where: { businessId: b.id, status: "DRAFT" } })).toBe(2); // step 2 of c + step 1 of other

    await ingestInbound(prisma, reply({ inReplyTo: messageId }), { actorId });
    expect(await prisma.campaignEnrollment.count({ where: { businessId: b.id, status: "ACTIVE" } })).toBe(0);
    expect(await prisma.outreachMessage.count({ where: { businessId: b.id, status: { in: ["DRAFT", "APPROVED"] } } })).toBe(0);
    const holds = await prisma.suppressionEntry.findMany({ where: { liftedAt: null } });
    expect(holds.map((h) => `${h.kind}:${h.reason}`).sort()).toEqual(["BUSINESS:REPLIED", "EMAIL:REPLIED"]);
    expect(await prisma.outreachEvent.count({ where: { campaignId: c.id, type: "REPLIED" } })).toBe(1);

    // Classification never lifts the hold.
    const conv = await prisma.conversation.findFirstOrThrow({ where: { businessId: b.id } });
    await classifyConversation(prisma, { conversationId: conv.id, category: "INTERESTED", actorId });
    expect(await findSuppressions(prisma, { email: "info@alphahair.example", businessId: b.id })).toHaveLength(2);
    // Only an explicit, audited lift does.
    for (const h of holds) await liftSuppression(prisma, { id: h.id, reason: "Agreed to send details by email", actorId });
    expect(await prisma.auditLog.count({ where: { action: "suppression.lift" } })).toBe(2);
  });
});

describe("classification", () => {
  async function conversation(category?: keyof typeof FAKE_REPLIES) {
    const ctx = await sentTo();
    const r = await ingestInbound(prisma, reply({ inReplyTo: ctx.messageId, body: FAKE_REPLIES[category ?? "OTHER"].body }), { actorId });
    return { ...ctx, convId: r.conversationId };
  }

  it("Interested: the lead becomes Interested, a next action is suggested, a task is created only on request", async () => {
    const { b, convId } = await conversation("INTERESTED");
    await classifyConversation(prisma, { conversationId: convId, category: "INTERESTED", actorId });
    const c = await prisma.conversation.findUniqueOrThrow({ where: { id: convId } });
    expect(c).toMatchObject({ classification: "INTERESTED", status: "NEEDS_REPLY" });
    expect(c.suggestedAction).toMatch(/demo call/);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("INTERESTED");
    expect(await prisma.reminder.count()).toBe(0);
    const t = await createConversationTask(prisma, { conversationId: convId, input: { title: c.suggestedAction!, dueAt: new Date(Date.now() + 86_400_000), priority: "HIGH" }, actorId });
    expect(t).toMatchObject({ businessId: b.id, conversationId: convId, priority: "HIGH", status: "OPEN" });
    expect((await prisma.inboundMessage.findFirstOrThrow({ where: { conversationId: convId } })).classification).toBe("INTERESTED");
  });

  it("Question: needs a reply, and an internal draft can be written", async () => {
    const { convId } = await conversation("QUESTION");
    await classifyConversation(prisma, { conversationId: convId, category: "QUESTION", actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: convId } })).status).toBe("NEEDS_REPLY");
  });

  it("Objection: the objection must be recorded", async () => {
    const { convId } = await conversation("OBJECTION");
    await expect(classifyConversation(prisma, { conversationId: convId, category: "OBJECTION", actorId })).rejects.toBeInstanceOf(InboxError);
    await classifyConversation(prisma, { conversationId: convId, category: "OBJECTION", note: "Worried clients dislike automated calls", actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: convId } })).classificationNote).toBe("Worried clients dislike automated calls");
  });

  it("Not interested stops follow-ups and records the reason, but is NOT an unsubscribe", async () => {
    const { b, convId } = await conversation("NOT_INTERESTED");
    await classifyConversation(prisma, { conversationId: convId, category: "NOT_INTERESTED", note: "Happy with current setup", actorId });
    expect(await prisma.suppressionEntry.count({ where: { reason: "UNSUBSCRIBED" } })).toBe(0);
    expect(await prisma.campaignEnrollment.count({ where: { businessId: b.id, status: "ACTIVE" } })).toBe(0);
    const biz = await prisma.business.findUniqueOrThrow({ where: { id: b.id } });
    expect(biz.stage).toBe("LOST");
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: convId } })).status).toBe("CLOSED");
  });

  it("Unsubscribe applies the permanent suppression, stops everything and is recorded append-only", async () => {
    const { b, convId } = await conversation("UNSUBSCRIBE");
    await classifyConversation(prisma, { conversationId: convId, category: "UNSUBSCRIBE", actorId });
    const sup = await findSuppressions(prisma, { email: "info@alphahair.example" });
    expect(sup.map((s) => s.reason)).toContain("UNSUBSCRIBED");
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("SUPPRESSED");
    const ev = await prisma.outreachEvent.findFirstOrThrow({ where: { type: "UNSUBSCRIBED", conversationId: convId } });
    await expect(prisma.outreachEvent.delete({ where: { id: ev.id } })).rejects.toThrow(/append-only/);
    // Re-classifying never lifts it, and no campaign can bypass it.
    await classifyConversation(prisma, { conversationId: convId, category: "INTERESTED", actorId });
    expect((await findSuppressions(prisma, { email: "info@alphahair.example" })).map((s) => s.reason)).toContain("UNSUBSCRIBED");
    const unsub = (await prisma.suppressionEntry.findFirstOrThrow({ where: { reason: "UNSUBSCRIBED" } })).id;
    await expect(liftSuppression(prisma, { id: unsub, reason: "Trying to lift it", actorId })).rejects.toThrow(/permanent/);
    const later = await createCampaign(prisma, { name: "Later campaign", countryCode: "GB" }, actorId, SAMPLE_STEPS);
    await enrollLeads(prisma, { campaignId: later.id, businessIds: [b.id], actorId });
    expect((await prisma.campaignEnrollment.findFirstOrThrow({ where: { campaignId: later.id } })).eligibility).toBe("BLOCKED");
  });

  it("Out of office waits and sends nothing; a reminder is created only by hand", async () => {
    const { convId } = await conversation("OUT_OF_OFFICE");
    const outboxBefore = await prisma.outreachMessage.count({ where: { status: "SENT" } });
    await classifyConversation(prisma, { conversationId: convId, category: "OUT_OF_OFFICE", note: "Back on 7 December", actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: convId } })).status).toBe("WAITING");
    expect(await prisma.outreachMessage.count({ where: { status: "SENT" } })).toBe(outboxBefore);
    expect(await prisma.reminder.count()).toBe(0);
  });

  it("Other leaves the conversation for review; categories that change the pipeline need a linked lead", async () => {
    const { convId } = await conversation("OTHER");
    await classifyConversation(prisma, { conversationId: convId, category: "OTHER", actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: convId } })).status).toBe("NEW");
    const unknown = await ingestInbound(prisma, reply({ from: "who@unknown.example" }), { actorId });
    await expect(classifyConversation(prisma, { conversationId: unknown.conversationId, category: "INTERESTED", actorId })).rejects.toThrow(/Link this conversation/);
    // An unmatched sender asking to unsubscribe is still suppressed (address only).
    await classifyConversation(prisma, { conversationId: unknown.conversationId, category: "UNSUBSCRIBE", actorId });
    expect((await findSuppressions(prisma, { email: "who@unknown.example" })).map((s) => s.reason)).toEqual(["UNSUBSCRIBED"]);
  });
});

describe("manual linking", () => {
  it("links an unmatched conversation to a chosen lead, audited, placing the reply hold", async () => {
    const a = await mkLead("Alpha Hair", "info@shared.example");
    const b = await mkLead("Alpha Hair Studio", "info@shared.example");
    const r = await ingestInbound(prisma, reply({ from: "info@shared.example" }), { actorId });
    const contactOfB = await prisma.contact.findFirstOrThrow({ where: { businessId: b.id, type: "EMAIL" } });
    await expect(linkConversation(prisma, { conversationId: r.conversationId, businessId: a.id, contactId: contactOfB.id, actorId })).rejects.toThrow(/doesn't belong/);
    await linkConversation(prisma, { conversationId: r.conversationId, businessId: b.id, contactId: contactOfB.id, actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId } })).businessId).toBe(b.id);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "inbox.conversation_linked" } });
    expect(log.data).toMatchObject({ businessId: b.id, candidates: expect.any(Array) });
    expect(await findSuppressions(prisma, { email: "info@shared.example", businessId: b.id })).toHaveLength(2);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("REPLIED");
    // No contact was created and no lead merged.
    expect(await prisma.contact.count({ where: { type: "EMAIL" } })).toBe(2);
    expect(await prisma.business.count({ where: { mergedIntoId: { not: null } } })).toBe(0);
    await expect(linkConversation(prisma, { conversationId: r.conversationId, businessId: a.id, actorId })).rejects.toThrow(/already linked/);
  });
});

describe("inbox views, read state, archive and ordering", () => {
  it("lists, filters, searches and sorts conversations", async () => {
    const { b, c, messageId } = await sentTo();
    const t0 = new Date("2026-11-20T10:00:00Z");
    const first = await ingestInbound(prisma, reply({ inReplyTo: messageId, receivedAt: t0, body: "Pricing question about Saturdays" }), { actorId });
    const second = await ingestInbound(prisma, reply({ from: "who@unknown.example", receivedAt: new Date("2026-11-21T10:00:00Z"), body: "Hello there" }), { actorId });
    const all = await listConversations(prisma, { view: "all", sort: "newest" });
    expect(all.map((x) => x.id)).toEqual([second.conversationId, first.conversationId]);
    expect((await listConversations(prisma, { view: "all", sort: "oldest" })).map((x) => x.id)).toEqual([first.conversationId, second.conversationId]);
    expect((await listConversations(prisma, { view: "unmatched", sort: "newest" })).map((x) => x.id)).toEqual([second.conversationId]);
    expect((await listConversations(prisma, { view: "all", q: "saturdays", sort: "newest" })).map((x) => x.id)).toEqual([first.conversationId]);
    expect((await listConversations(prisma, { view: "all", q: "alpha hair", sort: "newest" })).map((x) => x.id)).toEqual([first.conversationId]);
    expect((await listConversations(prisma, { view: "all", campaignId: c.id, sort: "newest" })).map((x) => x.id)).toEqual([first.conversationId]);

    await setRead(prisma, { conversationId: first.conversationId, read: true, actorId });
    expect((await listConversations(prisma, { view: "unread", sort: "newest" })).map((x) => x.id)).toEqual([second.conversationId]);
    await setRead(prisma, { conversationId: first.conversationId, read: false, actorId });
    expect((await viewCounts(prisma)).unread).toBe(2);

    await setArchived(prisma, { conversationId: first.conversationId, archived: true, actorId });
    expect((await listConversations(prisma, { view: "all", sort: "newest" })).map((x) => x.id)).toEqual([second.conversationId]);
    expect((await listConversations(prisma, { view: "archived", sort: "newest" })).map((x) => x.id)).toEqual([first.conversationId]);
    await setArchived(prisma, { conversationId: first.conversationId, archived: false, actorId });

    await setStatus(prisma, { conversationId: first.conversationId, status: "NEEDS_REPLY", actorId });
    expect((await listConversations(prisma, { view: "needs_reply", sort: "newest" })).map((x) => x.id)).toEqual([first.conversationId]);

    // A new message reopens an archived conversation.
    await setArchived(prisma, { conversationId: first.conversationId, archived: true, actorId });
    await ingestInbound(prisma, reply({ inReplyTo: messageId, body: "One more thing" }), { actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: first.conversationId } })).archivedAt).toBeNull();
    expect(b.id).toBeTruthy();
  });

  it("the workspace timeline shows the simulated outbound message, the reply and notes in order", async () => {
    const { messageId } = await sentTo();
    const r = await ingestInbound(prisma, reply({ inReplyTo: messageId }), { actorId });
    await addConversationNote(prisma, { conversationId: r.conversationId, body: "Call them on Tuesday", actorId });
    const ws = (await conversationWorkspace(prisma, r.conversationId))!;
    const kinds = ws.items.filter((i) => i.kind !== "event").map((i) => i.kind);
    expect(kinds).toEqual(["outbound", "inbound", "note"]);
    expect(ws.items.filter((i) => i.kind === "outbound" || i.kind === "inbound").every((i) => (i as { simulated: boolean }).simulated)).toBe(true);
    expect(await prisma.note.count({ where: { conversationId: r.conversationId } })).toBe(1);
  });
});

describe("drafts", () => {
  it("creates, edits and discards drafts; a draft never becomes a sent message", async () => {
    const { messageId } = await sentTo();
    const r = await ingestInbound(prisma, reply({ inReplyTo: messageId }), { actorId });
    const sentBefore = await prisma.outreachMessage.count();
    const d = await saveDraft(prisma, { conversationId: r.conversationId, subject: "Re: your note", body: "Thanks! How about Tuesday?", inReplyToId: r.message.id, actorId });
    const edited = await saveDraft(prisma, { conversationId: r.conversationId, draftId: d.id, subject: "Re: your note", body: "Thanks! How about Wednesday?", actorId });
    expect(edited.body).toBe("Thanks! How about Wednesday?");
    expect(edited.status).toBe("DRAFT");
    await discardDraft(prisma, { draftId: d.id, actorId });
    await expect(saveDraft(prisma, { conversationId: r.conversationId, draftId: d.id, subject: "x", body: "y", actorId })).rejects.toThrow(/discarded/);
    await expect(discardDraft(prisma, { draftId: d.id, actorId })).rejects.toBeInstanceOf(InboxError);
    expect(await prisma.outreachMessage.count()).toBe(sentBefore);
    // A draft can't be attached to another conversation's message.
    const other = await ingestInbound(prisma, reply({ from: "who@unknown.example" }), { actorId });
    await expect(saveDraft(prisma, { conversationId: other.conversationId, subject: "x", body: "y", inReplyToId: r.message.id, actorId })).rejects.toThrow(/isn't part/);
  });
});

describe("follow-up tasks", () => {
  it("creates, edits and completes tasks tied to the lead and the conversation; overdue is by due date", async () => {
    const { b, messageId } = await sentTo();
    const r = await ingestInbound(prisma, reply({ inReplyTo: messageId }), { actorId });
    const past = new Date(Date.now() - 2 * 86_400_000);
    const t = await createConversationTask(prisma, { conversationId: r.conversationId, input: { title: "Prepare pricing answer", dueAt: past }, actorId });
    expect(t).toMatchObject({ businessId: b.id, conversationId: r.conversationId, priority: "NORMAL" });
    expect(await prisma.reminder.count({ where: { status: "OPEN", dueAt: { lte: new Date() } } })).toBe(1);
    await updateTask(prisma, { taskId: t.id, input: { title: "Prepare pricing answer (v2)", dueAt: new Date(Date.now() + 86_400_000), priority: "HIGH" }, actorId });
    expect(await prisma.reminder.count({ where: { status: "OPEN", dueAt: { lte: new Date() } } })).toBe(0);
    await resolveReminder(prisma, t.id, "DONE", actorId);
    const done = await prisma.reminder.findUniqueOrThrow({ where: { id: t.id } });
    expect(done.status).toBe("DONE");
    expect(done.completedAt).toBeInstanceOf(Date);
    await expect(updateTask(prisma, { taskId: t.id, input: { title: "Edit after done", dueAt: new Date() }, actorId })).rejects.toBeInstanceOf(InboxError);
    // Unmatched conversations can't carry tasks (they need a lead).
    const unknown = await ingestInbound(prisma, reply({ from: "who@unknown.example" }), { actorId });
    await expect(createConversationTask(prisma, { conversationId: unknown.conversationId, input: { title: "x task", dueAt: new Date() }, actorId })).rejects.toThrow(/Link/);
  });
});

describe("history and safety", () => {
  it("inbound messages are unchangeable and can't be deleted; only the classification can be set", async () => {
    const { messageId } = await sentTo();
    const r = await ingestInbound(prisma, reply({ inReplyTo: messageId }), { actorId });
    await expect(prisma.inboundMessage.update({ where: { id: r.message.id }, data: { body: "rewritten" } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.inboundMessage.update({ where: { id: r.message.id }, data: { fromEmail: "x@y.example" } })).rejects.toThrow(/cannot be changed/);
    await expect(prisma.inboundMessage.delete({ where: { id: r.message.id } })).rejects.toThrow(/cannot be deleted/);
    await expect(prisma.inboundMessage.update({ where: { id: r.message.id }, data: { classification: "QUESTION" } })).resolves.toBeTruthy();
    await expect(prisma.conversation.delete({ where: { id: r.conversationId } })).rejects.toThrow(); // messages and events keep it
  });

  it("ingesting a reply never sends anything", async () => {
    const { messageId } = await sentTo();
    const sent = await prisma.outreachMessage.count({ where: { status: { in: ["SENT", "SENDING"] } } });
    for (const k of Object.keys(FAKE_REPLIES) as (keyof typeof FAKE_REPLIES)[]) {
      const r = await ingestInbound(prisma, reply({ inReplyTo: messageId, body: FAKE_REPLIES[k].body }), { actorId });
      await classifyConversation(prisma, { conversationId: r.conversationId, category: k, note: "fictional note", actorId });
    }
    expect(await prisma.outreachMessage.count({ where: { status: { in: ["SENT", "SENDING"] } } })).toBe(sent);
  });

  it("the outbound Message-ID is our own reference format", async () => {
    const { sent, messageId } = await sentTo();
    expect(messageId).toBe(outboundMessageRef(`lge-msg-${sent.id}`));
  });
});
