// Duplicate detection. Pure scoring (scorePair) plus a database finder.
import type { Tx, Db } from "@/lib/db";
import { isSharedPlatformDomain, nameSimilarity, normalizeAddress } from "@/lib/leads/normalize";

export interface DupProfile {
  id?: string;
  normalizedName: string;
  websiteDomain: string | null;
  postcode: string | null;
  city: string | null;
  emails: string[];
  phones: string[];
  companyNumber?: string | null;
  addressLine?: string | null;
}

export interface DupMatch {
  score: number;
  reasons: string[];
}

export const DUPLICATE_THRESHOLD = 60;
export const LIKELY_DUPLICATE = 85;

export function scorePair(a: DupProfile, b: DupProfile): DupMatch {
  const hits: { score: number; reason: string }[] = [];
  const sameCity = Boolean(a.city && b.city && a.city.toLowerCase() === b.city.toLowerCase());
  const samePostcode = Boolean(a.postcode && b.postcode && a.postcode === b.postcode);

  if (a.websiteDomain && a.websiteDomain === b.websiteDomain && !isSharedPlatformDomain(a.websiteDomain)) {
    hits.push({ score: 90, reason: `Same website domain (${a.websiteDomain})` });
  }
  if (a.companyNumber && a.companyNumber === b.companyNumber) {
    hits.push({ score: 95, reason: `Same company number (${a.companyNumber})` });
  }
  const addrA = normalizeAddress(a.addressLine);
  if (addrA && samePostcode && addrA === normalizeAddress(b.addressLine)) {
    hits.push({ score: 80, reason: "Same street address and postcode" });
  }
  const sharedEmail = a.emails.find((e) => b.emails.includes(e));
  if (sharedEmail) hits.push({ score: 90, reason: `Same email (${sharedEmail})` });
  const sharedPhone = a.phones.find((p) => b.phones.includes(p));
  if (sharedPhone) hits.push({ score: 85, reason: `Same phone (${sharedPhone})` });

  const sim = nameSimilarity(a.normalizedName, b.normalizedName);
  if (sim === 1 && samePostcode) hits.push({ score: 95, reason: "Same name and postcode" });
  else if (sim === 1 && sameCity) hits.push({ score: 70, reason: "Same name in the same city" });
  else if (sim >= 0.75 && samePostcode) hits.push({ score: 75, reason: `Similar name (${Math.round(sim * 100)}%) and same postcode` });
  else if (sim >= 0.85 && sameCity) hits.push({ score: 60, reason: `Similar name (${Math.round(sim * 100)}%) in the same city` });

  if (hits.length === 0) return { score: 0, reasons: [] };
  hits.sort((x, y) => y.score - x.score);
  const score = Math.min(100, hits[0].score + 5 * (hits.length - 1));
  return { score, reasons: hits.map((h) => h.reason) };
}

/** Orders a pair so (A,B) and (B,A) map to the same row. */
export function orderPair(x: string, y: string): [string, string] {
  return x < y ? [x, y] : [y, x];
}

export interface DupCandidateResult extends DupMatch {
  businessId: string;
  name: string;
  city: string | null;
}

/** Finds existing active leads that look like the given profile. */
export async function findDuplicates(db: Db | Tx, profile: DupProfile): Promise<DupCandidateResult[]> {
  const or: object[] = [];
  if (profile.websiteDomain && !isSharedPlatformDomain(profile.websiteDomain)) or.push({ websiteDomain: profile.websiteDomain });
  if (profile.postcode) or.push({ postcode: profile.postcode });
  if (profile.city) or.push({ city: { equals: profile.city, mode: "insensitive" } });
  if (profile.normalizedName) or.push({ normalizedName: profile.normalizedName });
  if (profile.companyNumber) or.push({ companyNumber: profile.companyNumber });
  const contactValues = [...profile.emails, ...profile.phones];
  if (contactValues.length) or.push({ contacts: { some: { normalizedValue: { in: contactValues } } } });
  if (or.length === 0) return [];

  const candidates = await db.business.findMany({
    where: {
      archivedAt: null,
      mergedIntoId: null,
      ...(profile.id ? { id: { not: profile.id } } : {}),
      OR: or,
    },
    select: {
      id: true,
      name: true,
      normalizedName: true,
      websiteDomain: true,
      postcode: true,
      city: true,
      companyNumber: true,
      addressLine: true,
      contacts: { select: { type: true, normalizedValue: true } },
    },
    take: 1000,
  });

  const results: DupCandidateResult[] = [];
  for (const c of candidates) {
    const match = scorePair(profile, {
      id: c.id,
      normalizedName: c.normalizedName,
      websiteDomain: c.websiteDomain,
      postcode: c.postcode,
      city: c.city,
      companyNumber: c.companyNumber,
      addressLine: c.addressLine,
      emails: c.contacts.filter((x) => x.type === "EMAIL").map((x) => x.normalizedValue),
      phones: c.contacts.filter((x) => x.type === "PHONE").map((x) => x.normalizedValue),
    });
    if (match.score >= DUPLICATE_THRESHOLD) results.push({ businessId: c.id, name: c.name, city: c.city, ...match });
  }
  return results.sort((x, y) => y.score - x.score);
}
