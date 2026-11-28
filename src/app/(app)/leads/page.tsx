import type { Metadata } from "next";
import Link from "next/link";
import { DownloadIcon, PlusIcon, UploadIcon } from "lucide-react";
import { BusinessCategory, DataOrigin, Independence, LegalForm, PipelineStage } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { CATEGORY_LABEL, INDEPENDENCE_LABEL, LEGAL_FORM_LABEL, STAGE_LABEL } from "@/lib/leads/constants";
import { distinctCities, listLeads, parseLeadFilters, type LeadFilters } from "@/lib/leads/queries";
import { formatDate } from "@/lib/format";
import { PageHeader, ScoreBadge, StageBadge, OriginBadge } from "@/components/badges";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/forms";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Lead Database" };

function qs(f: LeadFilters, patch: Partial<LeadFilters> = {}) {
  const merged = { ...f, ...patch };
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export default async function LeadsPage({ searchParams }: PageProps<"/leads">) {
  await requireUser();
  const filters = parseLeadFilters(await searchParams);
  const [{ rows, total, page, pages }, cities] = await Promise.all([listLeads(prisma, filters), distinctCities(prisma)]);
  const exportHref = `/api/leads/export${qs({ ...filters, page: undefined })}`;

  return (
    <div>
      <PageHeader
        title="Lead Database"
        description={`${total} lead${total === 1 ? "" : "s"} match. Scores are sales-fit estimates, not marketing eligibility.`}
        actions={
          <>
            <a href={exportHref} className={buttonVariants({ variant: "outline" })}>
              <DownloadIcon /> Export CSV
            </a>
            <Link href="/import" className={buttonVariants({ variant: "outline" })}>
              <UploadIcon /> Import
            </Link>
            <Link href="/leads/new" className={buttonVariants()}>
              <PlusIcon /> New lead
            </Link>
          </>
        }
      />

      <form className="mb-4 grid gap-2 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-4" role="search">
        <Input name="q" placeholder="Search name, city, postcode, email…" defaultValue={filters.q} className="sm:col-span-2" aria-label="Search" />
        <NativeSelect name="stage" defaultValue={filters.stage ?? ""} aria-label="Stage">
          <option value="">All stages</option>
          {Object.values(PipelineStage).map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="category" defaultValue={filters.category ?? ""} aria-label="Category">
          <option value="">All categories</option>
          {Object.values(BusinessCategory).map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="city" defaultValue={filters.city ?? ""} aria-label="City">
          <option value="">All cities</option>
          {cities.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="legalForm" defaultValue={filters.legalForm ?? ""} aria-label="Legal form">
          <option value="">Any legal form</option>
          {Object.values(LegalForm).map((v) => (
            <option key={v} value={v}>
              {LEGAL_FORM_LABEL[v]}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="independence" defaultValue={filters.independence ?? ""} aria-label="Independence">
          <option value="">Independent or not</option>
          {Object.values(Independence).map((v) => (
            <option key={v} value={v}>
              {INDEPENDENCE_LABEL[v]}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="minScore" defaultValue={filters.minScore?.toString() ?? ""} aria-label="Minimum score">
          <option value="">Any score</option>
          {[40, 60, 70, 80].map((n) => (
            <option key={n} value={n}>
              Score ≥ {n}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="origin" defaultValue={filters.origin ?? ""} aria-label="Data origin">
          <option value="">Fictional and test</option>
          <option value={DataOrigin.FICTIONAL}>Fictional only</option>
          <option value={DataOrigin.TEST}>Test only</option>
        </NativeSelect>
        <NativeSelect name="archived" defaultValue={filters.archived ?? ""} aria-label="Archived">
          <option value="">Active leads</option>
          <option value="include">Include archived</option>
          <option value="only">Archived only</option>
        </NativeSelect>
        <NativeSelect name="sort" defaultValue={filters.sort ?? "recent"} aria-label="Sort">
          <option value="recent">Recently updated</option>
          <option value="score">Highest score</option>
          <option value="name">Name A–Z</option>
          <option value="discovered">Recently discovered</option>
        </NativeSelect>
        <div className="flex gap-2 sm:col-span-2 lg:col-span-2 lg:justify-end">
          <Button type="submit">Apply</Button>
          <Link href="/leads" className={buttonVariants({ variant: "ghost" })}>
            Reset
          </Link>
        </div>
      </form>

      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Business</TableHead>
              <TableHead className="hidden md:table-cell">Location</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead className="text-right">Score</TableHead>
              <TableHead className="hidden lg:table-cell">Legal form</TableHead>
              <TableHead className="hidden lg:table-cell">Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  No leads match. <Link href="/leads/new" className="underline">Add one</Link> or{" "}
                  <Link href="/import" className="underline">import a CSV</Link>.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((r) => {
                const dupes = r._count.duplicatesA + r._count.duplicatesB;
                return (
                  <TableRow key={r.id} className={cn(r.archivedAt && "opacity-60")}>
                    <TableCell className="max-w-64">
                      <Link href={`/leads/${r.id}`} className="font-medium hover:underline">
                        {r.name}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        {CATEGORY_LABEL[r.category]}
                        <OriginBadge origin={r.dataOrigin} />
                        {dupes ? <span className="text-amber-600 dark:text-amber-400">possible duplicate</span> : null}
                        {r.archivedAt ? <span>archived</span> : null}
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm">
                      {[r.city, r.postcode].filter(Boolean).join(", ") || "—"}
                    </TableCell>
                    <TableCell>
                      <StageBadge stage={r.stage} />
                    </TableCell>
                    <TableCell className="text-right">
                      <ScoreBadge score={r.score} />
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-sm">
                      {LEGAL_FORM_LABEL[r.legalForm]}
                      {r.legalStatus === "VERIFIED_MANUAL" ? <span className="ml-1 text-xs text-emerald-600">✓</span> : null}
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-sm text-muted-foreground">{formatDate(r.updatedAt)}</TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {pages > 1 ? (
        <nav className="mt-4 flex items-center justify-between text-sm" aria-label="Pagination">
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          <div className="flex gap-2">
            {page > 1 ? (
              <Link href={`/leads${qs(filters, { page: page - 1 })}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Previous
              </Link>
            ) : null}
            {page < pages ? (
              <Link href={`/leads${qs(filters, { page: page + 1 })}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                Next
              </Link>
            ) : null}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
