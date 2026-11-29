"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BellIcon,
  BanIcon,
  ClipboardCheckIcon,
  CopyIcon,
  CreditCardIcon,
  DatabaseIcon,
  InboxIcon,
  KanbanSquareIcon,
  LayoutDashboardIcon,
  LineChartIcon,
  MegaphoneIcon,
  PhoneIcon,
  SearchIcon,
  SettingsIcon,
  UploadIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

type Item = { href: string; label: string; icon: React.ComponentType<{ className?: string }>; /** A placeholder: a phase number, or "later" when it isn't scheduled. */
  phase?: number | "later" };

const ITEMS: Item[] = [
  { href: "/", label: "Overview", icon: LayoutDashboardIcon },
  { href: "/find", label: "Find Leads", icon: SearchIcon },
  { href: "/leads", label: "Lead Database", icon: DatabaseIcon },
  { href: "/import", label: "Import / Export", icon: UploadIcon },
  { href: "/duplicates", label: "Duplicates", icon: CopyIcon },
  { href: "/pipeline", label: "Sales Pipeline", icon: KanbanSquareIcon },
  { href: "/reminders", label: "Tasks", icon: BellIcon },
  { href: "/campaigns", label: "Campaigns", icon: MegaphoneIcon },
  { href: "/outreach/queue", label: "Approval queue", icon: ClipboardCheckIcon },
  { href: "/suppressions", label: "Suppression list", icon: BanIcon },
  { href: "/inbox", label: "Inbox", icon: InboxIcon },
  { href: "/calls", label: "Calls", icon: PhoneIcon, phase: "later" },
  { href: "/payments", label: "Payments", icon: CreditCardIcon, phase: 5 },
  { href: "/analytics", label: "Analytics", icon: LineChartIcon, phase: 6 },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];

export function Nav({ badges, onNavigate }: { badges?: Partial<Record<string, number>>; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="grid gap-0.5 text-sm" aria-label="Main">
      {ITEMS.map((item) => {
        const Icon = item.icon;
        const active = item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`);
        if (item.phase) {
          return (
            <span
              key={item.href}
              className="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-muted-foreground/60"
              aria-disabled="true"
              title={item.phase === "later" ? "Not scheduled yet (see docs/roadmap.md)" : `Arrives in Phase ${item.phase}`}
            >
              <Icon className="size-4" />
              <span className="flex-1">{item.label}</span>
              <span className="rounded border border-border px-1 text-[10px] uppercase tracking-wide">{item.phase === "later" ? "Later" : `P${item.phase}`}</span>
            </span>
          );
        }
        const badge = badges?.[item.href];
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-2.5 py-1.5 transition-colors hover:bg-muted",
              active && "bg-muted font-medium text-foreground",
            )}
          >
            <Icon className="size-4" />
            <span className="flex-1">{item.label}</span>
            {badge ? (
              <span className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground">{badge}</span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
