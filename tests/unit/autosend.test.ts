import { describe, expect, it } from "vitest";
import { autoSendSchema, DEFAULT_AUTOSEND, inSendingWindow, isValidTimeZone, startOfLocalDay } from "@/lib/outreach/autosend";

const london = { days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00", timeZone: "Europe/London" };

describe("automatic sending: settings", () => {
  it("defaults are conservative and off", () => {
    expect(DEFAULT_AUTOSEND).toEqual({ enabled: false, dailyLimit: 10, days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00", timeZone: "Africa/Algiers", minIntervalMinutes: 5 });
  });

  it("refuses an unknown time zone, an end before the start, no days, and out-of-range limits", () => {
    expect(isValidTimeZone("Europe/London")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(autoSendSchema.safeParse({ timeZone: "Mars/Olympus" }).success).toBe(false);
    expect(autoSendSchema.safeParse({ startTime: "17:00", endTime: "09:00" }).success).toBe(false);
    expect(autoSendSchema.safeParse({ days: [] }).success).toBe(false);
    expect(autoSendSchema.safeParse({ dailyLimit: 0 }).success).toBe(false);
    expect(autoSendSchema.safeParse({ dailyLimit: 500 }).success).toBe(false);
    expect(autoSendSchema.safeParse({ minIntervalMinutes: 0 }).success).toBe(false);
  });
});

describe("automatic sending: the window, in the chosen time zone", () => {
  it("uses the zone's local days and hours (start inclusive, end exclusive)", () => {
    // Monday 30 November 2026: London is UTC+0 in winter.
    expect(inSendingWindow(new Date("2026-11-30T09:00:00Z"), london)).toBe(true);
    expect(inSendingWindow(new Date("2026-11-30T08:59:00Z"), london)).toBe(false);
    expect(inSendingWindow(new Date("2026-11-30T16:59:00Z"), london)).toBe(true);
    expect(inSendingWindow(new Date("2026-11-30T17:00:00Z"), london)).toBe(false);
    expect(inSendingWindow(new Date("2026-12-05T12:00:00Z"), london)).toBe(false); // Saturday
    // Summer time: 09:00 in London is 08:00 UTC.
    expect(inSendingWindow(new Date("2026-07-01T08:00:00Z"), london)).toBe(true);
    expect(inSendingWindow(new Date("2026-07-01T07:59:00Z"), london)).toBe(false);
  });

  it("the same instant can be in one zone's window and not another's", () => {
    const t = new Date("2026-11-30T16:30:00Z"); // 16:30 London, 17:30 Algiers
    expect(inSendingWindow(t, london)).toBe(true);
    expect(inSendingWindow(t, { ...london, timeZone: "Africa/Algiers" })).toBe(false);
    // Monday 08:00 UTC is Sunday night in Los Angeles.
    expect(inSendingWindow(new Date("2026-11-30T08:00:00Z"), { ...london, timeZone: "America/Los_Angeles" })).toBe(false);
  });

  it("finds the start of the local day, including on clock-change days", () => {
    expect(startOfLocalDay(new Date("2026-11-30T15:00:00Z"), "Africa/Algiers").toISOString()).toBe("2026-11-29T23:00:00.000Z");
    expect(startOfLocalDay(new Date("2026-07-01T12:00:00Z"), "Europe/London").toISOString()).toBe("2026-06-30T23:00:00.000Z");
    expect(startOfLocalDay(new Date("2026-03-29T12:00:00Z"), "Europe/London").toISOString()).toBe("2026-03-29T00:00:00.000Z"); // clocks go forward at 01:00
    expect(startOfLocalDay(new Date("2026-10-25T12:00:00Z"), "Europe/London").toISOString()).toBe("2026-10-24T23:00:00.000Z"); // clocks go back at 02:00
    expect(startOfLocalDay(new Date("2026-11-30T03:00:00Z"), "America/New_York").toISOString()).toBe("2026-11-29T05:00:00.000Z"); // still Sunday there
  });
});
