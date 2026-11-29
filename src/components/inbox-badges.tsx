import { cn } from "@/lib/utils";

const pill = "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap";

const CATEGORY: Record<string, { label: string; tone: string }> = {
  INTERESTED: { label: "Interested", tone: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  QUESTION: { label: "Question", tone: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  OBJECTION: { label: "Objection", tone: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  NOT_INTERESTED: { label: "Not interested", tone: "border-border bg-muted text-muted-foreground" },
  UNSUBSCRIBE: { label: "Unsubscribe", tone: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300" },
  OUT_OF_OFFICE: { label: "Out of office", tone: "border-border text-muted-foreground" },
  OTHER: { label: "Needs review", tone: "border-border text-foreground" },
};

export function CategoryBadge({ category }: { category: string | null }) {
  if (!category) return <span className={cn(pill, "border-dashed text-muted-foreground")}>Not classified</span>;
  const c = CATEGORY[category];
  return <span className={cn(pill, c?.tone)}>{c?.label ?? category}</span>;
}

const STATUS: Record<string, string> = { NEW: "New", NEEDS_REPLY: "Needs reply", WAITING: "Waiting", CLOSED: "Closed" };
export const CONVERSATION_STATUS_LABEL = STATUS;

export function ConversationStatusBadge({ status }: { status: string }) {
  return <span className={cn(pill, status === "NEEDS_REPLY" ? "border-primary/40 bg-primary/10 text-foreground" : "border-border text-muted-foreground")}>{STATUS[status] ?? status}</span>;
}

/** Every simulated inbound or outbound message carries this; nothing in Phase 4 was really sent or received. */
export function SimulatedTag({ direction }: { direction: "in" | "out" }) {
  return (
    <span className={cn(pill, "border-dashed border-violet-500/50 text-violet-700 dark:text-violet-300")} title="Made up on this computer: never really sent or received">
      {direction === "in" ? "Simulated reply · not really received" : "Simulated send · not really sent"}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: string }) {
  return (
    <span className={cn(pill, priority === "HIGH" ? "border-red-500/40 text-red-700 dark:text-red-300" : priority === "LOW" ? "border-border text-muted-foreground" : "border-border")}>
      {priority === "HIGH" ? "High" : priority === "LOW" ? "Low" : "Normal"}
    </span>
  );
}
