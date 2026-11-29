// Campaigns, sequence steps and enrolment. Leads are only enrolled by an
// explicit owner action, and a lead can be in a campaign only once.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ActivityType, type CampaignStatus, type OutreachEventType } from "@/generated/prisma/enums";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { leadFilterSchema } from "@/lib/leads/queries";
import { normalizeEmail } from "@/lib/leads/normalize";
import { assessLead, chooseEmailContact, isReviewCondition } from "./eligibility";
import { getPolicy } from "./policy";

export class OutreachError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutreachError";
  }
}

export async function outreachEvent(
  tx: Db | Tx,
  e: {
    type: OutreachEventType;
    summary: string;
    campaignId?: string | null;
    messageId?: string | null;
    enrollmentId?: string | null;
    businessId?: string | null;
    conversationId?: string | null;
    actorId?: string | null;
    simulated?: boolean;
    provider?: string | null;
    data?: Prisma.InputJsonValue;
  },
) {
  return tx.outreachEvent.create({
    data: {
      type: e.type,
      summary: e.summary,
      campaignId: e.campaignId ?? null,
      messageId: e.messageId ?? null,
      enrollmentId: e.enrollmentId ?? null,
      businessId: e.businessId ?? null,
      conversationId: e.conversationId ?? null,
      actorId: e.actorId ?? null,
      simulated: e.simulated ?? true,
      provider: e.provider ?? null,
      data: e.data,
    },
  });
}

// ─── Campaigns ─────────────────────────────────────────────────────────

export const campaignInputSchema = z.object({
  name: z.string().trim().min(2, "Give the campaign a name.").max(120),
  description: z.string().trim().max(1000).optional().transform((v) => v || undefined),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).default("GB"),
});

export async function createCampaign(db: Db, input: z.input<typeof campaignInputSchema>, actorId: string, steps?: { name: string; delayDays: number; subject: string; body: string }[]) {
  const v = campaignInputSchema.parse(input);
  return db.$transaction(async (tx) => {
    const c = await tx.campaign.create({ data: { name: v.name, description: v.description ?? null, countryCode: v.countryCode, createdById: actorId } });
    if (steps?.length) {
      await tx.sequenceStep.createMany({ data: steps.map((s, i) => ({ campaignId: c.id, position: i + 1, name: s.name, delayDays: i === 0 ? 0 : s.delayDays, subject: s.subject, body: s.body })) });
    }
    await audit(tx, { actorId, action: "campaign.create", entityType: "Campaign", entityId: c.id, data: { name: c.name } });
    return c;
  });
}

function assertEditable(c: { status: CampaignStatus }) {
  if (c.status === "ARCHIVED") throw new OutreachError("This campaign is archived and can't be changed.");
}

export async function updateCampaign(db: Db, id: string, input: z.input<typeof campaignInputSchema>, actorId: string) {
  const v = campaignInputSchema.parse(input);
  const c = await db.campaign.findUniqueOrThrow({ where: { id } });
  assertEditable(c);
  const updated = await db.campaign.update({ where: { id }, data: { name: v.name, description: v.description ?? null, countryCode: v.countryCode } });
  await audit(db, { actorId, action: "campaign.update", entityType: "Campaign", entityId: id, data: { name: v.name, countryCode: v.countryCode } });
  return updated;
}

/** Copies name, description, audience filter and steps. Never copies recipients or messages. */
export async function duplicateCampaign(db: Db, id: string, actorId: string) {
  const src = await db.campaign.findUniqueOrThrow({ where: { id }, include: { steps: { orderBy: { position: "asc" } } } });
  return db.$transaction(async (tx) => {
    const c = await tx.campaign.create({
      data: {
        name: `${src.name} (copy)`.slice(0, 120),
        description: src.description,
        countryCode: src.countryCode,
        audienceFilter: src.audienceFilter ?? undefined,
        duplicatedFromId: src.id,
        createdById: actorId,
      },
    });
    if (src.steps.length) {
      await tx.sequenceStep.createMany({
        data: src.steps.map((s) => ({ campaignId: c.id, position: s.position, name: s.name, delayDays: s.delayDays, subject: s.subject, body: s.body })),
      });
    }
    await audit(tx, { actorId, action: "campaign.duplicate", entityType: "Campaign", entityId: c.id, data: { from: src.id } });
    return c;
  });
}

const TRANSITIONS: Record<CampaignStatus, CampaignStatus[]> = {
  DRAFT: ["READY_FOR_REVIEW", "ARCHIVED"],
  READY_FOR_REVIEW: ["DRAFT", "ACTIVE", "ARCHIVED"],
  ACTIVE: ["PAUSED", "ARCHIVED"],
  PAUSED: ["ACTIVE", "ARCHIVED"],
  ARCHIVED: [],
};

export async function setCampaignStatus(db: Db, id: string, to: CampaignStatus, actorId: string) {
  return db.$transaction(async (tx) => {
    const c = await tx.campaign.findUniqueOrThrow({ where: { id }, include: { steps: true } });
    if (c.status === to) return c;
    if (!TRANSITIONS[c.status].includes(to)) throw new OutreachError(`A ${c.status.toLowerCase().replace(/_/g, " ")} campaign can't move to ${to.toLowerCase().replace(/_/g, " ")}.`);
    if ((to === "READY_FOR_REVIEW" || to === "ACTIVE") && c.steps.length === 0) throw new OutreachError("Add at least one sequence step first.");
    const updated = await tx.campaign.update({ where: { id }, data: { status: to, archivedAt: to === "ARCHIVED" ? new Date() : null } });
    if (to === "ARCHIVED") {
      // Archiving cancels everything that hasn't been sent, with an event per message and per recipient.
      const enrollments = await tx.campaignEnrollment.findMany({ where: { campaignId: id }, select: { id: true, businessId: true, status: true } });
      for (const e of enrollments) {
        await cancelPendingMessages(tx, e.id, "Campaign archived", actorId);
        if (e.status === "ACTIVE") {
          await tx.campaignEnrollment.update({ where: { id: e.id }, data: { status: "STOPPED", stopReason: "Campaign archived" } });
          await outreachEvent(tx, { type: "STOPPED", summary: "Sequence stopped: campaign archived", campaignId: id, enrollmentId: e.id, businessId: e.businessId, actorId, simulated: false });
        }
      }
    }
    await outreachEvent(tx, { type: "CAMPAIGN_STATUS", summary: `Campaign ${c.status.toLowerCase()} → ${to.toLowerCase()}`, campaignId: id, actorId, simulated: false, data: { from: c.status, to } });
    await audit(tx, { actorId, action: "campaign.status", entityType: "Campaign", entityId: id, data: { from: c.status, to } });
    return updated;
  });
}

// ─── Sequence steps ────────────────────────────────────────────────────

export const stepInputSchema = z.object({
  name: z.string().trim().min(1, "Name the step.").max(80),
  delayDays: z.coerce.number().int().min(0).max(90),
  subject: z.string().trim().min(1, "Write a subject.").max(200),
  body: z.string().trim().min(20, "Write the message (20+ characters).").max(10_000),
});

export async function addStep(db: Db, campaignId: string, input: z.input<typeof stepInputSchema>, actorId: string) {
  const v = stepInputSchema.parse(input);
  const c = await db.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { steps: true } });
  assertEditable(c);
  const position = c.steps.length + 1;
  const step = await db.sequenceStep.create({ data: { campaignId, position, name: v.name, delayDays: position === 1 ? 0 : v.delayDays, subject: v.subject, body: v.body } });
  await audit(db, { actorId, action: "campaign.step_add", entityType: "SequenceStep", entityId: step.id, data: { campaignId, position } });
  return step;
}

export async function updateStep(db: Db, stepId: string, input: z.input<typeof stepInputSchema>, actorId: string) {
  const v = stepInputSchema.parse(input);
  const s = await db.sequenceStep.findUniqueOrThrow({ where: { id: stepId }, include: { campaign: true } });
  assertEditable(s.campaign);
  const updated = await db.sequenceStep.update({
    where: { id: stepId },
    data: { name: v.name, delayDays: s.position === 1 ? 0 : v.delayDays, subject: v.subject, body: v.body },
  });
  await audit(db, { actorId, action: "campaign.step_update", entityType: "SequenceStep", entityId: stepId });
  return updated;
}

/** Moves a step up or down by swapping positions with its neighbour. */
export async function moveStep(db: Db, stepId: string, direction: "up" | "down", actorId: string) {
  return db.$transaction(async (tx) => {
    const s = await tx.sequenceStep.findUniqueOrThrow({ where: { id: stepId }, include: { campaign: true } });
    assertEditable(s.campaign);
    const target = s.position + (direction === "up" ? -1 : 1);
    const other = await tx.sequenceStep.findFirst({ where: { campaignId: s.campaignId, position: target } });
    if (!other) return s;
    if (await tx.outreachMessage.count({ where: { stepId: { in: [s.id, other.id] }, status: "SENT" } })) {
      throw new OutreachError("Steps that already have sent messages can't be reordered.");
    }
    await tx.sequenceStep.update({ where: { id: other.id }, data: { position: s.position, delayDays: s.position === 1 ? 0 : other.delayDays } });
    const moved = await tx.sequenceStep.update({ where: { id: s.id }, data: { position: target, delayDays: target === 1 ? 0 : s.delayDays } });
    await audit(tx, { actorId, action: "campaign.step_move", entityType: "SequenceStep", entityId: s.id, data: { from: s.position, to: target } });
    return moved;
  });
}

export async function deleteStep(db: Db, stepId: string, actorId: string) {
  return db.$transaction(async (tx) => {
    const s = await tx.sequenceStep.findUniqueOrThrow({ where: { id: stepId }, include: { campaign: true } });
    assertEditable(s.campaign);
    if (await tx.outreachMessage.count({ where: { stepId } })) throw new OutreachError("This step already has messages; it can't be deleted.");
    await tx.sequenceStep.delete({ where: { id: stepId } });
    await tx.sequenceStep.updateMany({ where: { campaignId: s.campaignId, position: { gt: s.position } }, data: { position: { decrement: 1 } } });
    const first = await tx.sequenceStep.findFirst({ where: { campaignId: s.campaignId, position: 1 } });
    if (first && first.delayDays !== 0) await tx.sequenceStep.update({ where: { id: first.id }, data: { delayDays: 0 } });
    await audit(tx, { actorId, action: "campaign.step_delete", entityType: "SequenceStep", entityId: stepId, data: { campaignId: s.campaignId } });
  });
}

// ─── Audience and enrolment ────────────────────────────────────────────

export async function saveAudienceFilter(db: Db, campaignId: string, filter: Record<string, unknown>, actorId: string) {
  const parsed = leadFilterSchema.parse(filter);
  const c = await db.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  assertEditable(c);
  await db.campaign.update({ where: { id: campaignId }, data: { audienceFilter: parsed as Prisma.InputJsonValue } });
  await audit(db, { actorId, action: "campaign.audience", entityType: "Campaign", entityId: campaignId, data: parsed as Prisma.InputJsonValue });
}

/**
 * Enrols the chosen leads. Already-enrolled leads are skipped (a lead can be in
 * a campaign once), and so are leads whose address is already used by another
 * recipient of this campaign (one address per campaign, enforced by a unique
 * index). Each enrolment stores its eligibility at that moment; eligibility is
 * checked again before approval and before sending.
 */
export async function enrollLeads(db: Db, args: { campaignId: string; businessIds: string[]; actorId: string }) {
  const c = await db.campaign.findUniqueOrThrow({ where: { id: args.campaignId } });
  assertEditable(c);
  const ids = [...new Set(args.businessIds)];
  let enrolled = 0;
  let alreadyEnrolled = 0;
  let duplicateAddress = 0;
  const decisions = { ELIGIBLE: 0, REVIEW_REQUIRED: 0, BLOCKED: 0 };
  for (const businessId of ids) {
    const exists = await db.campaignEnrollment.findUnique({ where: { campaignId_businessId: { campaignId: c.id, businessId } } });
    if (exists) {
      alreadyEnrolled++;
      continue;
    }
    const b = await db.business.findUniqueOrThrow({ where: { id: businessId }, include: { contacts: true } });
    const contact = chooseEmailContact(b.contacts);
    const emailNormalized = contact ? normalizeEmail(contact.value) : null;
    if (emailNormalized && (await db.campaignEnrollment.findFirst({ where: { campaignId: c.id, emailNormalized } }))) {
      duplicateAddress++;
      continue;
    }
    const result = await assessLead(db, { businessId, campaignCountry: c.countryCode, contactId: contact?.id ?? null });
    try {
      await db.$transaction(async (tx) => {
        const e = await tx.campaignEnrollment.create({
          data: {
            campaignId: c.id,
            businessId,
            contactId: contact?.id ?? null,
            emailNormalized,
            eligibility: result.decision,
            eligibilityDetail: result as unknown as Prisma.InputJsonValue,
            enrolledById: args.actorId,
          },
        });
        await outreachEvent(tx, { type: "ENROLLED", summary: `Enrolled (${result.decision.toLowerCase().replace(/_/g, " ")})`, campaignId: c.id, enrollmentId: e.id, businessId, actorId: args.actorId, simulated: false });
        await tx.activity.create({ data: { businessId, type: ActivityType.OUTREACH_ENROLLED, summary: `Added to campaign "${c.name}"`, data: { campaignId: c.id }, actorId: args.actorId } });
      });
      enrolled++;
      decisions[result.decision]++;
    } catch (err) {
      // A concurrent enrolment hits a unique rule: the same lead, or the same address.
      if ((err as { code?: string }).code !== "P2002") throw err;
      const sameLead = await db.campaignEnrollment.findUnique({ where: { campaignId_businessId: { campaignId: c.id, businessId } } });
      if (sameLead) alreadyEnrolled++;
      else duplicateAddress++;
    }
  }
  await audit(db, { actorId: args.actorId, action: "campaign.enroll", entityType: "Campaign", entityId: c.id, data: { enrolled, alreadyEnrolled, duplicateAddress, ...decisions } });
  return { enrolled, alreadyEnrolled, duplicateAddress, ...decisions };
}

/** Excludes one recipient from a campaign: pending messages are cancelled. */
export async function excludeEnrollment(db: Db, args: { enrollmentId: string; reason: string; actorId: string }) {
  if (args.reason.trim().length < 3) throw new OutreachError("Say why this recipient is excluded.");
  return db.$transaction(async (tx) => {
    const e = await tx.campaignEnrollment.findUniqueOrThrow({ where: { id: args.enrollmentId } });
    if (e.status === "EXCLUDED") return e;
    const updated = await tx.campaignEnrollment.update({ where: { id: e.id }, data: { status: "EXCLUDED", excludedReason: args.reason.trim() } });
    await cancelPendingMessages(tx, e.id, `Recipient excluded: ${args.reason.trim()}`, args.actorId);
    await outreachEvent(tx, { type: "EXCLUDED", summary: `Excluded: ${args.reason.trim()}`, campaignId: e.campaignId, enrollmentId: e.id, businessId: e.businessId, actorId: args.actorId, simulated: false });
    await audit(tx, { actorId: args.actorId, action: "campaign.exclude", entityType: "CampaignEnrollment", entityId: e.id, data: { reason: args.reason.trim() } });
    return updated;
  });
}

export async function cancelPendingMessages(tx: Db | Tx, enrollmentId: string, why: string, actorId: string | null) {
  // A message mid-send (SENDING) is left to finish: the send re-checks suppression after claiming it.
  const pending = await tx.outreachMessage.findMany({ where: { enrollmentId, status: { in: ["DRAFT", "APPROVED", "FAILED"] } }, select: { id: true, campaignId: true, businessId: true } });
  for (const m of pending) {
    await tx.outreachMessage.update({ where: { id: m.id }, data: { status: "CANCELLED" } });
    await outreachEvent(tx, { type: "CANCELLED", summary: why, campaignId: m.campaignId, messageId: m.id, enrollmentId, businessId: m.businessId, actorId, simulated: false });
  }
  return pending.length;
}

/**
 * Stops every active enrolment, in every campaign, that writes to this address
 * (and, when given, to this business), and cancels its pending messages. Used for
 * replies, bounces, unsubscribes and complaints. Idempotent: enrolments already
 * stopped are left alone and nothing new is recorded for them.
 */
export async function stopAllOutreachFor(
  tx: Db | Tx,
  args: { email?: string | null; businessId?: string | null; enrollmentId?: string | null; why: string; actorId: string | null; simulated: boolean },
) {
  const email = args.email ? normalizeEmail(args.email) : null;
  const or: Prisma.CampaignEnrollmentWhereInput[] = [];
  if (email) or.push({ emailNormalized: email });
  if (args.businessId) or.push({ businessId: args.businessId });
  if (args.enrollmentId) or.push({ id: args.enrollmentId });
  if (!or.length) return 0;
  const active = await tx.campaignEnrollment.findMany({ where: { status: "ACTIVE", OR: or } });
  for (const e of active) {
    await tx.campaignEnrollment.update({ where: { id: e.id }, data: { status: "STOPPED", stopReason: args.why } });
    await cancelPendingMessages(tx, e.id, `Sequence stopped: ${args.why.toLowerCase()}`, args.actorId);
    await outreachEvent(tx, { type: "STOPPED", summary: `Sequence stopped: ${args.why.toLowerCase()}`, campaignId: e.campaignId, enrollmentId: e.id, businessId: e.businessId, actorId: args.actorId, simulated: args.simulated });
  }
  return active.length;
}

/**
 * Records a human review of ONE eligibility condition for a contact. Everything is
 * resolved on the server: the contact must belong to the business, the policy is
 * the business's current one, and the version the reviewer saw must still be the
 * current version (a stale or forged version is refused).
 */
export async function recordContactReview(
  db: Db,
  args: {
    businessId: string;
    contactId: string;
    condition: string;
    /** The policy version shown to the reviewer. */
    expectedPolicyVersion: number;
    decision: "ELIGIBLE" | "BLOCKED";
    legalBasis: string;
    notes?: string;
    actorId: string;
  },
) {
  if (!isReviewCondition(args.condition)) throw new OutreachError("That check can't be answered by a review.");
  if (args.legalBasis.trim().length < 10) throw new OutreachError("Describe what was checked and the basis relied on (10+ characters).");
  const contact = await db.contact.findUnique({ where: { id: args.contactId } });
  if (!contact || contact.businessId !== args.businessId) throw new OutreachError("That contact doesn't belong to this lead.");
  if (contact.type !== "EMAIL") throw new OutreachError("Only email contacts can be reviewed for outreach.");
  const business = await db.business.findUniqueOrThrow({ where: { id: args.businessId } });
  const policy = await getPolicy(db, business.countryCode, business.dataOrigin === "REAL" ? "LIVE" : "DEMO");
  if (!policy) throw new OutreachError("There is no outreach policy for this lead's country yet.");
  if (policy.status !== "REVIEWED") throw new OutreachError("Review the country policy first (Settings → Outreach).");
  if (args.expectedPolicyVersion !== policy.version) {
    throw new OutreachError(`The policy changed (now version ${policy.version}) since this page was opened. Reload it and review again.`);
  }
  const r = await db.contactEligibilityReview.create({
    data: {
      contactId: contact.id,
      businessId: business.id,
      policyId: policy.id,
      policyVersion: policy.version,
      condition: args.condition,
      decision: args.decision,
      legalBasis: args.legalBasis.trim(),
      notes: args.notes?.trim() || null,
      reviewedById: args.actorId,
    },
  });
  await audit(db, {
    actorId: args.actorId,
    action: "outreach.contact_review",
    entityType: "Contact",
    entityId: contact.id,
    data: { condition: args.condition, decision: args.decision, policyVersion: policy.version, legalBasis: r.legalBasis },
  });
  return r;
}
