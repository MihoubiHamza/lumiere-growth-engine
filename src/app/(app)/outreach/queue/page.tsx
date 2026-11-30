import type { Metadata } from "next";
import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { hasBlockingWarning } from "@/lib/outreach/messages";
import type { MessageWarning } from "@/lib/outreach/personalize";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { MessageStatusBadge } from "@/components/outreach-badges";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { AutoSendPanel } from "../autosend-panel";

export const metadata: Metadata = { title: "Approval queue" };

const VIEWS = {
  review: { label: "Awaiting approval", where: { status: "DRAFT" } },
  approved: { label: "Approved, not sent", where: { status: "APPROVED" } },
  rejected: { label: "Rejected", where: { status: "REJECTED" } },
  sent: { label: "Sent (simulated)", where: { status: "SENT" } },
  failed: { label: "Failed", where: { status: "FAILED" } },
  cancelled: { label: "Cancelled", where: { status: "CANCELLED" } },
} satisfies Record<string, { label: string; where: Prisma.OutreachMessageWhereInput }>;
type View = keyof typeof VIEWS;

export default async function QueuePage({ searchParams }: PageProps<"/outreach/queue">) {
  await requireUser();
  const sp = await searchParams;
  const view: View = typeof sp.view === "string" && sp.view in VIEWS ? (sp.view as View) : "review";
  const [messages, counts] = await Promise.all([
    prisma.outreachMessage.findMany({
      where: VIEWS[view].where,
      orderBy: [{ scheduledFor: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
      include: { campaign: { select: { name: true, status: true } }, step: { select: { position: true, name: true } } },
      take: 300,
    }),
    prisma.outreachMessage.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const names = await prisma.business.findMany({ where: { id: { in: messages.map((m) => m.businessId) } }, select: { id: true, name: true } });
  const count = (v: View) => counts.find((c) => c.status === VIEWS[v].where.status)?._count._all ?? 0;

  return (
    <div className="grid gap-6">
      <PageHeader title="Approval queue" description="Every message is reviewed by you. Generating a draft never approves it." />
      <AutoSendPanel />
      <nav className="flex flex-wrap gap-1" aria-label="Filter">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link
            key={v}
            href={`/outreach/queue?view=${v}`}
            aria-current={view === v ? "page" : undefined}
            className={cn("rounded-full border px-2.5 py-1 text-xs hover:bg-muted", view === v && "bg-muted font-medium")}
          >
            {VIEWS[v].label} ({count(v)})
          </Link>
        ))}
      </nav>
      {messages.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">Nothing here.</CardContent>
        </Card>
      ) : (
        <ul className="grid gap-2">
          {messages.map((m) => {
            const warnings = (m.warnings ?? []) as unknown as MessageWarning[];
            const blocking = hasBlockingWarning(warnings);
            const checks = warnings.filter((w) => w.severity === "warn").length;
            return (
              <li key={m.id}>
                <Link href={`/outreach/messages/${m.id}`} className="block rounded-lg border p-3 text-sm hover:bg-muted/40">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{names.find((n) => n.id === m.businessId)?.name}</span>
                    <span className="flex items-center gap-2 text-xs">
                      {blocking ? <span className="text-destructive">has blocking problems</span> : null}
                      {checks ? <span className="text-amber-700 dark:text-amber-300">{checks} statement(s) to check</span> : null}
                      <MessageStatusBadge status={m.status} simulated={m.simulated} />
                    </span>
                  </div>
                  <p className="mt-0.5 truncate">{m.subject}</p>
                  <p className="text-xs text-muted-foreground">
                    {m.campaign.name} · step {m.step.position} ({m.step.name}) · to {m.toEmail || "no email"}
                    {m.scheduledFor ? ` · due ${formatDateTime(m.scheduledFor)}` : ""}
                    {m.campaign.status !== "ACTIVE" ? ` · campaign ${m.campaign.status.toLowerCase().replace(/_/g, " ")}` : ""}
                  </p>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
