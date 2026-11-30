// Automatic sending (M2b) — HARD-LOCKED OFF since M3a (SAFETY.autoSendAllowed is
// false): runAutoSend returns "locked" before reading anything, the settings and
// the campaign switch refuse to turn it on, and the worker doesn't schedule it.
// The logic below is kept, and tested with the lock lifted in a test-only mock.
//
// Automatic sending (M2b). Approved, due campaign emails go out through the
// connected mailbox without a click, a little at a time.
//
// It is NOT a second sending system: every email goes through the existing send
// path (sendMessageSimulated), with every check it makes, plus these rules:
//   - off by default, globally (Settings) and per campaign ("Send automatically");
//   - the kill switch, the real-data gate and the mailbox's test mode all apply;
//   - only inside the configured days and hours, in the configured time zone;
//   - at most `dailyLimit` emails per local day through the mailbox (manual
//     mailbox sends count too) and the campaign's own daily cap;
//   - at least `minIntervalMinutes` between two sends;
//   - ONE email per run (the worker runs every minute), so a backlog after
//     downtime drains slowly, within the limits, never in a burst;
//   - one run at a time (a database lock), and each email is claimed atomically
//     (APPROVED → SENDING), so restarts, retries and concurrent workers can't send
//     an email twice; an interrupted send becomes FAILED and is never retried
//     automatically;
//   - an email whose approval no longer holds (suppressed, replied, unsubscribed,
//     ineligible, changed since approval) is skipped, its approval withdrawn with
//     the reason recorded;
//   - after a mailbox or sending error, automatic sending pauses itself until the
//     owner resumes it.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { SAFETY } from "@/lib/safety";
import { realDataGate } from "@/lib/real-data-gate";
import { normalizeEmail } from "@/lib/leads/normalize";
import { connectedMailboxProvider } from "@/lib/mail/connector";
import { getMailbox } from "@/lib/mail/settings";
import type { EmailProvider } from "./provider";
import { OutreachError } from "./campaigns";
import { killSwitchEngaged } from "./settings";
import { revokeApproval, sendMessageSimulated } from "./messages";

export const AUTOSEND_KEY = "autoSend";
export const AUTOSEND_STATE_KEY = "autoSendState";
const LOCK = "lge:autosend";
/** Refusals caused by a setting that changed during the run: the approval is kept. */
const TRANSIENT = /kill switch|not active|is paused|scheduled for|already being sent|Real data is switched off|Sender identity is not set/i;

// ─── Settings ──────────────────────────────────────────────────────────

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour).");

export function isValidTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

export const autoSendSchema = z
  .object({
    enabled: z.boolean().default(false),
    dailyLimit: z.coerce.number().int().min(1).max(200).default(10),
    /** ISO weekdays: 1 = Monday … 7 = Sunday. */
    days: z.array(z.coerce.number().int().min(1).max(7)).min(1, "Choose at least one day.").default([1, 2, 3, 4, 5]),
    startTime: time.default("09:00"),
    endTime: time.default("17:00"),
    timeZone: z.string().refine(isValidTimeZone, "Unknown time zone (use a name such as Africa/Algiers or Europe/London).").default("Africa/Algiers"),
    minIntervalMinutes: z.coerce.number().int().min(1).max(1440).default(5),
  })
  .refine((v) => v.startTime < v.endTime, { message: "The end time must be after the start time.", path: ["endTime"] });
export type AutoSendSettings = z.infer<typeof autoSendSchema>;

export const DEFAULT_AUTOSEND: AutoSendSettings = autoSendSchema.parse({});

export async function getAutoSendSettings(db: Db): Promise<AutoSendSettings> {
  const row = await db.appSetting.findUnique({ where: { key: AUTOSEND_KEY } });
  const parsed = autoSendSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : DEFAULT_AUTOSEND;
}

export class AutoSendLocked extends Error {
  constructor() {
    super("Automatic sending is permanently off: you send every message yourself.");
    this.name = "AutoSendLocked";
  }
}

export async function saveAutoSendSettings(db: Db, input: z.input<typeof autoSendSchema>, actorId: string) {
  const v = autoSendSchema.parse(input);
  if (v.enabled && !SAFETY.autoSendAllowed) throw new AutoSendLocked();
  const value = { ...v, days: [...new Set(v.days)].sort() } as unknown as Prisma.InputJsonValue;
  await db.appSetting.upsert({ where: { key: AUTOSEND_KEY }, create: { key: AUTOSEND_KEY, value, updatedById: actorId }, update: { value, updatedById: actorId } });
  await audit(db, { actorId, action: v.enabled ? "autosend.settings_on" : "autosend.settings_off", entityType: "AppSetting", entityId: AUTOSEND_KEY, data: value });
  if (v.enabled) await setAutoSendState(db, { pausedForError: null }); // turning it on again also resumes after an error
  return v;
}

export interface AutoSendState {
  lastRunAt: string | null;
  lastResult: string | null;
  /** Set after a mailbox or sending error: nothing is sent until the owner resumes. */
  pausedForError: string | null;
}

export async function getAutoSendState(db: Db): Promise<AutoSendState> {
  const row = await db.appSetting.findUnique({ where: { key: AUTOSEND_STATE_KEY } });
  const v = (row?.value ?? {}) as Partial<AutoSendState>;
  return { lastRunAt: v.lastRunAt ?? null, lastResult: v.lastResult ?? null, pausedForError: v.pausedForError ?? null };
}

async function setAutoSendState(db: Db, patch: Partial<AutoSendState>) {
  const value = { ...(await getAutoSendState(db)), ...patch } as unknown as Prisma.InputJsonValue;
  await db.appSetting.upsert({ where: { key: AUTOSEND_STATE_KEY }, create: { key: AUTOSEND_STATE_KEY, value }, update: { value } });
}

export async function resumeAutoSend(db: Db, actorId: string) {
  await setAutoSendState(db, { pausedForError: null });
  await audit(db, { actorId, action: "autosend.resume", entityType: "AppSetting", entityId: AUTOSEND_STATE_KEY });
}

/** Stops automatic sending at once (the "Stop now" button). */
export async function stopAutoSend(db: Db, actorId: string) {
  const s = await getAutoSendSettings(db);
  await saveAutoSendSettings(db, { ...s, enabled: false }, actorId);
}

export async function setCampaignAutoSend(db: Db, args: { campaignId: string; on: boolean; dailyCap?: number; actorId: string }) {
  if (args.on && !SAFETY.autoSendAllowed) throw new AutoSendLocked();
  const cap = args.dailyCap === undefined ? undefined : z.coerce.number().int().min(1).max(200).parse(args.dailyCap);
  const c = await db.campaign.update({ where: { id: args.campaignId }, data: { autoSend: args.on, ...(cap ? { dailyCap: cap } : {}) } });
  await audit(db, { actorId: args.actorId, action: args.on ? "campaign.autosend_on" : "campaign.autosend_off", entityType: "Campaign", entityId: c.id, data: { dailyCap: c.dailyCap } });
  return c;
}

// ─── Time zone arithmetic (no library: Intl only) ─────────────────────

function zonedParts(date: Date, timeZone: string) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) + 1;
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second, weekday };
}

/** How far the zone's wall clock is ahead of UTC at this instant, in ms. */
function offsetAt(date: Date, timeZone: string) {
  const p = zonedParts(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant the local day containing `date` began, in that time zone. */
export function startOfLocalDay(date: Date, timeZone: string): Date {
  const p = zonedParts(date, timeZone);
  const guess = Date.UTC(p.year, p.month - 1, p.day);
  let t = guess - offsetAt(new Date(guess), timeZone);
  t = guess - offsetAt(new Date(t), timeZone); // settle when the offset changes that day
  return new Date(t);
}

/** Whether `date` is inside the sending days and hours, in the configured time zone. */
export function inSendingWindow(date: Date, s: Pick<AutoSendSettings, "days" | "startTime" | "endTime" | "timeZone">) {
  const p = zonedParts(date, s.timeZone);
  const hhmm = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  return s.days.includes(p.weekday) && hhmm >= s.startTime && hhmm < s.endTime;
}

// ─── The runner ───────────────────────────────────────────────────────

export type RunStatus =
  | "locked"
  | "sent"
  | "disabled"
  | "paused-for-error"
  | "kill-switch"
  | "real-data-off"
  | "no-mailbox"
  | "outside-hours"
  | "busy"
  | "daily-limit"
  | "too-soon"
  | "nothing-due"
  | "skipped"
  | "error";

export interface RunResult {
  status: RunStatus;
  detail: string;
  messageId?: string;
}

/** Emails that are due and allowed to go out automatically now (before the per-email checks). */
export async function dueQueue(db: Db, now: Date) {
  return db.outreachMessage.findMany({
    where: {
      status: "APPROVED",
      approvedContentHash: { not: null },
      OR: [{ scheduledFor: null }, { scheduledFor: { lte: now } }],
      campaign: { status: "ACTIVE", autoSend: true },
      enrollment: { status: "ACTIVE" },
    },
    orderBy: [{ scheduledFor: { sort: "asc", nulls: "first" } }, { approvedAt: "asc" }],
    include: { campaign: { select: { id: true, dailyCap: true, name: true } } },
    take: 200,
  });
}

/** Mailbox sends since the start of the local day (automatic and by hand). */
export async function sentToday(db: Db, now: Date, timeZone: string, campaignId?: string) {
  return db.outreachMessage.count({ where: { provider: "mailbox", simulated: false, sentAt: { gte: startOfLocalDay(now, timeZone) }, ...(campaignId ? { campaignId } : {}) } });
}

/**
 * One automatic-sending run. Sends at most one email. The worker calls it every
 * minute; `now` and `provider` are injectable for tests.
 */
export async function runAutoSend(db: Db, deps: { now?: Date; provider?: EmailProvider } = {}): Promise<RunResult> {
  const now = deps.now ?? new Date();
  const result = await runOnce(db, now, deps.provider);
  await setAutoSendState(db, { lastRunAt: now.toISOString(), lastResult: `${result.status}: ${result.detail}`.slice(0, 300) });
  return result;
}

async function runOnce(db: Db, now: Date, injected?: EmailProvider): Promise<RunResult> {
  // The hard lock comes first, before any setting is read.
  if (!SAFETY.autoSendAllowed) return { status: "locked", detail: "Automatic sending is permanently off." };
  const s = await getAutoSendSettings(db);
  if (!s.enabled) return { status: "disabled", detail: "Automatic sending is off." };
  const state = await getAutoSendState(db);
  if (state.pausedForError) return { status: "paused-for-error", detail: `Paused after an error: ${state.pausedForError}` };
  if (await killSwitchEngaged(db)) return { status: "kill-switch", detail: "The kill switch is engaged." };
  if (!(await realDataGate(db)).open) return { status: "real-data-off", detail: "Real data is off." };
  const mailbox = await getMailbox(db);
  if (!mailbox) return { status: "no-mailbox", detail: "No mailbox is connected." };
  if (!inSendingWindow(now, s)) return { status: "outside-hours", detail: `Outside the sending days and hours (${s.timeZone}).` };

  // One run at a time. The lock is held by this transaction's connection while
  // the email is sent through other connections; it is released at the end.
  return db.$transaction(
    async (tx) => {
      const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${LOCK})) AS locked`;
      if (!locked) return { status: "busy", detail: "Another run is in progress." } satisfies RunResult;

      const today = await sentToday(db, now, s.timeZone);
      if (today >= s.dailyLimit) return { status: "daily-limit", detail: `Daily limit reached (${today}/${s.dailyLimit}).` } satisfies RunResult;
      const last = await db.outreachMessage.findFirst({ where: { provider: "mailbox", simulated: false, sentAt: { not: null } }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
      if (last?.sentAt && now.getTime() - last.sentAt.getTime() < s.minIntervalMinutes * 60_000) {
        return { status: "too-soon", detail: `Less than ${s.minIntervalMinutes} minute(s) since the last send.` } satisfies RunResult;
      }

      // Test mode: only the owner's own addresses are ever picked.
      const testMode = !SAFETY.outreachEnabled;
      let candidate = null;
      for (const m of await dueQueue(db, now)) {
        if (testMode && !mailbox.testRecipients.includes(normalizeEmail(m.toEmail) ?? "")) continue;
        if ((await sentToday(db, now, s.timeZone, m.campaignId)) >= m.campaign.dailyCap) continue;
        candidate = m;
        break;
      }
      if (!candidate) return { status: "nothing-due", detail: "No approved email is due." } satisfies RunResult;

      let provider: EmailProvider | null;
      try {
        provider = injected ?? (await connectedMailboxProvider(db));
      } catch (err) {
        const why = (err as Error).message.slice(0, 200);
        await pauseForError(db, `the mailbox couldn't be opened (${why})`);
        return { status: "error", detail: `Mailbox error, automatic sending paused: ${why}` } satisfies RunResult;
      }
      if (!provider) return { status: "no-mailbox", detail: "No mailbox is connected." } satisfies RunResult;

      const actorId = candidate.approvedById ?? (await db.user.findFirstOrThrow()).id;
      try {
        await sendMessageSimulated(db, { messageId: candidate.id, actorId, provider, now, auto: true });
        return { status: "sent", detail: `Sent "${candidate.subject}" to ${candidate.toEmail} (${candidate.campaign.name}).`, messageId: candidate.id } satisfies RunResult;
      } catch (err) {
        const why = (err as Error).message.slice(0, 300);
        const after = await db.outreachMessage.findUnique({ where: { id: candidate.id }, select: { status: true } });
        const providerFailed = after?.status === "FAILED" || !(err instanceof OutreachError);
        if (!providerFailed && TRANSIENT.test(why)) {
          // Changed a moment ago (kill switch, campaign paused, real data off…): keep the approval, try later.
          await audit(db, { actorId: null, action: "autosend.skip", entityType: "OutreachMessage", entityId: candidate.id, data: { reason: why, approvalWithdrawn: false } });
          return { status: "skipped", detail: `Not sent yet (${candidate.toEmail}): ${why}`, messageId: candidate.id } satisfies RunResult;
        }
        if (!providerFailed) {
          // The approval no longer holds: withdraw it (if it is still APPROVED) so it isn't retried every minute.
          const withdrawn = await revokeApproval(db, { messageId: candidate.id, from: "APPROVED", why: `automatic send skipped: ${why}`, actorId: null });
          await audit(db, { actorId: null, action: "autosend.skip", entityType: "OutreachMessage", entityId: candidate.id, data: { reason: why, approvalWithdrawn: withdrawn } });
          return { status: "skipped", detail: `Skipped ${candidate.toEmail}: ${why}`, messageId: candidate.id } satisfies RunResult;
        }
        // The provider failed (the message is FAILED, with the reason): stop until the owner looks.
        await pauseForError(db, `sending to ${candidate.toEmail} failed (${why})`);
        await audit(db, { actorId: null, action: "autosend.failure", entityType: "OutreachMessage", entityId: candidate.id, data: { reason: why } });
        return { status: "error", detail: `Sending failed, automatic sending paused: ${why}`, messageId: candidate.id } satisfies RunResult;
      }
    },
    { maxWait: 5_000, timeout: 120_000 },
  );
}

async function pauseForError(db: Db, why: string) {
  await setAutoSendState(db, { pausedForError: why });
  await audit(db, { actorId: null, action: "autosend.paused_for_error", entityType: "AppSetting", entityId: AUTOSEND_STATE_KEY, data: { why } });
}

/** Numbers for the dashboard. */
export async function autoSendOverview(db: Db, now = new Date()) {
  const [s, state, mailbox, killed, gate] = await Promise.all([getAutoSendSettings(db), getAutoSendState(db), getMailbox(db), killSwitchEngaged(db), realDataGate(db)]);
  const dayStart = startOfLocalDay(now, s.timeZone);
  const [today, due, later, failedToday, autoToday] = await Promise.all([
    sentToday(db, now, s.timeZone),
    dueQueue(db, now),
    db.outreachMessage.count({ where: { status: "APPROVED", scheduledFor: { gt: now }, campaign: { autoSend: true, status: "ACTIVE" } } }),
    db.outreachMessage.count({ where: { status: "FAILED", updatedAt: { gte: dayStart } } }),
    db.outreachMessage.count({ where: { autoSent: true, sentAt: { gte: dayStart } } }),
  ]);
  const testMode = !SAFETY.outreachEnabled;
  const notTestAddress = mailbox && testMode ? due.filter((m) => !mailbox.testRecipients.includes(normalizeEmail(m.toEmail) ?? "")).length : 0;
  return {
    settings: s,
    state,
    mailbox: mailbox?.email ?? null,
    testMode,
    killSwitch: killed,
    realDataOn: gate.open,
    inWindow: inSendingWindow(now, s),
    sentToday: today,
    autoSentToday: autoToday,
    remainingToday: Math.max(0, s.dailyLimit - today),
    queuedNow: due.length - notTestAddress,
    waitingNotTestAddress: notTestAddress,
    scheduledLater: later,
    failedToday,
  };
}
