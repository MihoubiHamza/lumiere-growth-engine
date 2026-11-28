import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ExternalLinkIcon } from "lucide-react";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { jobStats, ACTIVE_STATUSES } from "@/lib/discovery/pipeline";
import { OSM_ATTRIBUTION, type FieldMap } from "@/lib/discovery/types";
import type { CandidateDuplicate } from "@/lib/discovery/analysis";
import type { ScoreFactor } from "@/lib/leads/scoring";
import { CATEGORY_LABEL } from "@/lib/leads/constants";
import { formatDateTime } from "@/lib/format";
import { ScoreBadge } from "@/components/badges";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { attachAction, bulkReviewAction, cancelJobAction, importApprovedAction, pauseJobAction, resumeJobAction } from "../actions";
import { AutoRefresh, JobStatusBadge } from "../status";

export const metadata: Metadata = { title: "Discovery job" };

const VIEWS = {
  all: { label: "All", where: {} },
  review: { label: "Needs review", where: { NOT: { reviewReasons: { isEmpty: true } } } },
  duplicates: { label: "Possible duplicates", where: { NOT: { duplicates: { equals: [] } } } },
  enriched: { label: "Enriched", where: { enrichmentStatus: { in: ["DONE", "PARTIAL"] } } },
  failed: { label: "Enrichment failed", where: { enrichmentStatus: { in: ["FAILED", "BLOCKED_BY_ROBOTS"] } } },
  approved: { label: "Approved", where: { review: "APPROVED" } },
  imported: { label: "Imported", where: { review: { in: ["IMPORTED", "ATTACHED"] } } },
  rejected: { label: "Rejected", where: { review: "REJECTED" } },
} satisfies Record<string, { label: string; where: Prisma.DiscoveredBusinessWhereInput }>;
type View = keyof typeof VIEWS;

const ENRICH_LABEL: Record<string, string> = {
  NOT_NEEDED: "No website to read",
  PENDING: "Waiting",
  RUNNING: "Reading website…",
  DONE: "Website read",
  PARTIAL: "Partly read",
  FAILED: "Website failed",
  BLOCKED_BY_ROBOTS: "Blocked by robots.txt",
  SKIPPED: "Skipped",
};

const CH_LABEL: Record<string, string> = {
  NOT_CHECKED: "Not checked",
  NO_RELIABLE_MATCH: "No reliable match",
  POSSIBLE_MATCH: "Possible match (verify)",
  MATCHED_BY_WEBSITE_NUMBER: "Matched by number on website",
};

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <Card>
      <CardContent className="grid gap-0.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
      </CardContent>
    </Card>
  );
}

export default async function JobPage({ params, searchParams }: PageProps<"/find/[jobId]">) {
  await requireUser();
  const { jobId } = await params;
  const sp = await searchParams;
  const view: View = typeof sp.view === "string" && sp.view in VIEWS ? (sp.view as View) : "all";
  const job = await prisma.discoveryJob.findUnique({ where: { id: jobId } });
  if (!job) notFound();
  const [stats, candidates] = await Promise.all([
    jobStats(prisma, jobId),
    prisma.discoveredBusiness.findMany({
      where: { jobId, ...VIEWS[view].where },
      orderBy: [{ score: { sort: "desc", nulls: "last" } }, { name: "asc" }],
      take: 500,
    }),
  ]);
  const active = (ACTIVE_STATUSES as readonly string[]).includes(job.status) && job.status !== "PAUSED";
  const total = stats.discovered;
  const processed = total - stats.pendingEnrichment;
  const pct = total ? Math.round((processed / total) * 100) : job.status === "COMPLETED" ? 100 : 0;

  return (
    <div className="grid gap-6">
      <AutoRefresh active={active} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="mb-1 text-xs text-muted-foreground">
            <Link href="/find" className="hover:underline">
              Find Leads
            </Link>{" "}
            / {job.source === "FIXTURE" ? "Fictional demo data" : `Real · ${job.extractFile}`}
          </div>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            {job.area}
            {job.radiusKm ? ` · ${job.radiusKm} km` : ""} <JobStatusBadge status={job.status} />
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {job.categories.map((c) => CATEGORY_LABEL[c]).join(", ")} · up to {job.maxResults} · started {formatDateTime(job.startedAt ?? job.createdAt)}
            {job.finishedAt ? ` · finished ${formatDateTime(job.finishedAt)}` : ""}
          </p>
          {job.error ? <p className="mt-1 text-sm text-destructive">{job.error}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {["QUEUED", "COLLECTING", "ENRICHING"].includes(job.status) ? (
            <form action={pauseJobAction}>
              <input type="hidden" name="jobId" value={job.id} />
              <Button type="submit" variant="outline">
                Pause
              </Button>
            </form>
          ) : null}
          {job.status === "PAUSED" ? (
            <form action={resumeJobAction}>
              <input type="hidden" name="jobId" value={job.id} />
              <Button type="submit">Resume</Button>
            </form>
          ) : null}
          {(ACTIVE_STATUSES as readonly string[]).includes(job.status) ? (
            <form action={cancelJobAction}>
              <input type="hidden" name="jobId" value={job.id} />
              <Button type="submit" variant="destructive">
                Cancel job
              </Button>
            </form>
          ) : null}
        </div>
      </div>

      <div>
        <div className="mb-1 flex justify-between text-xs text-muted-foreground">
          <span>
            {job.status === "COLLECTING" || job.status === "QUEUED"
              ? "Reading the data source…"
              : `${processed} of ${total} processed${stats.pendingEnrichment ? ` · ${stats.pendingEnrichment} waiting` : ""}`}
          </span>
          <span className="tabular-nums">{pct}%</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Job progress">
          <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Businesses discovered" value={stats.discovered} />
        <Stat label="With a website" value={stats.withWebsite} />
        <Stat label="With a public email" value={stats.withEmail} />
        <Stat label="Possible duplicates" value={stats.possibleDuplicates} />
        <Stat label="Successfully enriched" value={stats.enriched} hint={stats.enrichmentFailed ? `${stats.enrichmentFailed} failed or blocked` : undefined} />
        <Stat label="Need manual review" value={stats.needsReview} hint={`${stats.approved} approved · ${stats.imported} imported`} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex flex-wrap gap-1" aria-label="Filter">
          {(Object.keys(VIEWS) as View[]).map((k) => (
            <Link
              key={k}
              href={`/find/${job.id}${k === "all" ? "" : `?view=${k}`}`}
              aria-current={view === k ? "page" : undefined}
              className={cn("rounded-full border px-2.5 py-1 text-xs hover:bg-muted", view === k && "bg-muted font-medium")}
            >
              {VIEWS[k].label}
            </Link>
          ))}
        </nav>
        <form id="bulk" action={bulkReviewAction} className="flex flex-wrap gap-2">
          <input type="hidden" name="jobId" value={job.id} />
          <Button type="submit" name="decision" value="APPROVED" size="sm" variant="outline">
            Approve selected
          </Button>
          <Button type="submit" name="decision" value="REJECTED" size="sm" variant="outline">
            Reject selected
          </Button>
          <Button type="submit" name="decision" value="IMPORT" size="sm" variant="outline">
            Import selected
          </Button>
        </form>
        <form action={importApprovedAction}>
          <input type="hidden" name="jobId" value={job.id} />
          <Button type="submit" size="sm" disabled={stats.approved === 0}>
            Import {stats.approved} approved
          </Button>
        </form>
      </div>

      {candidates.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {total === 0 && active ? "Collecting… results appear here as soon as they are found." : "Nothing in this view."}
          </CardContent>
        </Card>
      ) : (
        <ul className="grid gap-3">
          {candidates.map((c) => {
            const dups = (c.duplicates ?? []) as unknown as CandidateDuplicate[];
            const factors = (c.scoreFactors ?? []) as unknown as ScoreFactor[];
            const fields = c.fields as unknown as FieldMap;
            const ch = c.chData as { reasons?: string[]; sourceUrl?: string | null } | null;
            const done = c.review === "IMPORTED" || c.review === "ATTACHED";
            return (
              <li key={c.id}>
                <Card className={cn(c.review === "REJECTED" && "opacity-60")}>
                  <CardContent className="grid gap-3">
                    <div className="flex items-start gap-3">
                      {!done ? (
                        <input
                          type="checkbox"
                          name="ids"
                          value={c.id}
                          form="bulk"
                          aria-label={`Select ${c.name}`}
                          className="mt-1 size-4 shrink-0 accent-primary"
                        />
                      ) : null}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium break-words">{c.name}</span>
                          <ScoreBadge score={c.score} />
                          <span className="text-xs text-muted-foreground">{CATEGORY_LABEL[c.category]}</span>
                          <span className="rounded border px-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                            {c.review === "PENDING" ? "Not reviewed" : c.review.toLowerCase()}
                          </span>
                          {c.importedBusinessId ? (
                            <Link href={`/leads/${c.importedBusinessId}`} className="text-xs underline">
                              Open lead
                            </Link>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {[c.addressLine, c.city, c.postcode].filter(Boolean).join(", ") || "No address"} · {c.categoryReason}
                        </p>
                        <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
                          <div className="min-w-0 truncate">
                            <dt className="inline text-muted-foreground">Website: </dt>
                            <dd className="inline">{c.websiteUrl ? c.websiteDomain : "—"}</dd>
                          </div>
                          <div className="min-w-0 truncate">
                            <dt className="inline text-muted-foreground">Email: </dt>
                            <dd className="inline">{c.email ?? "—"}</dd>
                          </div>
                          <div>
                            <dt className="inline text-muted-foreground">Phone: </dt>
                            <dd className="inline">{c.phone ?? "—"}</dd>
                          </div>
                          <div>
                            <dt className="inline text-muted-foreground">Booking: </dt>
                            <dd className="inline">{c.bookingPlatform ?? "—"}</dd>
                          </div>
                          <div>
                            <dt className="inline text-muted-foreground">Website read: </dt>
                            <dd className="inline">{ENRICH_LABEL[c.enrichmentStatus]}</dd>
                          </div>
                          <div>
                            <dt className="inline text-muted-foreground">Companies House: </dt>
                            <dd className="inline">{CH_LABEL[c.chMatch]}</dd>
                          </div>
                        </dl>
                        {c.reviewReasons.length ? (
                          <ul className="mt-2 flex flex-wrap gap-1.5">
                            {c.reviewReasons.map((r) => (
                              <li key={r} className="rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-800 dark:text-amber-200">
                                {r}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {dups.length && !done ? (
                          <div className="mt-2 grid gap-1.5 text-xs">
                            {dups.map((d, i) => (
                              <div key={i} className="flex flex-wrap items-center gap-2">
                                <span>
                                  {d.score}% like {d.kind === "crm" ? "CRM lead" : "another result"} &ldquo;{d.name}&rdquo; ({d.reasons.join("; ")})
                                </span>
                                {d.kind === "crm" && d.businessId ? (
                                  <form action={attachAction}>
                                    <input type="hidden" name="candidateId" value={c.id} />
                                    <input type="hidden" name="businessId" value={d.businessId} />
                                    <Button type="submit" size="xs" variant="outline">
                                      Attach to this lead
                                    </Button>
                                  </form>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        ) : null}
                        <details className="mt-2 text-xs">
                          <summary className="cursor-pointer text-muted-foreground">Score factors and sources</summary>
                          <div className="mt-2 grid gap-3 md:grid-cols-2">
                            <table className="w-full">
                              <tbody>
                                {factors.map((f) => (
                                  <tr key={f.name} className="border-b last:border-0">
                                    <td className="py-1 pr-2">{f.name}</td>
                                    <td className="py-1 pr-2 text-right tabular-nums">
                                      {f.points}/{f.max}
                                    </td>
                                    <td className="py-1 text-muted-foreground">{f.evidence}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                            <ul className="grid gap-1">
                              <li>
                                <a href={c.sourceUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline">
                                  {c.sourceRef} <ExternalLinkIcon className="size-3" />
                                </a>{" "}
                                · {c.licence} · found {formatDateTime(c.discoveredAt)}
                                {c.sourceLastEdited ? ` · OSM edited ${formatDateTime(c.sourceLastEdited)}` : ""}
                              </li>
                              {Object.entries(fields).flatMap(([field, list]) =>
                                list.map((f, i) => (
                                  <li key={`${field}-${i}`} className="break-words">
                                    <span className="font-medium">{field}</span>: {f.value}{" "}
                                    <span className="text-muted-foreground">
                                      · {f.method} · {f.sourceUrl.replace(/^https?:\/\//, "")}
                                    </span>
                                  </li>
                                )),
                              )}
                              {ch?.reasons?.length ? <li className="text-muted-foreground">Companies House: {ch.reasons.join(" ")}</li> : null}
                              {c.enrichmentError ? <li className="text-muted-foreground">Website: {c.enrichmentError}</li> : null}
                            </ul>
                          </div>
                        </details>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        Business data: {OSM_ATTRIBUTION}. Scores are rule-based sales-fit estimates, not marketing eligibility.{" "}
        <Link href="/find" className={buttonVariants({ variant: "link", size: "xs" })}>
          Back to jobs
        </Link>
      </p>
    </div>
  );
}
