import { describe, expect, it } from "vitest";
import { fromLocalInputValue, toLocalInputValue } from "@/lib/format";

describe("UK time for reminder inputs", () => {
  it("reads winter times as GMT (UTC+0)", () => {
    expect(fromLocalInputValue("2026-01-15T09:30")?.toISOString()).toBe("2026-01-15T09:30:00.000Z");
  });
  it("reads summer times as BST (UTC+1)", () => {
    expect(fromLocalInputValue("2026-07-15T09:30")?.toISOString()).toBe("2026-07-15T08:30:00.000Z");
  });
  it("round-trips across the clock change", () => {
    for (const iso of ["2026-03-29T00:30:00.000Z", "2026-03-29T01:30:00.000Z", "2026-10-25T12:00:00.000Z"]) {
      const d = new Date(iso);
      expect(fromLocalInputValue(toLocalInputValue(d))?.toISOString()).toBe(iso);
    }
  });
  it("rejects malformed values", () => {
    expect(fromLocalInputValue("tomorrow")).toBeNull();
  });
});
