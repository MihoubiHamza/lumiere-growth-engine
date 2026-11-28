import type { PipelineStage } from "@/generated/prisma/enums";
import { STAGE_LABEL } from "@/lib/leads/constants";
import { cn } from "@/lib/utils";

const STAGE_TONE: Partial<Record<PipelineStage, string>> = {
  NEEDS_VERIFICATION: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  QUALIFIED: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  INTERESTED: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  CALL_BOOKED: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  CUSTOMER_WON: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  LOST: "border-border bg-muted text-muted-foreground",
  SUPPRESSED: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
};

export function StageBadge({ stage, className }: { stage: PipelineStage; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        STAGE_TONE[stage] ?? "border-border bg-background text-foreground",
        className,
      )}
    >
      {STAGE_LABEL[stage]}
    </span>
  );
}

export function ScoreBadge({ score }: { score: number | null }) {
  if (score == null) return <span className="text-xs text-muted-foreground">—</span>;
  const tone =
    score >= 70
      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
      : score >= 40
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
        : "bg-muted text-muted-foreground";
  return (
    <span className={cn("inline-flex h-5 min-w-9 items-center justify-center rounded-md px-1.5 text-xs font-semibold tabular-nums", tone)}>
      {score}
    </span>
  );
}

export function OriginBadge({ origin }: { origin: "FICTIONAL" | "TEST" | "REAL" }) {
  if (origin === "REAL") {
    return (
      <span className="inline-flex h-5 items-center rounded border border-sky-500/50 px-1.5 text-[10px] font-medium tracking-wide text-sky-700 uppercase dark:text-sky-300">
        Real
      </span>
    );
  }
  return (
    <span className="inline-flex h-5 items-center rounded border border-dashed px-1.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
      {origin === "FICTIONAL" ? "Fictional" : "Test"}
    </span>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
