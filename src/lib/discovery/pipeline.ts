// Discovery job lifecycle. The functions here hold all the logic; the pg-boss
// worker (src/lib/discovery/worker.ts) only calls them. Every step is
// idempotent so a job survives restarts and retries.
//
//   create → [collect] → candidates (PENDING) → [enrich × N] → COMPLETED
//                        pause / resume / cancel at any time
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { BusinessCategory, DiscoveryAreaMode, DiscoverySource } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { sha256Hex } from "@/lib/crypto";
import { assertRealDataAllowed, realDataGate } from "@/lib/real-data-gate";
import { suggestEmailKind } from "@/lib/leads/normalize";
import { analyseCandidate, analyseJob } from "./analysis";
import { CompaniesHouseError, matchCompaniesHouse } from "./companies-house";
import { cityCentre, matchesArea, type AreaFilter } from "./osm/area";
import { parseOsmElement } from "./osm/parse";
import { listExtractFiles } from "./osm/sources";
import type { ProviderSet } from "./providers";
import { addField, FIXTURE_OSM_URL_BASE, mergeFields, OSM_LICENCE, OSM_URL_BASE, type FieldMap } from "./types";
import { enrichWebsite } from "./web/enrich";

export class DiscoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiscoveryError";
  }
}

export const ACTIVE_STATUSES = ["QUEUED", "COLLECTING", "ENRICHING", "PAUSED"] as const;
/** Attempts per candidate, including the first. Matches the queue's retry limit. */
export const MAX_ENRICH_ATTEMPTS = 3;

export const newJobSchema = z
  .object({
    source: z.enum(DiscoverySource),
    areaMode: z.enum(DiscoveryAreaMode),
    area: z.string().trim().min(1, "Enter a city, town or postcode area.").max(80),
    radiusKm: z.coerce.number().int().min(1).max(50).optional(),
    categories: z.array(z.enum(BusinessCategory)).min(1, "Pick at least one category."),
    maxResults: z.coerce.number().int().min(1).max(500),
    enrichWebsites: z.boolean(),
    enrichCompaniesHouse: z.boolean(),
    extractFile: z.string().trim().max(200).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.areaMode === "CITY_RADIUS" && !cityCentre(v.area)) {
      ctx.addIssue({ code: "custom", path: ["area"], message: "Radius search needs a city from the built-in list (e.g. Manchester). Use a postcode area or the address city instead." });
    }
    if (v.areaMode === "CITY_RADIUS" && !v.radiusKm) ctx.addIssue({ code: "custom", path: ["radiusKm"], message: "Choose a radius." });
    if (v.areaMode === "POSTCODE_PREFIX" && !/^[A-Za-z]{1,2}(\d[A-Za-z\d]?)?$/.test(v.area.replace(/\s+/g, ""))) {
      ctx.addIssue({ code: "custom", path: ["area"], message: 'Use a postcode area like "M" or a district like "M4".' });
    }
  });
export type NewJobInput = z.infer<typeof newJobSchema>;

export function areaFilterFor(job: { areaMode: DiscoveryAreaMode; area: string; radiusKm: number | null }): AreaFilter {
  if (job.areaMode === "CITY_RADIUS") {
    const centre = cityCentre(job.area);
    if (!centre) throw new DiscoveryError(`Unknown city "${job.area}".`);
    return { mode: "CITY_RADIUS", city: job.area, centre, radiusKm: job.radiusKm ?? 10 };
  }
  if (job.areaMode === "POSTCODE_PREFIX") return { mode: "POSTCODE_PREFIX", prefix: job.area };
  return { mode: "CITY_TAG", city: job.area };
}

export function dedupeKeyFor(v: NewJobInput) {
  return sha256Hex(
    JSON.stringify({
      source: v.source,
      areaMode: v.areaMode,
      area: v.area.trim().toLowerCase(),
      radiusKm: v.areaMode === "CITY_RADIUS" ? v.radiusKm : null,
      categories: [...v.categories].sort(),
      maxResults: v.maxResults,
      enrichWebsites: v.enrichWebsites,
      enrichCompaniesHouse: v.enrichCompaniesHouse,
      extractFile: v.extractFile ?? null,
    }),
  );
}

export async function createDiscoveryJob(db: Db, input: NewJobInput, actorId: string) {
  if (input.source === "OSM_EXTRACT") {
    await assertRealDataAllowed(db);
    if (!input.extractFile || !listExtractFiles().includes(input.extractFile)) {
      throw new DiscoveryError("Choose an .osm.pbf extract file from the .data/osm folder.");
    }
    if (input.enrichCompaniesHouse && !process.env.CH_API_KEY) {
      throw new DiscoveryError("Companies House enrichment needs a CH_API_KEY in .env.");
    }
  }
  const dedupeKey = dedupeKeyFor(input);
  const active = await db.discoveryJob.findFirst({ where: { dedupeKey, status: { in: [...ACTIVE_STATUSES] } } });
  if (active) throw new DiscoveryError("An identical discovery job is already running. Open it instead of starting another.");

  const job = await db.discoveryJob.create({
    data: {
      source: input.source,
      dataOrigin: input.source === "FIXTURE" ? "FICTIONAL" : "REAL",
      countryCode: "GB",
      area: input.area.trim(),
      areaMode: input.areaMode,
      radiusKm: input.areaMode === "CITY_RADIUS" ? (input.radiusKm ?? 10) : null,
      categories: input.categories,
      maxResults: input.maxResults,
      enrichWebsites: input.enrichWebsites,
      enrichCompaniesHouse: input.enrichCompaniesHouse,
      extractFile: input.source === "OSM_EXTRACT" ? (input.extractFile ?? null) : null,
      dedupeKey,
      createdById: actorId,
    },
  });
  await audit(db, { actorId, action: "discovery.create", entityType: "DiscoveryJob", entityId: job.id, data: { source: job.source, area: job.area, max: job.maxResults } });
  return job;
}

/** Reads the source, keeps matching businesses, stores them as candidates. Returns candidate ids to enrich. */
export async function runCollect(db: Db, jobId: string, providers: ProviderSet, now = new Date()): Promise<string[]> {
  // Claim the job: QUEUED, or COLLECTING but stale (a worker crashed mid-collect).
  const staleBefore = new Date(now.getTime() - 10 * 60_000);
  const claim = await db.discoveryJob.updateMany({
    where: { id: jobId, OR: [{ status: "QUEUED" }, { status: "COLLECTING", updatedAt: { lt: staleBefore } }] },
    data: { status: "COLLECTING" },
  });
  if (claim.count === 0) return [];
  const job = await db.discoveryJob.findUniqueOrThrow({ where: { id: jobId } });
  if (job.dataOrigin === "REAL" && !(await realDataGate(db)).open) {
    await db.discoveryJob.update({ where: { id: jobId }, data: { status: "FAILED", error: "The real-data gate is closed.", finishedAt: now } });
    return [];
  }
  await db.discoveryJob.update({ where: { id: jobId }, data: { startedAt: job.startedAt ?? now, error: null } });

  const area = areaFilterFor(job);
  const wanted = new Set(job.categories);
  const drafts = [];
  let scanned = 0;
  for await (const el of providers.osm(job).elements()) {
    scanned++;
    if (scanned % 2000 === 0) {
      const fresh = await db.discoveryJob.findUnique({ where: { id: jobId }, select: { status: true } });
      if (fresh?.status === "CANCELLED") return [];
      await db.discoveryJob.update({ where: { id: jobId }, data: { scanned } });
    }
    const d = parseOsmElement(el, now, job.source === "FIXTURE" ? FIXTURE_OSM_URL_BASE : OSM_URL_BASE);
    if (!d || !wanted.has(d.category) || !matchesArea(d, area)) continue;
    drafts.push(d);
    if (drafts.length >= job.maxResults) break;
  }

  const needsEnrich = (websiteUrl: string | null) => (job.enrichWebsites && websiteUrl) || job.enrichCompaniesHouse;
  await db.discoveredBusiness.createMany({
    skipDuplicates: true,
    data: drafts.map((d) => ({
      jobId,
      sourceRef: d.sourceRef,
      sourceUrl: d.sourceUrl,
      licence: OSM_LICENCE,
      discoveredAt: now,
      sourceLastEdited: d.sourceLastEdited,
      rawTags: d.rawTags,
      name: d.name,
      category: d.category,
      categoryReason: d.categoryReason,
      websiteUrl: d.websiteUrl,
      websiteDomain: d.websiteDomain,
      phone: d.phone,
      email: d.email,
      emailKind: d.emailKind,
      addressLine: d.addressLine,
      city: d.city,
      postcode: d.postcode,
      countryCode: "GB",
      lat: d.lat,
      lon: d.lon,
      services: d.services,
      socialLinks: d.socialLinks,
      bookingUrl: d.bookingUrl,
      fields: d.fields as unknown as Prisma.InputJsonValue,
      duplicates: [],
      reviewReasons: d.reviewReasons,
      enrichmentStatus: needsEnrich(d.websiteUrl) ? "PENDING" : "NOT_NEEDED",
    })),
  });

  // The job may have been cancelled while we were reading.
  const latest = await db.discoveryJob.findUnique({ where: { id: jobId }, select: { status: true } });
  if (latest?.status === "CANCELLED") return [];

  await analyseJob(db, jobId);
  const pending = await db.discoveredBusiness.findMany({ where: { jobId, enrichmentStatus: "PENDING" }, select: { id: true } });
  await db.discoveryJob.update({
    where: { id: jobId },
    data: pending.length
      ? { status: latest?.status === "PAUSED" ? "PAUSED" : "ENRICHING", scanned }
      : { status: "COMPLETED", scanned, finishedAt: new Date() },
  });
  return latest?.status === "PAUSED" ? [] : pending.map((p) => p.id);
}

export type EnrichOutcome = "done" | "skipped" | "paused" | "retry";

/** Enriches one candidate. "retry" means: a temporary failure, try again later (the caller throws). */
export async function runEnrich(db: Db, candidateId: string, providers: ProviderSet, now = () => new Date()): Promise<EnrichOutcome> {
  const c = await db.discoveredBusiness.findUnique({ where: { id: candidateId }, include: { job: true } });
  if (!c) return "skipped";
  const job = c.job;
  if (job.status === "CANCELLED" || job.status === "FAILED") {
    if (c.enrichmentStatus === "PENDING" || c.enrichmentStatus === "RUNNING") {
      await db.discoveredBusiness.update({ where: { id: c.id }, data: { enrichmentStatus: "SKIPPED" } });
    }
    return "skipped";
  }
  if (job.status === "PAUSED") return "paused";
  if (!["PENDING", "RUNNING"].includes(c.enrichmentStatus)) return "skipped";
  if (job.dataOrigin === "REAL" && !(await realDataGate(db)).open) {
    await db.discoveredBusiness.update({ where: { id: c.id }, data: { enrichmentStatus: "SKIPPED", enrichmentError: "Real-data gate closed" } });
    await db.discoveryJob.update({ where: { id: job.id }, data: { status: "FAILED", error: "The real-data gate was closed during the job.", finishedAt: now() } });
    return "skipped";
  }

  const attempt = c.enrichmentAttempts + 1;
  await db.discoveredBusiness.update({ where: { id: c.id }, data: { enrichmentStatus: "RUNNING", enrichmentAttempts: attempt } });

  let fields: FieldMap = c.fields as unknown as FieldMap;
  const update: Prisma.DiscoveredBusinessUpdateInput = {};
  let status: "DONE" | "PARTIAL" | "FAILED" | "BLOCKED_BY_ROBOTS" = "DONE";
  const errors: string[] = [];
  let transient = false;

  // 1. The business's own website.
  if (job.enrichWebsites && c.websiteUrl) {
    const web = await enrichWebsite(c.websiteUrl, { fetcher: providers.fetcher, robots: providers.robots, polite: providers.polite, now });
    update.pagesFetched = web.pagesFetched;
    status = web.status;
    if (web.error) errors.push(web.error);
    transient ||= web.status === "FAILED" && web.transient;
    if (web.status === "DONE" || web.status === "PARTIAL") {
      fields = mergeFields(fields, web.fields);
      if (!c.email && web.emails[0]) {
        update.email = web.emails[0].value;
        update.emailKind = suggestEmailKind(web.emails[0].value);
      }
      if (!c.phone && web.phones[0]) update.phone = web.phones[0].value;
      if (!c.addressLine && web.addressLine) update.addressLine = web.addressLine;
      if (!c.postcode && web.postcode) update.postcode = web.postcode;
      if (!c.city && web.city) update.city = web.city;
      update.services = [...new Set([...c.services, ...web.services])];
      if (web.bookingPlatform) update.bookingPlatform = web.bookingPlatform;
      if (web.bookingUrl) update.bookingUrl = web.bookingUrl;
      update.socialLinks = [...new Set([...c.socialLinks, ...web.socialLinks])];
      if (web.contactPageUrl) update.contactPageUrl = web.contactPageUrl;
      if (web.companyNumber) update.companyNumberOnSite = web.companyNumber;
      if (web.legalName) update.legalNameOnSite = web.legalName;
    }
  }

  // 2. Companies House (optional, conservative).
  if (job.enrichCompaniesHouse && providers.companiesHouse && !transient) {
    try {
      const m = await matchCompaniesHouse(providers.companiesHouse, {
        name: c.name,
        postcode: (update.postcode as string | undefined) ?? c.postcode,
        companyNumberOnSite: (update.companyNumberOnSite as string | undefined) ?? c.companyNumberOnSite,
        legalNameOnSite: (update.legalNameOnSite as string | undefined) ?? c.legalNameOnSite,
      });
      update.chMatch = m.match;
      update.chData = { company: m.company, candidates: m.candidates, reasons: m.reasons, sourceUrl: m.sourceUrl, checkedAt: now().toISOString() } as unknown as Prisma.InputJsonValue;
      if (m.match === "MATCHED_BY_WEBSITE_NUMBER" && m.company && m.sourceUrl) {
        const at = now().toISOString();
        addField(fields, "companyNumber", { value: m.company.number, sourceUrl: m.sourceUrl, capturedAt: at, method: "companies-house" });
        addField(fields, "legalName", { value: m.company.name, sourceUrl: m.sourceUrl, capturedAt: at, method: "companies-house" });
        addField(fields, "companyStatus", { value: m.company.status, sourceUrl: m.sourceUrl, capturedAt: at, method: "companies-house" });
      }
    } catch (err) {
      if (err instanceof CompaniesHouseError && err.transient) transient = true;
      errors.push(`Companies House: ${(err as Error).message}`);
      if (status === "DONE") status = "PARTIAL";
    }
  }

  if (transient && attempt < MAX_ENRICH_ATTEMPTS) {
    await db.discoveredBusiness.update({
      where: { id: c.id },
      data: { enrichmentStatus: "PENDING", enrichmentError: `Attempt ${attempt} failed (${errors.join("; ")}); will retry` },
    });
    return "retry";
  }

  const updated = await db.discoveredBusiness.update({
    where: { id: c.id },
    data: {
      ...update,
      fields: fields as unknown as Prisma.InputJsonValue,
      enrichmentStatus: status,
      enrichmentError: errors.length ? errors.join("; ") : null,
      enrichedAt: now(),
    },
  });
  const mates = await db.discoveredBusiness.findMany({ where: { jobId: job.id } });
  await db.discoveredBusiness.update({ where: { id: c.id }, data: await analyseCandidate(db, updated, mates) });
  await maybeCompleteJob(db, job.id);
  return "done";
}

export async function maybeCompleteJob(db: Db, jobId: string) {
  const open = await db.discoveredBusiness.count({ where: { jobId, enrichmentStatus: { in: ["PENDING", "RUNNING"] } } });
  if (open > 0) return false;
  const res = await db.discoveryJob.updateMany({ where: { id: jobId, status: "ENRICHING" }, data: { status: "COMPLETED", finishedAt: new Date() } });
  if (res.count) await analyseJob(db, jobId); // final duplicate pass with all enriched data
  return res.count > 0;
}

export async function pauseJob(db: Db, jobId: string, actorId: string) {
  const res = await db.discoveryJob.updateMany({ where: { id: jobId, status: { in: ["QUEUED", "COLLECTING", "ENRICHING"] } }, data: { status: "PAUSED", pausedAt: new Date() } });
  if (res.count) await audit(db, { actorId, action: "discovery.pause", entityType: "DiscoveryJob", entityId: jobId });
  return res.count > 0;
}

/** Returns what to enqueue again: "collect" if nothing was collected yet, else pending candidate ids. */
export async function resumeJob(db: Db, jobId: string, actorId: string): Promise<{ collect: boolean; candidateIds: string[] }> {
  const job = await db.discoveryJob.findUnique({ where: { id: jobId } });
  if (!job || job.status !== "PAUSED") return { collect: false, candidateIds: [] };
  const collected = await db.discoveredBusiness.count({ where: { jobId } });
  if (collected === 0) {
    await db.discoveryJob.update({ where: { id: jobId }, data: { status: "QUEUED", pausedAt: null } });
    await audit(db, { actorId, action: "discovery.resume", entityType: "DiscoveryJob", entityId: jobId });
    return { collect: true, candidateIds: [] };
  }
  const pending = await db.discoveredBusiness.findMany({ where: { jobId, enrichmentStatus: { in: ["PENDING", "RUNNING"] } }, select: { id: true } });
  await db.discoveredBusiness.updateMany({ where: { jobId, enrichmentStatus: "RUNNING" }, data: { enrichmentStatus: "PENDING" } });
  await db.discoveryJob.update({
    where: { id: jobId },
    data: pending.length ? { status: "ENRICHING", pausedAt: null } : { status: "COMPLETED", pausedAt: null, finishedAt: new Date() },
  });
  await audit(db, { actorId, action: "discovery.resume", entityType: "DiscoveryJob", entityId: jobId });
  return { collect: false, candidateIds: pending.map((p) => p.id) };
}

export async function cancelJob(db: Db, jobId: string, actorId: string) {
  const now = new Date();
  const res = await db.discoveryJob.updateMany({ where: { id: jobId, status: { in: [...ACTIVE_STATUSES] } }, data: { status: "CANCELLED", cancelledAt: now, finishedAt: now } });
  if (!res.count) return false;
  await db.discoveredBusiness.updateMany({ where: { jobId, enrichmentStatus: "PENDING" }, data: { enrichmentStatus: "SKIPPED", enrichmentError: "Job cancelled" } });
  await audit(db, { actorId, action: "discovery.cancel", entityType: "DiscoveryJob", entityId: jobId });
  return true;
}

export interface JobStats {
  discovered: number;
  withWebsite: number;
  withEmail: number;
  possibleDuplicates: number;
  enriched: number;
  enrichmentFailed: number;
  pendingEnrichment: number;
  needsReview: number;
  approved: number;
  imported: number;
  rejected: number;
}

export async function jobStats(db: Db, jobId: string): Promise<JobStats> {
  const rows = await db.discoveredBusiness.findMany({
    where: { jobId },
    select: { websiteUrl: true, email: true, duplicates: true, enrichmentStatus: true, reviewReasons: true, review: true },
  });
  return {
    discovered: rows.length,
    withWebsite: rows.filter((r) => r.websiteUrl).length,
    withEmail: rows.filter((r) => r.email).length,
    possibleDuplicates: rows.filter((r) => Array.isArray(r.duplicates) && r.duplicates.length > 0).length,
    enriched: rows.filter((r) => r.enrichmentStatus === "DONE" || r.enrichmentStatus === "PARTIAL").length,
    enrichmentFailed: rows.filter((r) => r.enrichmentStatus === "FAILED" || r.enrichmentStatus === "BLOCKED_BY_ROBOTS").length,
    pendingEnrichment: rows.filter((r) => r.enrichmentStatus === "PENDING" || r.enrichmentStatus === "RUNNING").length,
    needsReview: rows.filter((r) => r.reviewReasons.length > 0 && (r.review === "PENDING" || r.review === "APPROVED")).length,
    approved: rows.filter((r) => r.review === "APPROVED").length,
    imported: rows.filter((r) => r.review === "IMPORTED" || r.review === "ATTACHED").length,
    rejected: rows.filter((r) => r.review === "REJECTED").length,
  };
}
