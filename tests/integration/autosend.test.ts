// Automatic sending (M2b) logic, with a fake SMTP transport and an injected clock.
// Test mode stays on throughout: only the owner's test addresses can receive.
//
// The app has automatic sending PERMANENTLY LOCKED OFF (SAFETY.autoSendAllowed,
// see autosend-lock.test.ts). This file lifts the lock in a test-only module mock
// so the logic stays tested; nothing in the app can do that.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/safety", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/safety")>();
  return { ...real, SAFETY: { ...real.SAFETY, autoSendAllowed: true } };
});
import { prisma } from "@/lib/db";
import { createLead, verifyLegalStatus } from "@/lib/leads/service";
import { createCampaign, enrollLeads, setCampaignStatus } from "@/lib/outreach/campaigns";
import { approveMessage, draftStep, releaseStaleSends } from "@/lib/outreach/messages";
import { CONSERVATIVE_DEFAULT_RULES, savePolicy } from "@/lib/outreach/policy";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { setKillSwitch, setSenderIdentity } from "@/lib/outreach/settings";
import { addSuppression } from "@/lib/outreach/suppression";
import { autoSendOverview, getAutoSendState, resumeAutoSend, runAutoSend, saveAutoSendSettings, setCampaignAutoSend, stopAutoSend } from "@/lib/outreach/autosend";
import { ingestInbound } from "@/lib/inbox/ingest";
import { REAL_DATA_CONFIRMATION, REAL_DATA_ENV_KEY, REAL_DATA_ENV_VALUE, setRealDataSetting } from "@/lib/real-data-gate";
import { MailboxEmailProvider, type MailTransport } from "@/lib/mail/connector";
import { getMailbox, GMAIL_SERVERS, saveMailbox } from "@/lib/mail/settings";
import { lead, makeUser, resetDb } from "./helpers";

const OWN = "owner.test@gmail.example";
const TEST = ["one@owntest.example", "two@owntest.example", "three@owntest.example"];
const SENDER = { senderName: "Sam Example", businessName: "Lumière Demo Ltd", postalAddress: "1 Example Street, Example Town, EX1 1EX", replyTo: OWN };
// Monday 30 November 2026, 10:00 in Algiers (UTC+1).
const MONDAY_10 = new Date("2026-11-30T09:00:00Z");
const min = (n: number) => n * 60_000;

let actorId: string;
let sent: Parameters<MailTransport["sendMail"]>[0][];
let failNext: boolean;
let provider: MailboxEmailProvider;

beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
  process.env[REAL_DATA_ENV_KEY] = REAL_DATA_ENV_VALUE;
  await setRealDataSetting(prisma, { on: true, confirmation: REAL_DATA_CONFIRMATION, actorId });
  await saveMailbox(prisma, { config: { kind: "GMAIL_OAUTH", email: OWN, ...GMAIL_SERVERS, username: OWN, testRecipients: [OWN, ...TEST] }, secret: "refresh", actorId });
  sent = [];
  failNext = false;
  const transport = () => ({
    async sendMail(o: Parameters<MailTransport["sendMail"]>[0]) {
      if (failNext) {
        failNext = false;
        throw new Error("421 Service temporarily unavailable");
      }
      sent.push(o);
      return { messageId: o.messageId };
    },
  });
  provider = new MailboxEmailProvider((await getMailbox(prisma))!, { user: OWN, accessToken: "a" }, transport);
  await savePolicy(prisma, {
    countryCode: "ZZ",
    scope: "LIVE",
    reviewed: true,
    rules: { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW", CORPORATE_NAMED: "ALLOW", CORPORATE_UNCLASSIFIED: "ALLOW" }, requireLegalBasis: false, requireContactProvenance: false },
    notes: "Own-address test policy",
    actorId,
  });
  await setSenderIdentity(prisma, SENDER, actorId);
  await setKillSwitch(prisma, false, actorId);
  return () => {
    delete process.env[REAL_DATA_ENV_KEY];
  };
});

/** A ZZ campaign with one approved first email per address; automatic sending on unless told otherwise. */
async function campaignWith(emails: string[], opts: { autoSend?: boolean; dailyCap?: number } = {}) {
  const c = await createCampaign(prisma, { name: "Auto test", countryCode: "ZZ" }, actorId, SAMPLE_STEPS);
  const ids: string[] = [];
  for (const [i, email] of emails.entries()) {
    const { business } = await createLead(prisma, {
      input: lead({ name: `Own Test ${i}`, websiteUrl: `https://owntest${i}.example`, countryCode: "ZZ", postcode: undefined, dataOrigin: "REAL" }),
      contacts: { emails: [{ value: email }] },
      source: { type: "MANUAL" },
      actorId,
    });
    await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "Test" }, actorId);
    ids.push(business.id);
  }
  await enrollLeads(prisma, { campaignId: c.id, businessIds: ids, actorId });
  const step1 = await prisma.sequenceStep.findFirstOrThrow({ where: { campaignId: c.id, position: 1 } });
  await draftStep(prisma, { campaignId: c.id, stepId: step1.id, actorId });
  for (const m of await prisma.outreachMessage.findMany({ where: { campaignId: c.id } })) await approveMessage(prisma, { messageId: m.id, actorId, confirmedAccurate: true });
  await setCampaignStatus(prisma, c.id, "READY_FOR_REVIEW", actorId);
  await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
  if (opts.autoSend !== false) await setCampaignAutoSend(prisma, { campaignId: c.id, on: true, dailyCap: opts.dailyCap, actorId });
  return { c, ids };
}

async function enable(over: Partial<Parameters<typeof saveAutoSendSettings>[1]> = {}) {
  return saveAutoSendSettings(prisma, { enabled: true, dailyLimit: 10, days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00", timeZone: "Africa/Algiers", minIntervalMinutes: 5, ...over }, actorId);
}
const run = (now: Date) => runAutoSend(prisma, { now, provider });
const sentCount = () => prisma.outreachMessage.count({ where: { status: "SENT" } });

describe("automatic sending: switches and safety", () => {
  it("is off by default, and needs both the global setting and the campaign switch", async () => {
    await campaignWith([TEST[0]], { autoSend: false });
    expect(await run(MONDAY_10)).toMatchObject({ status: "disabled" });
    await enable();
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    expect(sent).toHaveLength(0);
  });

  it("sends one due email per run through the existing send path, and records it", async () => {
    const { ids } = await campaignWith([TEST[0]]);
    await enable();
    const r = await run(MONDAY_10);
    expect(r.status).toBe("sent");
    expect(sent).toHaveLength(1);
    const m = await prisma.outreachMessage.findFirstOrThrow({ where: { id: r.messageId } });
    expect(m).toMatchObject({ status: "SENT", autoSent: true, provider: "mailbox", simulated: false });
    expect(await prisma.outreachEvent.findFirstOrThrow({ where: { messageId: m.id, type: "SENT" } })).toMatchObject({ summary: "Sent through the connected mailbox (test mode), automatically" });
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "outreach.message_send", entityId: m.id } })).toMatchObject({ data: expect.objectContaining({ auto: true }) });
    expect((await prisma.business.findUniqueOrThrow({ where: { id: ids[0] } })).stage).toBe("CONTACTED");
    // The follow-up is drafted, not approved: it is never sent without an approval.
    expect(await prisma.outreachMessage.findFirstOrThrow({ where: { status: "DRAFT" } })).toBeTruthy();
    expect(await run(new Date(MONDAY_10.getTime() + min(10)))).toMatchObject({ status: "nothing-due" });
  });

  it("respects the kill switch, the sending days and hours, and real data being off", async () => {
    await campaignWith([TEST[0]]);
    await enable();
    await setKillSwitch(prisma, true, actorId, "test");
    expect(await run(MONDAY_10)).toMatchObject({ status: "kill-switch" });
    await setKillSwitch(prisma, false, actorId);
    expect(await run(new Date("2026-12-05T10:00:00Z"))).toMatchObject({ status: "outside-hours" }); // Saturday
    expect(await run(new Date("2026-11-30T16:00:00Z"))).toMatchObject({ status: "outside-hours" }); // 17:00 in Algiers: the end is exclusive
    expect(await run(new Date("2026-11-30T07:59:00Z"))).toMatchObject({ status: "outside-hours" }); // 08:59
    delete process.env[REAL_DATA_ENV_KEY];
    expect(await run(MONDAY_10)).toMatchObject({ status: "real-data-off" });
    expect(sent).toHaveLength(0);
  });

  it("test mode: an address that isn't one of the owner's is never picked and stays approved", async () => {
    await campaignWith(["bookings@realsalon.example"]);
    await enable();
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    expect(sent).toHaveLength(0);
    expect(await prisma.outreachMessage.findFirstOrThrow()).toMatchObject({ status: "APPROVED" });
    expect((await autoSendOverview(prisma, MONDAY_10)).waitingNotTestAddress).toBe(1);
  });

  it("'Stop now' turns it off at once", async () => {
    await campaignWith([TEST[0]]);
    await enable();
    await stopAutoSend(prisma, actorId);
    expect(await run(MONDAY_10)).toMatchObject({ status: "disabled" });
    expect(await prisma.auditLog.count({ where: { action: "autosend.settings_off" } })).toBe(1);
  });
});

describe("automatic sending: limits and pacing", () => {
  it("waits the minimum interval, and a backlog drains one email per run", async () => {
    await campaignWith(TEST);
    await enable({ minIntervalMinutes: 5 });
    expect((await run(MONDAY_10)).status).toBe("sent");
    expect(await run(new Date(MONDAY_10.getTime() + min(1)))).toMatchObject({ status: "too-soon" });
    expect((await run(new Date(MONDAY_10.getTime() + min(5)))).status).toBe("sent");
    expect((await run(new Date(MONDAY_10.getTime() + min(10)))).status).toBe("sent");
    expect(await sentCount()).toBe(3);
  });

  it("stops at the mailbox's daily limit (local day) and the campaign's own cap", async () => {
    await campaignWith(TEST, { dailyCap: 2 });
    await enable({ dailyLimit: 1, minIntervalMinutes: 1 });
    expect((await run(MONDAY_10)).status).toBe("sent");
    expect(await run(new Date(MONDAY_10.getTime() + min(5)))).toMatchObject({ status: "daily-limit" });
    await enable({ dailyLimit: 10, minIntervalMinutes: 1 });
    expect((await run(new Date(MONDAY_10.getTime() + min(6)))).status).toBe("sent");
    expect(await run(new Date(MONDAY_10.getTime() + min(8)))).toMatchObject({ status: "nothing-due" }); // the campaign's cap of 2
    // Tuesday 10:00 in Algiers: a new local day.
    expect((await run(new Date("2026-12-01T09:00:00Z"))).status).toBe("sent");
    expect(await sentCount()).toBe(3);
  });

  it("a follow-up approved ahead goes out automatically on its due date, not before", async () => {
    const { c } = await campaignWith([TEST[0]]);
    await enable();
    await run(MONDAY_10);
    const followUp = await prisma.outreachMessage.findFirstOrThrow({ where: { campaignId: c.id, status: "DRAFT" } });
    await approveMessage(prisma, { messageId: followUp.id, actorId, confirmedAccurate: true });
    expect(await run(new Date(MONDAY_10.getTime() + min(60)))).toMatchObject({ status: "nothing-due" });
    // Due 4 days later (Friday 4 December, 10:00 in Algiers).
    expect(await run(new Date("2026-12-04T09:05:00Z"))).toMatchObject({ status: "sent", messageId: followUp.id });
  });
});

describe("automatic sending: re-checks before every email", () => {
  it("a suppression added after approval: skipped, approval withdrawn, reason recorded, nothing sent", async () => {
    await campaignWith([TEST[0]]);
    await enable();
    await addSuppression(prisma, { kind: "EMAIL", value: TEST[0], reason: "DO_NOT_CONTACT", source: "test", actorId });
    const r = await run(MONDAY_10);
    expect(r.status).toBe("skipped");
    expect(sent).toHaveLength(0);
    expect(await prisma.outreachMessage.findFirstOrThrow()).toMatchObject({ status: "DRAFT", approvedContentHash: null });
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "autosend.skip" } })).toMatchObject({ data: expect.objectContaining({ approvalWithdrawn: true }) });
    expect(await run(new Date(MONDAY_10.getTime() + min(10)))).toMatchObject({ status: "nothing-due" }); // not retried
  });

  it("a reply stops the sequence: the pending email is cancelled and never sent", async () => {
    await campaignWith([TEST[0]]);
    await enable();
    await ingestInbound(prisma, { provider: "mailbox", providerMessageId: "x1", simulated: false, from: TEST[0], to: OWN, subject: "Hello", body: "Please call me", receivedAt: new Date(Date.now() - 60_000) }, { actorId: null });
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    expect(await prisma.outreachMessage.findFirstOrThrow()).toMatchObject({ status: "CANCELLED" });
    expect(sent).toHaveLength(0);
  });

  it("an email changed after approval is withdrawn, not sent", async () => {
    await campaignWith([TEST[0]]);
    await enable();
    const m = await prisma.outreachMessage.findFirstOrThrow();
    await prisma.outreachMessage.update({ where: { id: m.id }, data: { body: m.body + "\n\nP.S. A sentence nobody approved." } });
    const r = await run(MONDAY_10);
    expect(r).toMatchObject({ status: "skipped" });
    expect(r.detail).toMatch(/changed since it was approved/);
    expect(sent).toHaveLength(0);
  });

  it("an approval given before content binding existed is never sent automatically", async () => {
    await campaignWith([TEST[0]]);
    await enable();
    await prisma.outreachMessage.updateMany({ data: { approvedContentHash: null } });
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    expect(sent).toHaveLength(0);
  });

  it("a paused campaign or a campaign switched off isn't sent from", async () => {
    const { c } = await campaignWith([TEST[0]]);
    await enable();
    await setCampaignStatus(prisma, c.id, "PAUSED", actorId);
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    await setCampaignStatus(prisma, c.id, "ACTIVE", actorId);
    await setCampaignAutoSend(prisma, { campaignId: c.id, on: false, actorId });
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    expect(sent).toHaveLength(0);
  });
});

describe("automatic sending: duplicates, restarts and failures", () => {
  it("concurrent runs send each email once", async () => {
    await campaignWith(TEST);
    await enable({ minIntervalMinutes: 1 });
    const results = await Promise.all([run(MONDAY_10), run(MONDAY_10), run(MONDAY_10)]);
    expect(results.filter((r) => r.status === "sent")).toHaveLength(1);
    // The others never race for an email: they find the run locked, or the interval not yet passed.
    expect(results.every((r) => ["sent", "busy", "too-soon"].includes(r.status))).toBe(true);
    expect(sent).toHaveLength(1);
    expect(new Set(sent.map((x) => x.to)).size).toBe(1);
  });

  it("an email interrupted mid-send (a restart) becomes FAILED and is never re-sent automatically", async () => {
    await campaignWith([TEST[0]]);
    await enable();
    const m = await prisma.outreachMessage.findFirstOrThrow();
    // Simulates a worker that claimed the email and stopped before finishing.
    await prisma.outreachMessage.update({ where: { id: m.id }, data: { status: "SENDING", sendingStartedAt: new Date(Date.now() - min(10)) } });
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    await releaseStaleSends(prisma);
    expect(await prisma.outreachMessage.findFirstOrThrow()).toMatchObject({ status: "FAILED" });
    expect(await run(MONDAY_10)).toMatchObject({ status: "nothing-due" });
    expect(sent).toHaveLength(0);
  });

  it("a sending failure marks the email FAILED and pauses automatic sending until resumed", async () => {
    await campaignWith(TEST);
    await enable({ minIntervalMinutes: 1 });
    failNext = true;
    const r = await run(MONDAY_10);
    expect(r.status).toBe("error");
    expect(await prisma.outreachMessage.findFirstOrThrow({ where: { id: r.messageId } })).toMatchObject({ status: "FAILED" });
    expect((await getAutoSendState(prisma)).pausedForError).toMatch(/421/);
    expect(await run(new Date(MONDAY_10.getTime() + min(5)))).toMatchObject({ status: "paused-for-error" });
    expect(sent).toHaveLength(0);
    await resumeAutoSend(prisma, actorId);
    expect((await run(new Date(MONDAY_10.getTime() + min(6)))).status).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: { in: ["autosend.failure", "autosend.paused_for_error", "autosend.resume"] } } })).toBe(3);
  });

  it("the dashboard counts what is due, sent, left and failed", async () => {
    await campaignWith(TEST);
    await enable({ dailyLimit: 5, minIntervalMinutes: 1 });
    await run(MONDAY_10);
    const o = await autoSendOverview(prisma, new Date(MONDAY_10.getTime() + min(1)));
    expect(o).toMatchObject({ sentToday: 1, autoSentToday: 1, remainingToday: 4, queuedNow: 2, testMode: true, inWindow: true });
  });
});
