// Sales drafts: Claude's answer saved, checked, edited, discarded or recorded as
// sent. Nothing here sends anything: "I sent it" records, in the existing Calls
// & Visits log, that the owner sent the message himself (with every opt-out and
// suppression check that log already makes).
import type { Prisma } from "@/generated/prisma/client";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { STAGE_ORDER } from "@/lib/leads/constants";
import { messageFooter } from "@/lib/outreach/messages";
import { getSenderIdentity } from "@/lib/outreach/settings";
import { logTouchpoint } from "@/lib/touchpoints/service";
import type { MessageMedium } from "@/lib/touchpoints/rules";
import { checkAnswer, parseAnswer, type Answer, type Flag } from "./checks";
import { AssistantError, buildSalesContext, RESPONSE_TASKS, type SalesChannelName, type SalesTaskName } from "./context";
import { getCommercialPlaybook, getSalesPlaybook } from "./playbook";

const MEDIUM: Record<SalesChannelName, MessageMedium> = { EMAIL: "EMAIL", INSTAGRAM: "INSTAGRAM_DM", WHATSAPP: "WHATSAPP" };

/** An email's signature line comes from the sender identity: without it the email can't go out as is. */
async function senderFlags(db: Db, channel: SalesChannelName): Promise<Flag[]> {
  if (channel !== "EMAIL" || (await getSenderIdentity(db))) return [];
  return [{ code: "no_sender", severity: "block", message: "Set your sender identity (Settings → Outreach): it is the email's signature and opt-out line." }];
}

export interface DraftAnalysis {
  language: string;
  salonInsights: string[];
  angle: string;
  reasoning: string;
  theirIntent: string;
  nextAction: string;
  followUpInDays: number | null;
}

/** Saves Claude's pasted answer as a draft, after checking it. Returns the draft and its flags. */
export async function saveAnswer(
  db: Db,
  args: { businessId: string; task: SalesTaskName; channel: SalesChannelName; theirMessage?: string | null; raw: string; source: "CLAUDE_PASTE" | "CLAUDE_CHANNEL"; actorId: string },
) {
  // Rebuild the context: refuses if writing to this salon is no longer allowed.
  const ctx = await buildSalesContext(db, { businessId: args.businessId, task: args.task, channel: args.channel, theirMessage: args.theirMessage });
  const answer = parseAnswer(args.raw);
  const flags = [...checkAnswer(answer, { channel: args.channel, task: args.task, sales: ctx.sales, commercial: ctx.commercial }), ...(await senderFlags(db, args.channel))];
  const analysis: DraftAnalysis = {
    language: answer.language,
    salonInsights: answer.salonInsights,
    angle: answer.angle,
    reasoning: answer.reasoning,
    theirIntent: answer.theirIntent,
    nextAction: answer.nextAction,
    followUpInDays: answer.followUpInDays,
  };
  const draft = await db.salesDraft.create({
    data: {
      businessId: args.businessId,
      channel: args.channel,
      task: args.task,
      subject: args.channel === "EMAIL" ? answer.subject.trim() || null : null,
      body: answer.message.trim(),
      analysis: analysis as unknown as Prisma.InputJsonValue,
      flags: flags as unknown as Prisma.InputJsonValue,
      escalate: answer.escalate,
      escalationReason: answer.escalationReason || null,
      source: args.source,
      salesVersion: ctx.sales.version,
      commercialVersion: ctx.commercial.version,
      theirMessage: RESPONSE_TASKS.has(args.task) ? (args.theirMessage?.trim() || null) : null,
      createdById: args.actorId,
    },
  });
  await audit(db, { actorId: args.actorId, action: "assistant.draft_saved", entityType: "SalesDraft", entityId: draft.id, data: { task: args.task, channel: args.channel, source: args.source, flags: flags.map((f) => f.code) } });
  return { draft, flags, answer };
}

/** The owner's own edit. The checks run again on the new text. */
export async function editDraft(db: Db, args: { draftId: string; subject?: string | null; body: string; actorId: string }) {
  const d = await db.salesDraft.findUniqueOrThrow({ where: { id: args.draftId } });
  if (d.status !== "DRAFT") throw new AssistantError("Only drafts can be edited.");
  const body = args.body.trim().slice(0, 6000);
  if (!body) throw new AssistantError("The message is empty.");
  const subject = d.channel === "EMAIL" ? (args.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null : null;
  const a = d.analysis as unknown as DraftAnalysis;
  const [sales, commercial] = await Promise.all([getSalesPlaybook(db), getCommercialPlaybook(db)]);
  const answer: Answer = {
    language: a.language,
    salonInsights: a.salonInsights,
    angle: a.angle,
    subject: subject ?? "",
    message: body,
    reasoning: a.reasoning,
    theirIntent: a.theirIntent,
    nextAction: a.nextAction,
    followUpInDays: a.followUpInDays,
    pricesQuoted: [],
    discountPercentOffered: null,
    escalate: d.escalate,
    escalationReason: d.escalationReason ?? "",
  };
  const flags = [...checkAnswer(answer, { channel: d.channel, task: d.task, sales, commercial }), ...(await senderFlags(db, d.channel))];
  const updated = await db.salesDraft.update({ where: { id: d.id }, data: { subject, body, flags: flags as unknown as Prisma.InputJsonValue, editedByOwner: true } });
  await audit(db, { actorId: args.actorId, action: "assistant.draft_edited", entityType: "SalesDraft", entityId: d.id });
  return updated;
}

export async function discardDraft(db: Db, args: { draftId: string; actorId: string }) {
  const r = await db.salesDraft.updateMany({ where: { id: args.draftId, status: "DRAFT" }, data: { status: "DISCARDED" } });
  if (!r.count) throw new AssistantError("Only drafts can be discarded.");
  await audit(db, { actorId: args.actorId, action: "assistant.draft_discarded", entityType: "SalesDraft", entityId: args.draftId });
}

/** The exact text to send: for email, the body plus the sender identity and opt-out line. */
export async function finalText(db: Db, d: { channel: SalesChannelName; body: string; businessId: string }) {
  if (d.channel !== "EMAIL") return d.body.trim();
  // Sent from the owner's own mailbox: the opt-out is "reply unsubscribe" (no link to this computer).
  return d.body.trim() + messageFooter(await getSenderIdentity(db), null, { real: true });
}

/** Links to open the right place with the message ready (the owner presses send there). */
export function openLinks(args: { channel: SalesChannelName; text: string; subject?: string | null; email?: string | null; whatsappNumber?: string | null; instagramHandle?: string | null }) {
  if (args.channel === "EMAIL" && args.email) {
    const q = `su=${encodeURIComponent(args.subject ?? "")}&body=${encodeURIComponent(args.text)}`;
    return {
      primary: { label: "Open in Gmail", href: `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(args.email)}&${q}` },
      secondary: { label: "Open in my email app", href: `mailto:${encodeURIComponent(args.email)}?subject=${encodeURIComponent(args.subject ?? "")}&body=${encodeURIComponent(args.text)}` },
    };
  }
  if (args.channel === "WHATSAPP" && args.whatsappNumber) {
    return { primary: { label: "Open WhatsApp (message pre-typed)", href: `https://wa.me/${args.whatsappNumber.replace(/\D/g, "")}?text=${encodeURIComponent(args.text)}` }, secondary: null };
  }
  if (args.channel === "INSTAGRAM") {
    return {
      primary: args.instagramHandle ? { label: `Open Instagram DM to @${args.instagramHandle}`, href: `https://ig.me/m/${args.instagramHandle}` } : { label: "Open Instagram", href: "https://www.instagram.com/direct/inbox/" },
      secondary: null,
    };
  }
  return { primary: null, secondary: null };
}

/**
 * "I sent it": records, in Calls & Visits, that the owner sent this draft himself,
 * with the exact text. For an Instagram/WhatsApp answer, the salon's pasted
 * message is recorded first (they contacted us). A follow-up task is created when
 * Claude suggested one. Every existing opt-out check applies; a reply hold
 * doesn't block answering the salon.
 */
export async function markSent(db: Db, args: { draftId: string; actorId: string; now?: Date }) {
  const now = args.now ?? new Date();
  const d = await db.salesDraft.findUniqueOrThrow({ where: { id: args.draftId } });
  if (d.status !== "DRAFT") throw new AssistantError(d.status === "SENT" ? "This draft is already recorded as sent." : "This draft was discarded.");
  const flags = (d.flags ?? []) as unknown as Flag[];
  if (flags.some((f) => f.code === "unsubscribe")) throw new AssistantError("They asked not to be contacted: record that instead of sending.");
  const b = await db.business.findUniqueOrThrow({ where: { id: d.businessId }, include: { contacts: true } });
  const contact =
    d.channel === "EMAIL"
      ? b.contacts.find((c) => c.type === "EMAIL" && c.verification !== "INVALID")
      : d.channel === "WHATSAPP"
        ? b.contacts.find((c) => c.type === "PHONE" && c.verification !== "INVALID")
        : undefined;
  const responding = RESPONSE_TASKS.has(d.task);
  const a = d.analysis as unknown as DraftAnalysis;

  // Their pasted Instagram/WhatsApp message joins the history (email replies are already in the inbox).
  if (responding && d.theirMessage && d.channel !== "EMAIL") {
    await logTouchpoint(
      db,
      {
        businessId: b.id,
        channel: "MESSAGE",
        medium: MEDIUM[d.channel],
        direction: "INBOUND",
        inbound: { confirmed: true, how: `Their ${d.channel === "WHATSAPP" ? "WhatsApp" : "Instagram"} message, pasted into the sales assistant` },
        contactId: contact?.id,
        occurredAt: new Date(now.getTime() - 1000),
        outcome: "CONVERSATION",
        quote: d.theirMessage.slice(0, 500),
        messageText: d.theirMessage,
      },
      args.actorId,
      now,
    );
  }
  const text = await finalText(db, d);
  const fresh = await db.business.findUniqueOrThrow({ where: { id: b.id }, select: { stage: true } });
  const log = await logTouchpoint(
    db,
    {
      businessId: b.id,
      channel: "MESSAGE",
      medium: MEDIUM[d.channel],
      direction: "OUTBOUND",
      contactId: contact?.id,
      occurredAt: now,
      outcome: responding ? "CONVERSATION" : "LEFT_MESSAGE",
      messageText: d.subject ? `Subject: ${d.subject}\n${text}` : text,
      nextStep: a.followUpInDays ? { title: `Follow up with ${b.name} (${d.channel === "EMAIL" ? "email" : d.channel === "WHATSAPP" ? "WhatsApp" : "Instagram"})`, dueAt: new Date(now.getTime() + a.followUpInDays * 86_400_000) } : undefined,
      stage: STAGE_ORDER[fresh.stage] < STAGE_ORDER.CONTACTED ? "CONTACTED" : undefined,
    },
    args.actorId,
    now,
    { respondingToProspect: responding },
  );
  const r = await db.salesDraft.updateMany({ where: { id: d.id, status: "DRAFT" }, data: { status: "SENT", sentAt: now, activityId: log.activity.id } });
  if (!r.count) throw new AssistantError("This draft changed meanwhile. Reload and check.");
  await audit(db, { actorId: args.actorId, action: "assistant.draft_sent", entityType: "SalesDraft", entityId: d.id, data: { channel: d.channel, activityId: log.activity.id } });
  return { activityId: log.activity.id, reminderId: log.reminder?.id ?? null };
}
