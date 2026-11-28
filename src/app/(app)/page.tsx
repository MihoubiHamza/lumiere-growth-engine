import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { getOverview, recentActivity, upcomingReminders } from "@/lib/analytics";
import { formatDateTime, formatPercent } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { HorizontalBars, VerticalBars } from "./overview-charts";

export const metadata: Metadata = { title: "Overview" };

function Stat({ label, value, href, hint }: { label: string; value: React.ReactNode; href?: string; hint?: string }) {
  const body = (
    <Card className="h-full transition-colors hover:bg-muted/40">
      <CardContent className="grid gap-1">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </CardContent>
    </Card>
  );
  return href ? (
    <Link href={href} className="block rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
      {body}
    </Link>
  ) : (
    body
  );
}

export default async function OverviewPage() {
  await requireUser();
  const [o, activity, reminders] = await Promise.all([getOverview(prisma), recentActivity(prisma), upcomingReminders(prisma)]);
  const now = new Date();
  const pipeline = o.byStage.filter((s) => s.count > 0).map((s) => ({ stage: s.label, count: s.count }));

  return (
    <div className="grid gap-6">
      <PageHeader title="Overview" description="CRM numbers from fictional sample data. Email, reply and revenue metrics arrive with outreach (Phase 3) and payments (Phase 5)." />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Total leads" value={o.totalLeads} href="/leads" />
        <Stat label="Awaiting verification" value={o.needsVerification} href="/leads?stage=NEEDS_VERIFICATION" />
        <Stat label="Qualified or further" value={o.qualifiedOrLater} href="/pipeline" />
        <Stat label="Customers won" value={o.customersWon} href="/leads?stage=CUSTOMER_WON" />
        <Stat label="Average score" value={o.averageScore ?? "—"} hint="Sales fit, not eligibility" />
        <Stat label="Possible duplicates" value={o.duplicatesPending} href="/duplicates" />
        <Stat label="Reminders due" value={o.remindersDue} href="/reminders" />
        <Stat label="Lost / suppressed" value={`${o.lost} / ${o.suppressed}`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Pipeline</CardTitle>
            <CardDescription>Active leads per stage (empty stages hidden).</CardDescription>
          </CardHeader>
          <CardContent>
            {pipeline.length ? <HorizontalBars data={pipeline} x="stage" y="count" label="Leads per pipeline stage" /> : <p className="text-sm text-muted-foreground">No leads yet.</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Leads discovered per week</CardTitle>
            <CardDescription>Last 12 weeks, by discovery date.</CardDescription>
          </CardHeader>
          <CardContent>
            <VerticalBars data={o.addedPerWeek.map((w) => ({ week: w.week.slice(5), count: w.count }))} x="week" y="count" label="Leads discovered per week" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Score distribution</CardTitle>
          </CardHeader>
          <CardContent>
            <VerticalBars data={o.scoreBuckets} x="bucket" y="count" label="Lead score distribution" height={200} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Conversion</CardTitle>
            <CardDescription>Share of active leads that ever reached each milestone.</CardDescription>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm">
              <tbody>
                {o.reached.map((r) => (
                  <tr key={r.label} className="border-b last:border-0">
                    <td className="py-2">{r.label}</td>
                    <td className="py-2 text-right tabular-nums">{r.count}</td>
                    <td className="w-20 py-2 text-right text-muted-foreground tabular-nums">{formatPercent(r.rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {o.topCities.length ? (
              <div className="mt-4">
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">Top cities</h3>
                <div className="flex flex-wrap gap-1.5">
                  {o.topCities.map((c) => (
                    <Link key={c.city} href={`/leads?city=${encodeURIComponent(c.city)}`} className="rounded-full border px-2 py-0.5 text-xs hover:bg-muted">
                      {c.city} · {c.count}
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Upcoming reminders</CardTitle>
          </CardHeader>
          <CardContent>
            {reminders.length ? (
              <ul className="divide-y text-sm">
                {reminders.map((r) => (
                  <li key={r.id} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate">{r.title}</p>
                      <Link href={`/leads/${r.business.id}`} className="text-xs text-muted-foreground hover:underline">
                        {r.business.name}
                      </Link>
                    </div>
                    <span className={r.dueAt <= now ? "shrink-0 text-xs font-medium text-destructive" : "shrink-0 text-xs text-muted-foreground"}>
                      {formatDateTime(r.dueAt)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No open reminders.</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {activity.map((a) => (
                <li key={a.id} className="py-2">
                  <p>
                    <Link href={`/leads/${a.business.id}`} className="font-medium hover:underline">
                      {a.business.name}
                    </Link>{" "}
                    <span className="text-muted-foreground">· {a.summary}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">{formatDateTime(a.createdAt)}</p>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
