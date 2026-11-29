import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { formatDateTime } from "@/lib/format";
import { recentTouchpoints } from "@/lib/touchpoints/service";
import { CHANNEL_LABEL, CHANNELS, MEDIUM_LABEL, OBJECTION_LABEL, OUTCOME_LABEL, OUTCOMES, tally, type Channel, type TouchpointData } from "@/lib/touchpoints/rules";
import { PageHeader } from "@/components/badges";
import { NativeSelect } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = { title: "Calls & visits" };

const PERIODS = { "30": "Last 30 days", "90": "Last 90 days", "365": "Last 12 months" } as const;

export default async function CallsPage({ searchParams }: PageProps<"/calls">) {
  await requireUser();
  const sp = await searchParams;
  const period = typeof sp.period === "string" && sp.period in PERIODS ? (sp.period as keyof typeof PERIODS) : "90";
  const channel = typeof sp.channel === "string" && (CHANNELS as readonly string[]).includes(sp.channel) ? (sp.channel as Channel) : undefined;
  const rows = await recentTouchpoints(prisma, { sinceDays: Number(period), channel });
  const t = tally(rows);
  const maxObjection = Math.max(1, ...t.objectionRanking.map((o) => o.count));

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Calls & visits"
        description="Contact made outside the app, logged by hand: calls, visits and one-to-one messages. Fictional and test records only until the legal questions are answered. Nothing here dials or sends anything."
      />
      <form className="flex flex-wrap items-end gap-2" action="/calls">
        <NativeSelect name="period" defaultValue={period} aria-label="Period" className="max-w-44">
          {Object.entries(PERIODS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="channel" defaultValue={channel ?? ""} aria-label="Channel" className="max-w-52">
          <option value="">All channels</option>
          {CHANNELS.map((c) => (
            <option key={c} value={c}>
              {CHANNEL_LABEL[c]}
            </option>
          ))}
        </NativeSelect>
        <Button type="submit" variant="outline" size="sm">
          Apply
        </Button>
      </form>

      <div className="grid gap-4 sm:grid-cols-4">
        {[
          { label: "Logged", value: t.total },
          ...CHANNELS.map((c) => ({ label: CHANNEL_LABEL[c], value: t.byChannel[c] })),
        ].map((s) => (
          <Card key={s.label}>
            <CardContent className="grid gap-1 py-4">
              <span className="text-xs text-muted-foreground">{s.label}</span>
              <span className="text-2xl font-semibold tabular-nums">{s.value}</span>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Objections</CardTitle>
            <CardDescription>
              {t.withObjection} of {t.total} contacts raised at least one objection.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {t.objectionRanking.length === 0 ? (
              <p className="text-sm text-muted-foreground">No objections recorded yet.</p>
            ) : (
              <ul className="grid gap-2 text-sm" aria-label="Objection statistics">
                {t.objectionRanking.map((o) => (
                  <li key={o.objection} className="grid gap-1">
                    <div className="flex justify-between gap-2">
                      <span>{OBJECTION_LABEL[o.objection]}</span>
                      <span className="tabular-nums text-muted-foreground">{o.count}</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-muted">
                      <div className="h-1.5 rounded-full bg-primary" style={{ width: `${(o.count / maxObjection) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Outcomes</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm" aria-label="Outcome statistics">
              {OUTCOMES.map((o) => (
                <li key={o} className="flex justify-between gap-2">
                  <span>{OUTCOME_LABEL[o]}</span>
                  <span className="tabular-nums text-muted-foreground">{t.byOutcome[o]}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent</CardTitle>
          <CardDescription>Newest logged first; the period counts by when it was logged. Log new contact from the lead&apos;s page.</CardDescription>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing logged in this period.</p>
          ) : (
            <ul className="divide-y text-sm" aria-label="Recent calls and visits">
              {rows.map((r) => {
                const d = r.data as unknown as TouchpointData;
                return (
                  <li key={r.id} className="grid gap-1 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/leads/${r.business.id}`} className="font-medium hover:underline">
                        {r.business.name}
                      </Link>
                      <span className="rounded border px-1.5 text-[11px]">{d.channel === "MESSAGE" && d.medium ? MEDIUM_LABEL[d.medium] : CHANNEL_LABEL[d.channel]}</span>
                      <span className="text-xs text-muted-foreground">{d.direction === "INBOUND" ? "they contacted us" : "we contacted them"}</span>
                      <span className="text-xs">{OUTCOME_LABEL[d.outcome]}</span>
                      {d.screening?.declared ? (
                        <span className="text-xs text-muted-foreground" title="The owner declared checking both registers. The app can't verify it.">
                          TPS/CTPS check declared (not verified)
                        </span>
                      ) : null}
                      {d.recordedWhileBlocked ? <span className="rounded border border-amber-500/50 px-1.5 text-[11px] text-amber-700 dark:text-amber-300">Recorded while blocked</span> : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Happened {formatDateTime(d.occurredAt ? new Date(d.occurredAt) : r.createdAt)} · logged {formatDateTime(d.loggedAt ? new Date(d.loggedAt) : r.createdAt)}
                      {d.contactValue ? ` · ${d.contactValue}` : ""}
                      {d.contactName ? ` · ${d.contactName}` : ""}
                      {r.actor ? ` · logged by ${r.actor.name}` : ""}
                    </p>
                    {d.objections?.length ? <p className="text-xs">Objections: {d.objections.map((o) => OBJECTION_LABEL[o]).join(", ")}</p> : null}
                    {d.direction === "INBOUND" && d.inbound?.how ? <p className="text-xs">How they got in touch: {d.inbound.how}</p> : null}
                    {d.quote ? <p className="text-xs italic">&ldquo;{d.quote}&rdquo;</p> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
