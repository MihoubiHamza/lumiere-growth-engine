import type { Metadata } from "next";
import Link from "next/link";
import { DuplicateStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { formatDate } from "@/lib/format";
import { PageHeader, ScoreBadge, StageBadge } from "@/components/badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { dismissDuplicateAction, mergeAction } from "../leads/actions";

export const metadata: Metadata = { title: "Duplicates" };

const select = {
  id: true,
  name: true,
  city: true,
  postcode: true,
  websiteDomain: true,
  stage: true,
  score: true,
  discoveredAt: true,
  contacts: { select: { type: true, value: true } },
  _count: { select: { notes: true, activities: true } },
} as const;

export default async function DuplicatesPage() {
  await requireUser();
  const pairs = await prisma.duplicateCandidate.findMany({
    where: { status: DuplicateStatus.PENDING },
    orderBy: [{ score: "desc" }, { createdAt: "asc" }],
    include: { businessA: { select }, businessB: { select } },
    take: 200,
  });

  return (
    <div>
      <PageHeader
        title="Duplicates"
        description="Pairs that look like the same business. Merging keeps one lead, moves contacts, notes, sources and reminders to it, and archives the other."
      />
      {pairs.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">No possible duplicates waiting for review.</CardContent>
        </Card>
      ) : (
        <div className="grid gap-4">
          {pairs.map((p) => (
            <Card key={p.id}>
              <CardContent className="grid gap-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">Match {p.score}%</span>
                  <span className="text-muted-foreground">{(p.reasons as string[]).join(" · ")}</span>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  {[p.businessA, p.businessB].map((b, i) => {
                    const other = i === 0 ? p.businessB : p.businessA;
                    return (
                      <div key={b.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
                        <div className="flex items-start justify-between gap-2">
                          <Link href={`/leads/${b.id}`} className="font-medium hover:underline">
                            {b.name}
                          </Link>
                          <ScoreBadge score={b.score} />
                        </div>
                        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                          <StageBadge stage={b.stage} />
                          <span>{[b.city, b.postcode].filter(Boolean).join(", ")}</span>
                          {b.websiteDomain ? <span>{b.websiteDomain}</span> : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Discovered {formatDate(b.discoveredAt)} · {b.contacts.length} contact(s) · {b._count.notes} note(s)
                        </p>
                        <form action={mergeAction} className="mt-auto">
                          <input type="hidden" name="survivorId" value={b.id} />
                          <input type="hidden" name="loserId" value={other.id} />
                          <Button type="submit" size="sm" variant="outline" className="w-full">
                            Keep this one, merge the other into it
                          </Button>
                        </form>
                      </div>
                    );
                  })}
                </div>
                <form action={dismissDuplicateAction}>
                  <input type="hidden" name="candidateId" value={p.id} />
                  <Button type="submit" variant="ghost" size="sm">
                    Not a duplicate
                  </Button>
                </form>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
