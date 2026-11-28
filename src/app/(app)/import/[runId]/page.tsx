import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ImportStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import type { PreviewRow, RowError } from "@/lib/csv/import";
import { LIKELY_DUPLICATE } from "@/lib/leads/duplicates";
import { CATEGORY_LABEL } from "@/lib/leads/constants";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { commitImportAction, discardImportAction } from "../actions";

export const metadata: Metadata = { title: "Import preview" };

export default async function ImportRunPage({ params }: PageProps<"/import/[runId]">) {
  await requireUser();
  const { runId } = await params;
  const run = await prisma.importRun.findUnique({ where: { id: runId } });
  if (!run) notFound();
  const rows = (run.preview ?? []) as unknown as PreviewRow[];
  const errors = (run.errors ?? []) as unknown as RowError[];
  const likely = rows.filter((r) => r.duplicates.some((d) => d.score >= LIKELY_DUPLICATE)).length;
  const createdLeads =
    run.status === ImportStatus.COMMITTED
      ? await prisma.businessSource.findMany({
          where: { importRunId: run.id },
          select: { business: { select: { id: true, name: true } } },
          take: 200,
        })
      : [];

  return (
    <div className="grid gap-6">
      <PageHeader
        title={run.fileName}
        description={`Uploaded ${formatDateTime(run.createdAt)} · ${run.status.toLowerCase()} · ${run.dataOrigin.toLowerCase()} data`}
        actions={
          <Link href="/import" className={buttonVariants({ variant: "outline" })}>
            Back to imports
          </Link>
        }
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Rows in file", run.rowCount],
          ["Valid rows", run.validCount],
          ["Rows with errors", run.errorCount],
          ["Possible duplicates", run.duplicateCount],
        ].map(([label, value]) => (
          <Card key={label as string}>
            <CardContent className="grid gap-1">
              <span className="text-xs text-muted-foreground">{label}</span>
              <span className="text-2xl font-semibold tabular-nums">{value}</span>
            </CardContent>
          </Card>
        ))}
      </div>

      {run.status === ImportStatus.PREVIEWED ? (
        <Card>
          <CardHeader>
            <CardTitle>Import {rows.length} valid row(s)?</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p className="text-muted-foreground">
              Rows with errors are never imported. {likely} row(s) look like a likely duplicate (match ≥ {LIKELY_DUPLICATE}%).
            </p>
            <form action={commitImportAction} className="grid gap-3">
              <input type="hidden" name="runId" value={run.id} />
              <label className="flex items-start gap-2">
                <input type="radio" name="mode" value="skip_likely" defaultChecked className="mt-1 accent-primary" />
                <span>Skip likely duplicates (recommended)</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" name="mode" value="import_all" className="mt-1 accent-primary" />
                <span>Import all valid rows and review duplicates afterwards</span>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={rows.length === 0}>
                  Import now
                </Button>
              </div>
            </form>
            <form action={discardImportAction}>
              <input type="hidden" name="runId" value={run.id} />
              <Button type="submit" variant="ghost">
                Discard this import
              </Button>
            </form>
          </CardContent>
        </Card>
      ) : run.status === ImportStatus.COMMITTED ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Imported {run.createdCount} lead(s), skipped {run.skippedCount}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-1.5 text-sm">
            {createdLeads.map((s) => (
              <Link key={s.business.id} href={`/leads/${s.business.id}`} className="rounded-full border px-2 py-0.5 text-xs hover:bg-muted">
                {s.business.name}
              </Link>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {errors.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Problems found</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-sm">
              {errors.slice(0, 300).map((e, i) => (
                <li key={i} className={e.row === 0 ? "text-muted-foreground" : ""}>
                  {e.row > 0 ? <span className="font-medium">Row {e.row}</span> : <span className="font-medium">File</span>} · {e.field}: {e.message}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {rows.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Valid rows</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>City</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Duplicate check</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.slice(0, 500).map((r) => (
                    <TableRow key={r.row}>
                      <TableCell className="tabular-nums">{r.row}</TableCell>
                      <TableCell className="font-medium">{r.input.name}</TableCell>
                      <TableCell>{r.input.city ?? "—"}</TableCell>
                      <TableCell>{CATEGORY_LABEL[r.input.category]}</TableCell>
                      <TableCell className="text-xs">
                        {r.duplicates.length === 0 ? (
                          <span className="text-muted-foreground">No match</span>
                        ) : (
                          r.duplicates.map((d, i) => (
                            <div key={i} className={d.score >= LIKELY_DUPLICATE ? "text-amber-600 dark:text-amber-400" : ""}>
                              {d.score}% · {d.businessId ? "existing lead" : `row ${d.row}`} &ldquo;{d.name}&rdquo; ({d.reasons.join("; ")})
                            </div>
                          ))
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
