"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { CampaignStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import {
  addStep,
  campaignInputSchema,
  createCampaign,
  deleteStep,
  duplicateCampaign,
  enrollLeads,
  excludeEnrollment,
  moveStep,
  OutreachError,
  recordContactReview,
  saveAudienceFilter,
  setCampaignStatus,
  stepInputSchema,
  updateCampaign,
  updateStep,
} from "@/lib/outreach/campaigns";
import { approveMessage, draftStep, editMessage, recordManualSend, sendThroughMailbox, refreshDrafts, rejectMessage, returnFailedToDraft, sendMessageSimulated, simulateEvent } from "@/lib/outreach/messages";
import { ProviderRefused, SendingDisabled } from "@/lib/outreach/provider";
import { connectedMailboxProvider } from "@/lib/mail/connector";
import { MailboxError } from "@/lib/mail/settings";
import { GoogleOAuthError } from "@/lib/mail/google-oauth";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { SuppressionError } from "@/lib/outreach/suppression";
import type { ActionState } from "@/components/forms";

const s = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : undefined);
const id = (fd: FormData, k: string) => z.string().min(1).parse(fd.get(k));

function values(fd: FormData) {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$ACTION")) out[k] = v;
  return out;
}

function fail(err: unknown, fd?: FormData): ActionState {
  if (err instanceof OutreachError || err instanceof SuppressionError || err instanceof SendingDisabled || err instanceof ProviderRefused || err instanceof MailboxError || err instanceof GoogleOAuthError) return { error: err.message, values: fd ? values(fd) : undefined };
  if (err instanceof z.ZodError) {
    const fe: Record<string, string> = {};
    for (const i of err.issues) fe[String(i.path[0] ?? "form")] ??= i.message;
    return { error: "Please fix the highlighted fields.", fieldErrors: fe, values: fd ? values(fd) : undefined };
  }
  console.error(err);
  return { error: "Something went wrong. Nothing was changed.", values: fd ? values(fd) : undefined };
}

// ─── Campaigns ─────────────────────────────────────────────────────────

export async function createCampaignAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  let campaignId: string;
  try {
    const input = campaignInputSchema.parse({ name: s(fd, "name"), description: s(fd, "description"), countryCode: s(fd, "countryCode") || "GB" });
    const c = await createCampaign(prisma, input, user.id, fd.get("withSample") === "on" ? SAMPLE_STEPS : undefined);
    campaignId = c.id;
  } catch (err) {
    return fail(err, fd);
  }
  redirect(`/campaigns/${campaignId}?tab=sequence`);
}

export async function updateCampaignAction(campaignId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await updateCampaign(prisma, campaignId, { name: s(fd, "name") ?? "", description: s(fd, "description"), countryCode: s(fd, "countryCode") || "GB" }, user.id);
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath(`/campaigns/${campaignId}`);
  return { ok: true, message: "Campaign saved." };
}

export async function campaignStatusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const campaignId = id(fd, "campaignId");
  try {
    await setCampaignStatus(prisma, campaignId, z.enum(CampaignStatus).parse(fd.get("status")), user.id);
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/campaigns", "layout");
  return { ok: true, message: "Status updated." };
}

export async function duplicateCampaignAction(fd: FormData) {
  const user = await requireUser();
  const c = await duplicateCampaign(prisma, id(fd, "campaignId"), user.id);
  redirect(`/campaigns/${c.id}`);
}

// ─── Steps ─────────────────────────────────────────────────────────────

function stepFrom(fd: FormData) {
  return stepInputSchema.parse({ name: s(fd, "name"), delayDays: s(fd, "delayDays") ?? "0", subject: s(fd, "subject"), body: s(fd, "body") });
}

export async function addStepAction(campaignId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await addStep(prisma, campaignId, stepFrom(fd), user.id);
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath(`/campaigns/${campaignId}`);
  return { ok: true, message: "Step added." };
}

export async function updateStepAction(stepId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const step = await updateStep(prisma, stepId, stepFrom(fd), user.id);
    revalidatePath(`/campaigns/${step.campaignId}`);
  } catch (err) {
    return fail(err, fd);
  }
  return { ok: true, message: "Step saved. Existing drafts keep their text until you refresh them." };
}

export async function moveStepAction(fd: FormData) {
  const user = await requireUser();
  const step = await moveStep(prisma, id(fd, "stepId"), z.enum(["up", "down"]).parse(fd.get("direction")), user.id);
  revalidatePath(`/campaigns/${step.campaignId}`);
}

export async function deleteStepAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await deleteStep(prisma, id(fd, "stepId"), user.id);
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/campaigns", "layout");
  return { ok: true };
}

// ─── Audience and recipients ───────────────────────────────────────────

export async function saveAudienceAction(campaignId: string, fd: FormData) {
  const user = await requireUser();
  const filter: Record<string, string> = {};
  for (const k of ["q", "stage", "category", "city", "legalForm", "independence", "minScore", "origin"]) {
    const v = s(fd, k);
    if (v) filter[k] = v;
  }
  await saveAudienceFilter(prisma, campaignId, filter, user.id);
  const qs = new URLSearchParams({ tab: "audience", ...filter }).toString();
  redirect(`/campaigns/${campaignId}?${qs}`);
}

export async function enrollAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const campaignId = id(fd, "campaignId");
  const businessIds = z.array(z.string().min(1)).max(500).parse(fd.getAll("businessIds"));
  if (!businessIds.length) return { error: "Select at least one lead." };
  try {
    const r = await enrollLeads(prisma, { campaignId, businessIds, actorId: user.id });
    revalidatePath(`/campaigns/${campaignId}`);
    return {
      ok: true,
      message: `Enrolled ${r.enrolled} (${r.ELIGIBLE} eligible, ${r.REVIEW_REQUIRED} need review, ${r.BLOCKED} blocked).${r.alreadyEnrolled ? ` ${r.alreadyEnrolled} were already in this campaign.` : ""}${r.duplicateAddress ? ` ${r.duplicateAddress} skipped: their address is already used by another recipient here.` : ""}`,
    };
  } catch (err) {
    return fail(err);
  }
}

export async function excludeAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await excludeEnrollment(prisma, { enrollmentId: id(fd, "enrollmentId"), reason: s(fd, "reason") ?? "", actorId: user.id });
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath("/campaigns", "layout");
  return { ok: true, message: "Recipient excluded." };
}

export async function contactReviewAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    // Only ids, the condition and the version shown are taken from the form; the
    // contact/lead relationship and the current policy are resolved on the server.
    await recordContactReview(prisma, {
      contactId: id(fd, "contactId"),
      businessId: id(fd, "businessId"),
      condition: id(fd, "condition"),
      expectedPolicyVersion: z.coerce.number().int().positive().parse(fd.get("policyVersion")),
      decision: z.enum(["ELIGIBLE", "BLOCKED"]).parse(fd.get("decision")),
      legalBasis: s(fd, "legalBasis") ?? "",
      notes: s(fd, "notes"),
      actorId: user.id,
    });
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath("/campaigns", "layout");
  return { ok: true, message: "Review recorded." };
}

// ─── Messages ──────────────────────────────────────────────────────────

export async function draftStepAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const campaignId = id(fd, "campaignId");
  try {
    const r = await draftStep(prisma, { campaignId, stepId: id(fd, "stepId"), actorId: user.id });
    revalidatePath("/", "layout");
    return { ok: true, message: `Drafted ${r.drafted} message(s). ${r.skippedBlocked} blocked recipient(s) skipped.${r.waitingForPreviousStep ? ` ${r.waitingForPreviousStep} waiting for the previous step.` : ""}` };
  } catch (err) {
    return fail(err);
  }
}

export async function refreshDraftsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const n = await refreshDrafts(prisma, id(fd, "campaignId"), user.id);
  revalidatePath("/", "layout");
  return { ok: true, message: `Refreshed ${n} unedited draft(s).` };
}

export async function editMessageAction(messageId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await editMessage(prisma, { messageId, subject: s(fd, "subject") ?? "", body: s(fd, "body") ?? "", actorId: user.id });
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Saved as a draft. Review it again before approving." };
}

export async function approveMessageAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await approveMessage(prisma, { messageId: id(fd, "messageId"), actorId: user.id, confirmedAccurate: fd.get("confirm") === "on" });
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Approved." };
}

export async function rejectMessageAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await rejectMessage(prisma, { messageId: id(fd, "messageId"), actorId: user.id, reason: s(fd, "reason") ?? "" });
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Rejected." };
}

export async function sendSimulatedAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await sendMessageSimulated(prisma, { messageId: id(fd, "messageId"), actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Sent (simulated): nothing left this computer." };
}

export async function manualSendAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  if (fd.get("confirmSent") !== "on") return { error: "Tick the box to confirm you sent this exact email from your mailbox." };
  try {
    await recordManualSend(prisma, { messageId: id(fd, "messageId"), actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Recorded as sent from your mailbox. The next follow-up is drafted with its due date." };
}

export async function mailboxSendAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const provider = await connectedMailboxProvider(prisma);
    if (!provider) return { error: "Connect a mailbox first (Settings → Mailbox)." };
    await sendThroughMailbox(prisma, { messageId: id(fd, "messageId"), actorId: user.id, provider });
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Sent through your mailbox (test mode). The next follow-up is drafted with its due date." };
}

export async function simulateEventAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await simulateEvent(prisma, {
      messageId: id(fd, "messageId"),
      // Replies go through the inbox ("Simulate a reply"), so they always get a conversation.
      type: z.enum(["DELIVERED", "BOUNCED", "UNSUBSCRIBED", "COMPLAINED"], { message: "Simulate replies with the reply form, so they reach the inbox." }).parse(fd.get("type")),
      detail: s(fd, "detail") || undefined,
      actorId: user.id,
    });
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Simulated event recorded." };
}

export async function returnToDraftAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await returnFailedToDraft(prisma, { messageId: id(fd, "messageId"), actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Back in drafts. Review it and approve it again before sending." };
}
