import { describe, expect, it } from "vitest";
import { contactProblem, logStageProblem, occurredAtProblem, screeningProblems, tally, touchpointSchema } from "@/lib/touchpoints/rules";
import { SAFETY } from "@/lib/safety";

const now = new Date("2026-11-29T12:00:00Z");
const call = new Date("2026-11-29T10:00:00Z");
const day = 86_400_000;
const ok = { tpsCheckedAt: new Date(call.getTime() - day), ctpsCheckedAt: new Date(call.getTime() - day), tpsListed: false, ctpsListed: false, declared: true };

describe("TPS/CTPS screening rule", () => {
  it("accepts both registers checked within 28 days before the call and not listed", () => {
    expect(screeningProblems(ok, call, now)).toEqual([]);
    expect(screeningProblems({ ...ok, tpsCheckedAt: new Date(call.getTime() - 28 * day) }, call, now)).toEqual([]);
  });
  it.each([
    ["missing TPS date", { ...ok, tpsCheckedAt: null }, /TPS register/],
    ["missing CTPS date", { ...ok, ctpsCheckedAt: null }, /CTPS register/],
    ["TPS too old", { ...ok, tpsCheckedAt: new Date(call.getTime() - 29 * day) }, /more than 28 days/],
    ["CTPS after the call", { ...ok, ctpsCheckedAt: new Date(call.getTime() + 3_600_000) }, /before the call/],
    ["check in the future", { ...ok, tpsCheckedAt: new Date(now.getTime() + day) }, /future/],
    ["listed on TPS", { ...ok, tpsListed: true }, /on the TPS register/],
    ["listed on CTPS", { ...ok, ctpsListed: true }, /on the CTPS register/],
    ["no TPS result", { ...ok, tpsListed: null }, /TPS result/],
    ["invalid date", { ...ok, ctpsCheckedAt: new Date("nope") }, /CTPS register/],
    ["no declaration (regression: dates alone were taken as proof)", { ...ok, declared: false }, /checked the number against the TPS and CTPS registers yourself/],
    ["a same-day check made after the call (regression: dates only, both read as midnight)", { ...ok, tpsCheckedAt: new Date("2026-11-29T10:30:00Z") }, /TPS check must be before the call/],
  ])("refuses %s", (_name, s, re) => {
    expect(screeningProblems(s, call, now).join(" ")).toMatch(re);
  });
});

describe("TPS/CTPS same-day ordering", () => {
  it("accepts a check earlier on the same day as the call, to the minute", () => {
    expect(screeningProblems({ ...ok, tpsCheckedAt: new Date("2026-11-29T09:59:00Z"), ctpsCheckedAt: new Date("2026-11-29T10:00:00Z") }, call, now)).toEqual([]);
  });
});

describe("contact per channel (regression: an email could be 'called', a phone used for email)", () => {
  const phone = { type: "PHONE" as const, verification: "UNVERIFIED" as const };
  const email = { type: "EMAIL" as const, verification: "UNVERIFIED" as const };
  const social = { type: "OTHER" as const, verification: "UNVERIFIED" as const };
  it.each([
    ["CALL", undefined, phone, null],
    ["CALL", undefined, email, /phone number/],
    ["CALL", undefined, undefined, /phone number/],
    ["MESSAGE", "SMS", phone, null],
    ["MESSAGE", "SMS", email, /phone number/],
    ["MESSAGE", "WHATSAPP", phone, null],
    ["MESSAGE", "WHATSAPP", undefined, /phone number/],
    ["MESSAGE", "EMAIL", email, null],
    ["MESSAGE", "EMAIL", phone, /email address/],
    ["MESSAGE", "INSTAGRAM_DM", undefined, null],
    ["MESSAGE", "INSTAGRAM_DM", social, null],
    ["MESSAGE", "INSTAGRAM_DM", phone, /social/],
    ["VISIT", undefined, undefined, null],
  ] as const)("%s %s with %o", (channel, medium, contact, want) => {
    const r = contactProblem(channel, medium, contact);
    if (want === null) expect(r).toBeNull();
    else expect(r).toMatch(want);
  });
  it("refuses a contact marked invalid, whatever the channel", () => {
    expect(contactProblem("CALL", undefined, { type: "PHONE", verification: "INVALID" })).toMatch(/invalid/);
    expect(contactProblem("MESSAGE", "EMAIL", { type: "EMAIL", verification: "INVALID" })).toMatch(/invalid/);
  });
});

describe("stage moves from a logged contact (regression: Customer won could be moved back)", () => {
  it("never moves a lead out of a final stage", () => {
    for (const from of ["CUSTOMER_WON", "LOST", "SUPPRESSED"] as const) {
      for (const to of ["CONTACTED", "INTERESTED", "CALL_BOOKED", "LOST"] as const) {
        if (from !== to) expect(logStageProblem(from, to)).toMatch(/final stage/);
      }
    }
  });
  it("only moves forward (or to Lost) and allows staying put", () => {
    expect(logStageProblem("DISCOVERED", "CONTACTED")).toBeNull();
    expect(logStageProblem("CONTACTED", "INTERESTED")).toBeNull();
    expect(logStageProblem("INTERESTED", "CONTACTED")).toMatch(/forward/);
    expect(logStageProblem("CALL_BOOKED", "FOLLOW_UP_SCHEDULED")).toMatch(/forward/);
    expect(logStageProblem("INTERESTED", "LOST")).toBeNull();
    expect(logStageProblem("INTERESTED", "INTERESTED")).toBeNull();
    expect(logStageProblem("DISCOVERED", "CUSTOMER_WON")).toMatch(/can't be set/);
  });
});

describe("dates and schema", () => {
  it("refuses future, ancient and invalid dates", () => {
    expect(occurredAtProblem(call, now)).toBeNull();
    expect(occurredAtProblem(new Date(now.getTime() + 60_000), now)).toBeNull(); // small clock skew
    expect(occurredAtProblem(new Date(now.getTime() + day), now)).toMatch(/future/);
    expect(occurredAtProblem(new Date("2019-01-01"), now)).toMatch(/too far/);
    expect(occurredAtProblem(new Date("x"), now)).toMatch(/Pick/);
  });
  it("needs a medium for messages, a number for calls, and no next step or stage with 'do not contact'", () => {
    const base = { businessId: "b", occurredAt: call, outcome: "CONVERSATION" as const };
    expect(touchpointSchema.safeParse({ ...base, channel: "MESSAGE" }).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, channel: "VISIT", medium: "EMAIL" }).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, channel: "VISIT" }).success).toBe(true);
    expect(touchpointSchema.safeParse({ ...base, channel: "VISIT", outcome: "DO_NOT_CONTACT", nextStep: { title: "Call back", dueAt: now } }).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, channel: "VISIT", outcome: "DO_NOT_CONTACT", stage: "LOST" }).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, channel: "VISIT", objections: ["PRICE", "NOPE"] }).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, channel: "VISIT", stage: "SUPPRESSED" }).success).toBe(false); // only do-not-contact suppresses
  });
  it("inbound needs a confirmation and how they got in touch (regression: 'they contacted us' bypassed every check unexplained)", () => {
    const base = { businessId: "b", occurredAt: call, outcome: "CONVERSATION" as const, channel: "VISIT" as const, direction: "INBOUND" as const };
    expect(touchpointSchema.safeParse(base).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, inbound: { confirmed: false, how: "They walked in" } }).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, inbound: { confirmed: true, how: "in" } }).success).toBe(false);
    expect(touchpointSchema.safeParse({ ...base, inbound: { confirmed: true, how: "They walked in" } }).success).toBe(true);
    expect(touchpointSchema.safeParse({ ...base, direction: "OUTBOUND", inbound: { confirmed: true, how: "They walked in" } }).success).toBe(false);
  });
});

describe("dashboard tally", () => {
  it("counts channels, outcomes and objections, ignoring unknown values", () => {
    const t = tally([
      { data: { channel: "CALL", outcome: "NOT_INTERESTED", objections: ["PRICE", "TRUST_IN_AI"] } },
      { data: { channel: "VISIT", outcome: "DEMO_BOOKED", objections: [] } },
      { data: { channel: "CALL", outcome: "CONVERSATION", objections: ["PRICE", "made-up"] } },
      { data: null },
    ]);
    expect(t).toMatchObject({ total: 4, byChannel: { CALL: 2, VISIT: 1, MESSAGE: 0 }, withObjection: 2 });
    expect(t.objectionRanking).toEqual([
      { objection: "PRICE", count: 2 },
      { objection: "TRUST_IN_AI", count: 1 },
    ]);
  });
});

describe("safety constant", () => {
  it("the app itself never sends real email", () => {
    expect(SAFETY.outreachEnabled).toBe(false);
  });
});
