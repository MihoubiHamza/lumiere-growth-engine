// Background worker (pg-boss on the same local PostgreSQL).
// Jobs: due reminders (every minute), session cleanup (daily), lead discovery
// (collect + enrich) and the mailbox check (every 2 minutes: reads replies and
// bounces). Automatic sending is permanently off (SAFETY.autoSendAllowed) and is
// not scheduled. Nothing here sends email or calls an AI service.
// Real-data discovery jobs only run while the real-data gate is open.
import "dotenv/config";
import { PgBoss } from "pg-boss";
import { prisma } from "@/lib/db";
import { QUEUES, ensureQueues } from "@/lib/queue";
import { markDueReminders } from "@/lib/reminders";
import { deleteExpiredSessions, deleteOldLoginAttempts } from "@/lib/auth/sessions";
import { fixtureProviders, realProviders, type ProviderSet } from "@/lib/discovery/providers";
import { registerDiscoveryWorkers } from "@/lib/discovery/worker";
import { checkMailbox } from "@/lib/mail/inbound";
import { runAutoSend } from "@/lib/outreach/autosend";
import { SAFETY } from "@/lib/safety";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const boss = new PgBoss(url);
  boss.on("error", (err) => console.error("[worker] pg-boss error:", err));
  await boss.start();
  await ensureQueues(boss);

  await boss.schedule(QUEUES.reminders, "* * * * *");
  await boss.schedule(QUEUES.cleanup, "15 3 * * *");
  // The connected mailbox: new replies and bounces every 2 minutes (only while
  // this worker runs; nothing is checked while the computer or worker is off).
  await boss.schedule(QUEUES.mailbox, "*/2 * * * *");
  // Automatic sending is permanently off (SAFETY.autoSendAllowed): never scheduled.
  if (SAFETY.autoSendAllowed) await boss.schedule(QUEUES.autosend, "* * * * *");
  else await boss.unschedule(QUEUES.autosend).catch(() => undefined);

  await boss.work(QUEUES.reminders, async () => {
    const n = await markDueReminders(prisma);
    if (n) console.log(`[worker] ${n} reminder(s) now due`);
  });
  await boss.work(QUEUES.mailbox, async () => {
    const r = await checkMailbox(prisma);
    if (r.status === "error") console.error(`[worker] mailbox check failed: ${r.error}`);
    else if (r.imported || r.bounces) console.log(`[worker] mailbox: ${r.imported} reply(ies), ${r.bounces} bounce(s)`);
  });
  await boss.work(QUEUES.autosend, async () => {
    const r = await runAutoSend(prisma);
    if (r.status === "sent" || r.status === "skipped" || r.status === "error") console.log(`[worker] automatic sending: ${r.status}: ${r.detail}`);
  });
  await boss.work(QUEUES.cleanup, async () => {
    const s = await deleteExpiredSessions(prisma);
    const a = await deleteOldLoginAttempts(prisma);
    console.log(`[worker] cleanup: ${s} expired session(s), ${a} old login attempt(s)`);
  });

  // One provider set per kind, kept for the life of the process (robots.txt
  // cache, per-host politeness). Real providers are only built when needed.
  const fixtures = fixtureProviders();
  let real: ProviderSet | null = null;
  // Tests can shorten the retry delay; normal runs use the defaults in src/lib/queue.ts.
  const retryDelay = Number(process.env.LGE_ENRICH_RETRY_DELAY_SECONDS);
  await registerDiscoveryWorkers(boss, prisma, {
    providersFor: (job) => (job.source === "FIXTURE" ? fixtures : (real ??= realProviders())),
    enrichOverrides: retryDelay > 0 ? { retryDelay, retryBackoff: false } : undefined,
    log: (m) => console.log(m),
  });

  await markDueReminders(prisma);
  console.log("[worker] running (reminders, cleanup, discovery). Ctrl+C to stop.");

  const stop = async () => {
    console.log("[worker] stopping …");
    await boss.stop({ graceful: true, timeout: 10_000 });
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
