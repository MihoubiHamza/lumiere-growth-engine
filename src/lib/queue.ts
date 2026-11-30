// pg-boss queues shared by the web app (which only sends jobs) and the worker
// (which processes them). Jobs live in PostgreSQL, so they survive restarts.
import { PgBoss, type SendOptions } from "pg-boss";

export const QUEUES = {
  collect: "discovery-collect",
  enrich: "discovery-enrich",
  reminders: "reminders-due-scan",
  cleanup: "auth-cleanup",
  mailbox: "mailbox-check",
} as const;

/** Retry policy for one website/Companies House enrichment. 3 runs in total. */
export const ENRICH_OPTIONS: SendOptions = {
  retryLimit: 2,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 600,
  expireInSeconds: 300,
};

export const COLLECT_OPTIONS: SendOptions = {
  retryLimit: 2,
  retryDelay: 60,
  retryBackoff: true,
  expireInSeconds: 3600,
};

export async function ensureQueues(boss: PgBoss) {
  for (const name of Object.values(QUEUES)) await boss.createQueue(name);
}

export async function enqueueCollect(boss: PgBoss, jobId: string) {
  return boss.send(QUEUES.collect, { jobId }, { ...COLLECT_OPTIONS, singletonKey: `collect-${jobId}` });
}

export async function enqueueEnrich(boss: PgBoss, candidateIds: string[], overrides: SendOptions = {}) {
  const options: SendOptions = { ...ENRICH_OPTIONS, ...overrides };
  // pg-boss only accepts retryDelayMax together with exponential backoff.
  if (!options.retryBackoff) delete options.retryDelayMax;
  for (const id of candidateIds) {
    await boss.send(QUEUES.enrich, { candidateId: id }, { ...options, singletonKey: `enrich-${id}` });
  }
}

const globalForBoss = globalThis as unknown as { __lgeBoss?: Promise<PgBoss> };

/** A sender for the web app: no maintenance or scheduling (the worker does that). */
export function getQueue(): Promise<PgBoss> {
  globalForBoss.__lgeBoss ??= (async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set.");
    const boss = new PgBoss({ connectionString: url, supervise: false, schedule: false });
    boss.on("error", (err) => console.error("[queue]", err));
    await boss.start();
    await ensureQueues(boss);
    return boss;
  })();
  return globalForBoss.__lgeBoss;
}
