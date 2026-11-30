// Calls & Visits log: vocabulary and pure rules (no database). The log only
// RECORDS contact made outside the app; it never calls, visits or sends.
import { z } from "zod";
import type { ContactType, ContactVerification, PipelineStage } from "@/generated/prisma/enums";
import { STAGE_ORDER } from "@/lib/leads/constants";

export const CHANNELS = ["CALL", "VISIT", "MESSAGE"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABEL: Record<Channel, string> = { CALL: "Phone call", VISIT: "Visit", MESSAGE: "One-to-one message" };

/**
 * OUTBOUND = we started it (our call, our visit, our message): every safeguard applies.
 * INBOUND = they started it and we only record it (they called us, walked in,
 * messaged us first). It needs an explicit confirmation and a description of how
 * they reached us, and on a suppressed lead it is flagged and can't plan further contact.
 */
export const DIRECTIONS = ["OUTBOUND", "INBOUND"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const MESSAGE_MEDIA = ["EMAIL", "SMS", "WHATSAPP", "INSTAGRAM_DM", "FACEBOOK_DM", "OTHER"] as const;
export type MessageMedium = (typeof MESSAGE_MEDIA)[number];
export const MEDIUM_LABEL: Record<MessageMedium, string> = {
  EMAIL: "Email",
  SMS: "SMS",
  WHATSAPP: "WhatsApp",
  INSTAGRAM_DM: "Instagram DM",
  FACEBOOK_DM: "Facebook DM",
  OTHER: "Other",
};

export const OUTCOMES = ["NO_ANSWER", "LEFT_MESSAGE", "CONVERSATION", "CALLBACK_REQUESTED", "DEMO_BOOKED", "NOT_INTERESTED", "DO_NOT_CONTACT"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const OUTCOME_LABEL: Record<Outcome, string> = {
  NO_ANSWER: "No answer / nobody available",
  LEFT_MESSAGE: "Left a message",
  CONVERSATION: "Conversation",
  CALLBACK_REQUESTED: "Asked to be contacted later",
  DEMO_BOOKED: "Demo booked",
  NOT_INTERESTED: "Not interested",
  DO_NOT_CONTACT: "Asked not to be contacted",
};

export const OBJECTIONS = ["PRICE", "TRUST_IN_AI", "USES_BOOKING_PLATFORM", "NO_NEED", "BAD_TIMING", "WANTS_HUMAN", "DATA_PRIVACY", "OTHER"] as const;
export type Objection = (typeof OBJECTIONS)[number];
export const OBJECTION_LABEL: Record<Objection, string> = {
  PRICE: "Price",
  TRUST_IN_AI: "Doesn't trust AI with clients",
  USES_BOOKING_PLATFORM: "Already uses a booking platform",
  NO_NEED: "No need / handles it already",
  BAD_TIMING: "Bad timing",
  WANTS_HUMAN: "Wants a human receptionist",
  DATA_PRIVACY: "Data or privacy concerns",
  OTHER: "Other",
};

/** A TPS/CTPS check counts for this long (the registers take up to 28 days to update). */
export const SCREENING_VALID_DAYS = 28;
const DAY = 86_400_000;
/** A touchpoint can't be logged more than this far in the future (clock skew). */
export const MAX_FUTURE_MS = 5 * 60_000;
export const EARLIEST = new Date("2020-01-01T00:00:00Z");

export interface Screening {
  tpsCheckedAt: Date | null;
  ctpsCheckedAt: Date | null;
  tpsListed: boolean | null;
  ctpsListed: boolean | null;
  /** The owner's own statement that they checked both registers. The software can't verify it. */
  declared: boolean;
}

/**
 * Every outbound call is treated as a UK marketing call (the conservative
 * reading): the owner must DECLARE having checked the number against BOTH the TPS
 * and the CTPS registers, at a recorded date and time no later than the call and
 * no more than 28 days before it, and that it is on neither. The software records
 * the declaration; it does not and can't verify it. Operational rule, not legal advice.
 */
export function screeningProblems(s: Screening, occurredAt: Date, now = new Date()): string[] {
  const out: string[] = [];
  if (!s.declared) out.push("Confirm that you checked the number against the TPS and CTPS registers yourself.");
  const check = (name: "TPS" | "CTPS", at: Date | null, listed: boolean | null) => {
    if (!at || Number.isNaN(at.getTime())) {
      out.push(`Record when you checked the number against the ${name} register.`);
      return;
    }
    if (at.getTime() > now.getTime() + MAX_FUTURE_MS) out.push(`The ${name} check time is in the future.`);
    else if (at.getTime() > occurredAt.getTime()) out.push(`The ${name} check must be before the call.`);
    else if (occurredAt.getTime() - at.getTime() > SCREENING_VALID_DAYS * DAY) out.push(`The ${name} check is more than ${SCREENING_VALID_DAYS} days older than the call: check again.`);
    if (listed === null) out.push(`Record the ${name} result (listed or not listed).`);
    else if (listed) out.push(`The number is on the ${name} register: no marketing call without the person's specific consent.`);
  };
  check("TPS", s.tpsCheckedAt, s.tpsListed);
  check("CTPS", s.ctpsCheckedAt, s.ctpsListed);
  return out;
}

export function occurredAtProblem(at: Date, now = new Date()): string | null {
  if (Number.isNaN(at.getTime())) return "Pick when it happened.";
  if (at.getTime() > now.getTime() + MAX_FUTURE_MS) return "It can't have happened in the future.";
  if (at < EARLIEST) return "That date is too far in the past.";
  return null;
}

/** Which contact each channel needs, and that it isn't marked invalid. */
export function contactProblem(
  channel: Channel,
  medium: MessageMedium | undefined,
  contact: { type: ContactType; verification: ContactVerification } | undefined,
): string | null {
  const need: ContactType | "SOCIAL" | null =
    channel === "CALL" ? "PHONE" : channel === "MESSAGE" ? (medium === "EMAIL" ? "EMAIL" : medium === "SMS" || medium === "WHATSAPP" ? "PHONE" : "SOCIAL") : null;
  if (contact?.verification === "INVALID") return "That contact is marked invalid: choose another one, or fix it on the lead first.";
  if (need === "PHONE" && contact?.type !== "PHONE") return channel === "CALL" ? "Choose the lead's phone number that was called." : "Choose the lead's phone number the message went to.";
  if (need === "EMAIL" && contact?.type !== "EMAIL") return "Choose the lead's email address the message went to.";
  if (need === "SOCIAL" && contact && contact.type !== "OTHER" && contact.type !== "WEB_FORM") return "For a social or other message, choose no contact or a social/web contact, not a phone number or email.";
  return null;
}

/** Stages from which a logged contact never moves the lead: change them on the pipeline instead. */
export const FINAL_STAGES: PipelineStage[] = ["CUSTOMER_WON", "LOST", "SUPPRESSED"];
/** The stages a logged contact may move a lead to (besides Lost). */
const LOG_TARGET_STAGES = new Set<PipelineStage>(["CONTACTED", "FOLLOW_UP_SCHEDULED", "INTERESTED", "CALL_BOOKED"]);

/**
 * A logged contact only moves a lead forward. It never moves a lead out of a
 * final stage (Customer won, Lost, Suppressed) and never backwards; the pipeline
 * board and the lead page remain the place for deliberate moves.
 */
export function logStageProblem(current: PipelineStage, target: PipelineStage): string | null {
  if (current === target) return null;
  if (FINAL_STAGES.includes(current)) return `The lead is in a final stage (${current.toLowerCase().replace(/_/g, " ")}): change it on the pipeline if you really mean to.`;
  if (target === "LOST") return null;
  if (!LOG_TARGET_STAGES.has(target)) return "That stage can't be set from a logged contact.";
  if (STAGE_ORDER[target] <= STAGE_ORDER[current]) return "A logged contact can only move a lead forward: change it on the pipeline to move it back.";
  return null;
}

export const touchpointSchema = z
  .object({
    businessId: z.string().min(1).max(100),
    channel: z.enum(CHANNELS, { message: "Choose a channel." }),
    direction: z.enum(DIRECTIONS).default("OUTBOUND"),
    inbound: z.object({ confirmed: z.boolean(), how: z.string().trim().max(300) }).optional(),
    medium: z.enum(MESSAGE_MEDIA).optional(),
    contactId: z.string().max(100).optional().transform((v) => v || undefined),
    contactName: z.string().trim().max(120).optional().transform((v) => v || undefined),
    occurredAt: z.coerce.date({ message: "Pick when it happened." }),
    outcome: z.enum(OUTCOMES, { message: "Choose the outcome." }),
    objections: z.array(z.enum(OBJECTIONS)).max(4).default([]),
    quote: z.string().trim().max(500).optional().transform((v) => v || undefined),
    notes: z.string().trim().max(5000).optional().transform((v) => v || undefined),
    messageText: z.string().trim().max(6000).optional().transform((v) => v || undefined),
    nextStep: z
      .object({ title: z.string().trim().min(2, "Name the next step.").max(200), dueAt: z.coerce.date({ message: "Pick when the next step is due." }) })
      .optional(),
    stage: z.enum(["CONTACTED", "FOLLOW_UP_SCHEDULED", "INTERESTED", "CALL_BOOKED", "LOST"]).optional(),
    screening: z
      .object({
        tpsCheckedAt: z.coerce.date().nullable(),
        ctpsCheckedAt: z.coerce.date().nullable(),
        tpsListed: z.boolean().nullable(),
        ctpsListed: z.boolean().nullable(),
        declared: z.boolean().default(false),
      })
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (v.channel === "MESSAGE" && !v.medium) ctx.addIssue({ code: "custom", path: ["medium"], message: "Choose how the message was sent." });
    if (v.channel !== "MESSAGE" && v.medium) ctx.addIssue({ code: "custom", path: ["medium"], message: "A medium only applies to messages." });
    if (v.outcome === "DO_NOT_CONTACT" && v.nextStep) ctx.addIssue({ code: "custom", path: ["nextStep"], message: "No next step for someone who asked not to be contacted." });
    if (v.outcome === "DO_NOT_CONTACT" && v.stage) ctx.addIssue({ code: "custom", path: ["stage"], message: "The lead moves to Suppressed automatically." });
    if (v.direction === "INBOUND") {
      if (!v.inbound?.confirmed) ctx.addIssue({ code: "custom", path: ["inbound"], message: "Confirm that they contacted you first (not a call, visit or message you started)." });
      if ((v.inbound?.how ?? "").length < 5) ctx.addIssue({ code: "custom", path: ["inbound"], message: "Say how they contacted you (for example: they called our number)." });
    }
    if (v.direction === "OUTBOUND" && v.inbound) ctx.addIssue({ code: "custom", path: ["inbound"], message: "Inbound details only apply when they contacted you." });
  });
export type TouchpointInput = z.input<typeof touchpointSchema>;

export interface TouchpointData {
  channel: Channel;
  direction: Direction;
  medium: MessageMedium | null;
  contactId: string | null;
  contactValue: string | null;
  contactName: string | null;
  /** When it happened (entered by the owner). */
  occurredAt: string;
  /** When it was logged (the server's clock). */
  loggedAt: string;
  outcome: Outcome;
  objections: Objection[];
  quote: string | null;
  inbound: { how: string } | null;
  /** Inbound contact recorded while the lead or the address was blocked. */
  recordedWhileBlocked: boolean;
  screening: { tpsCheckedAt: string | null; ctpsCheckedAt: string | null; tpsListed: boolean | null; ctpsListed: boolean | null; declared: boolean } | null;
  noteId: string | null;
  reminderId: string | null;
  /** The message itself, when the log is a one-to-one message (sales assistant). */
  messageText?: string | null;
}

/** Counts for the dashboard, from the touchpoints' stored data. */
export function tally(rows: { data: unknown }[]) {
  const byChannel = Object.fromEntries(CHANNELS.map((c) => [c, 0])) as Record<Channel, number>;
  const byOutcome = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<Outcome, number>;
  const byObjection = Object.fromEntries(OBJECTIONS.map((o) => [o, 0])) as Record<Objection, number>;
  let withObjection = 0;
  for (const r of rows) {
    const d = r.data as Partial<TouchpointData> | null;
    if (!d) continue;
    if (d.channel && d.channel in byChannel) byChannel[d.channel]++;
    if (d.outcome && d.outcome in byOutcome) byOutcome[d.outcome]++;
    const objs = Array.isArray(d.objections) ? d.objections.filter((o): o is Objection => (OBJECTIONS as readonly string[]).includes(o)) : [];
    if (objs.length) withObjection++;
    for (const o of objs) byObjection[o]++;
  }
  const objectionRanking = OBJECTIONS.map((o) => ({ objection: o, count: byObjection[o] })).filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
  return { total: rows.length, byChannel, byOutcome, byObjection, objectionRanking, withObjection };
}
