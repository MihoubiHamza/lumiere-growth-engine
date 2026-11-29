import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { formatDateTime } from "@/lib/format";
import { inboxQuerySchema, listConversations, SORTS, verifiedContactName, viewCounts, VIEWS, type InboxView } from "@/lib/inbox/conversations";
import { PageHeader } from "@/components/badges";
import { NativeSelect } from "@/components/forms";
import { CategoryBadge, ConversationStatusBadge } from "@/components/inbox-badges";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Inbox" };

export default async function InboxPage({ searchParams }: PageProps<"/inbox">) {
  await requireUser();
  const sp = await searchParams;
  const query = inboxQuerySchema.parse({ view: sp.view, q: sp.q, campaignId: sp.campaignId || undefined, sort: sp.sort });
  const [rows, counts, campaigns] = await Promise.all([
    listConversations(prisma, query),
    viewCounts(prisma),
    prisma.campaign.findMany({ where: { conversations: { some: {} } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const href = (view: InboxView) => {
    const p = new URLSearchParams({ view, ...(query.q ? { q: query.q } : {}), ...(query.campaignId ? { campaignId: query.campaignId } : {}), sort: query.sort });
    return `/inbox?${p.toString()}`;
  };

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Inbox"
        description="Replies from prospects, matched to their lead and campaign. Demo mode: every message here is simulated, and nothing can be sent from the inbox."
        actions={
          <Link href="/inbox/simulate" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Simulate an incoming email
          </Link>
        }
      />

      <nav className="flex flex-wrap gap-1 border-b pb-2" aria-label="Inbox views">
        {(Object.keys(VIEWS) as InboxView[]).map((v) => (
          <Link
            key={v}
            href={href(v)}
            aria-current={query.view === v ? "page" : undefined}
            className={cn("rounded-md px-2.5 py-1.5 text-sm hover:bg-muted", query.view === v && "bg-muted font-medium")}
          >
            {VIEWS[v]} <span className="text-muted-foreground tabular-nums">({counts[v]})</span>
          </Link>
        ))}
      </nav>

      <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_12rem_10rem_auto]" action="/inbox">
        <input type="hidden" name="view" value={query.view} />
        <Input name="q" placeholder="Search business, email, subject or text…" defaultValue={query.q} aria-label="Search conversations" />
        <NativeSelect name="campaignId" defaultValue={query.campaignId ?? ""} aria-label="Campaign">
          <option value="">All campaigns</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect name="sort" defaultValue={query.sort} aria-label="Sort">
          {(Object.keys(SORTS) as (keyof typeof SORTS)[]).map((s) => (
            <option key={s} value={s}>
              {SORTS[s]}
            </option>
          ))}
        </NativeSelect>
        <Button type="submit" variant="outline">
          Apply
        </Button>
      </form>

      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No conversations here.</p>
          ) : (
            <ul className="divide-y" aria-label="Conversations">
              {rows.map((c) => {
                const name = verifiedContactName(c.contact);
                return (
                  <li key={c.id}>
                    <Link href={`/inbox/${c.id}`} className={cn("grid gap-1 px-4 py-3 hover:bg-muted/50 sm:grid-cols-[minmax(0,1fr)_auto]", c.unread && "bg-primary/[0.03]")}>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {c.unread ? <span className="size-2 rounded-full bg-primary" aria-label="Unread" /> : null}
                          <span className={cn("truncate", c.unread ? "font-semibold" : "font-medium")}>{c.business?.name ?? "Unmatched sender"}</span>
                          {name ? <span className="text-sm text-muted-foreground">· {name}</span> : null}
                          <span className="text-sm text-muted-foreground break-all">· {c.email}</span>
                        </div>
                        <p className="truncate text-sm text-muted-foreground">
                          <span className="text-foreground">{c.subject}</span> — {c.lastPreview}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <ConversationStatusBadge status={c.status} />
                          <CategoryBadge category={c.classification} />
                          {c.classificationStale ? <span className="text-xs font-medium text-amber-700 dark:text-amber-300">New message since classified</span> : null}
                          {c.campaign ? <span className="text-xs text-muted-foreground">Campaign: {c.campaign.name}</span> : null}
                          {!c.businessId ? <span className="text-xs text-amber-700 dark:text-amber-300">{c.unmatchedReason}</span> : null}
                          {c.archivedAt ? <span className="text-xs text-muted-foreground">Archived</span> : null}
                        </div>
                      </div>
                      <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(c.lastMessageAt)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
