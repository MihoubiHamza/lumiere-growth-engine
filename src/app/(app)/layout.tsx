import { LogOutIcon, ShieldCheckIcon } from "lucide-react";
import { DuplicateStatus, MessageStatus, ReminderStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { Nav } from "@/components/app-shell/nav";
import { MobileNav } from "@/components/app-shell/mobile-nav";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { logoutAction } from "@/app/login/actions";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const user = await requireUser();
  const [dupes, due, toReview, unread] = await Promise.all([
    prisma.duplicateCandidate.count({ where: { status: DuplicateStatus.PENDING } }),
    prisma.reminder.count({ where: { status: ReminderStatus.OPEN, dueAt: { lte: new Date() } } }),
    prisma.outreachMessage.count({ where: { status: MessageStatus.DRAFT, campaign: { status: { not: "ARCHIVED" } } } }),
    prisma.conversation.count({ where: { unread: true, archivedAt: null } }),
  ]);
  const badges = { "/duplicates": dupes, "/reminders": due, "/outreach/queue": toReview, "/inbox": unread };

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-sidebar p-3 lg:flex">
        <div className="mb-4 flex items-center gap-2 px-2.5 pt-1 text-sm font-semibold tracking-tight">
          <span className="grid size-7 place-items-center rounded-md bg-primary text-primary-foreground">L</span>
          Lumière Growth
        </div>
        <Nav badges={badges} />
        <div className="mt-auto rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
          <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground">
            <ShieldCheckIcon className="size-3.5" /> Local only · you send everything
          </div>
          Nothing is sent automatically. Real data only when you switch it on. No AI API calls or payments.
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/70">
          <MobileNav badges={badges} />
          <div className="flex-1" />
          <span className="hidden text-sm text-muted-foreground sm:inline">{user.name}</span>
          <ThemeToggle />
          <form action={logoutAction}>
            <Button type="submit" variant="ghost" size="icon" aria-label="Sign out" title="Sign out">
              <LogOutIcon />
            </Button>
          </form>
        </header>
        <main className="mx-auto w-full max-w-7xl min-w-0 flex-1 px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
