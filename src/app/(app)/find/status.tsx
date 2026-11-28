"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  QUEUED: "border-border text-muted-foreground",
  COLLECTING: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  ENRICHING: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  PAUSED: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  COMPLETED: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  CANCELLED: "border-border bg-muted text-muted-foreground",
  FAILED: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
};

const LABEL: Record<string, string> = {
  QUEUED: "Queued",
  COLLECTING: "Collecting",
  ENRICHING: "Enriching",
  PAUSED: "Paused",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  FAILED: "Failed",
};

export function JobStatusBadge({ status }: { status: string }) {
  return <span className={cn("inline-flex h-5 items-center rounded-full border px-2 text-xs font-medium", TONE[status])}>{LABEL[status] ?? status}</span>;
}

/** Refreshes the server-rendered page every few seconds while a job is running. */
export function AutoRefresh({ active, intervalMs = 2500 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(t);
  }, [active, intervalMs, router]);
  return null;
}
