import type { Metadata } from "next";
import Link from "next/link";
import { LockIcon, ShieldCheckIcon } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { realDataGate } from "@/lib/real-data-gate";
import { DISCOVERY_CATEGORIES } from "@/lib/discovery/osm/categories";
import { UK_CITIES } from "@/lib/discovery/osm/area";
import { listExtractFiles } from "@/lib/discovery/osm/sources";
import { OSM_ATTRIBUTION } from "@/lib/discovery/types";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { JobStatusBadge } from "./status";
import { JobForm } from "./job-form";

export const metadata: Metadata = { title: "Find Leads" };

export default async function FindLeadsPage() {
  await requireUser();
  const gate = await realDataGate(prisma);
  const jobs = await prisma.discoveryJob.findMany({
    orderBy: { createdAt: "desc" },
    take: 30,
    include: { _count: { select: { candidates: true } } },
  });
  const imported = await prisma.discoveredBusiness.groupBy({
    by: ["jobId"],
    where: { review: { in: ["IMPORTED", "ATTACHED"] } },
    _count: { _all: true },
  });
  const cities = Object.keys(UK_CITIES).map((c) => c.replace(/\b\w/g, (m) => m.toUpperCase()));

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Find Leads"
        description="Discover salons, enrich them from their own websites and Companies House, then review before anything enters the CRM."
      />

      <div
        className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${gate.open ? "border-sky-500/40 bg-sky-500/10" : "border-dashed"}`}
        role="status"
      >
        {gate.open ? <ShieldCheckIcon className="mt-0.5 size-4 shrink-0" /> : <LockIcon className="mt-0.5 size-4 shrink-0" />}
        <div>
          {gate.open ? (
            <>
              <span className="font-medium">Real-data discovery is ON.</span> Real business records can be read and stored. Review every record before
              importing it.
            </>
          ) : (
            <>
              <span className="font-medium">Fictional mode.</span> Real-data discovery is off until you switch real data on (see{" "}
              <Link href="/settings" className="underline">
                Settings
              </Link>
              ). You can test the whole process with fictional data.
            </>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Card>
          <CardHeader>
            <CardTitle>New discovery job</CardTitle>
            <CardDescription>Runs in the background worker (npm run worker).</CardDescription>
          </CardHeader>
          <CardContent>
            <JobForm
              categories={DISCOVERY_CATEGORIES}
              cities={cities}
              realOpen={gate.open}
              extractFiles={gate.open ? listExtractFiles() : []}
              hasChKey={Boolean(process.env.CH_API_KEY)}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Jobs</CardTitle>
          </CardHeader>
          <CardContent>
            {jobs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No jobs yet. Start one with the fictional demo data.</p>
            ) : (
              <ul className="divide-y text-sm">
                {jobs.map((j) => (
                  <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <Link href={`/find/${j.id}`} className="font-medium hover:underline">
                        {j.area}
                        {j.radiusKm ? ` · ${j.radiusKm} km` : ""}
                      </Link>
                      <p className="text-xs text-muted-foreground">
                        {j.source === "FIXTURE" ? "Fictional" : `Real · ${j.extractFile}`} · {formatDateTime(j.createdAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-xs">
                      <span className="tabular-nums text-muted-foreground">
                        {j._count.candidates} found · {imported.find((i) => i.jobId === j.id)?._count._all ?? 0} imported
                      </span>
                      <JobStatusBadge status={j.status} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-4 text-xs text-muted-foreground">Business data: {OSM_ATTRIBUTION}.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
