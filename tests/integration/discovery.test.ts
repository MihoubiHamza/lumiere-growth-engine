import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PgBoss } from "pg-boss";
import { prisma } from "@/lib/db";
import { REAL_DATA_CONFIRMATION, REAL_DATA_ENV_KEY, REAL_DATA_ENV_VALUE, realDataGate, setRealDataSetting } from "@/lib/real-data-gate";
import { createLead } from "@/lib/leads/service";
import { previewImport } from "@/lib/csv/import";
import {
  cancelJob,
  createDiscoveryJob,
  DiscoveryError,
  jobStats,
  MAX_ENRICH_ATTEMPTS,
  pauseJob,
  resumeJob,
  runCollect,
  runEnrich,
  type NewJobInput,
} from "@/lib/discovery/pipeline";
import { fixtureProviders } from "@/lib/discovery/providers";
import { attachToExisting, importCandidates, setReview } from "@/lib/discovery/review";
import { registerDiscoveryWorkers } from "@/lib/discovery/worker";
import { ensureQueues, enqueueCollect } from "@/lib/queue";
import { lead, makeUser, resetDb } from "./helpers";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
  delete process.env[REAL_DATA_ENV_KEY];
});
afterEach(() => {
  delete process.env[REAL_DATA_ENV_KEY];
});

const fixtureJob = (over: Partial<NewJobInput> = {}): NewJobInput => ({
  source: "FIXTURE",
  areaMode: "CITY_RADIUS",
  area: "Manchester",
  radiusKm: 10,
  categories: ["HAIR_SALON", "BEAUTY_SALON", "NAIL_SALON"],
  maxResults: 100,
  enrichWebsites: true,
  enrichCompaniesHouse: true,
  ...over,
});

const instantProviders = () => fixtureProviders({ sleep: async () => {} });

/** Runs every pending enrichment the way the worker would, including retries. */
async function enrichAll(jobId: string, providers = instantProviders()) {
  for (let round = 0; round < MAX_ENRICH_ATTEMPTS + 1; round++) {
    const pending = await prisma.discoveredBusiness.findMany({ where: { jobId, enrichmentStatus: { in: ["PENDING", "RUNNING"] } } });
    if (!pending.length) return;
    for (const c of pending) await runEnrich(prisma, c.id, providers);
  }
}

async function seedVelvetVine() {
  return createLead(prisma, {
    input: lead({ name: "Velvet & Vine Hair Studio", websiteUrl: "https://www.velvetvine.example", postcode: "M4 9ZZ" }),
    contacts: { phones: ["0161 496 0101"] },
    source: { type: "SAMPLE" },
    actorId,
  });
}

describe("real-data gate", () => {
  it("is closed by default and needs both the .env key and the typed confirmation", async () => {
    expect(await realDataGate(prisma)).toMatchObject({ envKeySet: false, settingOn: false, open: false });
    expect(await setRealDataSetting(prisma, { on: true, confirmation: REAL_DATA_CONFIRMATION, actorId })).toMatchObject({ ok: false });

    process.env[REAL_DATA_ENV_KEY] = REAL_DATA_ENV_VALUE;
    expect(await setRealDataSetting(prisma, { on: true, confirmation: "yes", actorId })).toMatchObject({ ok: false });
    expect((await realDataGate(prisma)).open).toBe(false);
    expect(await setRealDataSetting(prisma, { on: true, confirmation: REAL_DATA_CONFIRMATION, actorId })).toEqual({ ok: true });
    expect((await realDataGate(prisma)).open).toBe(true);

    delete process.env[REAL_DATA_ENV_KEY]; // removing the key closes it again, whatever the switch says
    expect((await realDataGate(prisma)).open).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "safety.real_data_on" } })).toBe(1);
  });

  it("blocks real records, real CSV imports and OSM extract jobs while closed", async () => {
    await expect(
      createLead(prisma, { input: lead({ dataOrigin: "REAL", websiteUrl: "https://realsalon.co.uk" }), source: { type: "MANUAL" }, actorId }),
    ).rejects.toThrow(/switched off/);
    await expect(previewImport(prisma, { text: "name\nReal Salon\n", fileName: "r.csv", dataOrigin: "REAL", actorId })).rejects.toThrow(/switched off/);
    await expect(createDiscoveryJob(prisma, fixtureJob({ source: "OSM_EXTRACT", extractFile: "x.osm.pbf" }), actorId)).rejects.toThrow(/switched off/);
    expect(await prisma.business.count()).toBe(0);
  });

  it("allows a REAL record only while open, and fictional records stay guarded either way", async () => {
    process.env[REAL_DATA_ENV_KEY] = REAL_DATA_ENV_VALUE;
    await setRealDataSetting(prisma, { on: true, confirmation: REAL_DATA_CONFIRMATION, actorId });
    const { business } = await createLead(prisma, { input: lead({ dataOrigin: "REAL", websiteUrl: "https://realsalon.co.uk" }), source: { type: "MANUAL" }, actorId });
    expect(business.dataOrigin).toBe("REAL");
    await expect(
      createLead(prisma, { input: lead({ dataOrigin: "FICTIONAL", websiteUrl: "https://realsalon.co.uk" }), source: { type: "MANUAL" }, actorId }),
    ).rejects.toThrow(/reserved example domain/);
    await setRealDataSetting(prisma, { on: false, actorId });
    await expect(
      createLead(prisma, { input: lead({ dataOrigin: "REAL", name: "Another", websiteUrl: "https://another.co.uk" }), source: { type: "MANUAL" }, actorId }),
    ).rejects.toThrow(/switched off/);
  });
});

describe("discovery pipeline (fictional fixtures, no network)", () => {
  it("collects, enriches, analyses and reports statistics; nothing is imported automatically", async () => {
    await seedVelvetVine();
    const job = await createDiscoveryJob(prisma, fixtureJob(), actorId);
    const queued = await runCollect(prisma, job.id, instantProviders());
    expect(queued.length).toBeGreaterThan(5);
    expect(await prisma.discoveredBusiness.count({ where: { jobId: job.id } })).toBe(18);
    expect((await prisma.discoveryJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("ENRICHING");

    await enrichAll(job.id);
    const done = await prisma.discoveryJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.status).toBe("COMPLETED");
    expect(await prisma.business.count()).toBe(1); // only the seeded lead: no auto-import

    const by = async (ref: string) => prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: ref } });

    const ancoats = await by("node/9000001");
    expect(ancoats).toMatchObject({
      enrichmentStatus: "DONE",
      pagesFetched: 3,
      email: "info@ancoatshairloft.example",
      emailKind: "GENERIC_BUSINESS",
      bookingPlatform: "Fresha",
      companyNumberOnSite: "09000001",
      chMatch: "MATCHED_BY_WEBSITE_NUMBER",
      licence: "ODbL-1.0",
    });
    const fields = ancoats.fields as Record<string, { sourceUrl: string; method: string }[]>;
    expect(fields.phone[0]).toMatchObject({ sourceUrl: "https://osm-fixture.example/node/9000001", method: "osm:phone" });
    expect(fields.email[0].sourceUrl).toBe("https://www.ancoatshairloft.example/");
    expect(fields.companyNumber.map((f) => f.method)).toEqual(["text", "companies-house"]);
    expect((ancoats.duplicates as { kind: string }[]).map((d) => d.kind)).toContain("job"); // the way 9000015 is the same salon
    expect(ancoats.score).toBe(100);
    expect((ancoats.scoreFactors as unknown[]).length).toBe(6);

    expect((await by("node/9000006")).reviewReasons).toContain("Possible duplicate of a lead already in the CRM");
    expect((await by("node/9000003")).enrichmentStatus).toBe("BLOCKED_BY_ROBOTS");
    const deansgate = await by("node/9000005");
    expect(deansgate).toMatchObject({ enrichmentStatus: "FAILED", enrichmentAttempts: MAX_ENRICH_ATTEMPTS });
    expect(deansgate.reviewReasons.join()).toMatch(/could not be read/);
    expect(await by("node/9000011")).toMatchObject({ enrichmentStatus: "DONE", enrichmentAttempts: 2, bookingPlatform: "Phorest" });
    expect((await by("node/9000010")).enrichmentStatus).toBe("FAILED");
    expect((await by("node/9000009")).reviewReasons.join()).toMatch(/may be out of date/);
    expect((await by("node/9000007")).enrichmentStatus).toBe("DONE"); // no website: Companies House name search only
    expect((await by("way/9000004")).reviewReasons).toContain("An email found may identify a person: classify it before any use");
    expect((await by("node/9000023")).chMatch).toBe("POSSIBLE_MATCH");

    const s = await jobStats(prisma, job.id);
    expect(s).toMatchObject({ discovered: 18, pendingEnrichment: 0, imported: 0 });
    expect(s.withWebsite).toBe(13);
    expect(s.withEmail).toBe(5); // Ancoats (node + way), Glow & Go, Didsbury, Rusholme
    expect(s.possibleDuplicates).toBeGreaterThanOrEqual(3);
    expect(s.enriched).toBeGreaterThanOrEqual(8);
    expect(s.enrichmentFailed).toBeGreaterThanOrEqual(5);
    expect(s.needsReview).toBeGreaterThan(5);
  });

  it("includes barbers only when asked, and respects the result limit", async () => {
    const withBarbers = await createDiscoveryJob(prisma, fixtureJob({ categories: ["BARBER"], enrichWebsites: false, enrichCompaniesHouse: false }), actorId);
    await runCollect(prisma, withBarbers.id, instantProviders());
    const refs = (await prisma.discoveredBusiness.findMany({ where: { jobId: withBarbers.id } })).map((c) => c.sourceRef).sort();
    expect(refs).toEqual(["node/9000002", "node/9000018", "node/9000022"]);
    expect((await prisma.discoveryJob.findUniqueOrThrow({ where: { id: withBarbers.id } })).status).toBe("COMPLETED");

    const limited = await createDiscoveryJob(prisma, fixtureJob({ maxResults: 4, enrichWebsites: false, enrichCompaniesHouse: false }), actorId);
    await runCollect(prisma, limited.id, instantProviders());
    expect(await prisma.discoveredBusiness.count({ where: { jobId: limited.id } })).toBe(4);
  });

  it("prevents identical jobs while one is active", async () => {
    await createDiscoveryJob(prisma, fixtureJob(), actorId);
    await expect(createDiscoveryJob(prisma, fixtureJob(), actorId)).rejects.toBeInstanceOf(DiscoveryError);
    await createDiscoveryJob(prisma, fixtureJob({ radiusKm: 5 }), actorId); // different parameters are fine
  });

  it("cancels: pending work is skipped and later handlers do nothing", async () => {
    const job = await createDiscoveryJob(prisma, fixtureJob(), actorId);
    const ids = await runCollect(prisma, job.id, instantProviders());
    expect(await cancelJob(prisma, job.id, actorId)).toBe(true);
    expect(await runEnrich(prisma, ids[0], instantProviders())).toBe("skipped");
    expect(await prisma.discoveredBusiness.count({ where: { jobId: job.id, enrichmentStatus: "PENDING" } })).toBe(0);
    expect((await prisma.discoveryJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("CANCELLED");
    expect(await cancelJob(prisma, job.id, actorId)).toBe(false);
  });

  it("pauses and resumes", async () => {
    const job = await createDiscoveryJob(prisma, fixtureJob(), actorId);
    const ids = await runCollect(prisma, job.id, instantProviders());
    expect(await pauseJob(prisma, job.id, actorId)).toBe(true);
    expect(await runEnrich(prisma, ids[0], instantProviders())).toBe("paused");
    expect((await prisma.discoveredBusiness.findUniqueOrThrow({ where: { id: ids[0] } })).enrichmentStatus).toBe("PENDING");
    const resumed = await resumeJob(prisma, job.id, actorId);
    expect(resumed.candidateIds.sort()).toEqual([...ids].sort());
    expect((await prisma.discoveryJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("ENRICHING");
  });

  it("picks up a candidate left RUNNING by a crashed worker", async () => {
    const job = await createDiscoveryJob(prisma, fixtureJob(), actorId);
    await runCollect(prisma, job.id, instantProviders());
    const c = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000016" } });
    await prisma.discoveredBusiness.update({ where: { id: c.id }, data: { enrichmentStatus: "RUNNING", enrichmentAttempts: 1 } });
    expect(await runEnrich(prisma, c.id, instantProviders())).toBe("done");
    expect((await prisma.discoveredBusiness.findUniqueOrThrow({ where: { id: c.id } })).enrichmentStatus).toBe("DONE");
  });
});

describe("review and import", () => {
  async function completedJob() {
    const job = await createDiscoveryJob(prisma, fixtureJob(), actorId);
    await runCollect(prisma, job.id, instantProviders());
    await enrichAll(job.id);
    return job;
  }

  it("imports only approved candidates, with every source and true provenance; legal status stays unverified", async () => {
    const job = await completedJob();
    const ancoats = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000001" } });
    const rejected = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000008" } });
    await setReview(prisma, [ancoats.id], "APPROVED", actorId);
    await setReview(prisma, [rejected.id], "REJECTED", actorId);

    const res = await importCandidates(prisma, { jobId: job.id, actorId });
    expect(res).toEqual({ imported: 1, errors: [] });
    const b = await prisma.business.findFirstOrThrow({
      where: { name: "Ancoats Hair Loft" },
      include: { sources: true, evidence: { include: { source: true } }, contacts: true, activities: true },
    });
    expect(b).toMatchObject({
      companyNumber: "09000001",
      legalName: "ANCOATS HAIR LOFT LTD",
      companyStatus: "active",
      legalForm: "LIMITED_COMPANY",
      legalStatus: "UNVERIFIED",
      companiesHouseMatch: "MATCHED_BY_WEBSITE_NUMBER",
      bookingPlatform: "Fresha",
      websiteStatus: "WORKING",
      dataOrigin: "FICTIONAL",
    });
    expect(b.sources.map((s) => s.type).sort()).toEqual(["COMPANIES_HOUSE", "OPENSTREETMAP", "WEBSITE"]);
    expect(b.sources.find((s) => s.type === "OPENSTREETMAP")).toMatchObject({ licence: "ODbL-1.0", sourceRef: "node/9000001", discoveredBusinessId: ancoats.id });
    const emailEvidence = b.evidence.filter((e) => e.field === "email");
    expect(emailEvidence.every((e) => e.source?.type === "WEBSITE")).toBe(true);
    expect(b.evidence.find((e) => e.field === "phone" && e.sourceUrl?.includes("osm-fixture"))?.source?.type).toBe("OPENSTREETMAP");
    expect(b.evidence.find((e) => e.field === "companyNumber" && e.sourceUrl?.includes("companies-house-fixture"))?.source?.type).toBe("COMPANIES_HOUSE");
    expect(b.contacts.find((c) => c.type === "EMAIL")?.sourceUrl).toBe("https://www.ancoatshairloft.example/");
    expect(b.contacts.some((c) => c.type === "WEB_FORM")).toBe(true);
    expect(b.activities.map((a) => a.summary)).toContain("Imported from lead discovery (OpenStreetMap)");

    expect((await prisma.discoveredBusiness.findUniqueOrThrow({ where: { id: ancoats.id } })).review).toBe("IMPORTED");
    expect((await prisma.discoveredBusiness.findUniqueOrThrow({ where: { id: rejected.id } })).review).toBe("REJECTED");
    expect(await importCandidates(prisma, { jobId: job.id, actorId })).toEqual({ imported: 0, errors: [] }); // idempotent
  });

  it("never records company details from a name-only match", async () => {
    const job = await completedJob();
    const nq = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000019" } });
    await importCandidates(prisma, { jobId: job.id, actorId, candidateIds: [nq.id] });
    const castle = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000023" } });
    await importCandidates(prisma, { jobId: job.id, actorId, candidateIds: [castle.id] });
    const b = await prisma.business.findFirstOrThrow({ where: { name: "Castlefield Colour Bar" } });
    expect(b).toMatchObject({ companyNumber: null, legalName: null, legalForm: "UNKNOWN", companiesHouseMatch: "POSSIBLE_MATCH" });
    expect(b.companiesHouseNote).toMatch(/Check by hand/);
  });

  it("attaches a duplicate to the existing lead without overwriting it, and keeps the sources", async () => {
    const { business: existing } = await seedVelvetVine();
    await prisma.business.update({ where: { id: existing.id }, data: { addressLine: null, bookingPlatform: "Owner's own system" } });
    const job = await completedJob();
    const vv = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000006" } });
    expect((vv.duplicates as { kind: string; businessId?: string }[])[0]).toMatchObject({ kind: "crm", businessId: existing.id });

    const before = await prisma.business.count();
    await attachToExisting(prisma, { candidateId: vv.id, businessId: existing.id, actorId });
    expect(await prisma.business.count()).toBe(before);
    const b = await prisma.business.findUniqueOrThrow({ where: { id: existing.id }, include: { sources: true, activities: true } });
    expect(b.bookingPlatform).toBe("Owner's own system"); // not overwritten
    expect(b.sources.map((s) => s.type)).toEqual(expect.arrayContaining(["SAMPLE", "OPENSTREETMAP", "WEBSITE"]));
    expect(b.activities.some((a) => a.type === "DISCOVERY_ATTACHED")).toBe(true);
    expect((await prisma.discoveredBusiness.findUniqueOrThrow({ where: { id: vv.id } })).review).toBe("ATTACHED");
    await expect(attachToExisting(prisma, { candidateId: vv.id, businessId: existing.id, actorId })).rejects.toThrow(/already/);
  });

  it("an imported duplicate shows up in the CRM duplicate queue instead of being merged", async () => {
    await seedVelvetVine();
    const job = await completedJob();
    const vv = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000006" } });
    await importCandidates(prisma, { jobId: job.id, actorId, candidateIds: [vv.id] });
    expect(await prisma.business.count({ where: { name: "Velvet & Vine Hair Studio" } })).toBe(2);
    expect(await prisma.duplicateCandidate.count({ where: { status: "PENDING" } })).toBe(1);
  });
});

describe("pg-boss worker end to end", () => {
  it("runs collect and enrich through the queue, with retries and the concurrency limit", async () => {
    const boss = new PgBoss(process.env.DATABASE_URL!);
    await boss.start();
    try {
      await ensureQueues(boss);
      const providers = instantProviders();
      await registerDiscoveryWorkers(boss, prisma, {
        providersFor: () => providers,
        enrichOverrides: { retryDelay: 1, retryBackoff: false },
        pollingIntervalSeconds: 0.5,
      });
      const job = await createDiscoveryJob(prisma, fixtureJob(), actorId);
      await enqueueCollect(boss, job.id);
      await enqueueCollect(boss, job.id); // a duplicate send is harmless

      const deadline = Date.now() + 90_000;
      let status = "";
      while (Date.now() < deadline) {
        status = (await prisma.discoveryJob.findUniqueOrThrow({ where: { id: job.id } })).status;
        if (status === "COMPLETED" || status === "FAILED") break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const final = await prisma.discoveryJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(status, final.error ?? "").toBe("COMPLETED");
      const didsbury = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000011" } });
      expect(didsbury).toMatchObject({ enrichmentStatus: "DONE", enrichmentAttempts: 2 });
      const deansgate = await prisma.discoveredBusiness.findFirstOrThrow({ where: { jobId: job.id, sourceRef: "node/9000005" } });
      expect(deansgate).toMatchObject({ enrichmentStatus: "FAILED", enrichmentAttempts: MAX_ENRICH_ATTEMPTS });
      expect(await prisma.discoveredBusiness.count({ where: { jobId: job.id } })).toBe(18);
    } finally {
      await boss.stop({ graceful: false });
    }
  }, 120_000);
});
