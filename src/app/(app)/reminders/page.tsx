import type { Metadata } from "next";
import Link from "next/link";
import { ReminderStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { resolveReminderAction } from "../leads/actions";

export const metadata: Metadata = { title: "Reminders" };

export default async function RemindersPage() {
  await requireUser();
  const now = new Date();
  const endOfWeek = new Date(now.getTime() + 7 * 86_400_000);
  const [open, recent] = await Promise.all([
    prisma.reminder.findMany({
      where: { status: ReminderStatus.OPEN },
      orderBy: { dueAt: "asc" },
      include: { business: { select: { id: true, name: true } } },
      take: 500,
    }),
    prisma.reminder.findMany({
      where: { status: { not: ReminderStatus.OPEN } },
      orderBy: { completedAt: "desc" },
      include: { business: { select: { id: true, name: true } } },
      take: 20,
    }),
  ]);
  const groups = [
    { title: "Overdue", items: open.filter((r) => r.dueAt <= now) },
    { title: "Next 7 days", items: open.filter((r) => r.dueAt > now && r.dueAt <= endOfWeek) },
    { title: "Later", items: open.filter((r) => r.dueAt > endOfWeek) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Reminders"
        description="Follow-ups you set on leads. Times are UK time. The background worker adds a 'reminder due' entry to the lead's timeline when one comes due."
      />
      {groups.map((g) => (
        <Card key={g.title}>
          <CardHeader>
            <CardTitle>
              {g.title} <span className="text-muted-foreground tabular-nums">({g.items.length})</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {g.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing here.</p>
            ) : (
              <ul className="divide-y text-sm">
                {g.items.map((r) => (
                  <li key={r.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-medium">{r.title}</p>
                      <p className="text-xs text-muted-foreground">
                        <Link href={`/leads/${r.business.id}`} className="hover:underline">
                          {r.business.name}
                        </Link>{" "}
                        · <span className={g.title === "Overdue" ? "font-medium text-destructive" : ""}>{formatDateTime(r.dueAt)}</span>
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <form action={resolveReminderAction}>
                        <input type="hidden" name="reminderId" value={r.id} />
                        <input type="hidden" name="outcome" value="DONE" />
                        <Button type="submit" size="sm">
                          Done
                        </Button>
                      </form>
                      <form action={resolveReminderAction}>
                        <input type="hidden" name="reminderId" value={r.id} />
                        <input type="hidden" name="outcome" value="CANCELLED" />
                        <Button type="submit" size="sm" variant="ghost">
                          Cancel
                        </Button>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ))}
      {recent.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Recently closed</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm text-muted-foreground">
              {recent.map((r) => (
                <li key={r.id} className="py-2">
                  <span className="line-through">{r.title}</span> · {r.business.name} · {r.status.toLowerCase()} {formatDateTime(r.completedAt)}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
