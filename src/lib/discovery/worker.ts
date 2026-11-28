// pg-boss handlers for discovery. At most 2 enrichments run at once per worker,
// and each site gets at most 3 pages with a polite gap between requests, so the
// worker never fires many website requests at the same time.
import type { PgBoss, SendOptions } from "pg-boss";
import type { Db } from "@/lib/db";
import { QUEUES, enqueueEnrich } from "@/lib/queue";
import { runCollect, runEnrich } from "./pipeline";
import type { ProviderSet } from "./providers";

export const ENRICH_CONCURRENCY = 2;

export interface DiscoveryWorkerOptions {
  providersFor: (job: { source: string }) => ProviderSet;
  enrichOverrides?: SendOptions;
  pollingIntervalSeconds?: number;
  log?: (msg: string) => void;
}

export class RetryLater extends Error {
  constructor(candidateId: string) {
    super(`Enrichment of ${candidateId} failed temporarily; pg-boss will retry with backoff.`);
    this.name = "RetryLater";
  }
}

export async function registerDiscoveryWorkers(boss: PgBoss, db: Db, opts: DiscoveryWorkerOptions) {
  const log = opts.log ?? (() => {});
  const poll = opts.pollingIntervalSeconds ?? 2;

  await boss.work<{ jobId: string }>(QUEUES.collect, { pollingIntervalSeconds: poll }, async ([job]) => {
    const row = await db.discoveryJob.findUnique({ where: { id: job.data.jobId }, select: { source: true } });
    if (!row) return;
    try {
      const ids = await runCollect(db, job.data.jobId, opts.providersFor(row));
      await enqueueEnrich(boss, ids, opts.enrichOverrides);
      log(`[discovery] job ${job.data.jobId}: ${ids.length} candidate(s) queued for enrichment`);
    } catch (err) {
      await db.discoveryJob.update({
        where: { id: job.data.jobId },
        data: { status: "FAILED", error: (err as Error).message.slice(0, 500), finishedAt: new Date() },
      });
      log(`[discovery] job ${job.data.jobId} failed: ${(err as Error).message}`);
    }
  });

  await boss.work<{ candidateId: string }>(
    QUEUES.enrich,
    { pollingIntervalSeconds: poll, localConcurrency: ENRICH_CONCURRENCY },
    async ([job]) => {
      const c = await db.discoveredBusiness.findUnique({ where: { id: job.data.candidateId }, select: { job: { select: { source: true } } } });
      if (!c) return;
      const outcome = await runEnrich(db, job.data.candidateId, opts.providersFor(c.job));
      if (outcome === "retry") throw new RetryLater(job.data.candidateId);
    },
  );
}
