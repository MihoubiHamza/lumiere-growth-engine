import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createLead, verifyLegalStatus, addContact } from "@/lib/leads/service";
import {
  addStep,
  createCampaign,
  deleteStep,
  duplicateCampaign,
  enrollLeads,
  excludeEnrollment,
  moveStep,
  OutreachError,
  recordContactReview,
  setCampaignStatus,
  updateStep,
} from "@/lib/outreach/campaigns";
import {
  approveMessage,
  draftStep,
  editMessage,
  refreshDrafts,
  rejectMessage,
  handleProviderEvent,
  sendMessageSimulated,
  simulateEvent,
  unsubscribeByMessage,
  composeText,
  moveToStage,
  recordManualSend,
} from "@/lib/outreach/messages";
import { REAL_DATA_CONFIRMATION, REAL_DATA_ENV_KEY, REAL_DATA_ENV_VALUE, setRealDataSetting } from "@/lib/real-data-gate";
import { assessLead } from "@/lib/outreach/eligibility";
import { CONSERVATIVE_DEFAULT_RULES, getPolicy, savePolicy } from "@/lib/outreach/policy";
import { FakeEmailProvider, getEmailProvider } from "@/lib/outreach/provider";
import { killSwitchEngaged, setKillSwitch, setSenderIdentity } from "@/lib/outreach/settings";
import { addSuppression, findSuppressions, liftSuppression, lockSuppressions } from "@/lib/outreach/suppression";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { lead, makeUser, resetDb } from "./helpers";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
});

const SENDER = { senderName: "Sam Example", businessName: "Lumière Demo Ltd", postalAddress: "1 Example Street, Example Town, EX1 1EX", replyTo: "sam@lumiere.example" };

/** A reviewed demo policy that allows verified companies' generic addresses without per-contact review. */
async function demoPolicy(over: Partial<typeof CONSERVATIVE_DEFAULT_RULES> = {}) {
  return savePolicy(prisma, {
    countryCode: "GB",
    scope: "DEMO",
    reviewed: true,
    rules: { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW" }, requireLegalBasis: false, ...over },
    notes: "Fictional demo policy for tests",
    actorId,
  });
}

async function companyLead(name: string, email: string, opts: { verify?: boolean; legalForm?: "LIMITED_COMPANY" | "SOLE_TRADER" } = {}) {
  const slug = name.toLowerCase().replace(/[^a-z]+/g, "");
  const { business } = await createLead(prisma, {
    input: lead({ name, websiteUrl: `https://${slug}.example`, bookingPlatform: "Fresha" }),
    contacts: { emails: [{ value: email }] },
    source: { type: "MANUAL", sourceUrl: `https://directory.example/${slug}` },
    actorId,
  });
  if (opts.verify !== false) await verifyLegalStatus(prisma, business.id, { legalForm: opts.legalForm ?? "LIMITED_COMPANY", note: "Fictional register check" }, actorId);
  return business;
}

/** A reviewed LIVE policy for GB (used for real records). */
async function livePolicy() {
  return savePolicy(prisma, {
    countryCode: "GB",
    scope: "LIVE",
    reviewed: true,
    rules: { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW" }, requireLegalBasis: false },
    notes: "Owner-reviewed live policy for tests",
    actorId,
  });
}

/** Opens the real-data gate (both keys) for the duration of fn, then closes it. */
async function withRealData(fn: () => Promise<void>) {
  process.env[REAL_DATA_ENV_KEY] = REAL_DATA_ENV_VALUE;
  try {
    await setRealDataSetting(prisma, { on: true, confirmation: REAL_DATA_CONFIRMATION, actorId });
    await fn();
  } finally {
    delete process.env[REAL_DATA_ENV_KEY];
  }
}

async function readyCampaign() {
  return createCampaign(prisma, { name: "Manchester salons", countryCode: "GB" }, actorId, SAMPLE_STEPS);
}

describe("campaigns and the sequence builder", () => {
  it("creates, edits, reorders, deletes and duplicates steps", async () => {
    const c = await createCampaign(prisma, { name: "Test" }, actorId);
    const s1 = await addStep(prisma, c.id, { name: "Intro", delayDays: 5, subject: "Hello {{business_name}}", body: "Body text that is long enough." }, actorId);
    const s2 = await addStep(prisma, c.id, { name: "Follow-up", delayDays: 3, subject: "Again", body: "Second body text long enough here." }, actorId);
    expect(s1.delayDays).toBe(0); // the first step never waits
    await updateStep(prisma, s2.id, { name: "Follow-up 1", delayDays: 4, subject: "Again!", body: "Second body text long enough here." }, actorId);
    await moveStep(prisma, s2.id, "up", actorId);
    const steps = await prisma.sequenceStep.findMany({ where: { campaignId: c.id }, orderBy: { position: "asc" } });
    expect(steps.map((s) => [s.name, s.position, s.delayDays])).toEqual([
      ["Follow-up 1", 1, 0],
      ["Intro", 2, 0],
    ]);
    await deleteStep(prisma, steps[0].id, actorId);
    expect((await prisma.sequenceStep.findMany({ where: { campaignId: c.id } })).map((s) => s.position)).toEqual([1]);

    const copy = await duplicateCampaign(prisma, c.id, actorId);
    expect(copy).toMatchObject({ name: "Test (copy)", status: "DRAFT", duplicatedFromId: c.id });
    expect(await prisma.sequenceStep.count({ where: { campaignId: copy.id } })).toBe(1);
    expect(await prisma.campaignEnrollment.count({ where: { campaignId: copy.id } })).toBe(0);
  });

  it("follows the allowed status transitions and archives safely", async () => {
    const empty = await createCampaign(prisma, { name: "Empty" }, actorId);
    await expect(setCampaignStatus(prisma, empty.id, "READY_FOR_REVIEW", actorId)).rejects.toThrow(/at least one sequence step/);
    const c = await readyCampaign();
    await expect(setCampaignStatus(prisma, c.id, "PAUSED", actorId)).rejects.toBeInstanceOf(OutreachError);
    await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    await setCampaignStatus(prisma, c.id, "PAUSED", actorId);
    await setCampaignStatus(prisma, c.id, "ARCHIVED", actorId);
    await expect(addStep(prisma, c.id, { name: "x", delayDays: 1, subject: "x", body: "long enough body text here" }, actorId)).rejects.toThrow(/archived/);
    const statusEvents = await prisma.outreachEvent.count({ where: { campaignId: c.id, type: "CAMPAIGN_STATUS" } });
    expect(statusEvents).toBe(4);
  });
});

describe("enrolment and eligibility", () => {
  it("enrols only chosen leads, once per campaign, and records eligibility", async () => {
    await demoPolicy();
    const a = await companyLead("Alpha Hair", "info@alphahair.example");
    const b = await companyLead("Beta Beauty", "hello@betabeauty.example", { verify: false });
    const c = await readyCampaign();
    expect(await prisma.campaignEnrollment.count()).toBe(0); // nothing automatic

    const r1 = await enrollLeads(prisma, { campaignId: c.id, businessIds: [a.id, b.id, a.id], actorId });
    expect(r1).toMatchObject({ enrolled: 2, alreadyEnrolled: 0, ELIGIBLE: 1, BLOCKED: 1 });
    const r2 = await enrollLeads(prisma, { campaignId: c.id, businessIds: [a.id], actorId });
    expect(r2).toMatchObject({ enrolled: 0, alreadyEnrolled: 1 });
    await expect(prisma.campaignEnrollment.create({ data: { campaignId: c.id, businessId: a.id, eligibility: "ELIGIBLE", eligibilityDetail: {}, enrolledById: actorId } })).rejects.toThrow();
    expect(await prisma.activity.count({ where: { type: "OUTREACH_ENROLLED" } })).toBe(2);
  });

  it("is blocked by default until a policy is reviewed; a high sales score changes nothing", async () => {
    const a = await companyLead("Alpha Hair", "info@alphahair.example");
    expect((await prisma.business.findUniqueOrThrow({ where: { id: a.id } })).score).toBeGreaterThan(80);
    const none = await assessLead(prisma, { businessId: a.id, campaignCountry: "GB" });
    expect(none.decision).toBe("BLOCKED");
    expect(none.reasons.join()).toMatch(/No outreach policy/);

    await savePolicy(prisma, { countryCode: "GB", scope: "DEMO", reviewed: false, rules: CONSERVATIVE_DEFAULT_RULES, actorId });
    expect((await assessLead(prisma, { businessId: a.id, campaignCountry: "GB" })).decision).toBe("BLOCKED");
    await savePolicy(prisma, { countryCode: "GB", scope: "DEMO", reviewed: true, rules: CONSERVATIVE_DEFAULT_RULES, actorId });
    expect((await assessLead(prisma, { businessId: a.id, campaignCountry: "GB" })).decision).toBe("REVIEW_REQUIRED");
  });

  it("recorded reviews clear their own checks; a new policy version invalidates them", async () => {
    await savePolicy(prisma, { countryCode: "GB", scope: "DEMO", reviewed: true, rules: CONSERVATIVE_DEFAULT_RULES, actorId });
    const a = await companyLead("Alpha Hair", "info@alphahair.example");
    const contact = await prisma.contact.findFirstOrThrow({ where: { businessId: a.id, type: "EMAIL" } });
    const policy = (await getPolicy(prisma, "GB", "DEMO"))!;
    const review = (condition: string, legalBasis: string) =>
      recordContactReview(prisma, { contactId: contact.id, businessId: a.id, condition, expectedPolicyVersion: policy.version, decision: "ELIGIBLE", legalBasis, actorId });
    await expect(review("legal_basis", "short")).rejects.toThrow(/10\+/);
    await review("legal_basis", "Verified company; generic role address; fictional demo");
    // The conservative default also asks for a recipient-type review: one review doesn't answer both.
    expect((await assessLead(prisma, { businessId: a.id, campaignCountry: "GB" })).decision).toBe("REVIEW_REQUIRED");
    await review("recipient_type", "Generic company address of a verified limited company");
    expect((await assessLead(prisma, { businessId: a.id, campaignCountry: "GB" })).decision).toBe("ELIGIBLE");

    await savePolicy(prisma, { countryCode: "GB", scope: "DEMO", reviewed: true, rules: CONSERVATIVE_DEFAULT_RULES, notes: "edited", actorId });
    expect((await assessLead(prisma, { businessId: a.id, campaignCountry: "GB" })).decision).toBe("REVIEW_REQUIRED");
  });

  it("a live policy can only be marked reviewed while real data is switched on", async () => {
    await expect(savePolicy(prisma, { countryCode: "GB", scope: "LIVE", reviewed: true, rules: CONSERVATIVE_DEFAULT_RULES, actorId })).rejects.toThrow(/Switch real data on first/);
    await savePolicy(prisma, { countryCode: "GB", scope: "LIVE", reviewed: false, rules: CONSERVATIVE_DEFAULT_RULES, actorId }); // a draft is fine
    await withRealData(async () => {
      const p = await savePolicy(prisma, { countryCode: "FR", scope: "LIVE", reviewed: true, rules: CONSERVATIVE_DEFAULT_RULES, notes: "Owner review for France", actorId });
      expect(p).toMatchObject({ countryCode: "FR", scope: "LIVE", status: "REVIEWED" });
    });
  });
});

describe("drafting, editing, approval and rejection", () => {
  async function setup() {
    await demoPolicy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const a = await companyLead("Alpha Hair", "info@alphahair.example");
    const c = await readyCampaign();
    await enrollLeads(prisma, { campaignId: c.id, businessIds: [a.id], actorId });
    const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
    await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
    const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
    return { a, c, m };
  }

  it("drafts with traced personalisation, a footer and an unsubscribe link; drafting never approves", async () => {
    const { m } = await setup();
    expect(m.status).toBe("DRAFT");
    expect(m.approvedAt).toBeNull();
    expect(m.subject).toBe("Answering Alpha Hair's booking enquiries out of hours");
    expect(m.body).toContain("Hi there,"); // no verified named contact
    expect(m.body).toContain("existing Fresha booking page");
    // The footer is not stored in the editable body; it is built by the server.
    expect(m.body).not.toContain("Sam Example, Lumière Demo Ltd");
    expect(m.body).not.toContain("/unsubscribe/");
    const text = composeText(m.body, SENDER, m.id);
    expect(text).toContain("Sam Example, Lumière Demo Ltd");
    expect(text).toMatch(/\/unsubscribe\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    expect(m.idempotencyKey).toBe(`lge-msg-${m.id}`);
    const used = m.personalization as { variable: string; field: string; sourceUrl: string | null; fallbackUsed: string | null }[];
    expect(used.find((u) => u.variable === "business_name")).toMatchObject({ field: "Business.name", sourceUrl: "https://directory.example/alphahair" });
    expect(used.find((u) => u.variable === "contact_first_name")?.fallbackUsed).toBe("there");
  });

  it("requires the accuracy confirmation and no blocking problems to approve; records it in audit", async () => {
    const { m } = await setup();
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: false })).rejects.toThrow(/Confirm/);
    await editMessage(prisma, { messageId: m.id, subject: "Hello {{business_name}}", body: "I visited your website and it's lovely. More text here." , actorId });
    const edited = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
    expect(edited.editedManually).toBe(true);
    expect(edited.body).not.toContain("/unsubscribe/"); // the footer is never part of the editable text
    expect((edited.warnings as { code: string }[]).map((w) => w.code)).toEqual(expect.arrayContaining(["leftover_braces", "unsupported_claim", "edited"]));
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/blocking/);

    await editMessage(prisma, { messageId: m.id, subject: "A question for Alpha Hair", body: "We build an AI receptionist for salons. Would a short call help?", actorId });
    const approved = await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
    expect(approved.status).toBe("APPROVED");
    expect((approved.approvalEligibility as { decision: string }).decision).toBe("ELIGIBLE");
    expect(await prisma.auditLog.count({ where: { action: "outreach.message_approve", entityId: m.id } })).toBe(1);
    expect(await prisma.outreachEvent.count({ where: { messageId: m.id, type: "APPROVED" } })).toBe(1);
  });

  it("rejects with a reason, and a rejected message can be edited back to a draft", async () => {
    const { m } = await setup();
    await expect(rejectMessage(prisma, { messageId: m.id, actorId, reason: "" })).rejects.toThrow(/why/);
    await rejectMessage(prisma, { messageId: m.id, actorId, reason: "Tone too pushy" });
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("REJECTED");
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/Only drafts/);
    await editMessage(prisma, { messageId: m.id, subject: "Softer subject", body: "A gentler message about our AI receptionist for salons.", actorId });
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("DRAFT");
    expect(await prisma.auditLog.count({ where: { action: "outreach.message_reject" } })).toBe(1);
  });

  it("refuses approval without a sender identity, and when eligibility has changed", async () => {
    const { a, m } = await setup();
    await prisma.appSetting.delete({ where: { key: "senderIdentity" } });
    await refreshDrafts(prisma, m.campaignId, actorId);
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/blocking|Sender/);
    await setSenderIdentity(prisma, SENDER, actorId);
    await refreshDrafts(prisma, m.campaignId, actorId);
    await addSuppression(prisma, { kind: "BUSINESS", value: a.id, reason: "DO_NOT_CONTACT", source: "phone call", actorId });
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/Not eligible/);
  });
});

describe("suppression, kill switch, pause and simulated sending", () => {
  async function approved() {
    await demoPolicy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const a = await companyLead("Alpha Hair", "info@alphahair.example");
    const c = await readyCampaign();
    await enrollLeads(prisma, { campaignId: c.id, businessIds: [a.id], actorId });
    const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
    await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
    const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
    await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
    return { a, c, m };
  }

  it("the kill switch is engaged by default and blocks even simulated sends", async () => {
    const { c, m } = await approved();
    expect(await killSwitchEngaged(prisma)).toBe(true);
    await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/kill switch/);
    await setKillSwitch(prisma, false, actorId);
    await setKillSwitch(prisma, true, actorId, "testing");
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/kill switch/);
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "outreach.kill_switch" } } })).toBe(2);
  });

  it("sends through the fake provider only when active, released, approved and still eligible; then drafts the follow-up", async () => {
    const { a, c, m } = await approved();
    await setKillSwitch(prisma, false, actorId);
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/not active/);
    await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    await setCampaignStatus(prisma, c.id, "PAUSED", actorId);
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/paused/);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);

    const provider = new FakeEmailProvider();
    const sent = await sendMessageSimulated(prisma, { messageId: m.id, actorId, provider });
    expect(sent).toMatchObject({ status: "SENT", simulated: true, provider: "fake" });
    expect(provider.outbox[0].headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(provider.outbox[0].text).not.toMatch(/<img/i);
    const ev = await prisma.outreachEvent.findFirstOrThrow({ where: { messageId: m.id, type: "SENT" } });
    expect(ev).toMatchObject({ simulated: true, summary: "Sent (simulated: nothing left this computer)" });
    expect((await prisma.business.findUniqueOrThrow({ where: { id: a.id } })).stage).toBe("CONTACTED");

    const followUp = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id, status: "DRAFT" }, include: { step: true } });
    expect(followUp.step.position).toBe(2);
    expect(followUp.scheduledFor!.getTime() - sent.sentAt!.getTime()).toBe(4 * 86_400_000);
    await approveMessage(prisma, { messageId: followUp.id, actorId, confirmedAccurate: true });
    await expect(sendMessageSimulated(prisma, { messageId: followUp.id, actorId })).rejects.toThrow(/scheduled for/);
  });

  it("suppression takes priority everywhere and can't be bypassed by another campaign", async () => {
    const { a, c, m } = await approved();
    await setKillSwitch(prisma, false, actorId);
    await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    await addSuppression(prisma, { kind: "DOMAIN", value: "@alphahair.example", reason: "DO_NOT_CONTACT", source: "owner request", actorId });
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/suppression/);

    const other = await createCampaign(prisma, { name: "Another campaign" }, actorId, SAMPLE_STEPS);
    const r = await enrollLeads(prisma, { campaignId: other.id, businessIds: [a.id], actorId });
    expect(r.BLOCKED).toBe(1);
    const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: other.id, position: 1 } });
    expect(await draftStep(prisma, { campaignId: other.id, stepId: step1.id, actorId })).toMatchObject({ drafted: 0, skippedBlocked: 1 });
  });

  it("only manual blocks can be lifted", async () => {
    const manual = await addSuppression(prisma, { kind: "EMAIL", value: "x@y.example", reason: "MANUAL", source: "test", actorId });
    const unsub = await addSuppression(prisma, { kind: "EMAIL", value: "z@y.example", reason: "UNSUBSCRIBED", source: "test", actorId });
    await expect(liftSuppression(prisma, { id: unsub.id, reason: "please", actorId })).rejects.toThrow(/Only manual/);
    await liftSuppression(prisma, { id: manual.id, reason: "Added by mistake", actorId });
    expect(await findSuppressions(prisma, { email: "x@y.example" })).toEqual([]);
    expect(await findSuppressions(prisma, { email: "Z@y.example" })).toHaveLength(1);
    expect(await prisma.suppressionEntry.count()).toBe(2); // nothing deleted
  });

  it.each([
    ["REPLIED", "REPLIED", "REPLIED"], // a global hold (liftable), not an unsubscribe
    ["BOUNCED", "CONTACTED", "BOUNCED"],
    ["UNSUBSCRIBED", "SUPPRESSED", "UNSUBSCRIBED"],
    ["COMPLAINED", "SUPPRESSED", "COMPLAINT"],
  ] as const)("a simulated %s stops the sequence and cancels pending follow-ups", async (type, stage, suppression) => {
    const { a, c, m } = await approved();
    await setKillSwitch(prisma, false, actorId);
    await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    await sendMessageSimulated(prisma, { messageId: m.id, actorId });
    // Replies arrive as provider events here (the webhook path); simulated replies go through the inbox.
    if (type === "REPLIED") {
      const sent = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
      await handleProviderEvent(prisma, getEmailProvider().simulate(sent.providerMessageId!, "REPLIED", "fictional"), actorId);
    } else {
      await simulateEvent(prisma, { messageId: m.id, type, detail: "fictional", actorId });
    }

    const e = await prisma.campaignEnrollment.findFirstOrThrow({ where: { campaignId: c.id } });
    expect(e.status).toBe("STOPPED");
    expect(await prisma.outreachMessage.count({ where: { campaignId: c.id, status: { in: ["DRAFT", "APPROVED"] } } })).toBe(0);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: a.id } })).stage).toBe(stage);
    const sup = await prisma.suppressionEntry.findMany({ where: { value: "info@alphahair.example" } });
    expect(sup.map((s) => s.reason)).toEqual(suppression ? [suppression] : []);
    const ev = await prisma.outreachEvent.findFirstOrThrow({ where: { messageId: m.id, type } });
    expect(ev.simulated).toBe(true);
    expect(ev.summary).toContain("(simulated)");
  });

  it("a delivery event is recorded as simulated and changes nothing else", async () => {
    const { c, m } = await approved();
    await setKillSwitch(prisma, false, actorId);
    await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    await sendMessageSimulated(prisma, { messageId: m.id, actorId });
    await simulateEvent(prisma, { messageId: m.id, type: "DELIVERED", actorId });
    expect((await prisma.campaignEnrollment.findFirstOrThrow({ where: { campaignId: c.id } })).status).toBe("ACTIVE");
    expect(await prisma.outreachEvent.findFirstOrThrow({ where: { type: "DELIVERED" } })).toMatchObject({ simulated: true, summary: "Delivery reported (simulated)" });
  });

  it("the unsubscribe link suppresses the address and stops outreach", async () => {
    const { m } = await approved();
    await unsubscribeByMessage(prisma, m.id);
    expect(await findSuppressions(prisma, { email: "info@alphahair.example" })).toHaveLength(1);
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("CANCELLED");
    expect(await prisma.outreachEvent.findFirstOrThrow({ where: { type: "UNSUBSCRIBED" } })).toMatchObject({ simulated: false, provider: "unsubscribe-link" });

    // A second click (or a mail scanner) records nothing new.
    await unsubscribeByMessage(prisma, m.id);
    expect(await prisma.outreachEvent.count({ where: { type: "UNSUBSCRIBED" } })).toBe(1);
    expect(await prisma.suppressionEntry.count({ where: { reason: "UNSUBSCRIBED" } })).toBe(1);
  });

  it("regression: the unsubscribe link's suppression and its move to Suppressed commit together", async () => {
    const { m } = await approved();
    const before = (await prisma.business.findUniqueOrThrow({ where: { id: m.businessId } })).stage;
    await prisma.$executeRawUnsafe(`CREATE FUNCTION lge_test_fail_stage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected stage failure'; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER lge_test_fail_stage BEFORE INSERT ON "StageChange" FOR EACH ROW EXECUTE FUNCTION lge_test_fail_stage()`);
    try {
      await expect(unsubscribeByMessage(prisma, m.id)).rejects.toThrow(/injected stage failure/);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS lge_test_fail_stage ON "StageChange"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS lge_test_fail_stage()`);
    }
    expect(await prisma.suppressionEntry.count({ where: { reason: "UNSUBSCRIBED" } })).toBe(0);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: m.businessId } })).stage).toBe(before);
    // Clicking again works once the fault is gone.
    await unsubscribeByMessage(prisma, m.id);
    expect(await prisma.suppressionEntry.count({ where: { reason: "UNSUBSCRIBED" } })).toBe(1);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: m.businessId } })).stage).toBe("SUPPRESSED");
  });

  it("regression: a move to Suppressed with no signed-in actor waits for the shared lock", async () => {
    const { m } = await approved();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const heldP = new Promise<void>((r) => (held = r));
    const t1 = prisma.$transaction(
      async (tx) => {
        await lockSuppressions(tx); // e.g. a contact log in flight
        held();
        await gate;
      },
      { timeout: 20_000 },
    );
    await heldP;
    const t2 = moveToStage(prisma, m.businessId, "SUPPRESSED", null, "Unsubscribed via email link");
    await new Promise((r) => setTimeout(r, 400));
    expect((await prisma.business.findUniqueOrThrow({ where: { id: m.businessId } })).stage).not.toBe("SUPPRESSED");
    release();
    await t1;
    expect(await t2).toBe(true);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: m.businessId } })).stage).toBe("SUPPRESSED");
  });

  it("excluding a recipient and archiving a campaign cancel pending messages", async () => {
    const { c, m } = await approved();
    const e = await prisma.campaignEnrollment.findFirstOrThrow({ where: { campaignId: c.id } });
    await excludeEnrollment(prisma, { enrollmentId: e.id, reason: "Owner asked us not to", actorId });
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("CANCELLED");
    expect(await prisma.auditLog.count({ where: { action: "campaign.exclude" } })).toBe(1);

    const c2 = await readyCampaign();
    const b = await companyLead("Gamma Nails", "info@gammanails.example");
    await enrollLeads(prisma, { campaignId: c2.id, businessIds: [b.id], actorId });
    const s1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c2.id, position: 1 } });
    await draftStep(prisma, { campaignId: c2.id, stepId: s1.id, actorId });
    await setCampaignStatus(prisma, c2.id, "ARCHIVED", actorId);
    expect(await prisma.outreachMessage.count({ where: { campaignId: c2.id, status: "CANCELLED" } })).toBe(1);
    expect((await prisma.campaignEnrollment.findFirstOrThrow({ where: { campaignId: c2.id } })).status).toBe("STOPPED");
  });

  it("outreach history is append-only", async () => {
    const { m } = await approved();
    const ev = await prisma.outreachEvent.findFirstOrThrow({ where: { messageId: m.id } });
    await expect(prisma.outreachEvent.update({ where: { id: ev.id }, data: { summary: "tampered" } })).rejects.toThrow(/append-only/);
    await expect(prisma.outreachEvent.delete({ where: { id: ev.id } })).rejects.toThrow(/append-only/);
  });

  it("real records are blocked while real data is switched off, and need a reviewed LIVE policy", async () => {
    await demoPolicy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const b = await companyLead("Alpha Hair", "info@alphahair.example");
    await prisma.business.update({ where: { id: b.id }, data: { dataOrigin: "REAL" } }); // simulate a real record
    const r = await assessLead(prisma, { businessId: b.id, campaignCountry: "GB" });
    expect(r.decision).toBe("BLOCKED");
    expect(r.reasons.join()).toMatch(/real data is switched off/);
    await withRealData(async () => {
      // The gate alone isn't enough: the DEMO policy doesn't apply to real records.
      const noLive = await assessLead(prisma, { businessId: b.id, campaignCountry: "GB" });
      expect(noLive.reasons.join()).toMatch(/No outreach policy configured for GB \(live\)/);
      await livePolicy();
      expect((await assessLead(prisma, { businessId: b.id, campaignCountry: "GB" })).decision).toBe("ELIGIBLE");
    });
  });
});

describe("manual sending to real salons (sent from the owner's own mailbox)", () => {
  async function realApproved() {
    await livePolicy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const a = await companyLead("Alpha Hair", "info@alphahair.example");
    await prisma.business.update({ where: { id: a.id }, data: { dataOrigin: "REAL" } });
    const c = await readyCampaign();
    await enrollLeads(prisma, { campaignId: c.id, businessIds: [a.id], actorId });
    const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
    await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
    const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
    await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
    await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    return { a, c, m };
  }

  it("records the send, moves the lead to Contacted and drafts the dated follow-up; the app sends nothing", async () => {
    await withRealData(async () => {
      const { a, c, m } = await realApproved();
      await setKillSwitch(prisma, false, actorId);
      const sent = await recordManualSend(prisma, { messageId: m.id, actorId });
      expect(sent).toMatchObject({ status: "SENT", simulated: false, provider: "manual" });
      expect(sent.providerMessageId).toMatch(/^manual-/);
      expect(await prisma.outreachEvent.findFirstOrThrow({ where: { messageId: m.id, type: "SENT" } })).toMatchObject({ simulated: false, summary: "Sent from your own mailbox (recorded)" });
      expect((await prisma.business.findUniqueOrThrow({ where: { id: a.id } })).stage).toBe("CONTACTED");
      const followUp = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id, status: "DRAFT" }, include: { step: true } });
      expect(followUp.step.position).toBe(2);
      expect(followUp.scheduledFor!.getTime() - sent.sentAt!.getTime()).toBe(4 * 86_400_000);
      expect(getEmailProvider().outbox.filter((e) => e.messageId === m.id)).toHaveLength(0);
      await expect(recordManualSend(prisma, { messageId: m.id, actorId })).rejects.toThrow(/already sent/);
    });
  });

  it("runs every send check first: kill switch, real-data gate, suppression; and the fake provider refuses real records", async () => {
    await withRealData(async () => {
      const { m } = await realApproved();
      await expect(recordManualSend(prisma, { messageId: m.id, actorId })).rejects.toThrow(/kill switch/);
      await setKillSwitch(prisma, false, actorId);
      await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/fictional and test records only/);
      await addSuppression(prisma, { kind: "EMAIL", value: "info@alphahair.example", reason: "DO_NOT_CONTACT", source: "test", actorId });
      await expect(recordManualSend(prisma, { messageId: m.id, actorId })).rejects.toThrow(/suppression/);
      expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("APPROVED");
    });
    // Gate closed again (the .env key removed): nothing can be recorded.
    const m = await prisma.outreachMessage.findFirstOrThrow();
    await expect(recordManualSend(prisma, { messageId: m.id, actorId })).rejects.toThrow(/Real data is switched off/);
  });

  it("a real email's footer asks for a reply instead of a link to this computer, unless APP_URL is public HTTPS", async () => {
    const before = process.env.APP_URL;
    try {
      delete process.env.APP_URL;
      const local = composeText("Hello", SENDER, "msg-1", { real: true });
      expect(local).toMatch(/just reply "unsubscribe"/);
      expect(local).not.toMatch(/127\.0\.0\.1|http/);
      expect(composeText("Hello", SENDER, "msg-1")).toMatch(/127\.0\.0\.1:3000\/unsubscribe\//); // fictional: the local link as before
      process.env.APP_URL = "https://crm.example";
      expect(composeText("Hello", SENDER, "msg-1", { real: true })).toMatch(/https:\/\/crm\.example\/unsubscribe\//);
    } finally {
      if (before === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = before;
    }
  });
});

describe("contacts added later are classified before use", () => {
  it("a named email with no verified name falls back and needs review under a policy that requires it", async () => {
    await savePolicy(prisma, {
      countryCode: "GB",
      scope: "DEMO",
      reviewed: true,
      rules: { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW", CORPORATE_NAMED: "REVIEW" }, requireLegalBasis: false },
      actorId,
    });
    const { business } = await createLead(prisma, { input: lead({ name: "Delta Hair", websiteUrl: "https://deltahair.example" }), source: { type: "MANUAL", sourceUrl: "https://directory.example/delta" }, actorId });
    await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "fictional" }, actorId);
    await addContact(prisma, business.id, { type: "EMAIL", kind: "NAMED_PERSON", value: "dana@deltahair.example", label: undefined, personName: "Dana Example", sourceUrl: "https://deltahair.example/team" }, actorId);
    const r = await assessLead(prisma, { businessId: business.id, campaignCountry: "GB" });
    expect(r.recipientType).toBe("CORPORATE_NAMED");
    expect(r.decision).toBe("REVIEW_REQUIRED");
  });
});
