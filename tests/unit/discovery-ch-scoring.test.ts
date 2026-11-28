import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  CompaniesHouseError,
  FixtureCompaniesHouseClient,
  HttpCompaniesHouseClient,
  legalFormFromChType,
  matchCompaniesHouse,
} from "@/lib/discovery/companies-house";
import { DeterministicScorer, type ScoringInput } from "@/lib/leads/scoring";
import { scorePair, type DupProfile } from "@/lib/leads/duplicates";
import { normalizeAddress } from "@/lib/leads/normalize";

describe("Companies House matching (conservative)", () => {
  const client = () => new FixtureCompaniesHouseClient();

  it("matches only when the number is on the business's own website and the name agrees", async () => {
    const r = await matchCompaniesHouse(client(), { name: "Ancoats Hair Loft", postcode: "M4 9ZA", companyNumberOnSite: "09000001", legalNameOnSite: null });
    expect(r.match).toBe("MATCHED_BY_WEBSITE_NUMBER");
    expect(r.company?.name).toBe("ANCOATS HAIR LOFT LTD");
    expect(r.sourceUrl).toBe("https://companies-house-fixture.example/company/09000001");
    expect(new HttpCompaniesHouseClient("k").publicUrl("09000001")).toBe("https://find-and-update.company-information.service.gov.uk/company/09000001");
  });

  it("does not trust a website number whose register name is unrelated", async () => {
    const r = await matchCompaniesHouse(client(), { name: "Castlefield Colour Bar", postcode: "M3 9ZT", companyNumberOnSite: "09000023", legalNameOnSite: null });
    expect(r.match).toBe("POSSIBLE_MATCH");
    expect(r.company).toBeNull();
    expect(r.reasons[0]).toMatch(/doesn't match/);
  });

  it("reports a number that isn't in the register", async () => {
    const r = await matchCompaniesHouse(client(), { name: "X", postcode: null, companyNumberOnSite: "07777777", legalNameOnSite: null });
    expect(r.match).toBe("NO_RELIABLE_MATCH");
  });

  it("never confirms from a similar name alone, even at the same postcode", async () => {
    const r = await matchCompaniesHouse(client(), { name: "Northern Quarter Barbers", postcode: "M1 9ZB", companyNumberOnSite: null, legalNameOnSite: null });
    expect(r.match).toBe("POSSIBLE_MATCH");
    expect(r.company).toBeNull();
    expect(r.reasons[0]).toMatch(/not proof/);
    const elsewhere = await matchCompaniesHouse(client(), { name: "Northern Quarter Barbers", postcode: "M2 9ZZ", companyNumberOnSite: null, legalNameOnSite: null });
    expect(elsewhere.match).toBe("NO_RELIABLE_MATCH");
  });

  it("maps company types to legal forms", () => {
    expect(legalFormFromChType("ltd")).toBe("LIMITED_COMPANY");
    expect(legalFormFromChType("llp")).toBe("LLP");
    expect(legalFormFromChType("scottish-partnership")).toBe("SCOTTISH_PARTNERSHIP");
    expect(legalFormFromChType("royal-charter")).toBe("OTHER");
  });

  it("the HTTP client sends the key as Basic auth and treats 429 as temporary", async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(String(req.headers.authorization));
      if (req.url?.startsWith("/company/09000001")) {
        return res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({ company_number: "09000001", company_name: "ANCOATS HAIR LOFT LTD", company_status: "active", type: "ltd", registered_office_address: { postal_code: "m49za" } }),
        );
      }
      if (req.url?.startsWith("/company/")) return res.writeHead(404).end();
      res.writeHead(429).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const c = new HttpCompaniesHouseClient("test-key", base, 0);
      expect(await c.getCompany("09000001")).toEqual({ number: "09000001", name: "ANCOATS HAIR LOFT LTD", status: "active", type: "ltd", postcode: "M4 9ZA" });
      expect(await c.getCompany("00000000")).toBeNull();
      await expect(c.searchCompanies("x")).rejects.toMatchObject({ transient: true });
      await expect(c.searchCompanies("x")).rejects.toBeInstanceOf(CompaniesHouseError);
      expect(seen[0]).toBe(`Basic ${Buffer.from("test-key:").toString("base64")}`);
    } finally {
      server.close();
    }
  });
});

describe("scoring v2 (rule-based, six factors)", () => {
  const scorer = new DeterministicScorer();
  const full: ScoringInput = {
    name: "Ancoats Hair Loft",
    category: "HAIR_SALON",
    services: ["Haircuts", "Colour", "Balayage"],
    bookingPlatform: "Fresha",
    websiteUrl: "https://ancoats.example",
    websiteStatus: "WORKING",
    independence: "INDEPENDENT",
    legalForm: "UNKNOWN",
    legalStatus: "UNVERIFIED",
    addressLine: "12 Fictional Row",
    city: "Manchester",
    postcode: "M4 9ZA",
    hasEmail: true,
    hasPhone: true,
    hasContactPage: true,
    hasSourceUrl: true,
  };

  it("explains all six factors and reaches 100 for a complete record", async () => {
    const r = await scorer.score(full);
    expect(r.score).toBe(100);
    expect(r.factors.map((f) => f.name)).toEqual([
      "Category relevance",
      "Website availability",
      "Public contact channels",
      "Appointment-related services",
      "Booking platform",
      "Completeness",
    ]);
    expect(r.factors.reduce((s, f) => s + f.max, 0)).toBe(100);
    expect(r.explanation).toMatch(/^Rule-based score 100\/100 \(not AI\)/);
  });

  it("ignores legal status entirely (commercial fit only)", async () => {
    const a = await scorer.score(full);
    const b = await scorer.score({ ...full, legalForm: "LIMITED_COMPANY", legalStatus: "VERIFIED_MANUAL" });
    expect(b.score).toBe(a.score);
    expect(a.missingInfo).toContain("Legal status (company / sole trader / partnership) not verified");
  });

  it("shows zero-point factors with their evidence", async () => {
    const r = await scorer.score({ ...full, bookingPlatform: null, websiteUrl: null, websiteStatus: "NONE", hasEmail: false, hasContactPage: false, services: [] });
    const f = Object.fromEntries(r.factors.map((x) => [x.name, x]));
    expect(f["Booking platform"]).toMatchObject({ points: 0, evidence: "None identified" });
    expect(f["Website availability"]).toMatchObject({ points: 0, evidence: "No website" });
    expect(f["Public contact channels"]).toMatchObject({ points: 7, evidence: "phone (+7)" });
    expect(f["Appointment-related services"].points).toBe(0);
    // completeness: 6 of 8 key fields (no website, no services) → round(15 × 6/8) = 11
    expect(f["Completeness"].points).toBe(11);
    expect(r.score).toBe(20 + 0 + 7 + 0 + 0 + 11);
  });

  it("gives partial credit for an unchecked website and few services", async () => {
    const r = await scorer.score({ ...full, websiteStatus: "UNKNOWN", services: ["Cuts"] });
    const f = Object.fromEntries(r.factors.map((x) => [x.name, x.points]));
    expect(f["Website availability"]).toBe(8);
    expect(f["Appointment-related services"]).toBe(8);
  });
});

describe("duplicate detection v2", () => {
  const base: DupProfile = { normalizedName: "a", websiteDomain: null, postcode: "M4 9ZA", city: "Manchester", emails: [], phones: [] };
  it("matches on company number", () => {
    expect(scorePair({ ...base, companyNumber: "09000001" }, { ...base, normalizedName: "zzz", companyNumber: "09000001" }).reasons[0]).toMatch(/company number/);
  });
  it("matches on street address + postcode, not address alone", () => {
    const a = { ...base, normalizedName: "alpha", addressLine: "12 Fictional Street" };
    expect(scorePair(a, { ...base, normalizedName: "omega", addressLine: "12 fictional st." }).score).toBe(80);
    expect(scorePair(a, { ...base, normalizedName: "omega", postcode: "M5 9ZZ", addressLine: "12 Fictional Street" }).score).toBe(0);
  });
  it("normalises addresses", () => {
    expect(normalizeAddress("12, Fictional  Road")).toBe("12 fictional rd");
    expect(normalizeAddress("")).toBeNull();
  });
});
