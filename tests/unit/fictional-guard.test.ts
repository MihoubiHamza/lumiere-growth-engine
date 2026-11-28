import { describe, expect, it } from "vitest";
import { fictionalProblems, isDramaPhoneNumber, isReservedDomain } from "@/lib/leads/fictional-guard";

describe("fictional data guard (Phase 1: no real prospect data)", () => {
  it("accepts only reserved example domains", () => {
    for (const d of ["example.com", "salon.example.com", "example.org", "salon.example", "x.test", "y.invalid"]) {
      expect(isReservedDomain(d), d).toBe(true);
    }
    for (const d of ["gmail.com", "salon.co.uk", "example.co.uk", "notexample.com", "exampleсom.example.co"]) {
      expect(isReservedDomain(d), d).toBe(false);
    }
  });

  it("accepts only Ofcom drama numbers", () => {
    for (const p of ["+447700900123", "+442079460999", "+441614960101", "+441134960000", "+441914980555", "+441632960001"]) {
      expect(isDramaPhoneNumber(p), p).toBe(true);
    }
    for (const p of ["+447700123456", "+442071234567", "+441614961000", "+33612345678"]) {
      expect(isDramaPhoneNumber(p), p).toBe(false);
    }
  });

  it("reports every real-looking value", () => {
    const problems = fictionalProblems({
      websiteDomain: "realsalon.co.uk",
      emails: ["info@salon.example", "owner@gmail.com"],
      phones: ["+447700900123", "+447911123456"],
    });
    expect(problems).toHaveLength(3);
    expect(problems.join(" ")).toContain("realsalon.co.uk");
    expect(problems.join(" ")).toContain("owner@gmail.com");
    expect(problems.join(" ")).toContain("+447911123456");
  });
});
