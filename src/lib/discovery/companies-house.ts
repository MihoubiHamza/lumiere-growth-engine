// Companies House enrichment (optional). Conservative by design:
// - MATCHED_BY_WEBSITE_NUMBER only when the company number is printed on the
//   business's OWN website AND the register entry's name (or postcode) agrees.
// - A similar name in the register is at most POSSIBLE_MATCH: a human checks it.
// - Nothing here decides legal status or marketing eligibility. Officers and
//   people with significant control are never fetched.
import type { CompaniesHouseMatch, LegalForm } from "@/generated/prisma/enums";
import { nameSimilarity, normalizeName, normalizePostcode } from "@/lib/leads/normalize";

export interface ChCompany {
  number: string;
  name: string;
  status: string; // active, dissolved, liquidation…
  type: string; // ltd, plc, llp, scottish-partnership…
  postcode: string | null;
}

export interface CompaniesHouseClient {
  readonly label: string;
  /** Public page for a company (shown as the source link). */
  publicUrl(number: string): string;
  getCompany(number: string): Promise<ChCompany | null>;
  searchCompanies(query: string): Promise<ChCompany[]>;
}

export class CompaniesHouseError extends Error {
  constructor(message: string, readonly transient: boolean) {
    super(message);
    this.name = "CompaniesHouseError";
  }
}

export const CH_PUBLIC_URL = (number: string) => `https://find-and-update.company-information.service.gov.uk/company/${number}`;

/** Real client for the Companies House Public Data API (needs CH_API_KEY; free). */
export class HttpCompaniesHouseClient implements CompaniesHouseClient {
  readonly label = "Companies House API";
  publicUrl(number: string) {
    return CH_PUBLIC_URL(number);
  }
  private last = 0;
  constructor(
    private readonly apiKey: string,
    private readonly base = "https://api.company-information.service.gov.uk",
    private readonly minGapMs = 600, // well under the published 600 requests / 5 minutes
  ) {}

  private async get(path: string): Promise<unknown | null> {
    const wait = this.last + this.minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        headers: { Authorization: `Basic ${Buffer.from(`${this.apiKey}:`).toString("base64")}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new CompaniesHouseError(`Companies House unreachable: ${(err as Error).message}`, true);
    }
    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) throw new CompaniesHouseError(`Companies House HTTP ${res.status}`, true);
    if (!res.ok) throw new CompaniesHouseError(`Companies House HTTP ${res.status}`, false);
    return res.json();
  }

  async getCompany(number: string) {
    const d = (await this.get(`/company/${encodeURIComponent(number)}`)) as {
      company_number?: string;
      company_name?: string;
      company_status?: string;
      type?: string;
      registered_office_address?: { postal_code?: string };
    } | null;
    if (!d?.company_number) return null;
    return {
      number: d.company_number,
      name: d.company_name ?? "",
      status: d.company_status ?? "unknown",
      type: d.type ?? "unknown",
      postcode: normalizePostcode(d.registered_office_address?.postal_code),
    };
  }

  async searchCompanies(query: string) {
    const d = (await this.get(`/search/companies?q=${encodeURIComponent(query)}&items_per_page=10`)) as {
      items?: { company_number: string; title: string; company_status?: string; company_type?: string; address?: { postal_code?: string } }[];
    } | null;
    return (d?.items ?? []).map((i) => ({
      number: i.company_number,
      name: i.title,
      status: i.company_status ?? "unknown",
      type: i.company_type ?? "unknown",
      postcode: normalizePostcode(i.address?.postal_code),
    }));
  }
}

/** Fictional register for fictional-mode discovery and tests. */
export class FixtureCompaniesHouseClient implements CompaniesHouseClient {
  readonly label = "Fictional Companies House fixture";
  publicUrl(number: string) {
    return `https://companies-house-fixture.example/company/${number}`;
  }
  calls = 0;
  constructor(private readonly companies: ChCompany[] = FIXTURE_COMPANIES) {}
  async getCompany(number: string) {
    this.calls++;
    return this.companies.find((c) => c.number === number) ?? null;
  }
  async searchCompanies(query: string) {
    this.calls++;
    const q = normalizeName(query);
    return this.companies.filter((c) => nameSimilarity(normalizeName(c.name), q) >= 0.5);
  }
}

export const FIXTURE_COMPANIES: ChCompany[] = [
  { number: "09000001", name: "ANCOATS HAIR LOFT LTD", status: "active", type: "ltd", postcode: "M4 9ZA" },
  { number: "09000002", name: "NORTHERN QUARTER BARBERS LIMITED", status: "active", type: "ltd", postcode: "M1 9ZB" },
  { number: "09000023", name: "UNRELATED HOLDINGS LTD", status: "active", type: "ltd", postcode: "EC1A 9ZZ" },
];

export function legalFormFromChType(type: string): LegalForm {
  switch (type) {
    case "ltd":
    case "private-limited-guarant-nsc":
    case "private-limited-guarant-nsc-limited-exemption":
    case "private-limited-shares-section-30-exemption":
    case "private-unlimited":
    case "private-unlimited-nsc":
      return "LIMITED_COMPANY";
    case "plc":
      return "PLC";
    case "llp":
      return "LLP";
    case "scottish-partnership":
      return "SCOTTISH_PARTNERSHIP";
    default:
      return "OTHER";
  }
}

export interface ChMatchResult {
  match: CompaniesHouseMatch;
  company: ChCompany | null;
  candidates: ChCompany[];
  reasons: string[];
  sourceUrl: string | null;
}

export const SAME_NAME_THRESHOLD = 0.6;
export const POSSIBLE_NAME_THRESHOLD = 0.85;

export async function matchCompaniesHouse(
  client: CompaniesHouseClient,
  b: { name: string; postcode: string | null; companyNumberOnSite: string | null; legalNameOnSite: string | null },
): Promise<ChMatchResult> {
  const names = [b.name, b.legalNameOnSite].filter((n): n is string => Boolean(n)).map(normalizeName);
  const bestSimilarity = (c: ChCompany) => Math.max(0, ...names.map((n) => nameSimilarity(n, normalizeName(c.name))));

  if (b.companyNumberOnSite) {
    const c = await client.getCompany(b.companyNumberOnSite);
    if (!c) {
      return { match: "NO_RELIABLE_MATCH", company: null, candidates: [], sourceUrl: null, reasons: [`Company number ${b.companyNumberOnSite} on the website is not in the register`] };
    }
    const sim = bestSimilarity(c);
    const samePostcode = Boolean(b.postcode && c.postcode && b.postcode === c.postcode);
    if (sim >= SAME_NAME_THRESHOLD || samePostcode) {
      const why = [`Company number ${c.number} is printed on the business's own website`];
      if (sim >= SAME_NAME_THRESHOLD) why.push(`register name "${c.name}" matches (${Math.round(sim * 100)}%)`);
      if (samePostcode) why.push("registered office postcode matches");
      if (c.status !== "active") why.push(`company status is "${c.status}"`);
      return { match: "MATCHED_BY_WEBSITE_NUMBER", company: c, candidates: [], sourceUrl: client.publicUrl(c.number), reasons: why };
    }
    return {
      match: "POSSIBLE_MATCH",
      company: null,
      candidates: [c],
      sourceUrl: client.publicUrl(c.number),
      reasons: [`The website shows company number ${c.number}, but the register name "${c.name}" doesn't match the business. Check by hand.`],
    };
  }

  const results = await client.searchCompanies(b.name);
  const close = results.filter((c) => bestSimilarity(c) >= POSSIBLE_NAME_THRESHOLD && b.postcode && c.postcode === b.postcode);
  if (close.length) {
    return {
      match: "POSSIBLE_MATCH",
      company: null,
      candidates: close.slice(0, 3),
      sourceUrl: client.publicUrl(close[0].number),
      reasons: [`A company with a similar name is registered at the same postcode (${close.map((c) => `${c.name} ${c.number}`).join(", ")}). A similar name is not proof: check by hand.`],
    };
  }
  return { match: "NO_RELIABLE_MATCH", company: null, candidates: [], sourceUrl: null, reasons: ["No company number on the website and no close register match"] };
}
