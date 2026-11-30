// Messages: draft → (edit) → approve / reject → send (simulated) → events.
// A drafted message is never treated as approved. Approval and sending each
// re-check content, recipient, sender, suppression and eligibility. In Phase 3
// every send and event is simulated through the fake provider and labelled so.
//
// The editable body never contains the footer. The footer (sender identity and
// signed unsubscribe link) is built by the server from Settings every time a
// message is previewed or sent, so an edit can't remove or replace it.
import crypto from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { ActivityType, type PipelineStage } from "@/generated/prisma/enums";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { STAGE_ORDER } from "@/lib/leads/constants";
import { normalizeEmail } from "@/lib/leads/normalize";
import { changeStage, changeStageInTx } from "@/lib/leads/service";
import { OutreachError, outreachEvent, stopAllOutreachFor } from "./campaigns";
import { assessLead } from "./eligibility";
import { checkContent, complianceFooter, publicUnsubscribeAvailable, renderTemplate, resolveVariables, senderHash, unsubscribeUrl, type MessageWarning } from "./personalize";
import { realDataGate } from "@/lib/real-data-gate";
import { SAFETY } from "@/lib/safety";
import { assertProviderAllowed, getEmailProvider, manualSendProvider, type EmailProvider, type FakeEmailProvider, type ProviderEvent, type ProviderEventType } from "./provider";
import { addSuppression, findSuppressions, lockSuppressions, normalizeSuppressionValue } from "./suppression";
import { getSenderIdentity, killSwitchEngaged, setSenderIdentity, type SenderIdentity } from "./settings";

const DAY = 86_400_000;

/** The Message-ID our outgoing messages carry, so a reply's In-Reply-To can point back at them. */
export const OUTBOUND_REF_DOMAIN = "outreach.lumiere-growth.invalid";
export function outboundMessageRef(idempotencyKey: string) {
  return `<${idempotencyKey}@${OUTBOUND_REF_DOMAIN}>`;
}
/** A send claim older than this is treated as interrupted (outcome unknown). */
export const STALE_SEND_MS = 5 * 60_000;

export const hasBlockingWarning = (w: unknown) => Array.isArray(w) && (w as MessageWarning[]).some((x) => x.severity === "block");
const blocking = (ws: MessageWarning[]) => ws.filter((w) => w.severity === "block");

/**
 * The footer for one message, built from trusted settings and a signed token.
 * A real salon only gets the unsubscribe link when APP_URL is a public HTTPS
 * address (a link to this computer wouldn't work); otherwise it is told to reply
 * "unsubscribe".
 */
export function messageFooter(sender: SenderIdentity | null, messageId: string | null, opts: { real?: boolean } = {}) {
  if (opts.real && !publicUnsubscribeAvailable()) return complianceFooter(sender, null);
  return complianceFooter(sender, messageId ? unsubscribeUrl(messageId) : "[unsubscribe link added when drafted]");
}

/** Exactly what is (or would be) sent: the stored body plus the server-built footer. */
export function composeText(body: string, sender: SenderIdentity | null, messageId: string | null, opts: { real?: boolean } = {}) {
  return body.trim() + messageFooter(sender, messageId, opts);
}

/** Renders one step for one enrolment (used for drafts and previews). */
export async function renderForEnrollment(db: Db | Tx, args: { enrollmentId: string; stepId: string; messageId?: string }) {
  const e = await db.campaignEnrollment.findUniqueOrThrow({ where: { id: args.enrollmentId } });
  const step = await db.sequenceStep.findUniqueOrThrow({ where: { id: args.stepId } });
  const b = await db.business.findUniqueOrThrow({ where: { id: e.businessId }, include: { contacts: true, evidence: true } });
  const contact = b.contacts.find((c) => c.id === e.contactId) ?? null;
  const sender = await getSenderIdentity(db);
  const values = resolveVariables({ business: b, contact, evidence: b.evidence, sender });
  const subject = renderTemplate(step.subject, values);
  const body = renderTemplate(step.body, values);
  const used = new Map([...subject.used, ...body.used].map((u) => [u.variable, u]));
  const subjectText = subject.text.replace(/\s+/g, " ").trim();
  const content = body.text.trim();
  const warnings: MessageWarning[] = [...subject.warnings, ...body.warnings, ...checkContent(subjectText, content)];
  if (!sender) warnings.push({ code: "no_sender", severity: "block", message: "Sender identity is not set (Settings → Outreach)" });
  if (!contact || contact.type !== "EMAIL") warnings.push({ code: "no_email", severity: "block", message: "No email address for this recipient" });
  return {
    subject: subjectText,
    content,
    footer: messageFooter(sender, args.messageId ?? null, { real: b.dataOrigin === "REAL" }),
    used: [...used.values()],
    warnings: dedupe(warnings),
    contact,
    business: b,
  };
}

function dedupe(ws: MessageWarning[]) {
  const seen = new Set<string>();
  return ws.filter((w) => (seen.has(w.code + w.message) ? false : (seen.add(w.code + w.message), true)));
}

/**
 * Drafts one step for every active, non-blocked enrolment that doesn't have it yet.
 * Step 1 drafts straight away; later steps only after the previous step was sent.
 */
export async function draftStep(db: Db, args: { campaignId: string; stepId: string; actorId: string | null }) {
  const c = await db.campaign.findUniqueOrThrow({ where: { id: args.campaignId }, include: { steps: { orderBy: { position: "asc" } } } });
  if (c.status === "ARCHIVED") throw new OutreachError("This campaign is archived.");
  const step = c.steps.find((s) => s.id === args.stepId);
  if (!step) throw new OutreachError("Unknown step.");
  const prev = c.steps.find((s) => s.position === step.position - 1) ?? null;
  const enrollments = await db.campaignEnrollment.findMany({ where: { campaignId: c.id, status: "ACTIVE" } });
  let drafted = 0;
  let skippedBlocked = 0;
  let waiting = 0;
  for (const e of enrollments) {
    if (await db.outreachMessage.findUnique({ where: { enrollmentId_stepId: { enrollmentId: e.id, stepId: step.id } } })) continue;
    let scheduledFor: Date | null = null;
    if (prev) {
      const prevMsg = await db.outreachMessage.findUnique({ where: { enrollmentId_stepId: { enrollmentId: e.id, stepId: prev.id } } });
      if (!prevMsg || prevMsg.status !== "SENT" || !prevMsg.sentAt) {
        waiting++;
        continue;
      }
      scheduledFor = new Date(prevMsg.sentAt.getTime() + step.delayDays * DAY);
    }
    const elig = await assessLead(db, { businessId: e.businessId, campaignCountry: c.countryCode, contactId: e.contactId });
    if (elig.decision === "BLOCKED") {
      skippedBlocked++;
      continue;
    }
    await createDraft(db, { enrollmentId: e.id, stepId: step.id, scheduledFor, actorId: args.actorId });
    drafted++;
  }
  return { drafted, skippedBlocked, waitingForPreviousStep: waiting };
}

async function createDraft(db: Db, args: { enrollmentId: string; stepId: string; scheduledFor: Date | null; actorId: string | null }) {
  return db.$transaction(async (tx) => {
    const e = await tx.campaignEnrollment.findUniqueOrThrow({ where: { id: args.enrollmentId } });
    const placeholder = await tx.outreachMessage.create({
      data: {
        campaignId: e.campaignId,
        enrollmentId: e.id,
        stepId: args.stepId,
        businessId: e.businessId,
        contactId: e.contactId,
        toEmail: "",
        subject: "",
        body: "",
        personalization: [],
        warnings: [],
        scheduledFor: args.scheduledFor,
      },
    });
    const r = await renderForEnrollment(tx, { enrollmentId: e.id, stepId: args.stepId, messageId: placeholder.id });
    const m = await tx.outreachMessage.update({
      where: { id: placeholder.id },
      data: {
        toEmail: (r.contact && normalizeEmail(r.contact.value)) ?? "",
        subject: r.subject,
        body: r.content,
        personalization: r.used as unknown as Prisma.InputJsonValue,
        warnings: r.warnings as unknown as Prisma.InputJsonValue,
        idempotencyKey: `lge-msg-${placeholder.id}`,
        legacyFooter: false,
      },
    });
    await outreachEvent(tx, { type: "DRAFTED", summary: "Drafted from the sequence template", campaignId: e.campaignId, messageId: m.id, enrollmentId: e.id, businessId: e.businessId, actorId: args.actorId, simulated: false });
    return m;
  });
}

/**
 * Brings a draft's recipient up to date with its contact. If the address changed,
 * the enrolment's address and the draft's recipient are updated (the one-address-
 * per-campaign rule still applies) and the change is recorded.
 */
async function syncRecipient(db: Db, m: { id: string; contactId: string | null; toEmail: string; enrollmentId: string; campaignId: string; businessId: string }, actorId: string) {
  if (!m.contactId) return { changed: false };
  const contact = await db.contact.findUnique({ where: { id: m.contactId } });
  if (!contact || contact.type !== "EMAIL" || contact.verification === "INVALID") return { changed: false };
  const current = normalizeEmail(contact.value);
  if (!current || current === normalizeEmail(m.toEmail)) return { changed: false };
  try {
    await db.$transaction(async (tx) => {
      await tx.campaignEnrollment.update({ where: { id: m.enrollmentId }, data: { emailNormalized: current } });
      await tx.outreachMessage.update({ where: { id: m.id }, data: { toEmail: current } });
      await outreachEvent(tx, { type: "EDITED", summary: `Recipient updated from ${m.toEmail || "(none)"} to ${current}`, campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, actorId, simulated: false });
    });
    return { changed: true };
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return { changed: false, conflict: true };
    throw err;
  }
}

/** Re-renders unedited drafts and updates every draft's recipient after the template or the CRM data changed. */
export async function refreshDrafts(db: Db, campaignId: string, actorId: string) {
  const drafts = await db.outreachMessage.findMany({ where: { campaignId, status: "DRAFT" } });
  const sender = await getSenderIdentity(db);
  let conflicts = 0;
  for (const m of drafts) {
    const sync = await syncRecipient(db, m, actorId);
    if (sync.conflict) conflicts++;
    if (!m.editedManually) {
      const r = await renderForEnrollment(db, { enrollmentId: m.enrollmentId, stepId: m.stepId, messageId: m.id });
      await db.outreachMessage.update({
        where: { id: m.id },
        data: { subject: r.subject, body: r.content, personalization: r.used as unknown as Prisma.InputJsonValue, warnings: r.warnings as unknown as Prisma.InputJsonValue, legacyFooter: false },
      });
    } else {
      // An edited draft keeps its text. A legacy draft loses the footer it used to carry.
      let body = m.body;
      if (m.legacyFooter) {
        const cut = body.lastIndexOf("\n\n--\n");
        if (cut >= 0) body = body.slice(0, cut).trimEnd();
      }
      const warnings = editedWarnings(m.subject, body, sender);
      await db.outreachMessage.update({ where: { id: m.id }, data: { body, warnings: warnings as unknown as Prisma.InputJsonValue, legacyFooter: false } });
    }
  }
  await audit(db, { actorId, action: "outreach.refresh_drafts", entityType: "Campaign", entityId: campaignId, data: { count: drafts.length, conflicts } });
  return drafts.length;
}

function editedWarnings(subject: string, body: string, sender: SenderIdentity | null): MessageWarning[] {
  const warnings: MessageWarning[] = checkContent(subject, body);
  if (!sender) warnings.push({ code: "no_sender", severity: "block", message: "Sender identity is not set (Settings → Outreach)" });
  warnings.push({ code: "edited", severity: "info", message: "Edited by hand: check that the personalisation sources still match the text" });
  return dedupe(warnings);
}

/** Edits the subject and the body. The footer is not part of the editable text and can't be changed. */
export async function editMessage(db: Db, args: { messageId: string; subject: string; body: string; actorId: string }) {
  return db.$transaction(async (tx) => {
    const m = await tx.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId } });
    if (!["DRAFT", "REJECTED", "FAILED"].includes(m.status)) throw new OutreachError("Only drafts, rejected and failed messages can be edited.");
    const subject = args.subject.replace(/\s+/g, " ").trim().slice(0, 200);
    const body = args.body.trim().slice(0, 10_000);
    const warnings = editedWarnings(subject, body, await getSenderIdentity(tx));
    const updated = await tx.outreachMessage.update({
      where: { id: m.id },
      data: {
        subject,
        body,
        warnings: warnings as unknown as Prisma.InputJsonValue,
        editedManually: true,
        legacyFooter: false,
        status: "DRAFT",
        rejectedAt: null,
        rejectedById: null,
        rejectReason: null,
        ...clearedApproval,
      },
    });
    await outreachEvent(tx, { type: "EDITED", summary: "Message edited", campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, actorId: args.actorId, simulated: false });
    await audit(tx, { actorId: args.actorId, action: "outreach.message_edit", entityType: "OutreachMessage", entityId: m.id });
    return updated;
  });
}

const clearedApproval = {
  approvedAt: null,
  approvedById: null,
  approvalEligibility: Prisma.DbNull,
  approvedSenderHash: null,
  approvedToEmail: null,
  approvedContentHash: null,
  sendingStartedAt: null,
} as const;

/** Why the stored recipient can't be used any more (null = fine). Never sends to an address the CRM no longer has. */
async function recipientProblem(db: Db | Tx, m: { contactId: string | null; toEmail: string; enrollmentId: string }): Promise<string | null> {
  if (!m.contactId) return "The recipient's contact was removed from the lead";
  const contact = await db.contact.findUnique({ where: { id: m.contactId } });
  if (!contact) return "The recipient's contact was removed from the lead";
  if (contact.type !== "EMAIL") return "The recipient's contact is not an email address";
  if (contact.verification === "INVALID") return "The recipient's address is marked invalid";
  const current = normalizeEmail(contact.value);
  const stored = normalizeEmail(m.toEmail);
  if (!current || !stored || current !== stored) return `The address changed (${m.toEmail || "none"} → ${contact.value}): refresh the draft and review it again`;
  const e = await db.campaignEnrollment.findUnique({ where: { id: m.enrollmentId } });
  if (e?.emailNormalized && e.emailNormalized !== stored) return "The recipient address doesn't match the enrolment: refresh the draft";
  return null;
}

/** Content problems found now (stored warnings are not trusted on their own). */
function contentProblems(m: { subject: string; body: string; warnings: unknown }) {
  const fresh = blocking(checkContent(m.subject, m.body));
  const stored = Array.isArray(m.warnings) ? blocking(m.warnings as MessageWarning[]) : [];
  return dedupe([...stored, ...fresh]);
}

/** Approves one message after fresh checks. The owner must confirm every statement is accurate. */
export async function approveMessage(db: Db, args: { messageId: string; actorId: string; confirmedAccurate: boolean }) {
  if (!args.confirmedAccurate) throw new OutreachError("Confirm that you've read the message and every statement in it is accurate.");
  return db.$transaction(async (tx) => {
    const m = await tx.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId }, include: { campaign: true, enrollment: true } });
    if (m.status !== "DRAFT") throw new OutreachError(`Only drafts can be approved (this one is ${m.status.toLowerCase()}).`);
    if (m.campaign.status === "ARCHIVED") throw new OutreachError("The campaign is archived.");
    if (m.enrollment.status !== "ACTIVE") throw new OutreachError(`The recipient is ${m.enrollment.status.toLowerCase()} in this campaign.`);
    if (m.legacyFooter) throw new OutreachError("This draft was made before footers were kept separate: refresh drafts (or edit it) first.");
    const problems = contentProblems(m);
    if (problems.length) throw new OutreachError(`Fix the blocking problems in the message first: ${problems.map((p) => p.message).join("; ")}`);
    const recipient = await recipientProblem(tx, m);
    if (recipient) throw new OutreachError(recipient);
    const sender = await getSenderIdentity(tx);
    if (!sender) throw new OutreachError("Set the sender identity first (Settings → Outreach).");
    const elig = await assessLead(tx, { businessId: m.businessId, campaignCountry: m.campaign.countryCode, contactId: m.contactId });
    if (elig.decision !== "ELIGIBLE") throw new OutreachError(`Not eligible right now: ${elig.reasons.join("; ")}`);
    const now = new Date();
    const updated = await tx.outreachMessage.update({
      where: { id: m.id },
      data: {
        status: "APPROVED",
        approvedById: args.actorId,
        approvedAt: now,
        approvalEligibility: elig as unknown as Prisma.InputJsonValue,
        approvedSenderHash: senderHash(sender),
        approvedToEmail: normalizeEmail(m.toEmail),
        approvedContentHash: approvalHash(m, senderHash(sender)),
      },
    });
    await outreachEvent(tx, { type: "APPROVED", summary: "Approved for sending", campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, actorId: args.actorId, simulated: false });
    await audit(tx, { actorId: args.actorId, action: "outreach.message_approve", entityType: "OutreachMessage", entityId: m.id, data: { eligibility: elig.decision, policyVersion: elig.policyVersion } });
    return updated;
  });
}

/** Moves an approved (or claimed) message back to draft, recording why. Returns false if it wasn't in that state. */
export async function revokeApproval(db: Db | Tx, args: { messageId: string; from: "APPROVED" | "SENDING"; why: string; actorId: string | null }) {
  const r = await db.outreachMessage.updateMany({ where: { id: args.messageId, status: args.from }, data: { status: "DRAFT", ...clearedApproval } });
  if (!r.count) return false;
  const m = await db.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId } });
  await outreachEvent(db, { type: "APPROVAL_REVOKED", summary: `Approval withdrawn: ${args.why}`, campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, actorId: args.actorId, simulated: false });
  await audit(db, { actorId: args.actorId, action: "outreach.approval_revoked", entityType: "OutreachMessage", entityId: m.id, data: { why: args.why } });
  return true;
}

/** Saves the sender identity. Approvals given for a different identity are withdrawn. */
export async function updateSenderIdentity(db: Db, identity: SenderIdentity, actorId: string) {
  await setSenderIdentity(db, identity, actorId);
  const hash = senderHash(identity);
  const approved = await db.outreachMessage.findMany({ where: { status: "APPROVED" }, select: { id: true, approvedSenderHash: true } });
  let revoked = 0;
  for (const m of approved) {
    if (m.approvedSenderHash !== hash && (await revokeApproval(db, { messageId: m.id, from: "APPROVED", why: "the sender identity changed", actorId }))) revoked++;
  }
  return { revoked };
}

export async function rejectMessage(db: Db, args: { messageId: string; actorId: string; reason: string }) {
  if (args.reason.trim().length < 3) throw new OutreachError("Say why the message is rejected.");
  return db.$transaction(async (tx) => {
    const m = await tx.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId } });
    if (!["DRAFT", "APPROVED"].includes(m.status)) throw new OutreachError(`A ${m.status.toLowerCase()} message can't be rejected.`);
    const updated = await tx.outreachMessage.updateMany({
      where: { id: m.id, status: { in: ["DRAFT", "APPROVED"] } },
      data: { status: "REJECTED", rejectedById: args.actorId, rejectedAt: new Date(), rejectReason: args.reason.trim(), ...clearedApproval },
    });
    if (!updated.count) throw new OutreachError("The message changed while you were rejecting it. Reload and try again.");
    await outreachEvent(tx, { type: "REJECTED", summary: `Rejected: ${args.reason.trim()}`, campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, actorId: args.actorId, simulated: false });
    await audit(tx, { actorId: args.actorId, action: "outreach.message_reject", entityType: "OutreachMessage", entityId: m.id, data: { reason: args.reason.trim() } });
    return tx.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
  });
}

/**
 * Releases send claims that were interrupted (for example the app stopped after
 * claiming). The outcome is unknown, so they become FAILED, never back to
 * APPROVED: a person must check and return them to drafts before another try.
 */
export async function releaseStaleSends(db: Db, now = new Date()) {
  const stale = await db.outreachMessage.findMany({ where: { status: "SENDING", sendingStartedAt: { lt: new Date(now.getTime() - STALE_SEND_MS) } } });
  for (const m of stale) {
    const r = await db.outreachMessage.updateMany({
      where: { id: m.id, status: "SENDING" },
      data: { status: "FAILED", sendingStartedAt: null, lastSendError: "Interrupted while sending: the outcome is unknown. Check before trying again." },
    });
    if (r.count) await outreachEvent(db, { type: "FAILED", summary: "Send interrupted: outcome unknown", campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, simulated: true });
  }
  return stale.length;
}

/** A failed message goes back to drafts; it needs a fresh review and approval before another send. */
export async function returnFailedToDraft(db: Db, args: { messageId: string; actorId: string }) {
  const r = await db.outreachMessage.updateMany({ where: { id: args.messageId, status: "FAILED" }, data: { status: "DRAFT", ...clearedApproval } });
  if (!r.count) throw new OutreachError("Only failed messages can be returned to drafts.");
  const m = await db.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId } });
  await outreachEvent(db, { type: "APPROVAL_REVOKED", summary: "Returned to drafts after a failed send", campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, actorId: args.actorId, simulated: false });
  await audit(db, { actorId: args.actorId, action: "outreach.message_return_to_draft", entityType: "OutreachMessage", entityId: m.id });
  return m;
}

/** Fingerprint of exactly what was approved: any change to it voids the approval. */
export function approvalHash(m: { subject: string; body: string; toEmail: string; campaignId: string; stepId: string }, senderFingerprint: string) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([m.subject, m.body, normalizeEmail(m.toEmail), senderFingerprint, m.campaignId, m.stepId]))
    .digest("hex");
}

/** Unsubscribe headers: the one-click link when it is reachable, otherwise a mailto to the reply-to address. */
function listUnsubscribeHeaders(messageId: string, sender: SenderIdentity, real: boolean, idempotencyKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { "Message-ID": outboundMessageRef(idempotencyKey ?? `lge-msg-${messageId}`) };
  if (!real || publicUnsubscribeAvailable()) {
    headers["List-Unsubscribe"] = `<${unsubscribeUrl(messageId)}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  } else {
    headers["List-Unsubscribe"] = `<mailto:${sender.replyTo}?subject=unsubscribe>`;
  }
  return headers;
}

/** How a send is described in the history. */
function sentLabel(provider: EmailProvider) {
  if (provider.manual) return "Sent from your own mailbox (recorded)";
  if (provider.testRecipients) return "Sent through the connected mailbox (test mode)";
  return provider.simulated ? "Sent (simulated: nothing left this computer)" : "Sent";
}

/**
 * Sends one approved message. Phase 3: the fake provider only (simulated).
 *
 * 1. The safety gate and the kill switch are checked before anything else.
 * 2. The message is claimed atomically (APPROVED → SENDING). Of several
 *    simultaneous requests exactly one wins; the others are refused.
 * 3. Every safeguard is checked again under the claim. A failure releases the
 *    claim (or withdraws the approval when the message itself is no longer valid).
 * 4. The provider is called once with a stable idempotency key. A provider error
 *    marks the message FAILED with the reason; it never stays SENDING.
 */
export async function sendMessageSimulated(db: Db, args: { messageId: string; actorId: string; provider?: EmailProvider | FakeEmailProvider; now?: Date; auto?: boolean }) {
  const provider: EmailProvider = args.provider ?? getEmailProvider();
  const now = args.now ?? new Date();
  assertProviderAllowed(provider);
  if (await killSwitchEngaged(db)) throw new OutreachError("The global outreach kill switch is engaged. Nothing can be sent.");
  await releaseStaleSends(db, now);

  const claim = await db.outreachMessage.updateMany({
    where: { id: args.messageId, status: "APPROVED" },
    data: { status: "SENDING", sendingStartedAt: now, sendAttempts: { increment: 1 }, lastSendError: null },
  });
  if (!claim.count) {
    const cur = await db.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId } });
    if (cur.status === "SENDING") throw new OutreachError("This message is already being sent.");
    if (cur.status === "SENT") throw new OutreachError("This message was already sent.");
    throw new OutreachError("Only approved messages can be sent.");
  }

  const release = () => db.outreachMessage.updateMany({ where: { id: args.messageId, status: "SENDING" }, data: { status: "APPROVED", sendingStartedAt: null } });
  const refuse = async (message: string): Promise<never> => {
    await release();
    throw new OutreachError(message);
  };
  const withdraw = async (why: string): Promise<never> => {
    await revokeApproval(db, { messageId: args.messageId, from: "SENDING", why, actorId: args.actorId });
    throw new OutreachError(`Approval withdrawn: ${why}. Review it and approve it again.`);
  };

  let m;
  let sender: SenderIdentity;
  let dataOrigin: "FICTIONAL" | "TEST" | "REAL";
  try {
    m = await db.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId }, include: { campaign: true, enrollment: true, business: true } });
    if (await killSwitchEngaged(db)) return await refuse("The global outreach kill switch is engaged. Nothing can be sent.");
    if (m.campaign.status !== "ACTIVE") return await refuse(`The campaign is ${m.campaign.status.toLowerCase().replace(/_/g, " ")}, not active.`);
    if (m.enrollment.status !== "ACTIVE") return await refuse(`The recipient is ${m.enrollment.status.toLowerCase()} in this campaign.`);
    if (m.scheduledFor && m.scheduledFor > now) return await refuse(`This follow-up is scheduled for ${m.scheduledFor.toISOString().slice(0, 10)}.`);
    if (provider.testRecipients && !SAFETY.outreachEnabled && !provider.testRecipients.includes(normalizeEmail(m.toEmail) ?? "")) {
      return await refuse(`Test mode: the mailbox only sends to your own test addresses (Settings → Mailbox), not ${m.toEmail}.`);
    }
    if (m.business.dataOrigin === "REAL") {
      if (provider.simulated) return await refuse("Simulated sending is for fictional and test records only.");
      if (!(await realDataGate(db)).open) return await refuse("Real data is switched off (Settings → Real data).");
    }
    if (m.legacyFooter) return await withdraw("it was drafted before footers were kept separate");
    const problems = contentProblems(m);
    if (problems.length) return await withdraw(`the text has blocking problems (${problems.map((p) => p.message).join("; ")})`);
    const recipient = await recipientProblem(db, m);
    if (recipient) return await withdraw(recipient.toLowerCase());
    if (!m.approvedToEmail || m.approvedToEmail !== normalizeEmail(m.toEmail)) return await withdraw("the recipient differs from the approved one");
    const s = await getSenderIdentity(db);
    if (!s) return await refuse("Sender identity is not set.");
    if (m.approvedSenderHash !== senderHash(s)) return await withdraw("the sender identity changed since approval");
    // The exact approved content (subject, body, recipient, sender, step). Older approvals have no hash:
    // they can still be sent by hand, but never automatically.
    if (m.approvedContentHash && m.approvedContentHash !== approvalHash(m, senderHash(s))) return await withdraw("the email changed since it was approved");
    if (args.auto && !m.approvedContentHash) return await refuse("Approved before automatic sending existed: approve it again to send it automatically.");
    sender = s;
    if ((await findSuppressions(db, { email: m.toEmail, businessId: m.businessId })).length) return await refuse("The recipient is on the suppression list.");
    const elig = await assessLead(db, { businessId: m.businessId, campaignCountry: m.campaign.countryCode, contactId: m.contactId });
    if (elig.decision !== "ELIGIBLE") return await refuse(`Not eligible any more: ${elig.reasons.join("; ")}`);
    const sameAddress = await db.outreachMessage.findFirst({
      where: { campaignId: m.campaignId, toEmail: m.toEmail, enrollmentId: { not: m.enrollmentId }, status: { in: ["SENT", "SENDING"] } },
    });
    if (sameAddress) return await refuse("Another recipient of this campaign with the same address was already messaged.");
    dataOrigin = m.business.dataOrigin;
  } catch (err) {
    if (!(err instanceof OutreachError)) await release();
    throw err;
  }

  let result;
  try {
    result = await provider.send({
      messageId: m.id,
      to: m.toEmail,
      from: { name: `${sender.senderName} (${sender.businessName})`, email: sender.replyTo },
      replyTo: sender.replyTo,
      subject: m.subject,
      text: composeText(m.body, sender, m.id, { real: dataOrigin === "REAL" }),
      headers: listUnsubscribeHeaders(m.id, sender, dataOrigin === "REAL", m.idempotencyKey),
      dataOrigin,
      idempotencyKey: m.idempotencyKey ?? `lge-msg-${m.id}`,
    });
  } catch (err) {
    const reason = (err as Error).message || "unknown error";
    const r = await db.outreachMessage.updateMany({ where: { id: m.id, status: "SENDING" }, data: { status: "FAILED", sendingStartedAt: null, lastSendError: reason.slice(0, 500) } });
    if (r.count) {
      await outreachEvent(db, { type: "FAILED", summary: `Send failed: ${reason.slice(0, 140)}`, campaignId: m.campaignId, messageId: m.id, enrollmentId: m.enrollmentId, businessId: m.businessId, actorId: args.actorId, simulated: provider.simulated, provider: provider.name });
      await audit(db, { actorId: args.actorId, action: "outreach.message_send_failed", entityType: "OutreachMessage", entityId: m.id, data: { provider: provider.name, reason: reason.slice(0, 500) } });
    }
    throw new OutreachError(`The provider refused the message: ${reason}. It is marked failed; return it to drafts to try again.`);
  }

  await db.$transaction(async (tx) => {
    // The provider accepted it, so it is recorded as sent whatever happened to the claim meanwhile.
    await tx.outreachMessage.update({
      where: { id: m.id },
      data: { status: "SENT", sentAt: now, sendingStartedAt: null, provider: provider.name, providerMessageId: result.providerMessageId, simulated: provider.simulated, autoSent: args.auto === true },
    });
    await outreachEvent(tx, {
      type: "SENT",
      summary: args.auto ? `${sentLabel(provider)}, automatically` : sentLabel(provider),
      campaignId: m.campaignId,
      messageId: m.id,
      enrollmentId: m.enrollmentId,
      businessId: m.businessId,
      actorId: args.actorId,
      simulated: provider.simulated,
      provider: provider.name,
      data: { providerMessageId: result.providerMessageId, idempotencyKey: m.idempotencyKey },
    });
    await tx.activity.create({
      data: { businessId: m.businessId, type: ActivityType.OUTREACH_SENT, summary: `Outreach email "${m.subject}"${provider.simulated ? " (simulated)" : provider.manual ? " (sent from your mailbox)" : args.auto ? " (sent automatically)" : ""}`, data: { messageId: m.id }, actorId: args.actorId },
    });
    await audit(tx, { actorId: args.actorId, action: "outreach.message_send", entityType: "OutreachMessage", entityId: m.id, data: { provider: provider.name, simulated: provider.simulated, manual: provider.manual === true, auto: args.auto === true } });
  });
  if (STAGE_ORDER[m.business.stage] < STAGE_ORDER.CONTACTED) await changeStage(db, m.businessId, "CONTACTED", args.actorId, `First outreach email${provider.simulated ? " (simulated)" : ""}`);

  // Draft the next step (it still needs its own review and approval).
  const step = await db.sequenceStep.findUniqueOrThrow({ where: { id: m.stepId } });
  const next = await db.sequenceStep.findFirst({ where: { campaignId: m.campaignId, position: step.position + 1 } });
  if (next) await draftStep(db, { campaignId: m.campaignId, stepId: next.id, actorId: null });
  else await db.campaignEnrollment.updateMany({ where: { id: m.enrollmentId, status: "ACTIVE" }, data: { status: "COMPLETED" } });
  return db.outreachMessage.findUniqueOrThrow({ where: { id: m.id } });
}

/** Simulates a provider event for a sent message (Phase 3 only). */
export async function simulateEvent(db: Db, args: { messageId: string; type: ProviderEventType; detail?: string; actorId: string }) {
  const m = await db.outreachMessage.findUniqueOrThrow({ where: { id: args.messageId } });
  if (m.status !== "SENT" || !m.providerMessageId) throw new OutreachError("Only sent messages can receive events.");
  // A simulated reply must have content and a conversation: it goes through the inbox
  // ("Simulate a reply"), never through this delivery-event shortcut.
  if (args.type === "REPLIED") throw new OutreachError("Simulate replies with the reply form, so they reach the inbox.");
  const provider = getEmailProvider();
  return handleProviderEvent(db, provider.simulate(m.providerMessageId, args.type, args.detail), args.actorId);
}

const STOP_WHY: Partial<Record<ProviderEventType, string>> = { BOUNCED: "Bounced", REPLIED: "Replied", UNSUBSCRIBED: "Unsubscribed", COMPLAINED: "Complained" };

/**
 * Applies a provider event (simulated now; real webhooks later go through the same path).
 * - Bounce: the address is suppressed; every campaign stops writing to it.
 * - Unsubscribe / complaint: the address is suppressed permanently; every campaign
 *   stops writing to it or to the business.
 * - Reply: a global hold (not an unsubscribe) on the address and the business,
 *   which only the owner can lift; every campaign stops.
 */
export async function handleProviderEvent(db: Db, ev: ProviderEvent, actorId: string | null) {
  const m = await db.outreachMessage.findFirst({ where: { providerMessageId: ev.providerMessageId } });
  if (!m) throw new OutreachError("Unknown message for this event.");
  const label = ev.simulated ? " (simulated)" : "";
  const summaries: Record<ProviderEventType, string> = {
    DELIVERED: `Delivery reported${label}`,
    BOUNCED: `Bounced${label}${ev.detail ? `: ${ev.detail}` : ""}`,
    REPLIED: `Reply received${label}${ev.detail ? `: ${ev.detail.slice(0, 140)}` : ""}`,
    UNSUBSCRIBED: `Unsubscribed${label}`,
    COMPLAINED: `Spam complaint${label}`,
  };
  const why = STOP_WHY[ev.type];
  await db.$transaction(async (tx) => {
    await outreachEvent(tx, {
      type: ev.type,
      summary: summaries[ev.type],
      campaignId: m.campaignId,
      messageId: m.id,
      enrollmentId: m.enrollmentId,
      businessId: m.businessId,
      actorId,
      simulated: ev.simulated,
      provider: ev.provider,
      data: { detail: ev.detail ?? null, occurredAt: ev.occurredAt.toISOString() },
    });
    const source = `${ev.provider}${label}`;
    if (ev.type === "BOUNCED") await addSuppression(tx, { kind: "EMAIL", value: m.toEmail, reason: "BOUNCED", source: `${ev.provider} bounce${label}`, businessId: m.businessId, actorId });
    if (ev.type === "UNSUBSCRIBED") await addSuppression(tx, { kind: "EMAIL", value: m.toEmail, reason: "UNSUBSCRIBED", source, businessId: m.businessId, actorId });
    if (ev.type === "COMPLAINED") await addSuppression(tx, { kind: "EMAIL", value: m.toEmail, reason: "COMPLAINT", source, businessId: m.businessId, actorId });
    if (ev.type === "REPLIED") await placeReplyHold(tx, { email: m.toEmail, businessId: m.businessId, source, actorId });
    if (why) {
      const stopped = await stopAllOutreachFor(tx, {
        email: m.toEmail,
        businessId: ev.type === "BOUNCED" ? null : m.businessId,
        enrollmentId: m.enrollmentId,
        why: `${why}${label}`,
        actorId,
        simulated: ev.simulated,
      });
      await tx.activity.create({
        data: {
          businessId: m.businessId,
          type: ev.type === "REPLIED" ? ActivityType.OUTREACH_REPLY : ActivityType.OUTREACH_STOPPED,
          summary: `${summaries[ev.type]} — outreach stopped (${stopped} sequence(s))`,
          data: { messageId: m.id },
          actorId,
        },
      });
    }
    // Pipeline, in the same transaction (so the suppression and the stage commit together):
    // a reply moves the lead to Replied; an unsubscribe or complaint to Suppressed.
    const b = await tx.business.findUniqueOrThrow({ where: { id: m.businessId } });
    const to: PipelineStage | null =
      ev.type === "UNSUBSCRIBED" || ev.type === "COMPLAINED" ? "SUPPRESSED" : ev.type === "REPLIED" && STAGE_ORDER[b.stage] < STAGE_ORDER.REPLIED ? "REPLIED" : null;
    if (to && b.stage !== to) await setStageInTx(tx, b, to, actorId, summaries[ev.type]);
  });
  return m;
}

/**
 * Unsubscribe via the link in the email (the recipient's own action, not simulated).
 * Idempotent: the suppression and the UNSUBSCRIBED event are recorded once. The
 * global stop always runs, so no active enrolment or pending message is left for
 * this recipient even if the address was already suppressed by another campaign.
 */
export async function unsubscribeByMessage(db: Db, messageId: string) {
  const m = await db.outreachMessage.findUnique({ where: { id: messageId } });
  if (!m) return null;
  await db.$transaction(async (tx) => {
    const r = await applyUnsubscribe(tx, {
      email: m.toEmail,
      businessId: m.businessId,
      enrollmentId: m.enrollmentId,
      source: "unsubscribe link",
      simulated: false,
      actorId: null,
      event: { summary: "Unsubscribed via the link in the email", campaignId: m.campaignId, messageId: m.id, provider: "unsubscribe-link" },
    });
    if (!r.already || r.stopped) {
      await tx.activity.create({ data: { businessId: m.businessId, type: ActivityType.OUTREACH_STOPPED, summary: `Unsubscribed via email link — outreach stopped (${r.stopped} sequence(s))` } });
    }
    await moveToStageInTx(tx, m.businessId, "SUPPRESSED", null, "Unsubscribed via email link");
  });
  return m;
}

// ─── Shared by the outreach engine and the inbox ────────────────────────

/**
 * A reply puts the address (and the business, when known) on a global hold —
 * not an unsubscribe — and stops every active campaign writing to them. Only the
 * owner can lift a hold (liftSuppression, audited). Idempotent.
 */
export async function applyReplyHold(
  tx: Db | Tx,
  args: { email: string; businessId: string | null; enrollmentId?: string | null; source: string; simulated: boolean; actorId: string | null },
) {
  await placeReplyHold(tx, args);
  return stopAllOutreachFor(tx, {
    email: args.email,
    businessId: args.businessId,
    enrollmentId: args.enrollmentId,
    why: `Replied${args.simulated ? " (simulated)" : ""}`,
    actorId: args.actorId,
    simulated: args.simulated,
  });
}

async function placeReplyHold(tx: Db | Tx, args: { email: string; businessId: string | null; source: string; actorId: string | null }) {
  const note = "Replied: outreach on hold until you lift it";
  if (normalizeEmail(args.email)) await addSuppression(tx, { kind: "EMAIL", value: args.email, reason: "REPLIED", source: args.source, note, businessId: args.businessId, actorId: args.actorId });
  if (args.businessId) await addSuppression(tx, { kind: "BUSINESS", value: args.businessId, reason: "REPLIED", source: args.source, note, actorId: args.actorId });
}

/**
 * Permanent unsubscribe: suppresses the address, records the UNSUBSCRIBED event
 * once, and always runs the global stop (every campaign, every pending message
 * for that address or business). Idempotent.
 */
export async function applyUnsubscribe(
  tx: Db | Tx,
  args: {
    email: string;
    businessId: string | null;
    enrollmentId?: string | null;
    source: string;
    simulated: boolean;
    actorId: string | null;
    event: { summary: string; campaignId?: string | null; messageId?: string | null; conversationId?: string | null; provider?: string | null };
  },
) {
  const email = normalizeSuppressionValue("EMAIL", args.email);
  if (!email) throw new OutreachError("That address isn't a valid email, so it can't be suppressed.");
  const already = await tx.suppressionEntry.findFirst({ where: { kind: "EMAIL", value: email, reason: "UNSUBSCRIBED", liftedAt: null } });
  if (!already) {
    await addSuppression(tx, { kind: "EMAIL", value: email, reason: "UNSUBSCRIBED", source: args.source, businessId: args.businessId, actorId: args.actorId });
    await outreachEvent(tx, {
      type: "UNSUBSCRIBED",
      summary: args.event.summary,
      campaignId: args.event.campaignId ?? null,
      messageId: args.event.messageId ?? null,
      enrollmentId: args.enrollmentId ?? null,
      businessId: args.businessId,
      conversationId: args.event.conversationId ?? null,
      simulated: args.simulated,
      provider: args.event.provider ?? null,
      actorId: args.actorId,
    });
  }
  const stopped = await stopAllOutreachFor(tx, { email, businessId: args.businessId, enrollmentId: args.enrollmentId, why: "Unsubscribed", actorId: args.actorId, simulated: args.simulated });
  return { already: Boolean(already), stopped };
}

/** Moves a lead to a pipeline stage without going backwards (SUPPRESSED always applies; nothing leaves SUPPRESSED). */
export async function moveToStage(db: Db, businessId: string, to: PipelineStage, actorId: string | null, reason: string) {
  return db.$transaction((tx) => moveToStageInTx(tx, businessId, to, actorId, reason));
}

/** The same move inside a caller's transaction. */
export async function moveToStageInTx(tx: Tx, businessId: string, to: PipelineStage, actorId: string | null, reason: string) {
  // Lock first, then read: a move to Suppressed is serialised with the contact log and suppression writes.
  if (to === "SUPPRESSED") await lockSuppressions(tx);
  const b = await tx.business.findUniqueOrThrow({ where: { id: businessId } });
  if (b.stage === to || b.stage === "SUPPRESSED") return false;
  if (to !== "SUPPRESSED" && to !== "LOST" && STAGE_ORDER[b.stage] >= STAGE_ORDER[to]) return false;
  if (to === "LOST" && (b.stage === "CUSTOMER_WON" || b.stage === "LOST")) return false;
  await setStageInTx(tx, b, to, actorId, reason);
  return true;
}

/**
 * Writes a stage change. With an actor it is the full audited change (changeStageInTx).
 * Without one (the public unsubscribe link, a provider event) it records the move as
 * before, but now under the suppression lock when the target is Suppressed.
 */
async function setStageInTx(tx: Tx, b: { id: string; stage: PipelineStage }, to: PipelineStage, actorId: string | null, reason: string) {
  if (actorId) {
    await changeStageInTx(tx, b.id, to, actorId, reason);
    return;
  }
  if (to === "SUPPRESSED") await lockSuppressions(tx);
  await tx.business.update({ where: { id: b.id }, data: { stage: to, stageChangedAt: new Date() } });
  await tx.stageChange.create({ data: { businessId: b.id, fromStage: b.stage, toStage: to, reason } });
}

/**
 * Records that the owner sent an approved message from their own mailbox. Every
 * check a send makes runs first (kill switch, campaign, recipient, due date,
 * content, sender, suppression, eligibility); then it is marked sent and the next
 * follow-up is drafted, exactly as for any other send. Nothing is sent by the app.
 */
export async function recordManualSend(db: Db, args: { messageId: string; actorId: string; now?: Date }) {
  return sendMessageSimulated(db, { messageId: args.messageId, actorId: args.actorId, provider: manualSendProvider, now: args.now });
}

/** Sends an approved message through the connected mailbox (test mode: own addresses only). */
export async function sendThroughMailbox(db: Db, args: { messageId: string; actorId: string; provider: EmailProvider; now?: Date }) {
  return sendMessageSimulated(db, args);
}
