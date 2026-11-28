// Per-candidate analysis: duplicates (against the CRM and within the job),
// the rule-based score, and the reasons a human should look at it.
import type { Prisma } from "@/generated/prisma/client";
import type { DiscoveredBusiness } from "@/generated/prisma/client";
import type { Db, Tx } from "@/lib/db";
import { findDuplicates, scorePair, DUPLICATE_THRESHOLD, type DupProfile } from "@/lib/leads/duplicates";
import { normalizeName, suggestEmailKind } from "@/lib/leads/normalize";
import { defaultScorer, type ScoringInput } from "@/lib/leads/scoring";
import { independenceFromTags, parseOsmElement } from "./osm/parse";
import type { FieldMap } from "./types";

export interface CandidateDuplicate {
  kind: "crm" | "job";
  businessId?: string;
  candidateId?: string;
  name: string;
  score: number;
  reasons: string[];
}

export function candidateProfile(c: Pick<DiscoveredBusiness, "name" | "websiteDomain" | "postcode" | "city" | "email" | "phone" | "companyNumberOnSite" | "addressLine">): DupProfile {
  return {
    normalizedName: normalizeName(c.name),
    websiteDomain: c.websiteDomain,
    postcode: c.postcode,
    city: c.city,
    emails: c.email ? [c.email] : [],
    phones: c.phone ? [c.phone] : [],
    companyNumber: c.companyNumberOnSite,
    addressLine: c.addressLine,
  };
}

export function websiteStatusOf(c: Pick<DiscoveredBusiness, "websiteUrl" | "enrichmentStatus">) {
  if (!c.websiteUrl) return "NONE" as const;
  if (c.enrichmentStatus === "DONE" || c.enrichmentStatus === "PARTIAL") return "WORKING" as const;
  return "UNKNOWN" as const; // not fetched, blocked, or failed: unverified, not "broken"
}

export function scoringInputFor(c: DiscoveredBusiness): ScoringInput {
  return {
    name: c.name,
    category: c.category,
    services: c.services,
    bookingPlatform: c.bookingPlatform,
    websiteUrl: c.websiteUrl,
    websiteStatus: websiteStatusOf(c),
    independence: independenceFromTags(c.rawTags as Record<string, string>),
    legalForm: "UNKNOWN",
    legalStatus: "UNVERIFIED",
    addressLine: c.addressLine,
    city: c.city,
    postcode: c.postcode,
    hasEmail: Boolean(c.email),
    hasPhone: Boolean(c.phone),
    hasContactPage: Boolean(c.contactPageUrl),
    hasSourceUrl: true,
  };
}

/** Review reasons from the OSM record itself (recomputed, so they never go stale). */
export function osmReasons(c: Pick<DiscoveredBusiness, "sourceRef" | "rawTags" | "sourceLastEdited" | "discoveredAt">): string[] {
  const [type, id] = c.sourceRef.split("/");
  const el = { type: type as "node" | "way", id: Number(id), tags: c.rawTags as Record<string, string>, timestamp: c.sourceLastEdited?.toISOString() };
  return parseOsmElement(el, c.discoveredAt)?.reviewReasons ?? [];
}

export async function analyseCandidate(db: Db | Tx, c: DiscoveredBusiness, jobMates: DiscoveredBusiness[]) {
  const profile = candidateProfile(c);
  const duplicates: CandidateDuplicate[] = [];
  for (const d of await findDuplicates(db, profile)) {
    duplicates.push({ kind: "crm", businessId: d.businessId, name: d.name, score: d.score, reasons: d.reasons });
  }
  for (const other of jobMates) {
    if (other.id === c.id) continue;
    const m = scorePair(profile, candidateProfile(other));
    if (m.score >= DUPLICATE_THRESHOLD) duplicates.push({ kind: "job", candidateId: other.id, name: other.name, score: m.score, reasons: m.reasons });
  }
  duplicates.sort((a, b) => b.score - a.score);

  const result = await defaultScorer.score(scoringInputFor(c));

  const reasons = [...osmReasons(c)];
  switch (c.enrichmentStatus) {
    case "FAILED":
      reasons.push(`Website could not be read (${c.enrichmentError ?? "error"})`);
      break;
    case "BLOCKED_BY_ROBOTS":
      reasons.push("Website asks bots not to read it (robots.txt): check it by hand");
      break;
    case "PARTIAL":
      reasons.push(`Some website pages could not be read (${c.enrichmentError ?? ""})`);
      break;
  }
  if (duplicates.some((d) => d.kind === "crm")) reasons.push("Possible duplicate of a lead already in the CRM");
  if (duplicates.some((d) => d.kind === "job")) reasons.push("Possible duplicate within this discovery job");
  if (c.chMatch === "POSSIBLE_MATCH") reasons.push("Companies House: possible match only, verify by hand");
  // Any email seen for this business (not only the main one) that isn't a role address may identify a person.
  const seenEmails = new Set([c.email, ...((c.fields as unknown as FieldMap).email ?? []).map((v) => v.value)].filter((e): e is string => Boolean(e)));
  if ([...seenEmails].some((e) => suggestEmailKind(e) !== "GENERIC_BUSINESS")) reasons.push("An email found may identify a person: classify it before any use");

  return {
    duplicates: duplicates as unknown as Prisma.InputJsonValue,
    score: result.score,
    scoreFactors: result.factors as unknown as Prisma.InputJsonValue,
    reviewReasons: [...new Set(reasons)],
  };
}

/** Re-analyses every candidate in a job (duplicates depend on each other). */
export async function analyseJob(db: Db, jobId: string) {
  const all = await db.discoveredBusiness.findMany({ where: { jobId } });
  for (const c of all) {
    const a = await analyseCandidate(db, c, all);
    await db.discoveredBusiness.update({ where: { id: c.id }, data: a });
  }
}
