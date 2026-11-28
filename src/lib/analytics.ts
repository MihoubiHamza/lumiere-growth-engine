// Phase 1 dashboard numbers. Everything is computed from the CRM tables;
// outreach metrics (emails, replies, bounces) arrive with Phase 3.
import { DuplicateStatus, PipelineStage, ReminderStatus } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";
import { QUALIFIED_OR_LATER, STAGES } from "@/lib/leads/constants";

const ACTIVE = { archivedAt: null, mergedIntoId: null } as const;

export interface Overview {
  totalLeads: number;
  needsVerification: number;
  qualifiedOrLater: number;
  customersWon: number;
  lost: number;
  suppressed: number;
  averageScore: number | null;
  duplicatesPending: number;
  remindersDue: number;
  byStage: { stage: PipelineStage; label: string; count: number }[];
  scoreBuckets: { bucket: string; count: number }[];
  topCities: { city: string; count: number }[];
  addedPerWeek: { week: string; count: number }[];
  reached: { label: string; count: number; rate: number | null }[];
}

function startOfIsoWeek(d: Date) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = (x.getUTCDay() + 6) % 7; // Monday = 0
  x.setUTCDate(x.getUTCDate() - day);
  return x;
}

export async function getOverview(db: Db, now = new Date()): Promise<Overview> {
  const weeks = 12;
  const since = startOfIsoWeek(new Date(now.getTime() - (weeks - 1) * 7 * 86_400_000));

  const [stageGroups, avg, duplicatesPending, remindersDue, cityGroups, scores, recent, reachedRows] = await Promise.all([
    db.business.groupBy({ by: ["stage"], where: ACTIVE, _count: { _all: true } }),
    db.business.aggregate({ where: { ...ACTIVE, score: { not: null } }, _avg: { score: true } }),
    db.duplicateCandidate.count({ where: { status: DuplicateStatus.PENDING } }),
    db.reminder.count({ where: { status: ReminderStatus.OPEN, dueAt: { lte: now } } }),
    db.business.groupBy({
      by: ["city"],
      where: { ...ACTIVE, city: { not: null } },
      _count: { _all: true },
      orderBy: { _count: { city: "desc" } },
      take: 8,
    }),
    db.business.findMany({ where: { ...ACTIVE, score: { not: null } }, select: { score: true } }),
    db.business.findMany({ where: { ...ACTIVE, discoveredAt: { gte: since } }, select: { discoveredAt: true } }),
    // Leads (active) that ever reached each milestone stage.
    db.stageChange.groupBy({
      by: ["toStage"],
      where: {
        toStage: { in: [PipelineStage.QUALIFIED, PipelineStage.CALL_BOOKED, PipelineStage.PROPOSAL_SENT, PipelineStage.CUSTOMER_WON] },
        business: ACTIVE,
      },
      _count: { businessId: true },
    }),
  ]);

  const count = (s: PipelineStage) => stageGroups.find((g) => g.stage === s)?._count._all ?? 0;
  const totalLeads = stageGroups.reduce((n, g) => n + g._count._all, 0);

  const buckets = ["0–19", "20–39", "40–59", "60–79", "80–100"].map((bucket) => ({ bucket, count: 0 }));
  for (const { score } of scores) buckets[Math.min(4, Math.floor((score ?? 0) / 20))].count++;

  const addedPerWeek: { week: string; count: number }[] = [];
  for (let i = 0; i < weeks; i++) {
    const w = new Date(since.getTime() + i * 7 * 86_400_000);
    addedPerWeek.push({ week: w.toISOString().slice(0, 10), count: 0 });
  }
  for (const { discoveredAt } of recent) {
    const idx = Math.floor((startOfIsoWeek(discoveredAt).getTime() - since.getTime()) / (7 * 86_400_000));
    if (idx >= 0 && idx < weeks) addedPerWeek[idx].count++;
  }

  // Distinct leads per milestone: groupBy counts rows, so a lead moved twice
  // into the same stage would count twice. Dedupe with a second query.
  const milestones = [
    { stage: PipelineStage.QUALIFIED, label: "Reached Qualified" },
    { stage: PipelineStage.CALL_BOOKED, label: "Reached Call booked" },
    { stage: PipelineStage.PROPOSAL_SENT, label: "Reached Proposal sent" },
    { stage: PipelineStage.CUSTOMER_WON, label: "Won" },
  ];
  const reached = await Promise.all(
    milestones.map(async (m) => {
      const hasRows = reachedRows.some((r) => r.toStage === m.stage);
      const n = hasRows
        ? (await db.stageChange.findMany({ where: { toStage: m.stage, business: ACTIVE }, distinct: ["businessId"], select: { businessId: true } })).length
        : 0;
      return { label: m.label, count: n, rate: totalLeads ? n / totalLeads : null };
    }),
  );

  return {
    totalLeads,
    needsVerification: count(PipelineStage.NEEDS_VERIFICATION),
    qualifiedOrLater: QUALIFIED_OR_LATER.reduce((n, s) => n + count(s), 0),
    customersWon: count(PipelineStage.CUSTOMER_WON),
    lost: count(PipelineStage.LOST),
    suppressed: count(PipelineStage.SUPPRESSED),
    averageScore: avg._avg.score == null ? null : Math.round(avg._avg.score),
    duplicatesPending,
    remindersDue,
    byStage: STAGES.map((s) => ({ stage: s.value, label: s.label, count: count(s.value) })),
    scoreBuckets: buckets,
    topCities: cityGroups.map((g) => ({ city: g.city as string, count: g._count._all })),
    addedPerWeek,
    reached,
  };
}

export async function recentActivity(db: Db, take = 12) {
  return db.activity.findMany({
    orderBy: { createdAt: "desc" },
    take,
    include: { business: { select: { id: true, name: true } }, actor: { select: { name: true } } },
  });
}

export async function upcomingReminders(db: Db, take = 8) {
  return db.reminder.findMany({
    where: { status: ReminderStatus.OPEN },
    orderBy: { dueAt: "asc" },
    take,
    include: { business: { select: { id: true, name: true } } },
  });
}
