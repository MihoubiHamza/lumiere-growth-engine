import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { ActionForm } from "@/components/action-form";
import { Field, NativeSelect, SubmitButton } from "@/components/forms";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { addSuppressionAction, liftSuppressionAction } from "./actions";

export const metadata: Metadata = { title: "Suppression list" };

const REASON_LABEL: Record<string, string> = {
  UNSUBSCRIBED: "Unsubscribed",
  DO_NOT_CONTACT: "Do not contact",
  BOUNCED: "Bounced",
  COMPLAINT: "Spam complaint",
  MANUAL: "Manual block",
  PREVIOUSLY_SUPPRESSED: "Previously suppressed",
  REPLIED: "Replied: outreach on hold",
};

export default async function SuppressionsPage({ searchParams }: PageProps<"/suppressions">) {
  await requireUser();
  const sp = await searchParams;
  const showLifted = sp.lifted === "1";
  const entries = await prisma.suppressionEntry.findMany({ where: showLifted ? {} : { liftedAt: null }, orderBy: { createdAt: "desc" }, take: 500 });
  const names = await prisma.business.findMany({
    where: { id: { in: entries.map((e) => e.businessId).filter((x): x is string => Boolean(x)) } },
    select: { id: true, name: true },
  });

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Suppression list"
        description="Global and permanent. A suppressed email, domain or business can never be messaged, in any campaign. Suppression always beats eligibility."
        actions={
          <Link href={showLifted ? "/suppressions" : "/suppressions?lifted=1"} className="text-sm underline">
            {showLifted ? "Hide lifted blocks" : "Show lifted blocks"}
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Entries ({entries.length})</CardTitle>
          </CardHeader>
          <CardContent>
            {entries.length === 0 ? (
              <p className="text-sm text-muted-foreground">The list is empty.</p>
            ) : (
              <ul className="divide-y text-sm">
                {entries.map((e) => {
                  const biz = names.find((n) => n.id === e.businessId);
                  return (
                    <li key={e.id} className="grid gap-1 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded border px-1.5 text-[10px] tracking-wide uppercase">{e.kind.toLowerCase()}</span>
                        <span className="font-medium break-all">{e.kind === "BUSINESS" ? (biz?.name ?? e.value) : e.value}</span>
                        <span className="text-xs text-muted-foreground">{REASON_LABEL[e.reason]}</span>
                        {e.liftedAt ? <span className="text-xs text-muted-foreground">lifted {formatDateTime(e.liftedAt)}: {e.liftReason}</span> : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(e.createdAt)} · {e.source}
                        {biz && e.kind !== "BUSINESS" ? (
                          <>
                            {" "}
                            ·{" "}
                            <Link href={`/leads/${biz.id}`} className="underline">
                              {biz.name}
                            </Link>
                          </>
                        ) : null}
                        {e.note ? ` · ${e.note}` : ""}
                      </p>
                      {(e.reason === "MANUAL" || e.reason === "REPLIED") && !e.liftedAt ? (
                        <ActionForm action={liftSuppressionAction} className="flex flex-wrap items-end gap-2">
                          <input type="hidden" name="id" value={e.id} />
                          <Input name="reason" placeholder="Why lift it?" aria-label={`Why lift the block on ${e.value}`} className="h-7 max-w-56 text-xs" />
                          <Button type="submit" size="xs" variant="outline">
                            {e.reason === "REPLIED" ? "Lift reply hold" : "Lift manual block"}
                          </Button>
                        </ActionForm>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card className="content-start">
          <CardHeader>
            <CardTitle>Add an entry</CardTitle>
            <CardDescription>Bounces, unsubscribes and complaints from messages are added automatically.</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={addSuppressionAction} className="grid gap-3">
              <Field label="Type" htmlFor="kind">
                <NativeSelect id="kind" name="kind" defaultValue="EMAIL">
                  <option value="EMAIL">Email address</option>
                  <option value="DOMAIN">Whole domain</option>
                  <option value="PHONE">Phone number (blocks calls, SMS and WhatsApp on every lead)</option>
                </NativeSelect>
              </Field>
              <Field label="Email, domain or phone number" htmlFor="value">
                <Input id="value" name="value" required placeholder="info@salon.example, salon.example or 0113 496 0000" />
              </Field>
              <Field label="Reason" htmlFor="reason" hint="Only manual blocks (and reply holds) can be lifted later.">
                <NativeSelect id="reason" name="reason" defaultValue="DO_NOT_CONTACT">
                  <option value="DO_NOT_CONTACT">Do not contact (permanent)</option>
                  <option value="UNSUBSCRIBED">Unsubscribed elsewhere (permanent)</option>
                  <option value="PREVIOUSLY_SUPPRESSED">Previously suppressed (permanent)</option>
                  <option value="MANUAL">Manual block (can be lifted)</option>
                </NativeSelect>
              </Field>
              <Field label="Note" htmlFor="note">
                <Input id="note" name="note" maxLength={300} />
              </Field>
              <div>
                <SubmitButton>Add to suppression list</SubmitButton>
              </div>
            </ActionForm>
            <p className="mt-3 text-xs text-muted-foreground">To block a whole business, use &ldquo;Do not contact&rdquo; on its lead page.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
