// Phase 4 hardening (acceptance audit): one regression block per issue, against a real database.
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createLead, mergeLeads, verifyLegalStatus } from "@/lib/leads/service";
import { resolveReminder } from "@/lib/reminders";
import { createCampaign, enrollLeads, OutreachError, setCampaignStatus } from "@/lib/outreach/campaigns";
import { assessLead } from "@/lib/outreach/eligibility";
import { approveMessage, draftStep, sendMessageSimulated, simulateEvent } from "@/lib/outreach/messages";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { CONSERVATIVE_DEFAULT_RULES, savePolicy } from "@/lib/outreach/policy";
import { FakeEmailProvider } from "@/lib/outreach/provider";
import { setKillSwitch, setSenderIdentity } from "@/lib/outreach/settings";
import { findSuppressions } from "@/lib/outreach/suppression";
import { ingestInbound } from "@/lib/inbox/ingest";
import { FakeInboundProvider, InboundRejected } from "@/lib/inbox/provider";
import {
  addConversationNote,
  classifyConversation,
  createConversationTask,
  InboxError,
  linkConversation,
  listConversations,
  setStatus,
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
    input: lead({ name, websiteUrl: `https://${slug}.example` }),
    contacts: { emails: [{ value: email }] },
    source: { type: "MANUAL", sourceUrl: `https://directory.example/${slug}` },
    actorId,
  });
  await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "Fictional register check" }, actorId);
  return business;
}

let n = 0;
async function sentTo(name = "Alpha Hair", email = "info@alphahair.example") {
  await savePolicy(prisma, { countryCode: "GB", scope: "DEMO", reviewed: true, rules: { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW" }, requireLegalBasis: false }, notes: "Fictional hardening policy", actorId });
  await setSenderIdentity(prisma, SENDER, actorId);
  await setKillSwitch(prisma, false, actorId);
  const b = await mkLead(name, email);
  const c = await createCampaign(prisma, { name: `Hardening ${++n}`, countryCode: "GB" }, actorId, SAMPLE_STEPS);
  await enrollLeads(prisma, { campaignId: c.id, businessIds: [b.id], actorId });
  const s1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
  await draftStep(prisma, { campaignId: c.id, stepId: s1.id, actorId });
  const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
  await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
  await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
  await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
  const p = new FakeEmailProvider();
  const sent = await sendMessageSimulated(prisma, { messageId: m.id, actorId, provider: p });
  return { b, c, sent, ref: p.outbox[0].headers["Message-ID"] };
}
const reply = (from: string, over: Partial<Parameters<FakeInboundProvider["simulate"]>[0]> = {}) =>
  inbound.simulate({ from, to: SENDER.replyTo, subject: "Re: your note", body: "Sounds good", ...over });

async function conversationFor(email = "info@alphahair.example") {
  const ctx = await sentTo("Alpha Hair", email);
  const r = await ingestInbound(prisma, reply(email, { inReplyTo: ctx.ref }), { actorId });
  return { ...ctx, convId: r.conversationId };
}

describe("issue 1: a new message after classification needs another look", () => {
  it("marks the classification stale, moves it to Needs review and out of the category view, until classified again", async () => {
    const { convId, ref } = await conversationFor();
    await classifyConversation(prisma, { conversationId: convId, category: "INTERESTED", actorId });
    expect((await listConversations(prisma, { view: "interested", sort: "newest" })).map((x) => x.id)).toEqual([convId]);
    await ingestInbound(prisma, reply("info@alphahair.example", { inReplyTo: ref, body: "Actually, please stop emailing me." }), { actorId });
    const c = await prisma.conversation.findUniqueOrThrow({ where: { id: convId } });
    expect(c).toMatchObject({ classification: "INTERESTED", classificationStale: true, status: "NEEDS_REPLY" });
    expect(await listConversations(prisma, { view: "interested", sort: "newest" })).toEqual([]);
    expect((await listConversations(prisma, { view: "needs_review", sort: "newest" })).map((x) => x.id)).toEqual([convId]);
    await classifyConversation(prisma, { conversationId: convId, category: "UNSUBSCRIBE", actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: convId } })).classificationStale).toBe(false);
  });
});

describe("issues 2 and 10: an opted-out person is never presented as a prospect", () => {
  it("Unsubscribe → Interested keeps the suppression, stays Closed with no suggestion, stays in Unsubscribed, and refuses tasks and Needs reply", async () => {
    const { b, convId } = await conversationFor();
    await classifyConversation(prisma, { conversationId: convId, category: "UNSUBSCRIBE", actorId });
    const r = await classifyConversation(prisma, { conversationId: convId, category: "INTERESTED", actorId });
    expect(r.optedOut).toBe(true);
    const c = await prisma.conversation.findUniqueOrThrow({ where: { id: convId } });
    expect(c).toMatchObject({ classification: "INTERESTED", status: "CLOSED", suggestedAction: null });
    expect((await findSuppressions(prisma, { email: c.email })).map((s) => s.reason)).toContain("UNSUBSCRIBED");
    expect((await listConversations(prisma, { view: "unsubscribed", sort: "newest" })).map((x) => x.id)).toEqual([convId]);
    expect(await listConversations(prisma, { view: "interested", sort: "newest" })).toEqual([]);
    expect((await viewCounts(prisma)).needs_reply).toBe(0);
    await expect(createConversationTask(prisma, { conversationId: convId, input: { title: "Follow up", dueAt: new Date() }, actorId })).rejects.toThrow(/opted out/);
    await expect(setStatus(prisma, { conversationId: convId, status: "NEEDS_REPLY", actorId })).rejects.toThrow(/opted out/);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("SUPPRESSED");
  });

  it("an unsubscribe through the email link (no classification) also counts as opted out in the inbox", async () => {
    const { convId, sent } = await conversationFor();
    await simulateEvent(prisma, { messageId: sent.id, type: "UNSUBSCRIBED", actorId });
    expect((await listConversations(prisma, { view: "unsubscribed", sort: "newest" })).map((x) => x.id)).toEqual([convId]);
  });
});

describe("issue 3: merged leads", () => {
  it("a reply to a message sent before a merge is filed under the surviving lead, which gets the hold", async () => {
    const { b, ref } = await sentTo();
    const survivor = await mkLead("Alpha Hair Studio", "bookings@alphahair.example");
    await mergeLeads(prisma, { survivorId: survivor.id, loserId: b.id, actorId });
    const r = await ingestInbound(prisma, reply("info@alphahair.example", { inReplyTo: ref }), { actorId });
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId } })).businessId).toBe(survivor.id);
    expect(r.message.matchDetail).toMatch(/merged/);
    expect((await findSuppressions(prisma, { businessId: survivor.id })).map((s) => s.reason)).toEqual(["REPLIED"]);
    // The timeline still shows the message we sent before the merge.
    const ws = (await conversationWorkspace(prisma, r.conversationId))!;
    expect(ws.items.some((i) => i.kind === "outbound")).toBe(true);
  });

  it("merging moves conversations with their notes and tasks, and carries the holds over", async () => {
    const { b, convId } = await conversationFor();
    await createConversationTask(prisma, { conversationId: convId, input: { title: "Call them", dueAt: new Date(Date.now() + 86_400_000) }, actorId });
    await addConversationNote(prisma, { conversationId: convId, body: "Nice owner", actorId });
    const survivor = await mkLead("Alpha Hair Studio", "bookings@alphahair.example");
    await mergeLeads(prisma, { survivorId: survivor.id, loserId: b.id, actorId });
    const c = await prisma.conversation.findUniqueOrThrow({ where: { id: convId } });
    expect(c.businessId).toBe(survivor.id);
    expect((await prisma.reminder.findFirstOrThrow({ where: { conversationId: convId } })).businessId).toBe(survivor.id);
    expect((await prisma.note.findFirstOrThrow({ where: { conversationId: convId } })).businessId).toBe(survivor.id);
    expect((await findSuppressions(prisma, { businessId: survivor.id })).map((s) => s.reason)).toEqual(["REPLIED"]);
    expect(await prisma.auditLog.count({ where: { action: "suppression.add", entityType: "SuppressionEntry" } })).toBeGreaterThan(0);
  });

  it("when both leads have a conversation with the same address, the merged one is folded in", async () => {
    const a = await mkLead("Alpha Hair", "info@shared.example");
    const b = await mkLead("Alpha Hair Studio", "info@shared.example");
    const first = await ingestInbound(prisma, reply("info@shared.example"), { actorId }); // ambiguous → unmatched
    await linkConversation(prisma, { conversationId: first.conversationId, businessId: a.id, actorId });
    const second = await ingestInbound(prisma, reply("info@shared.example", { body: "Second message" }), { actorId });
    await linkConversation(prisma, { conversationId: second.conversationId, businessId: b.id, actorId });
    await classifyConversation(prisma, { conversationId: second.conversationId, category: "QUESTION", actorId });
    await mergeLeads(prisma, { survivorId: b.id, loserId: a.id, actorId });
    const folded = await prisma.conversation.findUniqueOrThrow({ where: { id: first.conversationId } });
    expect(folded).toMatchObject({ mergedIntoId: second.conversationId });
    expect(folded.archivedAt).not.toBeNull();
    expect(await prisma.inboundMessage.count({ where: { conversationId: second.conversationId } })).toBe(2);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: second.conversationId } })).classificationStale).toBe(true);
    expect((await listConversations(prisma, { view: "all", sort: "newest" })).map((x) => x.id)).toEqual([second.conversationId]);
  });
});

describe("issues 4 and 8: Message-ID duplicates", () => {
  it("concurrent deliveries with one Message-ID and different provider ids store one message", async () => {
    await sentTo();
    const rs = await Promise.all(["a", "b", "c", "d"].map((x) => ingestInbound(prisma, reply("info@alphahair.example", { providerMessageId: `p-${x}`, messageRef: "<same-ref@x.example>" }), { actorId })));
    expect(rs.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(await prisma.inboundMessage.count()).toBe(1);
  });

  it("brackets and case don't hide a duplicate, and the database refuses one", async () => {
    await sentTo();
    const first = await ingestInbound(prisma, reply("info@alphahair.example", { providerMessageId: "v1", messageRef: "<Variant@X.example>" }), { actorId });
    const again = await ingestInbound(prisma, reply("info@alphahair.example", { providerMessageId: "v2", messageRef: "variant@x.example" }), { actorId });
    expect(again).toMatchObject({ duplicate: true, conversationId: first.conversationId });
    await expect(
      prisma.inboundMessage.create({
        data: { ...first.message, id: undefined, providerMessageId: "v3", createdAt: undefined, messageRefKey: "variant@x.example" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });
});

describe("issue 5: reclassification keeps the lead and tasks consistent", () => {
  it("Not interested → Interested brings the lead back from Lost; → Question brings it to Replied", async () => {
    const { b, convId } = await conversationFor();
    await classifyConversation(prisma, { conversationId: convId, category: "NOT_INTERESTED", actorId });
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("LOST");
    await classifyConversation(prisma, { conversationId: convId, category: "INTERESTED", actorId });
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("INTERESTED");
    await classifyConversation(prisma, { conversationId: convId, category: "NOT_INTERESTED", actorId });
    await classifyConversation(prisma, { conversationId: convId, category: "QUESTION", actorId });
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("REPLIED");
  });

  it("Interested → Not interested cancels the open follow-up task; Interested → Question keeps it", async () => {
    const { convId } = await conversationFor();
    await classifyConversation(prisma, { conversationId: convId, category: "INTERESTED", actorId });
    const t = await createConversationTask(prisma, { conversationId: convId, input: { title: "Follow up with the interested salon", dueAt: new Date() }, actorId });
    await classifyConversation(prisma, { conversationId: convId, category: "QUESTION", actorId });
    expect((await prisma.reminder.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("OPEN");
    const r = await classifyConversation(prisma, { conversationId: convId, category: "NOT_INTERESTED", actorId });
    expect(r.cancelledTasks).toBe(1);
    expect((await prisma.reminder.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("CANCELLED");
  });

  it("Out of office → Interested and every reclassification keep the hold and all history", async () => {
    const { b, convId } = await conversationFor();
    for (const k of ["OUT_OF_OFFICE", "INTERESTED", "QUESTION", "OBJECTION"] as const) {
      await classifyConversation(prisma, { conversationId: convId, category: k, note: k === "OBJECTION" ? "Price" : null, actorId });
    }
    expect((await prisma.business.findUniqueOrThrow({ where: { id: b.id } })).stage).toBe("INTERESTED");
    expect(await findSuppressions(prisma, { email: "info@alphahair.example", businessId: b.id })).toHaveLength(2);
    expect(await prisma.outreachEvent.count({ where: { conversationId: convId, type: "CLASSIFIED" } })).toBe(4);
    expect(await prisma.auditLog.count({ where: { action: "inbox.classify", entityId: convId } })).toBe(4);
  });

  it("completing or cancelling a task never changes eligibility", async () => {
    const { b, convId } = await conversationFor();
    const before = (await assessLead(prisma, { businessId: b.id, campaignCountry: "GB" })).decision;
    const t = await createConversationTask(prisma, { conversationId: convId, input: { title: "task one", dueAt: new Date() }, actorId });
    await resolveReminder(prisma, t.id, "DONE", actorId);
    const t2 = await createConversationTask(prisma, { conversationId: convId, input: { title: "task two", dueAt: new Date() }, actorId });
    await resolveReminder(prisma, t2.id, "CANCELLED", actorId);
    expect((await assessLead(prisma, { businessId: b.id, campaignCountry: "GB" })).decision).toBe(before);
    expect(before).toBe("BLOCKED"); // the reply hold
  });
});

describe("issue 6: manual linking", () => {
  it("refuses a contact whose address differs from the sender; any lead can be chosen, audited as such", async () => {
    const unrelated = await mkLead("Unrelated Salon", "info@unrelated.example");
    const contact = await prisma.contact.findFirstOrThrow({ where: { businessId: unrelated.id, type: "EMAIL" } });
    const r = await ingestInbound(prisma, reply("stranger@nowhere.example"), { actorId });
    await addConversationNote(prisma, { conversationId: r.conversationId, body: "Says they own a salon in Leeds", actorId });
    await expect(linkConversation(prisma, { conversationId: r.conversationId, businessId: unrelated.id, contactId: contact.id, actorId })).rejects.toThrow(/different address/);
    await linkConversation(prisma, { conversationId: r.conversationId, businessId: unrelated.id, actorId });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "inbox.conversation_linked" } });
    expect(log.data).toMatchObject({ wasSuggestedCandidate: false, businessId: unrelated.id });
    // The note written while unmatched moves to the lead.
    expect((await prisma.note.findFirstOrThrow({ where: { conversationId: r.conversationId } })).businessId).toBe(unrelated.id);
  });
});

describe("issue 7: simulated replies always go through the inbox", () => {
  it("the delivery-event shortcut refuses REPLIED", async () => {
    const { sent } = await sentTo();
    await expect(simulateEvent(prisma, { messageId: sent.id, type: "REPLIED", actorId })).rejects.toBeInstanceOf(OutreachError);
    expect(await prisma.suppressionEntry.count({ where: { reason: "REPLIED" } })).toBe(0);
  });
});

describe("issue 9: received times", () => {
  it("refuses a received time in the future", async () => {
    await sentTo();
    await expect(ingestInbound(prisma, reply("info@alphahair.example", { receivedAt: new Date(Date.now() + 86_400_000) }), { actorId })).rejects.toBeInstanceOf(InboundRejected);
    await expect(ingestInbound(prisma, reply("info@alphahair.example", { receivedAt: new Date(Date.now() + 60_000) }), { actorId })).resolves.toBeTruthy(); // small clock skew is fine
  });
});

describe("issue 11: unmatched conversations", () => {
  it("take notes (no lead yet) but not tasks", async () => {
    const r = await ingestInbound(prisma, reply("who@unknown.example"), { actorId });
    const note = await addConversationNote(prisma, { conversationId: r.conversationId, body: "Unknown sender, check later", actorId });
    expect(note.businessId).toBeNull();
    await expect(createConversationTask(prisma, { conversationId: r.conversationId, input: { title: "x task", dueAt: new Date() }, actorId })).rejects.toBeInstanceOf(InboxError);
  });
});
