import type { Metadata } from "next";
import Link from "next/link";
import { PipelineStage } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { STAGES, STAGE_LABEL } from "@/lib/leads/constants";
import { PageHeader, ScoreBadge } from "@/components/badges";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/forms";
import { changeStageAction } from "../leads/actions";

export const metadata: Metadata = { title: "Sales Pipeline" };

const PER_COLUMN = 50;

export default async function PipelinePage({ searchParams }: PageProps<"/pipeline">) {
  await requireUser();
  const sp = await searchParams;
  const hideClosed = sp.closed !== "show";
  const leads = await prisma.business.findMany({
    where: { archivedAt: null, mergedIntoId: null },
    orderBy: [{ score: { sort: "desc", nulls: "last" } }, { name: "asc" }],
    select: { id: true, name: true, city: true, score: true, stage: true, stageChangedAt: true },
  });
  const columns = STAGES.filter((s) => !(hideClosed && (s.value === PipelineStage.LOST || s.value === PipelineStage.SUPPRESSED))).map((s) => ({
    ...s,
    leads: leads.filter((l) => l.stage === s.value),
  }));

  return (
    <div>
      <PageHeader
        title="Sales Pipeline"
        description="Move leads between stages by hand. Every move is logged on the lead's timeline."
        actions={
          <Link href={hideClosed ? "/pipeline?closed=show" : "/pipeline"} className="text-sm underline">
            {hideClosed ? "Show Lost and Suppressed" : "Hide Lost and Suppressed"}
          </Link>
        }
      />
      <div className="-mx-4 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6" tabIndex={0} aria-label="Pipeline board">
        <div className="flex w-max gap-3">
          {columns.map((col) => (
            <section key={col.value} className="flex w-64 shrink-0 flex-col rounded-lg border bg-muted/30" aria-labelledby={`col-${col.value}`}>
              <header className="flex items-center justify-between border-b px-3 py-2">
                <h2 id={`col-${col.value}`} className="text-sm font-medium">
                  {col.label}
                </h2>
                <span className="rounded-full bg-background px-2 text-xs tabular-nums">{col.leads.length}</span>
              </header>
              <ul className="grid gap-2 p-2">
                {col.leads.slice(0, PER_COLUMN).map((l) => (
                  <li key={l.id} className="rounded-md border bg-background p-2.5 text-sm shadow-xs">
                    <div className="flex items-start justify-between gap-2">
                      <Link href={`/leads/${l.id}`} className="min-w-0 font-medium break-words hover:underline">
                        {l.name}
                      </Link>
                      <ScoreBadge score={l.score} />
                    </div>
                    {l.city ? <p className="text-xs text-muted-foreground">{l.city}</p> : null}
                    <form action={changeStageAction} className="mt-2 flex gap-1">
                      <input type="hidden" name="id" value={l.id} />
                      <NativeSelect name="stage" defaultValue={l.stage} aria-label={`Stage for ${l.name}`} className="h-7 text-xs">
                        {STAGES.map((s) => (
                          <option key={s.value} value={s.value}>
                            {STAGE_LABEL[s.value]}
                          </option>
                        ))}
                      </NativeSelect>
                      <Button type="submit" size="xs" variant="outline">
                        Move
                      </Button>
                    </form>
                  </li>
                ))}
                {col.leads.length > PER_COLUMN ? (
                  <li className="px-1 text-xs">
                    <Link href={`/leads?stage=${col.value}`} className="underline">
                      View all {col.leads.length}
                    </Link>
                  </li>
                ) : null}
                {col.leads.length === 0 ? <li className="px-1 py-3 text-center text-xs text-muted-foreground">Empty</li> : null}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
