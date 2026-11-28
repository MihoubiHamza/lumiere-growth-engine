// Background worker (pg-boss on the same local PostgreSQL).
// Phase 1 jobs: mark due reminders every minute; clean expired sessions daily.
// No job in this worker sends email or calls an external service.
import "dotenv/config";
import { PgBoss } from "pg-boss";
import { prisma } from "@/lib/db";
import { markDueReminders } from "@/lib/reminders";
import { deleteExpiredSessions, deleteOldLoginAttempts } from "@/lib/auth/sessions";

const REMINDERS = "reminders-due-scan";
const CLEANUP = "auth-cleanup";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const boss = new PgBoss(url);
  boss.on("error", (err) => console.error("[worker] pg-boss error:", err));
  await boss.start();

  await boss.createQueue(REMINDERS);
  await boss.createQueue(CLEANUP);
  await boss.schedule(REMINDERS, "* * * * *");
  await boss.schedule(CLEANUP, "15 3 * * *");

  await boss.work(REMINDERS, async () => {
    const n = await markDueReminders(prisma);
    if (n) console.log(`[worker] ${n} reminder(s) now due`);
  });
  await boss.work(CLEANUP, async () => {
    const s = await deleteExpiredSessions(prisma);
    const a = await deleteOldLoginAttempts(prisma);
    console.log(`[worker] cleanup: ${s} expired session(s), ${a} old login attempt(s)`);
  });

  // Catch up once at start, without waiting for the first cron tick.
  await markDueReminders(prisma);
  console.log("[worker] running. Ctrl+C to stop.");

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
