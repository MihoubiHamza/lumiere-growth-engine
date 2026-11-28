import { beforeEach, describe, expect, it } from "vitest";
import { PgBoss } from "pg-boss";
import { prisma } from "@/lib/db";
import { getOverview } from "@/lib/analytics";
import { commitImport, discardImport, previewImport } from "@/lib/csv/import";
import { createLead } from "@/lib/leads/service";
import { listLeads, parseLeadFilters } from "@/lib/leads/queries";
import { createReminder, markDueReminders, resolveReminder } from "@/lib/reminders";
import { seedSampleData } from "../../scripts/lib/sample-data";
import { lead, makeUser, resetDb } from "./helpers";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
});

const CSV = [
  "name,city,postcode,website,email,phone,source_url",
  "Alpha Hair,Leeds,LS1 9ZZ,https://alpha.example,info@alpha.example,0113 496 0001,https://directory.example/alpha",
  "Alpha Hair Studio,Leeds,LS1 9ZZ,https://alpha.example,,,https://directory.example/alpha2",
  "Beta Barbers,Leeds,LS2 9ZZ,https://beta.example,,0113 496 0002,",
  ",Leeds,,,,,",
  "Gamma Nails,Leeds,LS3 9ZZ,https://gamma.co.uk,,,",
].join("\n");

describe("CSV import", () => {
  it("previews without creating leads, then commits and skips likely duplicates", async () => {
    await createLead(prisma, { input: lead({ name: "Beta Barbers", city: "Leeds", postcode: "LS2 9ZZ", websiteUrl: "https://beta.example" }), source: { type: "MANUAL" }, actorId });

    const run = await previewImport(prisma, { text: CSV, fileName: "leeds.csv", dataOrigin: "FICTIONAL", actorId });
    expect(run).toMatchObject({ status: "PREVIEWED", rowCount: 5, validCount: 3, errorCount: 2, duplicateCount: 2 });
    expect(await prisma.business.count()).toBe(1); // nothing created yet

    const done = await commitImport(prisma, { runId: run.id, mode: "skip_likely", actorId });
    expect(done).toMatchObject({ status: "COMMITTED", createdCount: 1, skippedCount: 2 });
    expect(done.preview).toBeNull();
    const created = await prisma.business.findFirstOrThrow({ where: { name: "Alpha Hair" }, include: { sources: true, contacts: true } });
    expect(created.sources[0]).toMatchObject({ type: "CSV_IMPORT", sourceRef: "leeds.csv row 1", importRunId: run.id, sourceUrl: "https://directory.example/alpha" });
    expect(created.contacts).toHaveLength(2);
    await expect(commitImport(prisma, { runId: run.id, mode: "import_all", actorId })).rejects.toThrow(/already committed/);
  });

  it("can import everything and leave duplicates for review", async () => {
    const run = await previewImport(prisma, { text: CSV, fileName: "leeds.csv", dataOrigin: "TEST", actorId });
    const done = await commitImport(prisma, { runId: run.id, mode: "import_all", actorId });
    expect(done.createdCount).toBe(3);
    expect(await prisma.business.count({ where: { dataOrigin: "TEST" } })).toBe(3);
    expect(await prisma.duplicateCandidate.count({ where: { status: "PENDING" } })).toBe(1);
  });

  it("can be discarded", async () => {
    const run = await previewImport(prisma, { text: CSV, fileName: "x.csv", dataOrigin: "FICTIONAL", actorId });
    await discardImport(prisma, run.id, actorId);
    expect((await prisma.importRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("DISCARDED");
    await expect(commitImport(prisma, { runId: run.id, mode: "import_all", actorId })).rejects.toThrow();
  });
});

describe("reminders", () => {
  it("marks due reminders once and records it on the timeline", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: { type: "MANUAL" }, actorId });
    const now = new Date();
    await createReminder(prisma, { businessId: business.id, title: "Overdue", dueAt: new Date(now.getTime() - 60_000), actorId });
    await createReminder(prisma, { businessId: business.id, title: "Later", dueAt: new Date(now.getTime() + 86_400_000), actorId });
    expect(await markDueReminders(prisma, now)).toBe(1);
    expect(await markDueReminders(prisma, now)).toBe(0);
    expect(await prisma.activity.count({ where: { type: "REMINDER_DUE" } })).toBe(1);
  });

  it("completes or cancels only open reminders", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: { type: "MANUAL" }, actorId });
    const r = await createReminder(prisma, { businessId: business.id, title: "Call", dueAt: new Date(), actorId });
    await resolveReminder(prisma, r.id, "DONE", actorId);
    await expect(resolveReminder(prisma, r.id, "CANCELLED", actorId)).rejects.toThrow();
    expect((await prisma.reminder.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("DONE");
  });

  it("works through pg-boss (the background worker's queue)", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: { type: "MANUAL" }, actorId });
    await createReminder(prisma, { businessId: business.id, title: "Due now", dueAt: new Date(Date.now() - 1000), actorId });
    const boss = new PgBoss(process.env.DATABASE_URL!);
    await boss.start();
    try {
      await boss.createQueue("reminders-due-scan-test");
      const handled = new Promise<number>((resolve) => {
        void boss.work("reminders-due-scan-test", { pollingIntervalSeconds: 0.5 }, async () => {
          resolve(await markDueReminders(prisma));
        });
      });
      await boss.send("reminders-due-scan-test", {});
      expect(await handled).toBe(1);
    } finally {
      await boss.stop({ graceful: false });
    }
  });
});

describe("audit log", () => {
  it("is append-only: UPDATE and DELETE are rejected by the database", async () => {
    await createLead(prisma, { input: lead(), source: { type: "MANUAL" }, actorId });
    const entry = await prisma.auditLog.findFirstOrThrow();
    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { action: "tampered" } })).rejects.toThrow(/append-only/);
    await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM "AuditLog"`).rejects.toThrow(/append-only/);
  });
});

describe("sample data, search and analytics", () => {
  it("seeds fictional data that passes the guards and feeds the dashboard", async () => {
    const n = await seedSampleData(prisma, actorId);
    expect(n).toBe(25);
    const o = await getOverview(prisma);
    expect(o.totalLeads).toBe(25);
    expect(o.customersWon).toBe(1);
    expect(o.duplicatesPending).toBeGreaterThanOrEqual(2);
    expect(o.remindersDue).toBe(1);
    expect(o.byStage.reduce((s, x) => s + x.count, 0)).toBe(25);
    expect(o.reached.find((r) => r.label === "Won")?.count).toBe(1);
    expect(o.addedPerWeek.reduce((s, w) => s + w.count, 0)).toBeGreaterThan(0);

    const manchester = await listLeads(prisma, parseLeadFilters({ city: "manchester" }));
    expect(manchester.total).toBe(5);
    const search = await listLeads(prisma, parseLeadFilters({ q: "copper" }));
    expect(search.rows.map((r) => r.name).sort()).toEqual(["Copper Comb Barbers", "The Copper Comb"]);
    const byPhone = await listLeads(prisma, parseLeadFilters({ q: "+441134960201" }));
    expect(byPhone.rows.map((r) => r.name)).toEqual(["Lark Beauty Rooms"]);
    // Regression: a verified legal status must be reflected in the latest score.
    const verified = await prisma.business.findMany({
      where: { legalStatus: "VERIFIED_MANUAL" },
      include: { qualifications: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    expect(verified.length).toBe(7);
    for (const b of verified) {
      const missing = b.qualifications[0].missingInfo as string[];
      expect(missing.join(" | "), b.name).not.toMatch(/Legal (status|form)/);
      expect(b.score, b.name).toBe(b.qualifications[0].score);
    }

    const junk = parseLeadFilters({ stage: "NOT_A_STAGE", minScore: "abc", page: "-4" });
    expect(junk).toMatchObject({ stage: undefined, minScore: undefined, page: undefined });
  });
});
