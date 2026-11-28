// Re-scores every active lead with the current scorer. Safe to run any time:
// a lead whose inputs haven't changed keeps its score and gets no new entry.
// A changed score adds a qualification record and a "Score changed" timeline
// entry (actor: system).
import "dotenv/config";
import { createPrisma } from "@/lib/db";
import { rescoreLead } from "@/lib/leads/service";

async function main() {
  const prisma = createPrisma();
  try {
    const leads = await prisma.business.findMany({
      where: { archivedAt: null, mergedIntoId: null },
      select: { id: true, score: true },
    });
    let changed = 0;
    for (const lead of leads) {
      const q = await prisma.$transaction((tx) => rescoreLead(tx, lead.id, null));
      if (q.score !== lead.score) changed++;
    }
    console.log(`Checked ${leads.length} lead(s); ${changed} score(s) changed.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
