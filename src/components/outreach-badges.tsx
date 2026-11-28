import { cn } from "@/lib/utils";

const pill = "inline-flex h-5 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap";

export function DecisionBadge({ decision }: { decision: string }) {
  const tone =
    decision === "ELIGIBLE"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
      : decision === "REVIEW_REQUIRED"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
        : "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300";
  const label = decision === "ELIGIBLE" ? "Eligible" : decision === "REVIEW_REQUIRED" ? "Needs review" : "Blocked";
  return <span className={cn(pill, tone)}>{label}</span>;
}

const CAMPAIGN_TONE: Record<string, string> = {
  DRAFT: "border-border text-muted-foreground",
  READY_FOR_REVIEW: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  ACTIVE: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  PAUSED: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  ARCHIVED: "border-border bg-muted text-muted-foreground",
};
export const CAMPAIGN_LABEL: Record<string, string> = {
  DRAFT: "Draft",
  READY_FOR_REVIEW: "Ready for review",
  ACTIVE: "Active (demo)",
  PAUSED: "Paused",
  ARCHIVED: "Archived",
};
export function CampaignStatusBadge({ status }: { status: string }) {
  return <span className={cn(pill, CAMPAIGN_TONE[status])}>{CAMPAIGN_LABEL[status] ?? status}</span>;
}

const MESSAGE_TONE: Record<string, string> = {
  DRAFT: "border-border text-foreground",
  APPROVED: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  REJECTED: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
  SENDING: "border-sky-500/40 text-sky-700 dark:text-sky-300",
  SENT: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  CANCELLED: "border-border bg-muted text-muted-foreground",
  FAILED: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
};
export function MessageStatusBadge({ status, simulated }: { status: string; simulated?: boolean }) {
  return (
    <span className={cn(pill, MESSAGE_TONE[status])}>
      {status === "SENT" && simulated ? "Sent (simulated)" : status.charAt(0) + status.slice(1).toLowerCase()}
    </span>
  );
}

export function SimulatedBadge() {
  return <span className="inline-flex h-4 items-center rounded border border-dashed px-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Simulated</span>;
}
