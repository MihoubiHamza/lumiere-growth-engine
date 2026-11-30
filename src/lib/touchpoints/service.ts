// Calls & Visits log (Phase 5, M1). Records contact made OUTSIDE the app —
// phone calls, visits, one-to-one messages — on the existing Activity timeline,
// with notes (Note), next steps (Reminder), stage changes (changeStageInTx) and
// "do not contact" (SuppressionEntry). Nothing here calls, visits or sends.
//
// Everything — the checks and every write — happens in ONE transaction that holds
// the suppression lock (lockSuppressions), so a log can't be half-saved and a
// suppression added at the same moment can't slip past the checks.
//
// Server-side rules:
//  - REAL records are refused while the real-data gate is closed; archived
//    and merged leads are refused.
//  - OUTBOUND (we started it) is refused when anything blocks contact:
//      · a business-level entry on this lead (do-not-contact, reply hold, …);
//      · the lead is in the Suppressed stage;
//      · the chosen phone number or email (or its domain) is suppressed;
//      · a do-not-contact or complaint on ANY of this lead's email addresses
//        (the person asked not to be contacted at all: every channel);
//      · another lead that shares any of this lead's numbers or addresses is
//        blocked at business level, is in the Suppressed stage, or has a
//        do-not-contact, complaint or previous suppression on one of its own
//        email addresses (duplicate leads).
//    An email unsubscribe or a bounce only blocks that address.
//  - OUTBOUND calls need a declared TPS and CTPS check (screeningProblems).
//  - INBOUND (they started it) needs a confirmation and how they got in touch. On a
//    blocked lead it is recorded, flagged, and can't add a next step or move the stage.
//  - "Do not contact" places audited, permanent do-not-contact entries for the
//    lead and the number or address used, stops every campaign for them and moves
//    the lead to Suppressed.
//  - A logged contact only moves a lead forward, never out of a final stage.
import type { Prisma } from "@/generated/prisma/client";
import { ActivityType, type ContactType, type ContactVerification } from "@/generated/prisma/enums";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { changeStageInTx } from "@/lib/leads/service";
import { realDataGate } from "@/lib/real-data-gate";
import { stopAllOutreachFor } from "@/lib/outreach/campaigns";
import { addSuppression, findSuppressions, lockSuppressions, type SuppressionHit } from "@/lib/outreach/suppression";
import { formatDateTime } from "@/lib/format";
import {
  CHANNEL_LABEL,
  contactProblem,
  logStageProblem,
  MEDIUM_LABEL,
  OBJECTION_LABEL,
  OUTCOME_LABEL,
  occurredAtProblem,
  screeningProblems,
  touchpointSchema,
  type TouchpointData,
  type TouchpointInput,
} from "./rules";

export class TouchpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TouchpointError";
  }
}

export const TOUCHPOINT_TYPES = [ActivityType.CALL_LOGGED, ActivityType.VISIT_LOGGED, ActivityType.MESSAGE_LOGGED] as const;
const TYPE_OF = { CALL: ActivityType.CALL_LOGGED, VISIT: ActivityType.VISIT_LOGGED, MESSAGE: ActivityType.MESSAGE_LOGGED } as const;
/** Email-level reasons that mean "don't contact me at all", not only "no more email". */
const ALL_CHANNEL_REASONS = new Set(["DO_NOT_CONTACT", "COMPLAINT", "PREVIOUSLY_SUPPRESSED"]);

type ContactRow = { id: string; type: ContactType; value: string; normalizedValue: string; verification: ContactVerification };

const describe = (h: SuppressionHit) => `${h.kind.toLowerCase()} ${h.reason === "REPLIED" ? "reply hold" : h.reason.toLowerCase().replace(/_/g, " ")}`;

/** Everything that blocks contacting this lead through this contact (see the header). */
export async function contactBlocks(
  tx: Tx,
  b: { id: string; stage: string; contacts: ContactRow[] },
  contact: ContactRow | undefined,
  opts: { ignoreReplyHolds?: boolean } = {},
): Promise<string[]> {
  const reasons: string[] = [];
  if (b.stage === "SUPPRESSED") reasons.push("the lead is in the Suppressed stage");
  const direct = await findSuppressions(tx, {
    businessId: b.id,
    email: contact?.type === "EMAIL" ? contact.value : null,
    phone: contact?.type === "PHONE" ? contact.normalizedValue : null,
  });
  // Bounces only describe a dead email address; they don't block other channels.
  for (const h of direct) {
    // A reply hold stops campaigns; answering the salon in the conversation it started is fine.
    if (h.reason === "REPLIED" && opts.ignoreReplyHolds) continue;
    if (h.reason !== "BOUNCED" || contact?.type === "EMAIL") reasons.push(describe(h));
  }
  for (const e of b.contacts.filter((c) => c.type === "EMAIL" && c.id !== contact?.id)) {
    for (const h of await findSuppressions(tx, { email: e.value })) {
      if (ALL_CHANNEL_REASONS.has(h.reason)) reasons.push(`${describe(h)} on ${e.value}`);
    }
  }
  // Duplicate leads: another lead sharing ANY of this lead's numbers or addresses that is
  // blocked at business level (or Suppressed) blocks this one too, whatever the channel.
  for (const own of b.contacts.filter((c) => c.type === "PHONE" || c.type === "EMAIL")) {
    const what = own.type === "PHONE" ? "number" : "address";
    const twins = await tx.contact.findMany({
      where: { type: own.type, normalizedValue: own.normalizedValue, businessId: { not: b.id } },
      select: { businessId: true, business: { select: { name: true, stage: true, contacts: { where: { type: "EMAIL" }, select: { value: true } } } } },
    });
    for (const t of twins) {
      if (t.business.stage === "SUPPRESSED") reasons.push(`another lead with the same ${what} (${t.business.name}) is suppressed`);
      for (const h of await findSuppressions(tx, { businessId: t.businessId })) {
        if (h.reason !== "BOUNCED") reasons.push(`another lead with the same ${what} (${t.business.name}): ${describe(h)}`);
      }
      // The duplicate's own addresses: a do-not-contact, complaint or previous suppression there means the same person.
      for (const e of t.business.contacts) {
        for (const h of await findSuppressions(tx, { email: e.value })) {
          if (ALL_CHANNEL_REASONS.has(h.reason)) reasons.push(`another lead with the same ${what} (${t.business.name}): ${describe(h)} on ${e.value}`);
        }
      }
    }
  }
  return [...new Set(reasons)];
}

/**
 * opts.respondingToProspect: our message answers one the salon sent us (sales
 * assistant replies). A reply hold then doesn't block it; every opt-out still does.
 */
export async function logTouchpoint(db: Db, input: TouchpointInput, actorId: string, now = new Date(), opts: { respondingToProspect?: boolean } = {}) {
  const v = touchpointSchema.parse(input);
  const when = occurredAtProblem(v.occurredAt, now);
  if (when) throw new TouchpointError(when);
  if (v.nextStep && (Number.isNaN(v.nextStep.dueAt.getTime()) || v.nextStep.dueAt < v.occurredAt)) {
    throw new TouchpointError("The next step must be due after the contact happened.");
  }

  return db.$transaction(async (tx) => {
    await lockSuppressions(tx);
    const b = await tx.business.findUnique({ where: { id: v.businessId }, include: { contacts: true } });
    if (!b) throw new TouchpointError("That lead doesn't exist.");
    if (b.dataOrigin === "REAL" && !(await realDataGate(tx)).open) {
      throw new TouchpointError("Real data is switched off (Settings → Real data): contact with real records can't be logged.");
    }
    if (b.mergedIntoId) throw new TouchpointError("This lead was merged into another one: log it there.");
    if (b.archivedAt) throw new TouchpointError("This lead is archived: restore it first.");

    const contact = v.contactId ? b.contacts.find((c) => c.id === v.contactId) : undefined;
    if (v.contactId && !contact) throw new TouchpointError("That contact doesn't belong to this lead.");
    const cp = contactProblem(v.channel, v.medium, contact);
    if (cp) throw new TouchpointError(cp);

    const blocks = await contactBlocks(tx, b, contact, { ignoreReplyHolds: opts.respondingToProspect === true });
    const blocked = blocks.length > 0;
    if (v.direction === "OUTBOUND") {
      if (blocked) throw new TouchpointError(`This lead can't be contacted: ${blocks.join("; ")}. Only contact they started can be logged.`);
      if (v.channel === "CALL") {
        const problems = screeningProblems(
          {
            tpsCheckedAt: v.screening?.tpsCheckedAt ?? null,
            ctpsCheckedAt: v.screening?.ctpsCheckedAt ?? null,
            tpsListed: v.screening?.tpsListed ?? null,
            ctpsListed: v.screening?.ctpsListed ?? null,
            declared: v.screening?.declared ?? false,
          },
          v.occurredAt,
          now,
        );
        if (problems.length) throw new TouchpointError(problems.join(" "));
      }
    } else if (blocked && (v.nextStep || v.stage)) {
      throw new TouchpointError(`They contacted you, but the lead is blocked (${blocks.join("; ")}): it can be recorded, but not with a next step or a stage change.`);
    }
    if (v.stage) {
      const sp = logStageProblem(b.stage, v.stage);
      if (sp) throw new TouchpointError(sp);
    }

    const label = v.channel === "MESSAGE" ? `${MEDIUM_LABEL[v.medium!]} message` : CHANNEL_LABEL[v.channel];
    const dirText = v.direction === "INBOUND" ? "they contacted us" : "";
    const summary = [
      `${label}${dirText ? ` (${dirText})` : ""} on ${formatDateTime(v.occurredAt)}: ${OUTCOME_LABEL[v.outcome].toLowerCase()}`,
      v.objections.length ? `objections: ${v.objections.map((o) => OBJECTION_LABEL[o].toLowerCase()).join(", ")}` : null,
      v.direction === "INBOUND" && blocked ? "recorded while the lead is blocked" : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const note = v.notes ? await tx.note.create({ data: { businessId: b.id, authorId: actorId, body: v.notes } }) : null;
    const reminder = v.nextStep ? await tx.reminder.create({ data: { businessId: b.id, title: v.nextStep.title, dueAt: v.nextStep.dueAt, createdById: actorId } }) : null;
    if (reminder) {
      await tx.activity.create({
        data: { businessId: b.id, type: ActivityType.REMINDER_CREATED, summary: `Reminder set: ${reminder.title}`, data: { reminderId: reminder.id, dueAt: reminder.dueAt.toISOString() }, actorId },
      });
    }
    const data: TouchpointData = {
      channel: v.channel,
      direction: v.direction,
      medium: v.medium ?? null,
      contactId: contact?.id ?? null,
      contactValue: contact?.value ?? null,
      contactName: v.contactName ?? null,
      occurredAt: v.occurredAt.toISOString(),
      loggedAt: now.toISOString(),
      outcome: v.outcome,
      objections: v.objections,
      quote: v.quote ?? null,
      inbound: v.direction === "INBOUND" ? { how: v.inbound!.how } : null,
      recordedWhileBlocked: v.direction === "INBOUND" && blocked,
      screening:
        v.channel === "CALL" && v.direction === "OUTBOUND" && v.screening
          ? {
              tpsCheckedAt: v.screening.tpsCheckedAt?.toISOString() ?? null,
              ctpsCheckedAt: v.screening.ctpsCheckedAt?.toISOString() ?? null,
              tpsListed: v.screening.tpsListed,
              ctpsListed: v.screening.ctpsListed,
              declared: v.screening.declared,
            }
          : null,
      noteId: note?.id ?? null,
      reminderId: reminder?.id ?? null,
      messageText: v.messageText ?? null,
    };
    // createdAt = when it was logged (the timeline and "recent" are honest about that);
    // when it happened is in the summary and in data.occurredAt.
    const activity = await tx.activity.create({
      data: { businessId: b.id, type: TYPE_OF[v.channel], summary, data: data as unknown as Prisma.InputJsonValue, actorId, createdAt: now },
    });

    let stopped = 0;
    if (v.outcome === "DO_NOT_CONTACT") {
      const source = `${label.toLowerCase()}: asked not to be contacted`;
      await addSuppression(tx, { kind: "BUSINESS", value: b.id, reason: "DO_NOT_CONTACT", source, note: v.quote ?? null, actorId });
      if (contact?.type === "PHONE") await addSuppression(tx, { kind: "PHONE", value: contact.normalizedValue, reason: "DO_NOT_CONTACT", source, businessId: b.id, actorId });
      if (contact?.type === "EMAIL") await addSuppression(tx, { kind: "EMAIL", value: contact.value, reason: "DO_NOT_CONTACT", source, businessId: b.id, actorId });
      stopped = await stopAllOutreachFor(tx, { email: contact?.type === "EMAIL" ? contact.value : null, businessId: b.id, why: "Asked not to be contacted", actorId, simulated: false });
      // A won customer keeps its stage (the entries above already block contact); any other lead moves to Suppressed.
      if (b.stage !== "SUPPRESSED" && b.stage !== "CUSTOMER_WON") await changeStageInTx(tx, b.id, "SUPPRESSED", actorId, "Asked not to be contacted");
    } else if (v.stage && b.stage !== v.stage) {
      await changeStageInTx(tx, b.id, v.stage, actorId, `${label}: ${OUTCOME_LABEL[v.outcome].toLowerCase()}`);
    }
    await audit(tx, {
      actorId,
      action: "touchpoint.log",
      entityType: "Activity",
      entityId: activity.id,
      data: {
        businessId: b.id,
        channel: v.channel,
        direction: v.direction,
        outcome: v.outcome,
        screening: data.screening,
        recordedWhileBlocked: data.recordedWhileBlocked,
        doNotContact: v.outcome === "DO_NOT_CONTACT",
      },
    });
    return { activity, note, reminder, stopped };
  }, { maxWait: 10_000, timeout: 20_000 }); // may wait for the suppression lock
}

/** Recent touchpoints (newest logged first) and their statistics for the dashboard. */
export async function recentTouchpoints(db: Db, args: { sinceDays?: number; channel?: "CALL" | "VISIT" | "MESSAGE"; take?: number } = {}) {
  const since = new Date(Date.now() - (args.sinceDays ?? 90) * 86_400_000);
  const types = args.channel ? [TYPE_OF[args.channel]] : [...TOUCHPOINT_TYPES];
  return db.activity.findMany({
    where: { type: { in: types }, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    take: args.take ?? 500,
    include: { business: { select: { id: true, name: true, city: true, dataOrigin: true } }, actor: { select: { name: true } } },
  });
}
