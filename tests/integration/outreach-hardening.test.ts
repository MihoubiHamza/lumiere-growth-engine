// Phase 3 hardening (acceptance audit): one regression block per issue, run
// against the real database (constraints and triggers) and the server-side logic.
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { changeStage, createLead, removeContact, verifyLegalStatus } from "@/lib/leads/service";
import { createCampaign, enrollLeads, OutreachError, recordContactReview, setCampaignStatus } from "@/lib/outreach/campaigns";
import { assessLead } from "@/lib/outreach/eligibility";
import {
  approveMessage,
  composeText,
  draftStep,
  editMessage,
  refreshDrafts,
  releaseStaleSends,
  returnFailedToDraft,
  handleProviderEvent,
  sendMessageSimulated,
  STALE_SEND_MS,
  unsubscribeByMessage,
  updateSenderIdentity,
} from "@/lib/outreach/messages";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { CONSERVATIVE_DEFAULT_RULES, getPolicy, savePolicy, type PolicyRules } from "@/lib/outreach/policy";
import { FakeEmailProvider, SendingDisabled, type EmailProvider, getEmailProvider } from "@/lib/outreach/provider";
import { setKillSwitch, setSenderIdentity } from "@/lib/outreach/settings";
import { addSuppression, findSuppressions, liftSuppression } from "@/lib/outreach/suppression";
import { lead, makeUser, resetDb } from "./helpers";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
});

const SENDER = { senderName: "Sam Example", businessName: "Lumière Demo Ltd", postalAddress: "1 Example Street, Example Town, EX1 1EX", replyTo: "sam@lumiere.example" };
const ALLOW_GENERIC: Partial<PolicyRules> = { recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW" }, requireLegalBasis: false };

const policy = (rules: Partial<PolicyRules> = ALLOW_GENERIC, reviewed = true) =>
  savePolicy(prisma, { countryCode: "GB", scope: "DEMO", reviewed, rules: { ...CONSERVATIVE_DEFAULT_RULES, ...rules }, notes: "Fictional hardening test policy", actorId });

async function mkLead(name: string, email: string, opts: { verify?: boolean } = {}) {
  const slug = name.toLowerCase().replace(/[^a-z]+/g, "");
  const { business } = await createLead(prisma, {
    input: lead({ name, websiteUrl: `https://${slug}.example`, bookingPlatform: "Fresha" }),
    contacts: { emails: [{ value: email }] },
    source: { type: "MANUAL", sourceUrl: `https://directory.example/${slug}` },
    actorId,
  });
  if (opts.verify !== false) await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "Fictional register check" }, actorId);
  const contact = await prisma.contact.findFirstOrThrow({ where: { businessId: business.id, type: "EMAIL" } });
  return { business, contact };
}

let campaignSeq = 0;
/** A campaign with the sample sequence, the given leads enrolled and step 1 drafted. */
async function campaignWith(leadIds: string[]) {
  const c = await createCampaign(prisma, { name: `Hardening ${++campaignSeq}`, countryCode: "GB" }, actorId, SAMPLE_STEPS);
  await enrollLeads(prisma, { campaignId: c.id, businessIds: leadIds, actorId });
  const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
  await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
  return c;
}

async function activate(campaignId: string) {
  await setCampaignStatus(prisma, campaignId, "READY_FOR_REVIEW", actorId);
  await setCampaignStatus(prisma, campaignId, "ACTIVE", actorId);
}

/** Policy, sender, one lead, an active campaign, an approved step-1 message, kill switch released. */
async function readyToSend(email = "info@alphahair.example", name = "Alpha Hair") {
  await policy();
  await setSenderIdentity(prisma, SENDER, actorId);
  const l = await mkLead(name, email);
  const c = await campaignWith([l.business.id]);
  const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
  await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
  await activate(c.id);
  await setKillSwitch(prisma, false, actorId);
  return { ...l, c, m };
}

describe("issue 1: concurrent sends", () => {
  it("of 5 simultaneous send requests exactly one reaches the provider", async () => {
    const { m } = await readyToSend();
    const provider = new FakeEmailProvider();
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => sendMessageSimulated(prisma, { messageId: m.id, actorId, provider })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) {
      expect(((r as PromiseRejectedResult).reason as Error).message).toMatch(/already being sent|already sent|Only approved/);
    }
    expect(provider.outbox).toHaveLength(1);
    expect(await prisma.outreachEvent.count({ where: { messageId: m.id, type: "SENT" } })).toBe(1);
    const sent = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
    expect(sent).toMatchObject({ status: "SENT", sendAttempts: 1, sendingStartedAt: null });
    expect(provider.outbox[0].idempotencyKey).toBe(`lge-msg-${m.id}`);
  });

  it("a provider failure marks the message FAILED (never stuck SENDING); it can go back to drafts", async () => {
    const { m } = await readyToSend();
    const failing: EmailProvider = { name: "fake-failing", simulated: true, send: async () => { throw new Error("connection reset"); } };
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId, provider: failing })).rejects.toThrow(/provider refused.*connection reset/);
    const failed = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
    expect(failed).toMatchObject({ status: "FAILED", lastSendError: "connection reset", sendingStartedAt: null });
    expect(await prisma.outreachEvent.count({ where: { messageId: m.id, type: "FAILED" } })).toBe(1);
    // No automatic retry: a failed message can't be sent until it is reviewed and approved again.
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/Only approved/);
    await returnFailedToDraft(prisma, { messageId: m.id, actorId });
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("DRAFT");
  });

  it("an interrupted claim is released as FAILED (outcome unknown), not back to APPROVED", async () => {
    const { m } = await readyToSend();
    const longAgo = new Date(Date.now() - STALE_SEND_MS - 60_000);
    await prisma.outreachMessage.update({ where: { id: m.id }, data: { status: "SENDING", sendingStartedAt: longAgo } });
    expect(await releaseStaleSends(prisma)).toBe(1);
    expect(await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ status: "FAILED", lastSendError: expect.stringMatching(/outcome is unknown/) });
  });

  it("a failed pre-send check releases the claim back to APPROVED", async () => {
    const { m, c } = await readyToSend();
    await setCampaignStatus(prisma, c.id, "PAUSED", actorId);
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/paused/);
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("APPROVED");
  });
});

describe("issue 2: one address per campaign", () => {
  it("two leads with the same address (any case or spacing) get one enrolment and one message", async () => {
    await policy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const a = await mkLead("Alpha Hair", "Info@Shared.example");
    const b = await mkLead("Alpha Hair Studio", "info@shared.example");
    const c = await createCampaign(prisma, { name: "Shared address", countryCode: "GB" }, actorId, SAMPLE_STEPS);
    const r = await enrollLeads(prisma, { campaignId: c.id, businessIds: [a.business.id, b.business.id], actorId });
    expect(r).toMatchObject({ enrolled: 1, duplicateAddress: 1 });
    const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
    await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
    expect(await prisma.outreachMessage.count({ where: { campaignId: c.id } })).toBe(1);
    expect((await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } })).toEmail).toBe("info@shared.example");
  });

  it("the database refuses a second enrolment with the same address, even when enrolments race", async () => {
    await policy();
    const a = await mkLead("Alpha Hair", "info@shared.example");
    const b = await mkLead("Beta Hair", "hello@beta.example");
    const c = await createCampaign(prisma, { name: "Race", countryCode: "GB" }, actorId, SAMPLE_STEPS);
    await enrollLeads(prisma, { campaignId: c.id, businessIds: [a.business.id], actorId });
    await expect(
      prisma.campaignEnrollment.create({ data: { campaignId: c.id, businessId: b.business.id, emailNormalized: "info@shared.example", eligibility: "ELIGIBLE", eligibilityDetail: {}, enrolledById: actorId } }),
    ).rejects.toMatchObject({ code: "P2002" });

    const x = await mkLead("Gamma Hair", "race@same.example");
    const y = await mkLead("Gamma Hair Ltd", "RACE@same.example");
    const d = await createCampaign(prisma, { name: "Race 2", countryCode: "GB" }, actorId, SAMPLE_STEPS);
    const results = await Promise.all([x, y].map((l) => enrollLeads(prisma, { campaignId: d.id, businessIds: [l.business.id], actorId })));
    expect(results.reduce((n, r) => n + r.enrolled, 0)).toBe(1);
    expect(await prisma.campaignEnrollment.count({ where: { campaignId: d.id } })).toBe(1);
  });
});

describe("issue 3: a reply is a global hold", () => {
  it("stops every campaign for the address and the business, until the owner lifts the hold (audited)", async () => {
    const { business, m, c } = await readyToSend();
    // Campaign B for the same lead, with an approved message waiting.
    const b = await campaignWith([business.id]);
    const mB = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: b.id } });
    await approveMessage(prisma, { messageId: mB.id, actorId, confirmedAccurate: true });
    await activate(b.id);

    // Campaign C writes to a different address of the same business.
    const other = await prisma.contact.create({ data: { businessId: business.id, type: "EMAIL", kind: "GENERIC_BUSINESS", value: "bookings@alphahair.example", normalizedValue: "bookings@alphahair.example" } });
    const cC = await createCampaign(prisma, { name: "Other address", countryCode: "GB" }, actorId, SAMPLE_STEPS);
    await prisma.campaignEnrollment.create({
      data: { campaignId: cC.id, businessId: business.id, contactId: other.id, emailNormalized: "bookings@alphahair.example", eligibility: "ELIGIBLE", eligibilityDetail: {}, enrolledById: actorId },
    });

    await sendMessageSimulated(prisma, { messageId: m.id, actorId });
    const sentMsg = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
    await handleProviderEvent(prisma, getEmailProvider().simulate(sentMsg.providerMessageId!, "REPLIED", "Interested, call me"), actorId);

    expect(await prisma.campaignEnrollment.findMany({ where: { businessId: business.id }, select: { status: true } })).toEqual([{ status: "STOPPED" }, { status: "STOPPED" }, { status: "STOPPED" }]);
    expect(await findSuppressions(prisma, { email: "bookings@alphahair.example", businessId: business.id })).toHaveLength(1); // the business hold
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: mB.id } })).status).toBe("CANCELLED");
    const holds = await prisma.suppressionEntry.findMany({ where: { reason: "REPLIED" }, orderBy: { kind: "asc" } });
    expect(holds.map((h) => h.kind)).toEqual(["EMAIL", "BUSINESS"]);
    expect(await prisma.suppressionEntry.count({ where: { reason: "UNSUBSCRIBED" } })).toBe(0); // not an unsubscribe
    expect((await prisma.business.findUniqueOrThrow({ where: { id: business.id } })).stage).toBe("REPLIED");

    // A new campaign can't reach them while the hold stands.
    const later = await campaignWith([business.id]);
    expect((await prisma.campaignEnrollment.findFirstOrThrow({ where: { campaignId: later.id } })).eligibility).toBe("BLOCKED");
    expect(c).toBeTruthy();

    // Explicit, audited lift of both holds.
    for (const h of holds) await liftSuppression(prisma, { id: h.id, reason: "They asked us to send the details", actorId });
    expect(await prisma.auditLog.count({ where: { action: "suppression.lift" } })).toBe(2);
    expect(await findSuppressions(prisma, { email: "info@alphahair.example", businessId: business.id })).toEqual([]);
  });
});

describe("issue 4: footer integrity", () => {
  it("an edited footer or substituted unsubscribe URL blocks approval; the real footer is always added", async () => {
    await policy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const l = await mkLead("Alpha Hair", "info@alphahair.example");
    const c = await campaignWith([l.business.id]);
    const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
    await editMessage(prisma, { messageId: m.id, subject: "Hello", body: "A short note about an AI receptionist.\n\n--\nNobody\nUnsubscribe: https://evil.example/unsubscribe/x", actorId });
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/footer/);

    await editMessage(prisma, { messageId: m.id, subject: "Hello", body: "A short note about an AI receptionist. Would a call help?", actorId });
    await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
    await activate(c.id);
    await setKillSwitch(prisma, false, actorId);
    const provider = new FakeEmailProvider();
    await sendMessageSimulated(prisma, { messageId: m.id, actorId, provider });
    const sent = provider.outbox[0].text;
    expect(sent).toContain("Sam Example, Lumière Demo Ltd\n1 Example Street");
    expect(sent).toContain(`/unsubscribe/`);
    expect(sent).not.toContain("evil.example");
    expect(sent).toBe(composeText("A short note about an AI receptionist. Would a call help?", SENDER, m.id));
  });

  it("a body changed behind the app's back after approval is caught at send", async () => {
    const { m } = await readyToSend();
    await prisma.outreachMessage.update({ where: { id: m.id }, data: { body: "Changed text. Unsubscribe here: https://evil.example/unsubscribe/z" } });
    const provider = new FakeEmailProvider();
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId, provider })).rejects.toThrow(/Approval withdrawn/);
    expect(provider.outbox).toHaveLength(0);
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("DRAFT");
    expect(await prisma.outreachEvent.count({ where: { messageId: m.id, type: "APPROVAL_REVOKED" } })).toBe(1);
  });

  it("changing the sender identity withdraws earlier approvals, through the app or behind its back", async () => {
    const { m } = await readyToSend();
    const r = await updateSenderIdentity(prisma, { ...SENDER, postalAddress: "2 Other Road, Example Town, EX2 2EX" }, actorId);
    expect(r.revoked).toBe(1);
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("DRAFT");

    // Re-approve, then change the identity directly (bypassing the app): the send still refuses.
    await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
    await setSenderIdentity(prisma, { ...SENDER, senderName: "Someone Else" }, actorId);
    const provider = new FakeEmailProvider();
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId, provider })).rejects.toThrow(/sender identity changed/);
    expect(provider.outbox).toHaveLength(0);
  });

  it("a legacy draft that still carries its footer in the body can't be approved until refreshed", async () => {
    await policy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const l = await mkLead("Alpha Hair", "info@alphahair.example");
    const c = await campaignWith([l.business.id]);
    const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
    await prisma.outreachMessage.update({ where: { id: m.id }, data: { legacyFooter: true, body: composeText(m.body, SENDER, m.id) } });
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/refresh drafts/);
    await refreshDrafts(prisma, c.id, actorId);
    const fresh = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
    expect(fresh.legacyFooter).toBe(false);
    expect(fresh.body).not.toContain("/unsubscribe/");
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).resolves.toMatchObject({ status: "APPROVED" });
  });
});

describe("issue 5: legal-basis review input is resolved on the server", () => {
  async function setup() {
    await policy(CONSERVATIVE_DEFAULT_RULES);
    const a = await mkLead("Alpha Hair", "info@alphahair.example");
    const b = await mkLead("Beta Hair", "info@betahair.example");
    const p = (await getPolicy(prisma, "GB", "DEMO"))!;
    const review = (over: Partial<Parameters<typeof recordContactReview>[1]> = {}) =>
      recordContactReview(prisma, { businessId: a.business.id, contactId: a.contact.id, condition: "legal_basis", expectedPolicyVersion: p.version, decision: "ELIGIBLE", legalBasis: "Fictional company, generic address", actorId, ...over });
    return { a, b, p, review };
  }

  it("refuses forged, mismatched and stale submissions", async () => {
    const { a, b, p, review } = await setup();
    await expect(review({ expectedPolicyVersion: p.version + 1 })).rejects.toThrow(/policy changed/); // forged future version
    await expect(review({ expectedPolicyVersion: p.version - 1 })).rejects.toThrow(/policy changed/); // stale version
    await expect(review({ businessId: b.business.id })).rejects.toThrow(/doesn't belong/); // contact of another lead
    await expect(review({ contactId: b.contact.id })).rejects.toThrow(/doesn't belong/);
    await expect(review({ condition: "record" })).rejects.toThrow(/can't be answered/); // not a reviewable check
    const phone = await prisma.contact.create({ data: { businessId: a.business.id, type: "PHONE", value: "07700 900111", normalizedValue: "+447700900111" } });
    await expect(review({ contactId: phone.id })).rejects.toThrow(/Only email/);
    expect(await prisma.contactEligibilityReview.count()).toBe(0);

    // A page opened before a policy change can't record a review afterwards.
    await policy(CONSERVATIVE_DEFAULT_RULES);
    await expect(review()).rejects.toThrow(/policy changed/);
    // Under an unreviewed policy, reviews are refused.
    await policy(CONSERVATIVE_DEFAULT_RULES, false);
    const current = (await getPolicy(prisma, "GB", "DEMO"))!;
    await expect(review({ expectedPolicyVersion: current.version })).rejects.toThrow(/Review the country policy/);
  });

  it("a valid review is stored against the server's current policy version", async () => {
    const { p, review } = await setup();
    const r = await review();
    expect(r).toMatchObject({ policyId: p.id, policyVersion: p.version, condition: "legal_basis" });
  });
});

describe("issue 6: reviews are condition-specific (database path)", () => {
  it("a legal-basis review doesn't clear the recipient-type question, a Lost stage or an unverified legal form", async () => {
    await policy(CONSERVATIVE_DEFAULT_RULES);
    const p = (await getPolicy(prisma, "GB", "DEMO"))!;
    const a = await mkLead("Alpha Hair", "info@alphahair.example");
    await recordContactReview(prisma, { businessId: a.business.id, contactId: a.contact.id, condition: "legal_basis", expectedPolicyVersion: p.version, decision: "ELIGIBLE", legalBasis: "Fictional legal basis note", actorId });
    let r = await assessLead(prisma, { businessId: a.business.id, campaignCountry: "GB" });
    expect(r.decision).toBe("REVIEW_REQUIRED");
    expect(r.checks.find((x) => x.code === "recipient_type")?.outcome).toBe("review");

    await recordContactReview(prisma, { businessId: a.business.id, contactId: a.contact.id, condition: "recipient_type", expectedPolicyVersion: p.version, decision: "ELIGIBLE", legalBasis: "Generic address of a verified company", actorId });
    expect((await assessLead(prisma, { businessId: a.business.id, campaignCountry: "GB" })).decision).toBe("ELIGIBLE");

    await changeStage(prisma, a.business.id, "LOST", actorId, "fictional");
    r = await assessLead(prisma, { businessId: a.business.id, campaignCountry: "GB" });
    expect(r.decision).toBe("REVIEW_REQUIRED");
    expect(r.checks.find((x) => x.code === "record")?.outcome).toBe("review");
  });
});

describe("issue 7: unknown legal form", () => {
  it("can't be saved as Allow, and a hand-stored Allow still never makes it eligible", async () => {
    await expect(policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, UNKNOWN: "ALLOW" as "REVIEW" } })).rejects.toThrow();
    await policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, UNKNOWN: "REVIEW" }, requireLegalBasis: false, requireVerifiedLegalStatus: false, requireContactProvenance: false });
    const pol = (await getPolicy(prisma, "GB", "DEMO"))!;
    const raw = { ...pol.rules, recipientTypes: { ...pol.rules.recipientTypes, UNKNOWN: "ALLOW" } };
    await prisma.outreachPolicy.update({ where: { id: pol.id }, data: { rules: raw } });
    const u = await mkLead("Unknown Form", "hello@unknownform.example", { verify: false });
    const r = await assessLead(prisma, { businessId: u.business.id, campaignCountry: "GB" });
    expect(r.recipientType).toBe("UNKNOWN");
    expect(r.decision).not.toBe("ELIGIBLE");
  });
});

describe("issue 8: unsupported claims block approval", () => {
  it("a draft with a fabricated claim can't be approved, even with the accuracy confirmation", async () => {
    await policy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const l = await mkLead("Alpha Hair", "info@alphahair.example");
    const c = await campaignWith([l.business.id]);
    const m = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id } });
    for (const body of [
      "I visited your website and saw your glowing reviews. Would a call help?",
      "We tested your online booking system and it was slow. Would a call help?",
      "We guarantee more bookings within a month. Would a call help?",
      "You're losing customers every evening without a receptionist.",
    ]) {
      await editMessage(prisma, { messageId: m.id, subject: "Hello", body, actorId });
      await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/blocking problems/);
    }
    // Harmless wording only warns.
    await editMessage(prisma, { messageId: m.id, subject: "Hello", body: "We love working with salons. Would a short call help?", actorId });
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).resolves.toMatchObject({ status: "APPROVED" });
  });
});

describe("issue 9: the safety flag is enforced in the send path", () => {
  it("a non-simulated provider is refused before anything is claimed or recorded", async () => {
    const { m } = await readyToSend();
    const live: EmailProvider = { name: "live-smtp", simulated: false, send: async () => ({ providerMessageId: "x", acceptedAt: new Date() }) };
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId, provider: live })).rejects.toBeInstanceOf(SendingDisabled);
    expect(await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ status: "APPROVED", sendAttempts: 0 });
    expect(await prisma.outreachEvent.count({ where: { messageId: m.id, type: { in: ["SENT", "FAILED"] } } })).toBe(0);
  });

  it("the kill switch is engaged by default on a fresh database", async () => {
    const { m } = await readyToSend();
    await prisma.appSetting.deleteMany({ where: { key: "outreachKillSwitch" } });
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/kill switch/);
  });
});

describe("issue 10: stale recipient address", () => {
  it("an address changed after approval is never sent to; a refresh and a fresh approval are needed", async () => {
    const { m, c, contact } = await readyToSend();
    await prisma.contact.update({ where: { id: contact.id }, data: { value: "bookings@alphahair.example", normalizedValue: "bookings@alphahair.example" } });
    const provider = new FakeEmailProvider();
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId, provider })).rejects.toThrow(/address changed/);
    expect(provider.outbox).toHaveLength(0);
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("DRAFT");
    await expect(approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true })).rejects.toThrow(/address changed/);

    await refreshDrafts(prisma, c.id, actorId);
    const fresh = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
    expect(fresh.toEmail).toBe("bookings@alphahair.example");
    expect((await prisma.campaignEnrollment.findUniqueOrThrow({ where: { id: fresh.enrollmentId } })).emailNormalized).toBe("bookings@alphahair.example");
    await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
    await sendMessageSimulated(prisma, { messageId: m.id, actorId, provider });
    expect(provider.outbox.map((e) => e.to)).toEqual(["bookings@alphahair.example"]);
  });

  it("a removed contact blocks the send (the link is cleared by the foreign key)", async () => {
    const { m, contact } = await readyToSend();
    await removeContact(prisma, contact.id, actorId);
    expect((await prisma.outreachMessage.findUniqueOrThrow({ where: { id: m.id } })).contactId).toBeNull();
    await expect(sendMessageSimulated(prisma, { messageId: m.id, actorId })).rejects.toThrow(/removed/);
  });
});

describe("issue 11: unsubscribe when already suppressed", () => {
  it("still stops every active enrolment and pending message, and stays idempotent", async () => {
    const { m, business } = await readyToSend();
    await addSuppression(prisma, { kind: "EMAIL", value: "info@alphahair.example", reason: "UNSUBSCRIBED", source: "another campaign", actorId });
    await unsubscribeByMessage(prisma, m.id);
    expect(await prisma.campaignEnrollment.count({ where: { businessId: business.id, status: "ACTIVE" } })).toBe(0);
    expect(await prisma.outreachMessage.count({ where: { businessId: business.id, status: { in: ["DRAFT", "APPROVED"] } } })).toBe(0);
    const before = await prisma.outreachEvent.count();
    await unsubscribeByMessage(prisma, m.id);
    expect(await prisma.outreachEvent.count()).toBe(before); // nothing new on a repeat click
    expect(await prisma.suppressionEntry.count({ where: { reason: "UNSUBSCRIBED" } })).toBe(1);
  });
});

describe("issue 12: integrity gaps", () => {
  it("a domain block covers subdomains but never public suffixes, shared mail domains or look-alikes", async () => {
    await policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW", CORPORATE_UNCLASSIFIED: "ALLOW" }, requireLegalBasis: false });
    const sub = await mkLead("Sub Co", "info@mail.subco.example");
    const lookalike = await mkLead("Not Sub Co", "info@notsubco.example");
    await addSuppression(prisma, { kind: "DOMAIN", value: "subco.example", reason: "DO_NOT_CONTACT", source: "test", actorId });
    expect((await assessLead(prisma, { businessId: sub.business.id, campaignCountry: "GB" })).decision).toBe("BLOCKED");
    expect((await assessLead(prisma, { businessId: lookalike.business.id, campaignCountry: "GB" })).decision).toBe("ELIGIBLE");
    for (const v of ["co.uk", "example", "gmail.com", "hotmail.co.uk"]) {
      await expect(addSuppression(prisma, { kind: "DOMAIN", value: v, reason: "DO_NOT_CONTACT", source: "test", actorId })).rejects.toThrow();
    }
  });

  it("archiving a campaign records a cancellation event per message and a stop per recipient", async () => {
    await policy();
    await setSenderIdentity(prisma, SENDER, actorId);
    const a = await mkLead("Alpha Hair", "info@alphahair.example");
    const b = await mkLead("Beta Hair", "info@betahair.example");
    const c = await campaignWith([a.business.id, b.business.id]);
    await setCampaignStatus(prisma, c.id, "ARCHIVED", actorId);
    expect(await prisma.outreachEvent.count({ where: { campaignId: c.id, type: "CANCELLED" } })).toBe(2);
    expect(await prisma.outreachEvent.count({ where: { campaignId: c.id, type: "STOPPED" } })).toBe(2);
    expect(await prisma.outreachMessage.count({ where: { campaignId: c.id, status: "CANCELLED" } })).toBe(2);
  });

  it("the database protects suppression history and outreach links", async () => {
    const { business, m } = await readyToSend();
    const unsub = await addSuppression(prisma, { kind: "EMAIL", value: "z@zz.example", reason: "UNSUBSCRIBED", source: "test", actorId });
    const manual = await addSuppression(prisma, { kind: "EMAIL", value: "y@yy.example", reason: "MANUAL", source: "test", actorId });
    await expect(prisma.suppressionEntry.delete({ where: { id: unsub.id } })).rejects.toThrow(/cannot be deleted/);
    await expect(prisma.suppressionEntry.deleteMany({})).rejects.toThrow(/cannot be deleted/);
    await expect(prisma.suppressionEntry.update({ where: { id: unsub.id }, data: { liftedAt: new Date(), liftedById: actorId, liftReason: "trying" } })).rejects.toThrow(/permanent/);
    await expect(prisma.suppressionEntry.update({ where: { id: manual.id }, data: { value: "other@yy.example" } })).rejects.toThrow();
    await expect(liftSuppression(prisma, { id: unsub.id, reason: "Not allowed", actorId })).rejects.toThrow(/permanent/);
    await liftSuppression(prisma, { id: manual.id, reason: "Owner asked to allow it", actorId });
    await expect(prisma.suppressionEntry.update({ where: { id: manual.id }, data: { liftReason: "rewritten later" } })).rejects.toThrow(/lifted/);

    // Businesses with outreach history can't be deleted; outreach events can't be removed.
    await expect(prisma.business.delete({ where: { id: business.id } })).rejects.toThrow();
    const ev = await prisma.outreachEvent.findFirstOrThrow({ where: { messageId: m.id } });
    await expect(prisma.outreachEvent.delete({ where: { id: ev.id } })).rejects.toThrow(/append-only/);
  });
});

it("OutreachError is the error type for refusals", () => {
  expect(new OutreachError("x")).toBeInstanceOf(Error);
});
