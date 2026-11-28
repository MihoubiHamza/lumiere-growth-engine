import { describe, expect, it } from "vitest";
import { orderPair, scorePair, type DupProfile } from "@/lib/leads/duplicates";

const base: DupProfile = {
  normalizedName: "velvet and vine hair studio",
  websiteDomain: "velvetvine.example",
  postcode: "M4 9ZZ",
  city: "Manchester",
  emails: ["hello@velvetvine.example"],
  phones: ["+441614960101"],
};

const other = (p: Partial<DupProfile>): DupProfile => ({
  normalizedName: "lark beauty rooms",
  websiteDomain: "larkbeauty.example",
  postcode: "LS1 9ZZ",
  city: "Leeds",
  emails: [],
  phones: [],
  ...p,
});

describe("scorePair", () => {
  it("finds nothing for unrelated businesses", () => {
    expect(scorePair(base, other({})).score).toBe(0);
  });

  it("flags the same website, email or phone", () => {
    expect(scorePair(base, other({ websiteDomain: "velvetvine.example" })).score).toBe(90);
    expect(scorePair(base, other({ emails: ["hello@velvetvine.example"] })).score).toBe(90);
    expect(scorePair(base, other({ phones: ["+441614960101"] })).score).toBe(85);
  });

  it("ignores shared booking/social platform domains", () => {
    const a = { ...base, websiteDomain: "fresha.com" };
    expect(scorePair(a, other({ websiteDomain: "fresha.com" })).score).toBe(0);
  });

  it("uses name + location", () => {
    expect(scorePair(base, other({ normalizedName: base.normalizedName, postcode: "M4 9ZZ" })).score).toBe(95);
    expect(scorePair(base, other({ normalizedName: base.normalizedName, city: "manchester" })).score).toBe(70);
    const similar = scorePair(base, other({ normalizedName: "velvet and vine hair", postcode: "M4 9ZZ" }));
    expect(similar.score).toBe(75);
    expect(similar.reasons[0]).toMatch(/Similar name/);
  });

  it("does not match the same name in different cities", () => {
    expect(scorePair(base, other({ normalizedName: base.normalizedName })).score).toBe(0);
  });

  it("adds 5 per extra matching signal, capped at 100", () => {
    const m = scorePair(base, { ...base });
    expect(m.score).toBe(100);
    expect(m.reasons.length).toBeGreaterThanOrEqual(4);
  });
});

describe("orderPair", () => {
  it("is symmetric", () => {
    expect(orderPair("b", "a")).toEqual(orderPair("a", "b"));
  });
});
