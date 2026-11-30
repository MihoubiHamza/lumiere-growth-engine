// Phase 5 (M1): Calls & Visits log, against a real throwaway database.
// Each "regression:" test reproduces an issue found in the M1 review.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { changeStage, createLead, mergeLeads, setArchived, verifyLegalStatus } from "@/lib/leads/service";
import { createCampaign, enrollLeads } from "@/lib/outreach/campaigns";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { addSuppression, findSuppressions } from "@/lib/outreach/suppression";
import { logTouchpoint, recentTouchpoints, TouchpointError, TOUCHPOINT_TYPES } from "@/lib/touchpoints/service";
import { tally, type TouchpointData } from "@/lib/touchpoints/rules";
import { lead, makeUser, resetDb } from "./helpers";
import { REAL_DATA_CONFIRMATION, REAL_DATA_ENV_KEY, REAL_DATA_ENV_VALUE, setRealDataSetting } from "@/lib/real-data-gate";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
});

const DAY = 86_400_000;
const now = new Date();
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
let phoneSeq = 100;

async function mkLead(name = "Alpha Hair", opts: { email?: string; phone?: string } = {}) {
  const slug = name.toLowerCase().replace(/[^a-z]+/g, "");
  const { business } = await createLead(prisma, {
    input: lead({ name, websiteUrl: `https://${slug}.example` }),
    // A distinct number per lead unless a test shares one on purpose.
    contacts: { emails: [{ value: opts.email ?? `info@${slug}.example` }], phones: [{ value: opts.phone ?? `0161 496 0${phoneSeq++}` }] },
    source: { type: "MANUAL", sourceUrl: `https://directory.example/${slug}` },
    actorId,
  });
  await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "Fictional register check" }, actorId);
  const contacts = await prisma.contact.findMany({ where: { businessId: business.id } });
  return { business, phone: contacts.find((c) => c.type === "PHONE")!, email: contacts.find((c) => c.type === "EMAIL")! };
}
type L = Awaited<ReturnType<typeof mkLead>>;

const screened = (at = hoursAgo(26)) => ({ tpsCheckedAt: at, ctpsCheckedAt: at, tpsListed: false, ctpsListed: false, declared: true });
const inbound = { confirmed: true, how: "They called our number" };

function call(l: L, over: Record<string, unknown> = {}, at = now) {
  return logTouchpoint(prisma, { businessId: l.business.id, channel: "CALL", contactId: l.phone.id, occurredAt: hoursAgo(2), outcome: "CONVERSATION", screening: screened(), ...over }, actorId, at);
}
const visit = (l: L, over: Record<string, unknown> = {}, at = now) =>
  logTouchpoint(prisma, { businessId: l.business.id, channel: "VISIT", occurredAt: hoursAgo(1), outcome: "CONVERSATION", ...over }, actorId, at);
const message = (l: L, medium: string, contactId: string | undefined, over: Record<string, unknown> = {}) =>
  logTouchpoint(prisma, { businessId: l.business.id, channel: "MESSAGE", medium: medium as "EMAIL", contactId, occurredAt: hoursAgo(1), outcome: "NO_ANSWER", ...over }, actorId, now);
const touchCount = () => prisma.activity.count({ where: { type: { in: [...TOUCHPOINT_TYPES] } } });

describe("logging a call", () => {
  it("records the call on the existing timeline with notes, next step, stage, objections and an audit entry", async () => {
    const l = await mkLead();
    const r = await call(l, {
      contactName: "Sam (owner)",
      outcome: "CALLBACK_REQUESTED",
      objections: ["PRICE", "USES_BOOKING_PLATFORM"],
      quote: "Call me after the Christmas rush.",
      notes: "Busy Saturdays; uses a paper diary for walk-ins.",
      nextStep: { title: "Call Sam back", dueAt: new Date(now.getTime() + 7 * DAY) },
      stage: "FOLLOW_UP_SCHEDULED",
    });
    expect(r.activity).toMatchObject({ businessId: l.business.id, type: "CALL_LOGGED" });
    expect(r.activity.data).toMatchObject({ channel: "CALL", direction: "OUTBOUND", contactValue: l.phone.value, outcome: "CALLBACK_REQUESTED", objections: ["PRICE", "USES_BOOKING_PLATFORM"], quote: "Call me after the Christmas rush." });
    expect((r.activity.data as unknown as TouchpointData).screening).toMatchObject({ tpsListed: false, ctpsListed: false, declared: true });
    expect(await prisma.note.findUniqueOrThrow({ where: { id: r.note!.id } })).toMatchObject({ businessId: l.business.id, body: "Busy Saturdays; uses a paper diary for walk-ins." });
    expect(await prisma.reminder.findUniqueOrThrow({ where: { id: r.reminder!.id } })).toMatchObject({ businessId: l.business.id, title: "Call Sam back", status: "OPEN" });
    expect((await prisma.business.findUniqueOrThrow({ where: { id: l.business.id } })).stage).toBe("FOLLOW_UP_SCHEDULED");
    expect(await prisma.stageChange.count({ where: { businessId: l.business.id, toStage: "FOLLOW_UP_SCHEDULED" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "touchpoint.log", entityId: r.activity.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "lead.stage_change", entityId: l.business.id } })).toBe(1);
  });

  it("requires declared TPS and CTPS checks for every outbound call, enforced on the server", async () => {
    const l = await mkLead();
    await expect(call(l, { screening: undefined })).rejects.toThrow(/TPS register[\s\S]*CTPS register/);
    await expect(call(l, { screening: { ...screened(), ctpsCheckedAt: null } })).rejects.toThrow(/CTPS register/);
    await expect(call(l, { screening: screened(new Date(now.getTime() - 29 * DAY)) })).rejects.toThrow(/more than 28 days/);
    await expect(call(l, { screening: screened(hoursAgo(1)) })).rejects.toThrow(/before the call/); // checked after a call made 2 h ago
    await expect(call(l, { screening: screened(new Date(now.getTime() + DAY)) })).rejects.toThrow(/future/);
    await expect(call(l, { screening: { ...screened(), tpsListed: true } })).rejects.toThrow(/on the TPS register/);
    await expect(call(l, { screening: { ...screened(), ctpsListed: true } })).rejects.toThrow(/on the CTPS register/);
    await expect(call(l, { screening: { ...screened(), tpsListed: null } })).rejects.toThrow(/TPS result/);
    expect(await touchCount()).toBe(0);
    await expect(call(l, { screening: screened(new Date(now.getTime() - 27 * DAY)) })).resolves.toBeTruthy(); // 27 days: still valid
  });

  it("regression: TPS/CTPS dates without an explicit declaration are refused, and the record says it is a declaration", async () => {
    const l = await mkLead();
    await expect(call(l, { screening: { ...screened(), declared: false } })).rejects.toThrow(/checked the number against the TPS and CTPS registers yourself/);
    const { declared: _declared, ...noFlag } = screened();
    void _declared;
    await expect(call(l, { screening: noFlag })).rejects.toThrow(/yourself/); // the flag defaults to false
    expect(await touchCount()).toBe(0);
    const r = await call(l);
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "touchpoint.log", entityId: r.activity.id } })).toMatchObject({
      data: expect.objectContaining({ screening: expect.objectContaining({ declared: true }) }),
    });
  });

  it("regression: a same-day check is ordered by time, not by date (a check after the call is refused)", async () => {
    const l = await mkLead();
    const callAt = hoursAgo(3);
    const after = new Date(callAt.getTime() + 30 * 60_000);
    const before = new Date(callAt.getTime() - 30 * 60_000);
    await expect(call(l, { occurredAt: callAt, screening: screened(after) })).rejects.toThrow(/before the call/);
    await expect(call(l, { occurredAt: callAt, screening: { ...screened(before), ctpsCheckedAt: after } })).rejects.toThrow(/CTPS check must be before the call/);
    await expect(call(l, { occurredAt: callAt, screening: screened(before) })).resolves.toBeTruthy();
  });

  it("the number must be one of the lead's own phone contacts", async () => {
    const l = await mkLead();
    const other = await mkLead("Beta Hair");
    await expect(call(l, { contactId: other.phone.id })).rejects.toThrow(/doesn't belong/);
    await expect(call(l, { contactId: l.email.id })).rejects.toThrow(/phone number that was called/);
    await expect(call(l, { contactId: undefined })).rejects.toThrow(/phone number that was called/);
  });
});

describe("regression: contact must match the channel, and invalid contacts are refused", () => {
  it("SMS and WhatsApp need a phone number, email needs an email address, social needs no phone or email", async () => {
    const l = await mkLead();
    await expect(message(l, "SMS", l.email.id)).rejects.toThrow(/phone number the message went to/);
    await expect(message(l, "SMS", undefined)).rejects.toThrow(/phone number the message went to/);
    await expect(message(l, "WHATSAPP", l.email.id)).rejects.toThrow(/phone number/);
    await expect(message(l, "EMAIL", l.phone.id)).rejects.toThrow(/email address the message went to/);
    await expect(message(l, "EMAIL", undefined)).rejects.toThrow(/email address/);
    await expect(message(l, "INSTAGRAM_DM", l.phone.id)).rejects.toThrow(/social/);
    expect(await touchCount()).toBe(0);
    await expect(message(l, "SMS", l.phone.id)).resolves.toBeTruthy();
    await expect(message(l, "WHATSAPP", l.phone.id)).resolves.toBeTruthy();
    await expect(message(l, "EMAIL", l.email.id)).resolves.toBeTruthy();
    await expect(message(l, "INSTAGRAM_DM", undefined)).resolves.toBeTruthy();
  });

  it("a contact marked invalid can't be used", async () => {
    const l = await mkLead();
    await prisma.contact.update({ where: { id: l.phone.id }, data: { verification: "INVALID" } });
    await expect(call(l)).rejects.toThrow(/marked invalid/);
    await expect(message(l, "SMS", l.phone.id)).rejects.toThrow(/marked invalid/);
    expect(await touchCount()).toBe(0);
  });
});

describe("visits and one-to-one messages", () => {
  it("logs a visit (no contact or screening needed) and a message with its medium", async () => {
    const l = await mkLead();
    const v = await visit(l, { occurredAt: hoursAgo(5), outcome: "DEMO_BOOKED", contactName: "Front desk" });
    expect(v.activity.type).toBe("VISIT_LOGGED");
    const m = await message(l, "INSTAGRAM_DM", undefined);
    expect(m.activity).toMatchObject({ type: "MESSAGE_LOGGED", data: expect.objectContaining({ medium: "INSTAGRAM_DM" }) });
    await expect(logTouchpoint(prisma, { businessId: l.business.id, channel: "MESSAGE", occurredAt: hoursAgo(4), outcome: "NO_ANSWER" }, actorId, now)).rejects.toThrow(/how the message was sent/);
  });

  it("refuses dates in the future or before 2020", async () => {
    const l = await mkLead();
    await expect(visit(l, { occurredAt: new Date(now.getTime() + DAY) })).rejects.toThrow(/future/);
    await expect(visit(l, { occurredAt: new Date("2019-06-01") })).rejects.toThrow(/too far/);
    await expect(visit(l, { nextStep: { title: "Too early", dueAt: hoursAgo(3) } })).rejects.toThrow(/after the contact/);
  });
});

describe("regression: inbound contact needs a confirmation and is flagged on a blocked lead", () => {
  it("inbound needs the confirmation and how they got in touch, and needs no screening", async () => {
    const l = await mkLead();
    await expect(call(l, { direction: "INBOUND", screening: undefined })).rejects.toThrow(/Confirm that they contacted you first/);
    await expect(call(l, { direction: "INBOUND", screening: undefined, inbound: { confirmed: true, how: "" } })).rejects.toThrow(/Say how they contacted you/);
    expect(await touchCount()).toBe(0);
    const r = await call(l, { direction: "INBOUND", screening: undefined, inbound });
    expect(r.activity.data).toMatchObject({ direction: "INBOUND", inbound: { how: "They called our number" }, recordedWhileBlocked: false, screening: null });
  });

  it("on a blocked lead it is recorded and flagged, but can't add a next step or move the stage", async () => {
    const l = await mkLead();
    await addSuppression(prisma, { kind: "BUSINESS", value: l.business.id, reason: "DO_NOT_CONTACT", source: "test", actorId });
    await expect(call(l)).rejects.toThrow(/can't be contacted/); // outbound: refused
    await expect(call(l, { direction: "INBOUND", screening: undefined, inbound, nextStep: { title: "Call back", dueAt: new Date(now.getTime() + DAY) } })).rejects.toThrow(
      /not with a next step or a stage change/,
    );
    await expect(call(l, { direction: "INBOUND", screening: undefined, inbound, stage: "INTERESTED" })).rejects.toThrow(/not with a next step or a stage change/);
    expect(await prisma.reminder.count()).toBe(0);
    const r = await call(l, { direction: "INBOUND", screening: undefined, inbound });
    expect(r.activity.data).toMatchObject({ recordedWhileBlocked: true });
    expect(r.activity.summary).toMatch(/recorded while the lead is blocked/);
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "touchpoint.log", entityId: r.activity.id } })).toMatchObject({
      data: expect.objectContaining({ recordedWhileBlocked: true }),
    });
  });
});

describe("safety: real records, archived and merged leads", () => {
  it("rejects REAL records while real data is switched off, inbound included; logs them once it is on", async () => {
    const l = await mkLead();
    await prisma.business.update({ where: { id: l.business.id }, data: { dataOrigin: "REAL" } });
    await expect(call(l)).rejects.toThrow(/Real data is switched off/);
    await expect(call(l)).rejects.toBeInstanceOf(TouchpointError);
    await expect(visit(l, { direction: "INBOUND", inbound })).rejects.toThrow(/Real data is switched off/);
    expect(await touchCount()).toBe(0);

    process.env[REAL_DATA_ENV_KEY] = REAL_DATA_ENV_VALUE;
    try {
      await setRealDataSetting(prisma, { on: true, confirmation: REAL_DATA_CONFIRMATION, actorId });
      await expect(call(l)).resolves.toBeTruthy();
      expect(await touchCount()).toBe(1);
      // Removing the .env key closes the gate again.
      delete process.env[REAL_DATA_ENV_KEY];
      await expect(call(l)).rejects.toThrow(/Real data is switched off/);
    } finally {
      delete process.env[REAL_DATA_ENV_KEY];
    }
  });

  it("rejects archived and merged leads", async () => {
    const a = await mkLead();
    await setArchived(prisma, a.business.id, true, actorId);
    await expect(call(a)).rejects.toThrow(/archived/);
    const b = await mkLead("Beta Hair");
    const c = await mkLead("Gamma Hair");
    await mergeLeads(prisma, { survivorId: c.business.id, loserId: b.business.id, actorId });
    await expect(call(b)).rejects.toThrow(/merged/);
  });
});

describe("suppressions", () => {
  it("refuses outbound contact while a business-level entry or reply hold applies", async () => {
    const l = await mkLead();
    await addSuppression(prisma, { kind: "BUSINESS", value: l.business.id, reason: "REPLIED", source: "test", actorId });
    await expect(call(l)).rejects.toThrow(/reply hold/);
    await expect(visit(l)).rejects.toThrow(/can't be contacted/);
    await expect(call(l, { direction: "INBOUND", screening: undefined, inbound })).resolves.toBeTruthy();
  });

  it("email unsubscribes and domain blocks stop email; an unsubscribe alone doesn't stop a call", async () => {
    const m = await mkLead("Beta Hair");
    await addSuppression(prisma, { kind: "EMAIL", value: m.email.value, reason: "UNSUBSCRIBED", source: "test", actorId });
    await expect(message(m, "EMAIL", m.email.id)).rejects.toThrow(/unsubscribed/);
    await expect(call(m)).resolves.toBeTruthy();
    const d = await mkLead("Delta Hair", { email: "info@blocked.example" });
    await addSuppression(prisma, { kind: "DOMAIN", value: "blocked.example", reason: "DO_NOT_CONTACT", source: "test", actorId });
    await expect(message(d, "EMAIL", d.email.id)).rejects.toThrow(/do not contact/);
  });

  it("regression: an email-level do-not-contact (or complaint) on the lead blocks calls, visits and every message", async () => {
    const l = await mkLead();
    await addSuppression(prisma, { kind: "EMAIL", value: l.email.value, reason: "DO_NOT_CONTACT", source: "test", actorId });
    await expect(call(l)).rejects.toThrow(/do not contact on info@alphahair.example/);
    await expect(visit(l)).rejects.toThrow(/can't be contacted/);
    await expect(message(l, "SMS", l.phone.id)).rejects.toThrow(/can't be contacted/);
    const c = await mkLead("Comp Hair");
    await addSuppression(prisma, { kind: "EMAIL", value: c.email.value, reason: "COMPLAINT", source: "test", actorId });
    await expect(call(c)).rejects.toThrow(/complaint/);
    expect(await touchCount()).toBe(0);
  });

  it("regression: a PHONE entry blocks calls, SMS and WhatsApp to that number on every lead", async () => {
    const a = await mkLead("Alpha Hair", { phone: "0113 496 0123" });
    const b = await mkLead("Beta Hair", { phone: "+44 113 496 0123" }); // same number, written differently
    await addSuppression(prisma, { kind: "PHONE", value: "0113 496 0123", reason: "DO_NOT_CONTACT", source: "test", actorId });
    expect((await prisma.suppressionEntry.findFirstOrThrow({ where: { kind: "PHONE" } })).value).toBe("+441134960123");
    for (const l of [a, b]) {
      await expect(call(l)).rejects.toThrow(/phone do not contact/);
      await expect(message(l, "SMS", l.phone.id)).rejects.toThrow(/phone do not contact/);
      await expect(message(l, "WHATSAPP", l.phone.id)).rejects.toThrow(/phone do not contact/);
    }
    expect(await touchCount()).toBe(0);
    await expect(message(a, "EMAIL", a.email.id)).resolves.toBeTruthy(); // the number is blocked, not the business
    await expect(addSuppression(prisma, { kind: "PHONE", value: "not a number", reason: "DO_NOT_CONTACT", source: "test", actorId })).rejects.toThrow(/valid phone number/);
  });

  it("regression: a duplicate lead sharing the number or address with a blocked lead is blocked through it", async () => {
    const a = await mkLead("Alpha Hair", { phone: "0113 496 0200", email: "hello@sharedsalon.example" });
    const b = await mkLead("Alpha Hair Studio", { phone: "0113 496 0200", email: "hello@sharedsalon.example" });
    await addSuppression(prisma, { kind: "BUSINESS", value: a.business.id, reason: "DO_NOT_CONTACT", source: "test", actorId });
    await expect(call(b)).rejects.toThrow(/another lead with the same number \(Alpha Hair\)/);
    await expect(message(b, "WHATSAPP", b.phone.id)).rejects.toThrow(/another lead with the same number/);
    await expect(message(b, "EMAIL", b.email.id)).rejects.toThrow(/another lead with the same address/);
    await expect(visit(b)).rejects.toThrow(/another lead with the same number/); // no contact chosen: still blocked
    await expect(message(b, "INSTAGRAM_DM", undefined)).rejects.toThrow(/another lead with the same/);
    expect(await touchCount()).toBe(0);

    // Same when the other lead is only in the Suppressed stage.
    const c = await mkLead("Gamma Hair", { phone: "0113 496 0300" });
    const d = await mkLead("Gamma Hair Ltd", { phone: "0113 496 0300" });
    await changeStage(prisma, c.business.id, "SUPPRESSED", actorId, "test");
    await expect(call(d)).rejects.toThrow(/another lead with the same number \(Gamma Hair\) is suppressed/);
    // A lead in the Suppressed stage itself is refused too.
    await expect(call(c)).rejects.toThrow(/Suppressed stage/);
  });

  it.each(["DO_NOT_CONTACT", "COMPLAINT", "PREVIOUSLY_SUPPRESSED"] as const)(
    "regression: a duplicate sharing only a number is blocked by a %s on the other lead's own email",
    async (reason) => {
      const a = await mkLead("Alpha Hair", { phone: "0113 496 0400", email: "owner@alphaonly.example" });
      const b = await mkLead("Alpha Hair Ltd", { phone: "0113 496 0400", email: "bookings@alphaltd.example" });
      await addSuppression(prisma, { kind: "EMAIL", value: a.email.value, reason, source: "added by hand", actorId });
      expect((await prisma.business.findUniqueOrThrow({ where: { id: a.business.id } })).stage).not.toBe("SUPPRESSED"); // no stage or business-level block
      await expect(call(b)).rejects.toThrow(/another lead with the same number \(Alpha Hair\): email .* on owner@alphaonly\.example/);
      await expect(visit(b)).rejects.toThrow(/another lead with the same number/);
      await expect(message(b, "EMAIL", b.email.id)).rejects.toThrow(/another lead with the same number/);
      expect(await touchCount()).toBe(0);
    },
  );

  it("a duplicate's unsubscribe or bounce stays email-only and doesn't block the other lead", async () => {
    const a = await mkLead("Alpha Hair", { phone: "0113 496 0500", email: "owner@alphaunsub.example" });
    const b = await mkLead("Alpha Hair Ltd", { phone: "0113 496 0500", email: "bookings@alphaok.example" });
    await addSuppression(prisma, { kind: "EMAIL", value: a.email.value, reason: "UNSUBSCRIBED", source: "test", actorId });
    await addSuppression(prisma, { kind: "EMAIL", value: a.email.value, reason: "BOUNCED", source: "test", actorId });
    await expect(call(b)).resolves.toBeTruthy();
  });

  it("regression: a PHONE entry written '+44 (0)…' blocks the number stored as 0113…", async () => {
    const l = await mkLead("Alpha Hair", { phone: "0113 496 0600" });
    await addSuppression(prisma, { kind: "PHONE", value: "+44 (0)113 496 0600", reason: "DO_NOT_CONTACT", source: "added by hand", actorId });
    expect((await prisma.suppressionEntry.findFirstOrThrow({ where: { kind: "PHONE" } })).value).toBe("+441134960600");
    await expect(call(l)).rejects.toThrow(/phone do not contact/);
    // And a contact written that way is the same number as one written nationally.
    const twin = await mkLead("Alpha Hair Twin", { phone: "+44 (0)113 496 0600" });
    expect(twin.phone.normalizedValue).toBe("+441134960600");
    await expect(call(twin)).rejects.toThrow(/phone do not contact/);
  });

  it("'Do not contact' adds audited entries for the lead and the number, stops campaigns, moves to Suppressed and blocks later contact", async () => {
    const l = await mkLead();
    const twin = await mkLead("Alpha Hair Twin", { phone: l.phone.value });
    const c = await createCampaign(prisma, { name: "Touchpoint campaign", countryCode: "GB" }, actorId, SAMPLE_STEPS);
    await enrollLeads(prisma, { campaignId: c.id, businessIds: [l.business.id], actorId });
    await expect(call(l, { outcome: "DO_NOT_CONTACT", nextStep: { title: "x", dueAt: new Date(now.getTime() + DAY) } })).rejects.toThrow(/No next step/);
    const r = await call(l, { outcome: "DO_NOT_CONTACT", quote: "Please don't call again." });
    expect(r.stopped).toBe(1);
    const entries = await prisma.suppressionEntry.findMany();
    expect(entries.map((s) => `${s.kind}:${s.reason}`).sort()).toEqual(["BUSINESS:DO_NOT_CONTACT", "PHONE:DO_NOT_CONTACT"]);
    expect(await prisma.auditLog.count({ where: { action: "suppression.add" } })).toBe(2);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: l.business.id } })).stage).toBe("SUPPRESSED");
    expect((await prisma.campaignEnrollment.findFirstOrThrow({ where: { campaignId: c.id } })).status).toBe("STOPPED");
    await expect(call(l)).rejects.toThrow(/can't be contacted/);
    await expect(call(twin)).rejects.toThrow(/phone do not contact/); // the number is blocked on the duplicate too
    await expect(prisma.suppressionEntry.deleteMany({ where: { value: l.business.id } })).rejects.toThrow(/cannot be deleted/);
  });

  it("'Do not contact' by email blocks that address; a won customer keeps its stage", async () => {
    const l = await mkLead();
    await changeStage(prisma, l.business.id, "CUSTOMER_WON", actorId, "test");
    await message(l, "EMAIL", l.email.id, { outcome: "DO_NOT_CONTACT" });
    expect((await findSuppressions(prisma, { email: l.email.value })).map((h) => h.reason)).toEqual(["DO_NOT_CONTACT"]);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: l.business.id } })).stage).toBe("CUSTOMER_WON");
    await expect(call(l)).rejects.toThrow(/can't be contacted/);
  });
});

describe("regression: stage changes are forward-only and never leave a final stage", () => {
  it("refuses moving a Customer won (or Lost) lead, and moving any lead backwards", async () => {
    const won = await mkLead("Won Hair");
    await changeStage(prisma, won.business.id, "CUSTOMER_WON", actorId, "test");
    await expect(call(won, { stage: "CONTACTED" })).rejects.toThrow(/final stage/);
    await expect(call(won, { stage: "LOST" })).rejects.toThrow(/final stage/);
    const lost = await mkLead("Lost Hair");
    await changeStage(prisma, lost.business.id, "LOST", actorId, "test");
    await expect(call(lost, { stage: "INTERESTED" })).rejects.toThrow(/final stage/);
    const mid = await mkLead("Mid Hair");
    await changeStage(prisma, mid.business.id, "INTERESTED", actorId, "test");
    await expect(call(mid, { stage: "CONTACTED" })).rejects.toThrow(/only move a lead forward/);
    expect(await touchCount()).toBe(0);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: won.business.id } })).stage).toBe("CUSTOMER_WON");
    // Logging without a stage still works on a final-stage lead, and forward moves work.
    await expect(call(won)).resolves.toBeTruthy();
    await expect(call(mid, { stage: "CALL_BOOKED" })).resolves.toBeTruthy();
    await expect(call(mid, { stage: "LOST" })).resolves.toBeTruthy();
  });
});

describe("regression: other writers that block contact take the same lock", () => {
  it("a log waits for a pipeline move to Suppressed and then refuses", async () => {
    const l = await mkLead();
    const { changeStageInTx } = await import("@/lib/leads/service");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let moved!: () => void;
    const movedP = new Promise<void>((r) => (moved = r));
    const t1 = prisma.$transaction(
      async (tx) => {
        await changeStageInTx(tx, l.business.id, "SUPPRESSED", actorId, "test");
        moved();
        await gate;
      },
      { timeout: 20_000 },
    );
    await movedP;
    const t2 = visit(l).then(
      () => "logged",
      (e: Error) => e.message,
    );
    await new Promise((r) => setTimeout(r, 400));
    release();
    await t1;
    expect(await t2).toMatch(/Suppressed stage/);
  });
});

describe("regression: a log is all-or-nothing", () => {
  const injectStageFailure = async () => {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION lge_test_fail_stage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected stage failure'; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER lge_test_fail_stage BEFORE INSERT ON "StageChange" FOR EACH ROW EXECUTE FUNCTION lge_test_fail_stage()`);
  };
  afterEach(async () => {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS lge_test_fail_stage ON "StageChange"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS lge_test_fail_stage()`);
  });

  it("when the stage change fails, the note, task, timeline entry and audit entry are not saved", async () => {
    const l = await mkLead();
    await injectStageFailure();
    const counts = async () => ({ notes: await prisma.note.count(), reminders: await prisma.reminder.count(), activities: await prisma.activity.count(), audits: await prisma.auditLog.count() });
    const before = await counts();
    await expect(call(l, { notes: "Should not survive", nextStep: { title: "Should not survive", dueAt: new Date(now.getTime() + DAY) }, stage: "INTERESTED" })).rejects.toThrow(/injected stage failure/);
    expect(await counts()).toEqual(before);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: l.business.id } })).stage).toBe(l.business.stage);
  });

  it("when the stage change fails on 'do not contact', no suppression entry is left behind either", async () => {
    const l = await mkLead();
    await injectStageFailure();
    await expect(call(l, { outcome: "DO_NOT_CONTACT" })).rejects.toThrow(/injected stage failure/);
    expect(await prisma.suppressionEntry.count()).toBe(0);
    expect(await touchCount()).toBe(0);
  });
});

describe("regression: a suppression added at the same moment can't slip past the checks", () => {
  it("a log waits for an in-flight suppression and then refuses", async () => {
    const l = await mkLead();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let added!: () => void;
    const addedP = new Promise<void>((r) => (added = r));
    // Transaction 1 adds a PHONE do-not-contact and holds its commit open.
    const t1 = prisma.$transaction(
      async (tx) => {
        await addSuppression(tx, { kind: "PHONE", value: l.phone.value, reason: "DO_NOT_CONTACT", source: "test", actorId });
        added();
        await gate;
      },
      { timeout: 20_000 },
    );
    await addedP;
    // Transaction 2 is the log. Without the shared lock it would read before t1 commits, and succeed.
    const t2 = call(l).then(
      () => "logged",
      (e: Error) => e.message,
    );
    await new Promise((r) => setTimeout(r, 400));
    release();
    await t1;
    expect(await t2).toMatch(/phone do not contact/);
    expect(await touchCount()).toBe(0);
  });

  it("parallel logs and a suppression all settle: each log either succeeds or is refused by the block", async () => {
    const l = await mkLead();
    const results = await Promise.allSettled([
      call(l, { outcome: "NO_ANSWER" }),
      addSuppression(prisma, { kind: "BUSINESS", value: l.business.id, reason: "DO_NOT_CONTACT", source: "test", actorId }),
      call(l, { outcome: "NO_ANSWER" }),
      call(l, { outcome: "NO_ANSWER" }),
    ]);
    expect(results[1].status).toBe("fulfilled");
    for (const r of results) if (r.status === "rejected") expect(String(r.reason)).toMatch(/can't be contacted/);
    // After the block, nothing more gets through.
    await expect(call(l)).rejects.toThrow(/can't be contacted/);
  });
});

describe("regression: logged time and occurred time are both kept", () => {
  it("the timeline entry is dated when it was logged; when it happened is stored and shown", async () => {
    const l = await mkLead();
    const happened = new Date(now.getTime() - 3 * DAY);
    const r = await visit(l, { occurredAt: happened });
    expect(r.activity.createdAt.getTime()).toBe(now.getTime());
    expect(r.activity.data).toMatchObject({ occurredAt: happened.toISOString(), loggedAt: now.toISOString() });
    // A back-dated entry still counts as recent on the dashboard (by logged time).
    expect((await recentTouchpoints(prisma, { sinceDays: 1 })).map((x) => x.id)).toEqual([r.activity.id]);
  });
});

describe("dashboard data", () => {
  it("lists recent touchpoints and tallies channels, outcomes and objections", async () => {
    const l = await mkLead();
    const m = await mkLead("Beta Hair");
    await call(l, { outcome: "NOT_INTERESTED", objections: ["PRICE", "TRUST_IN_AI"] }, new Date(now.getTime() - 3000));
    await call(m, { outcome: "CONVERSATION", objections: ["PRICE"] }, new Date(now.getTime() - 2000));
    await visit(l, { outcome: "DEMO_BOOKED" }, new Date(now.getTime() - 1000));
    const rows = await recentTouchpoints(prisma);
    expect(rows).toHaveLength(3);
    expect(rows[0].type).toBe("VISIT_LOGGED"); // newest logged first
    const t = tally(rows);
    expect(t).toMatchObject({ total: 3, byChannel: { CALL: 2, VISIT: 1, MESSAGE: 0 }, byOutcome: { NOT_INTERESTED: 1, CONVERSATION: 1, DEMO_BOOKED: 1 }, withObjection: 2 });
    expect(t.objectionRanking).toEqual([
      { objection: "PRICE", count: 2 },
      { objection: "TRUST_IN_AI", count: 1 },
    ]);
    expect(await recentTouchpoints(prisma, { channel: "VISIT" })).toHaveLength(1);
  });
});
