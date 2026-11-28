// Review and import. Nothing enters the CRM until the owner imports it.
// - import: a new lead with every source (OSM, website, Companies House) and
//   field-level evidence from the place each value was found.
// - attach: adds the candidate's sources, evidence and missing details to an
//   existing lead chosen by the owner. Existing values are never overwritten.
// Legal status is always left UNVERIFIED: a register match is a hint, not a decision.
import type { Prisma } from "@/generated/prisma/client";
import { ActivityType, ContactKind, ContactType, SourceType } from "@/generated/prisma/enums";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { domainOf, normalizeUrl } from "@/lib/leads/normalize";
import { createLeadInTx, LeadError, refreshDuplicates, rescoreLead, type EvidenceInput, type LeadSourceInput } from "@/lib/leads/service";
import { realDataGate } from "@/lib/real-data-gate";
import { legalFormFromChType, type ChCompany } from "./companies-house";
import { independenceFromTags } from "./osm/parse";
import { websiteStatusOf } from "./analysis";
import { OSM_ATTRIBUTION, type FieldMap } from "./types";
import type { DiscoveredBusiness, DiscoveryJob } from "@/generated/prisma/client";

type Candidate = DiscoveredBusiness & { job: DiscoveryJob };

const REVIEWABLE = ["PENDING", "APPROVED", "REJECTED"] as const;

export async function setReview(db: Db, ids: string[], review: "PENDING" | "APPROVED" | "REJECTED", actorId: string) {
  const res = await db.discoveredBusiness.updateMany({
    where: { id: { in: ids }, review: { in: [...REVIEWABLE] } },
    data: { review, reviewedAt: new Date() },
  });
  await audit(db, { actorId, action: `discovery.review_${review.toLowerCase()}`, entityType: "DiscoveredBusiness", data: { count: res.count } });
  return res.count;
}

function chCompany(c: DiscoveredBusiness): ChCompany | null {
  const d = c.chData as { company?: ChCompany | null } | null;
  return c.chMatch === "MATCHED_BY_WEBSITE_NUMBER" ? (d?.company ?? null) : null;
}

function chNote(c: DiscoveredBusiness): string | null {
  const d = c.chData as { reasons?: string[] } | null;
  return d?.reasons?.length ? d.reasons.join(" ") : null;
}

function evidenceFrom(fields: FieldMap): EvidenceInput[] {
  const out: EvidenceInput[] = [];
  for (const [field, list] of Object.entries(fields)) {
    for (const v of list) out.push({ field, value: v.value, sourceUrl: v.sourceUrl, capturedAt: new Date(v.capturedAt) });
  }
  return out;
}

function sourcesFor(c: Candidate): { main: LeadSourceInput; extra: LeadSourceInput[] } {
  const main: LeadSourceInput = {
    type: SourceType.OPENSTREETMAP,
    sourceRef: c.sourceRef,
    sourceUrl: c.sourceUrl,
    licence: c.licence,
    note: `${OSM_ATTRIBUTION}. ${c.job.source === "FIXTURE" ? "Fictional fixture data." : `Extract ${c.job.extractFile}.`} Discovery job ${c.jobId}.`,
  };
  const extra: LeadSourceInput[] = [];
  const fields = c.fields as unknown as FieldMap;
  const webUrls = [...new Set(Object.values(fields).flat().map((v) => v.sourceUrl).filter((u) => c.websiteDomain && domainOf(u) === c.websiteDomain))];
  if (webUrls.length) {
    extra.push({ type: SourceType.WEBSITE, sourceUrl: webUrls[0], sourceRef: `${c.pagesFetched} page(s) read`, note: webUrls.join(" ") });
  }
  const ch = c.chData as { sourceUrl?: string | null } | null;
  if (c.chMatch !== "NOT_CHECKED" && ch?.sourceUrl) {
    extra.push({ type: SourceType.COMPANIES_HOUSE, sourceUrl: ch.sourceUrl, sourceRef: c.chMatch, note: chNote(c) });
  }
  return { main, extra };
}

async function guardOrigin(db: Db | Tx, c: Candidate) {
  if (c.job.dataOrigin === "REAL" && !(await realDataGate(db)).open) {
    throw new LeadError("Real business data is switched off until the legal review is done.");
  }
}

/** Imports approved candidates (or the given ids) as new leads. Returns counts. */
export async function importCandidates(db: Db, args: { jobId: string; actorId: string; candidateIds?: string[] }) {
  const candidates = await db.discoveredBusiness.findMany({
    where: {
      jobId: args.jobId,
      ...(args.candidateIds ? { id: { in: args.candidateIds }, review: { in: ["PENDING", "APPROVED"] } } : { review: "APPROVED" }),
    },
    include: { job: true },
  });
  let imported = 0;
  const errors: { candidateId: string; message: string }[] = [];
  for (const c of candidates) {
    try {
      await db.$transaction((tx) => importOne(tx, c, args.actorId), { timeout: 20_000 });
      imported++;
    } catch (err) {
      errors.push({ candidateId: c.id, message: err instanceof Error ? err.message : "Import failed" });
    }
  }
  await audit(db, { actorId: args.actorId, action: "discovery.import", entityType: "DiscoveryJob", entityId: args.jobId, data: { imported, failed: errors.length } });
  return { imported, errors };
}

async function importOne(tx: Tx, c: Candidate, actorId: string) {
  await guardOrigin(tx, c);
  const company = chCompany(c);
  const fields = c.fields as unknown as FieldMap;
  const { main, extra } = sourcesFor(c);
  const firstSourceOf = (field: string, value: string | null) => (value ? fields[field]?.find((v) => v.value === value)?.sourceUrl ?? null : null);

  const { business } = await createLeadInTx(tx, {
    input: {
      name: c.name,
      legalName: company?.name ?? undefined,
      companyNumber: company?.number ?? undefined,
      category: c.category,
      services: c.services,
      bookingPlatform: c.bookingPlatform ?? undefined,
      websiteUrl: c.websiteUrl ?? undefined,
      websiteStatus: websiteStatusOf(c),
      independence: independenceFromTags(c.rawTags as Record<string, string>),
      countryCode: c.countryCode,
      region: undefined,
      city: c.city ?? undefined,
      postcode: c.postcode ?? undefined,
      addressLine: c.addressLine ?? undefined,
      dataOrigin: c.job.dataOrigin,
    },
    contacts: {
      emails: c.email ? [{ value: c.email, kind: c.emailKind === "GENERIC_BUSINESS" ? ContactKind.GENERIC_BUSINESS : ContactKind.UNKNOWN, sourceUrl: firstSourceOf("email", c.email) }] : [],
      phones: c.phone ? [{ value: c.phone, sourceUrl: firstSourceOf("phone", c.phone) }] : [],
    },
    source: main,
    extraSources: extra,
    discoveredBusinessId: c.id,
    evidence: evidenceFrom(fields),
    extra: {
      bookingUrl: c.bookingUrl,
      contactPageUrl: c.contactPageUrl,
      socialLinks: c.socialLinks,
      companiesHouseMatch: c.chMatch,
      companiesHouseNote: chNote(c),
      companyStatus: company?.status ?? null,
      // Only from a website-number match; legal status itself stays UNVERIFIED.
      legalForm: company ? legalFormFromChType(company.type) : "UNKNOWN",
    },
    actorId,
    discoveredAt: c.discoveredAt,
  });
  if (c.contactPageUrl) {
    const url = normalizeUrl(c.contactPageUrl);
    if (url) {
      await tx.contact.create({
        data: { businessId: business.id, type: ContactType.WEB_FORM, kind: ContactKind.GENERIC_BUSINESS, value: url, normalizedValue: url, sourceUrl: c.websiteUrl, label: "Contact page" },
      });
      await rescoreLead(tx, business.id, actorId);
    }
  }
  await tx.discoveredBusiness.update({ where: { id: c.id }, data: { review: "IMPORTED", importedBusinessId: business.id, reviewedAt: new Date() } });
  return business;
}

/** Adds a candidate's sources, evidence and missing details to an existing lead. */
export async function attachToExisting(db: Db, args: { candidateId: string; businessId: string; actorId: string }) {
  return db.$transaction(
    async (tx) => {
      const c = await tx.discoveredBusiness.findUniqueOrThrow({ where: { id: args.candidateId }, include: { job: true } });
      if (!["PENDING", "APPROVED"].includes(c.review)) throw new LeadError("This candidate was already imported, attached or rejected.");
      await guardOrigin(tx, c);
      const b = await tx.business.findUniqueOrThrow({ where: { id: args.businessId }, include: { contacts: true } });
      if (b.mergedIntoId || b.archivedAt) throw new LeadError("Choose an active lead.");
      if ((b.dataOrigin === "REAL") !== (c.job.dataOrigin === "REAL")) {
        throw new LeadError("Real and fictional records can't be combined.");
      }

      const { main, extra } = sourcesFor(c);
      const sourceIds: { id: string; sourceUrl: string | null }[] = [];
      for (const s of [main, ...extra]) {
        sourceIds.push(
          await tx.businessSource.create({
            data: { businessId: b.id, type: s.type, sourceRef: s.sourceRef ?? null, sourceUrl: s.sourceUrl ?? null, licence: s.licence ?? null, note: s.note ?? null, discoveredBusinessId: c.id, discoveredAt: c.discoveredAt },
          }),
        );
      }
      const sourceFor = (url: string) => sourceIds.find((s) => s.sourceUrl && domainOf(s.sourceUrl) === domainOf(url)) ?? sourceIds[0];
      const evidence = evidenceFrom(c.fields as unknown as FieldMap);
      if (evidence.length) {
        await tx.fieldEvidence.createMany({
          data: evidence.map((e) => ({ businessId: b.id, sourceId: sourceFor(e.sourceUrl).id, field: e.field, value: e.value, sourceUrl: e.sourceUrl, capturedAt: e.capturedAt })),
        });
      }

      // Fill gaps only; never overwrite what the owner already has.
      const fill: Prisma.BusinessUpdateInput = {};
      const filled: string[] = [];
      const gap = <K extends keyof typeof b>(key: K, value: unknown) => {
        if ((b[key] == null || b[key] === "" || (Array.isArray(b[key]) && (b[key] as unknown[]).length === 0)) && value != null && value !== "" && !(Array.isArray(value) && value.length === 0)) {
          (fill as Record<string, unknown>)[key as string] = value;
          filled.push(String(key));
        }
      };
      gap("websiteUrl", c.websiteUrl);
      gap("websiteDomain", c.websiteDomain);
      gap("bookingPlatform", c.bookingPlatform);
      gap("bookingUrl", c.bookingUrl);
      gap("contactPageUrl", c.contactPageUrl);
      gap("socialLinks", c.socialLinks);
      gap("addressLine", c.addressLine);
      gap("postcode", c.postcode);
      gap("city", c.city);
      gap("services", c.services);
      if (Object.keys(fill).length) await tx.business.update({ where: { id: b.id }, data: fill });

      const have = new Set(b.contacts.map((x) => `${x.type}:${x.normalizedValue}`));
      const fields = c.fields as unknown as FieldMap;
      if (c.email && !have.has(`EMAIL:${c.email}`)) {
        await tx.contact.create({
          data: { businessId: b.id, type: "EMAIL", kind: c.emailKind === "GENERIC_BUSINESS" ? "GENERIC_BUSINESS" : "UNKNOWN", value: c.email, normalizedValue: c.email, sourceUrl: fields.email?.[0]?.sourceUrl ?? c.sourceUrl },
        });
        filled.push("email");
      }
      if (c.phone && !have.has(`PHONE:${c.phone}`)) {
        await tx.contact.create({ data: { businessId: b.id, type: "PHONE", value: c.phone, normalizedValue: c.phone, sourceUrl: fields.phone?.[0]?.sourceUrl ?? c.sourceUrl } });
        filled.push("phone");
      }

      await tx.activity.create({
        data: {
          businessId: b.id,
          type: ActivityType.DISCOVERY_ATTACHED,
          summary: `Discovery record ${c.sourceRef} attached${filled.length ? ` (filled: ${filled.join(", ")})` : ""}`,
          data: { candidateId: c.id, jobId: c.jobId, filled },
          actorId: args.actorId,
        },
      });
      await tx.discoveredBusiness.update({ where: { id: c.id }, data: { review: "ATTACHED", importedBusinessId: b.id, reviewedAt: new Date() } });
      await audit(tx, { actorId: args.actorId, action: "discovery.attach", entityType: "Business", entityId: b.id, data: { candidateId: c.id, filled } });
      await rescoreLead(tx, b.id, args.actorId);
      await refreshDuplicates(tx, b.id);
      return { businessId: b.id, filled };
    },
    { timeout: 20_000 },
  );
}
