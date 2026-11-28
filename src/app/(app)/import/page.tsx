import type { Metadata } from "next";
import Link from "next/link";
import { DownloadIcon } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { LEAD_CSV_COLUMNS } from "@/lib/csv/columns";
import { formatDateTime } from "@/lib/format";
import { FICTIONAL_HINT } from "@/lib/leads/fictional-guard";
import { PageHeader } from "@/components/badges";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { UploadForm } from "./upload-form";
import { realDataGate } from "@/lib/real-data-gate";

export const metadata: Metadata = { title: "Import / Export" };

export default async function ImportPage() {
  await requireUser();
  const runs = await prisma.importRun.findMany({ orderBy: { createdAt: "desc" }, take: 20 });
  return (
    <div className="grid gap-6">
      <PageHeader
        title="Import / Export"
        description="Imports are checked first: you see errors and possible duplicates before anything is saved."
        actions={
          <>
            <a href="/api/import/template" className={buttonVariants({ variant: "outline" })}>
              <DownloadIcon /> CSV template
            </a>
            <a href="/api/leads/export" className={buttonVariants({ variant: "outline" })}>
              <DownloadIcon /> Export all leads
            </a>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Upload a CSV</CardTitle>
            <CardDescription>{FICTIONAL_HINT}</CardDescription>
          </CardHeader>
          <CardContent>
            <UploadForm allowReal={(await realDataGate(prisma)).open} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Columns</CardTitle>
            <CardDescription>Only &ldquo;name&rdquo; is required. Common alternative headers (e.g. &ldquo;town&rdquo;, &ldquo;telephone&rdquo;) are recognised.</CardDescription>
          </CardHeader>
          <CardContent>
            <code className="block rounded-md bg-muted p-3 text-xs leading-relaxed break-words">{LEAD_CSV_COLUMNS.join(", ")}</code>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              <li>services: separate with semicolons.</li>
              <li>category: HAIR_SALON, BARBER, BEAUTY_SALON, NAIL_SALON, SPA or OTHER.</li>
              <li>email_kind: GENERIC_BUSINESS, NAMED_PERSON or UNKNOWN (info@ / bookings@ are detected).</li>
              <li>source_url and discovered_at record where and when the lead was found.</li>
            </ul>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Recent imports</CardTitle>
        </CardHeader>
        <CardContent>
          {runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No imports yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {runs.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <Link href={`/import/${r.id}`} className="font-medium hover:underline">
                    {r.fileName}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    {r.status.toLowerCase()} · {r.rowCount} rows · {r.createdCount} created · {formatDateTime(r.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
