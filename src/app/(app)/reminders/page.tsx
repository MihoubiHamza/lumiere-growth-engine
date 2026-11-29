import type { Metadata } from "next";
import Link from "next/link";
import { ReminderStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { formatDateTime, toLocalInputValue } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { ActionForm } from "@/components/action-form";
import { NativeSelect, SubmitButton } from "@/components/forms";
import { PriorityBadge } from "@/components/inbox-badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { resolveReminderAction } from "../leads/actions";
import { updateTaskAction } from "../inbox/actions";

export const metadata: Metadata = { title: "Tasks" };

const PRIORITY_ORDER = { HIGH: 0, NORMAL: 1, LOW: 2 } as const;

export default async function TasksPage() {
  await requireUser();
  const now = new Date();
  const endOfWeek = new Date(now.getTime() + 7 * 86_400_000);
  const include = { business: { select: { id: true, name: true } }, conversation: { select: { id: true, email: true } } } as const;
  const [open, recent] = await Promise.all([
    prisma.reminder.findMany({ where: { status: ReminderStatus.OPEN }, orderBy: { dueAt: "asc" }, include, take: 500 }),
    prisma.reminder.findMany({ where: { status: { not: ReminderStatus.OPEN } }, orderBy: { completedAt: "desc" }, include, take: 30 }),
  ]);
  const byPriority = (a: (typeof open)[number], b: (typeof open)[number]) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.dueAt.getTime() - b.dueAt.getTime();
  const groups = [
    { title: "Overdue", items: open.filter((r) => r.dueAt <= now).sort(byPriority) },
    { title: "Next 7 days", items: open.filter((r) => r.dueAt > now && r.dueAt <= endOfWeek).sort(byPriority) },
    { title: "Later", items: open.filter((r) => r.dueAt > endOfWeek).sort(byPriority) },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Tasks"
        description="Follow-ups on leads and inbox conversations. Times are UK time. Tasks are only created by you; nothing is ever sent or scheduled automatically."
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
              <ul className="divide-y text-sm" aria-label={`${g.title} tasks`}>
                {g.items.map((r) => (
                  <li key={r.id} className="grid gap-2 py-2.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          <PriorityBadge priority={r.priority} /> {r.title}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <Link href={`/leads/${r.business.id}`} className="hover:underline">
                            {r.business.name}
                          </Link>
                          {r.conversation ? (
                            <>
                              {" "}
                              ·{" "}
                              <Link href={`/inbox/${r.conversation.id}`} className="hover:underline">
                                conversation with {r.conversation.email}
                              </Link>
                            </>
                          ) : null}{" "}
                          · <span className={g.title === "Overdue" ? "font-medium text-destructive" : ""}>due {formatDateTime(r.dueAt)}</span> · created {formatDateTime(r.createdAt)}
                        </p>
                        {r.notes ? <p className="text-xs whitespace-pre-wrap">{r.notes}</p> : null}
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
                    </div>
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground">Edit</summary>
                      <ActionForm action={updateTaskAction} className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_12rem_8rem_auto]">
                        <input type="hidden" name="taskId" value={r.id} />
                        <input type="hidden" name="notes" value={r.notes ?? ""} />
                        <Input name="title" defaultValue={r.title} aria-label={`Title of ${r.title}`} required maxLength={200} />
                        <Input name="dueAt" type="datetime-local" defaultValue={toLocalInputValue(r.dueAt)} aria-label="Due (UK time)" required />
                        <NativeSelect name="priority" defaultValue={r.priority} aria-label="Priority">
                          <option value="HIGH">High</option>
                          <option value="NORMAL">Normal</option>
                          <option value="LOW">Low</option>
                        </NativeSelect>
                        <SubmitButton size="sm" variant="outline">
                          Save
                        </SubmitButton>
                      </ActionForm>
                    </details>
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
            <CardTitle>Completed and cancelled</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm text-muted-foreground">
              {recent.map((r) => (
                <li key={r.id} className="py-2">
                  <span className="line-through">{r.title}</span> · {r.business.name} · {r.status === "DONE" ? "completed" : "cancelled"} {formatDateTime(r.completedAt)}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
