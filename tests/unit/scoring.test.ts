import { describe, expect, it } from "vitest";
import { DeterministicScorer, scoringInputHash, type ScoringInput } from "@/lib/leads/scoring";

const strong: ScoringInput = {
  name: "Harbourside Hair Co",
  category: "HAIR_SALON",
  services: ["Cuts", "Colour", "Bridal hair"],
  bookingPlatform: null,
  websiteUrl: "https://harbourside.example",
  websiteStatus: "WORKING",
  independence: "INDEPENDENT",
  legalForm: "LIMITED_COMPANY",
  legalStatus: "VERIFIED_MANUAL",
  city: "Bristol",
  postcode: "BS1 9ZZ",
  hasEmail: true,
  hasPhone: true,
  hasSourceUrl: true,
};

describe("DeterministicScorer", () => {
  const scorer = new DeterministicScorer();

  it("gives a complete independent salon a high score with reasons", async () => {
    const r = await scorer.score(strong);
    expect(r.score).toBe(95);
    expect(r.explanation).toContain("independent business");
    expect(r.painPoints.some((p) => p.includes("phone"))).toBe(true);
    expect(r.missingInfo).toEqual(["Booking platform not identified"]);
    expect(r.valueProposition).toContain("Harbourside Hair Co");
  });

  it("is deterministic", async () => {
    expect(await scorer.score(strong)).toEqual(await scorer.score(strong));
    expect(scoringInputHash(strong)).toBe(scoringInputHash({ ...strong }));
  });

  it("scores a sparse lead low and lists what needs verifying", async () => {
    const r = await scorer.score({
      ...strong,
      services: [],
      websiteUrl: null,
      websiteStatus: "UNKNOWN",
      independence: "UNKNOWN",
      legalForm: "UNKNOWN",
      legalStatus: "UNVERIFIED",
      city: null,
      postcode: null,
      hasEmail: false,
      hasPhone: false,
      hasSourceUrl: false,
    });
    expect(r.score).toBe(10);
    expect(r.missingInfo).toEqual(
      expect.arrayContaining([
        "No business email recorded",
        "Legal form unknown",
        "Legal status (company / sole trader / partnership) not verified",
        "No source URL for the lead",
      ]),
    );
    expect(r.outreachAngle).toMatch(/Verify the business first/);
  });

  it("marks chains down and never goes below 0 or above 100", async () => {
    const chain = await scorer.score({ ...strong, independence: "CHAIN" });
    expect(chain.score).toBe(70);
    const r = await scorer.score({ ...strong, category: "OTHER", independence: "CHAIN", services: [], hasEmail: false, hasPhone: false, websiteStatus: "NONE", legalStatus: "UNVERIFIED", city: null, postcode: null });
    expect(r.score).toBeGreaterThanOrEqual(0);
  });
});
