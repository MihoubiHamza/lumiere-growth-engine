import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { killSwitchEngaged } from "@/lib/outreach/settings";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { CampaignStatusBadge } from "@/components/outreach-badges";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewCampaignForm } from "./new-campaign-form";

export const metadata: Metadata = { title: "Campaigns" };

export default async function CampaignsPage({ searchParams }: PageProps<"/campaigns">) {
  await requireUser();
  const sp = await searchParams;
  const showArchived = sp.archived === "1";
  const [campaigns, killed] = await Promise.all([
    prisma.campaign.findMany({
      where: showArchived ? {} : { status: { not: "ARCHIVED" } },
      orderBy: { updatedAt: "desc" },
      include: { _count: { select: { steps: true, enrollments: true } } },
    }),
    killSwitchEngaged(prisma),
  ]);
  const ids = campaigns.map((c) => c.id);
  const [byDecision, byMessage, byEvent] = await Promise.all([
    prisma.campaignEnrollment.groupBy({ by: ["campaignId", "eligibility"], where: { campaignId: { in: ids } }, _count: { _all: true } }),
    prisma.outreachMessage.groupBy({ by: ["campaignId", "status"], where: { campaignId: { in: ids } }, _count: { _all: true } }),
    prisma.outreachEvent.groupBy({ by: ["campaignId", "type"], where: { campaignId: { in: ids }, type: { in: ["REPLIED", "BOUNCED", "UNSUBSCRIBED"] } }, _count: { _all: true } }),
  ]);
  const n = <T extends { campaignId: string | null; _count: { _all: number } }>(rows: T[], cid: string, pick: (r: T) => boolean) =>
    rows.filter((r) => r.campaignId === cid && pick(r)).reduce((s, r) => s + r._count._all, 0);

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Campaigns"
        description="Plan sequences, choose recipients, and review every message. Demo mode: sending is simulated and manual."
        actions={
          <Link href={showArchived ? "/campaigns" : "/campaigns?archived=1"} className="text-sm underline">
            {showArchived ? "Hide archived" : "Show archived"}
          </Link>
        }
      />
      <div className={`rounded-lg border px-4 py-3 text-sm ${killed ? "border-dashed" : "border-amber-500/40 bg-amber-500/10"}`} role="status">
        {killed ? (
          <>
            <span className="font-medium">Kill switch engaged:</span> nothing can be sent, not even a simulation. Release it in{" "}
            <Link href="/settings#outreach" className="underline">
              Settings → Outreach
            </Link>{" "}
            to try simulated sending.
          </>
        ) : (
          <>
            <span className="font-medium">Kill switch released:</span> approved messages can be sent <em>in simulation</em> (the fake provider). No live email
            provider is connected.
          </>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>All campaigns</CardTitle>
          </CardHeader>
          <CardContent>
            {campaigns.length === 0 ? (
              <p className="text-sm text-muted-foreground">No campaigns yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Campaign</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Recipients</TableHead>
                      <TableHead className="hidden text-right sm:table-cell">Eligible / review / blocked</TableHead>
                      <TableHead className="hidden text-right md:table-cell">Awaiting approval</TableHead>
                      <TableHead className="hidden text-right md:table-cell">Sent (sim.) · replies</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {campaigns.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className="max-w-56">
                          <Link href={`/campaigns/${c.id}`} className="font-medium hover:underline">
                            {c.name}
                          </Link>
                          <p className="text-xs text-muted-foreground">
                            {c._count.steps} step(s) · {c.countryCode} · updated {formatDateTime(c.updatedAt)}
                          </p>
                        </TableCell>
                        <TableCell>
                          <CampaignStatusBadge status={c.status} />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{c._count.enrollments}</TableCell>
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">
                          {n(byDecision, c.id, (r) => r.eligibility === "ELIGIBLE")} / {n(byDecision, c.id, (r) => r.eligibility === "REVIEW_REQUIRED")} /{" "}
                          {n(byDecision, c.id, (r) => r.eligibility === "BLOCKED")}
                        </TableCell>
                        <TableCell className="hidden text-right tabular-nums md:table-cell">{n(byMessage, c.id, (r) => r.status === "DRAFT")}</TableCell>
                        <TableCell className="hidden text-right tabular-nums md:table-cell">
                          {n(byMessage, c.id, (r) => r.status === "SENT")} · {n(byEvent, c.id, (r) => r.type === "REPLIED")}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <p className="mt-3 text-xs text-muted-foreground">Eligibility counts are from enrolment time; each message is checked again before approval and sending.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>New campaign</CardTitle>
            <CardDescription>Nobody is enrolled until you choose recipients.</CardDescription>
          </CardHeader>
          <CardContent>
            <NewCampaignForm />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
