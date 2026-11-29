import { ActivityType, ReminderStatus, type TaskPriority } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";

export async function createReminder(
  db: Db,
  args: { businessId: string; title: string; dueAt: Date; notes?: string; priority?: TaskPriority; conversationId?: string | null; actorId: string },
) {
  return db.$transaction(async (tx) => {
    const r = await tx.reminder.create({
      data: {
        businessId: args.businessId,
        title: args.title,
        dueAt: args.dueAt,
        notes: args.notes ?? null,
        priority: args.priority ?? "NORMAL",
        conversationId: args.conversationId ?? null,
        createdById: args.actorId,
      },
    });
    await tx.activity.create({
      data: {
        businessId: args.businessId,
        type: ActivityType.REMINDER_CREATED,
        summary: `Reminder set: ${args.title}`,
        data: { reminderId: r.id, dueAt: args.dueAt.toISOString() },
        actorId: args.actorId,
      },
    });
    await audit(tx, { actorId: args.actorId, action: "reminder.create", entityType: "Reminder", entityId: r.id });
    return r;
  });
}

export async function resolveReminder(db: Db, id: string, outcome: "DONE" | "CANCELLED", actorId: string) {
  return db.$transaction(async (tx) => {
    const r = await tx.reminder.update({
      where: { id, status: ReminderStatus.OPEN },
      data: { status: outcome, completedAt: new Date() },
    });
    await tx.activity.create({
      data: {
        businessId: r.businessId,
        type: outcome === "DONE" ? ActivityType.REMINDER_COMPLETED : ActivityType.REMINDER_CANCELLED,
        summary: `${outcome === "DONE" ? "Done" : "Cancelled"}: ${r.title}`,
        data: { reminderId: r.id },
        actorId,
      },
    });
    await audit(tx, { actorId, action: `reminder.${outcome.toLowerCase()}`, entityType: "Reminder", entityId: r.id });
    return r;
  });
}

/**
 * Background job: marks open reminders whose time has come, and writes a
 * "reminder due" entry on the lead's timeline once per reminder. Idempotent.
 */
export async function markDueReminders(db: Db, now = new Date()) {
  const due = await db.reminder.findMany({
    where: { status: ReminderStatus.OPEN, dueAt: { lte: now }, dueNotifiedAt: null },
    select: { id: true },
    take: 500,
  });
  let marked = 0;
  for (const { id } of due) {
    await db.$transaction(async (tx) => {
      // Conditional update: only one worker can claim a reminder.
      const claim = await tx.reminder.updateMany({ where: { id, dueNotifiedAt: null }, data: { dueNotifiedAt: now } });
      if (claim.count === 0) return;
      const r = await tx.reminder.findUniqueOrThrow({ where: { id } });
      await tx.activity.create({
        data: { businessId: r.businessId, type: ActivityType.REMINDER_DUE, summary: `Reminder due: ${r.title}`, data: { reminderId: r.id } },
      });
      marked++;
    });
  }
  return marked;
}
