import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ConversationStatus, ReplyCategory } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { defaultReminderDue, formatDateTime, toLocalInputValue } from "@/lib/format";
import { CATEGORY_LABEL, matchCandidates, OPT_OUT_REASONS, outreachBlocks, searchLeadsForLinking, SUGGESTED_ACTION, verifiedContactName } from "@/lib/inbox/conversations";
import { conversationWorkspace } from "@/lib/inbox/timeline";
import { ActionForm } from "@/components/action-form";
import { Field, NativeSelect, SubmitButton } from "@/components/forms";
import { CategoryBadge, CONVERSATION_STATUS_LABEL, ConversationStatusBadge, PriorityBadge, SimulatedTag } from "@/components/inbox-badges";
import { StageBadge } from "@/components/badges";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  archiveAction,
  classifyAction,
  createTaskAction,
  discardDraftAction,
  linkAction,
  noteAction,
  readAction,
  saveDraftAction,
  statusAction,
} from "../actions";
import { CopyButton } from "./copy-button";

export const metadata: Metadata = { title: "Conversation" };

/** Default due date for a suggested task, as a UK-time input value. */
function dueInDays(days: number) {
  return toLocalInputValue(new Date(new Date().getTime() + days * 86_400_000));
}

const EFFECT: Record<ReplyCategory, string> = {
  INTERESTED: "Moves the lead to Interested and suggests a follow-up task (created only if you click).",
  QUESTION: "Marks it as needing a reply. Write an internal draft below.",
  OBJECTION: "Records the objection (required). Add notes or a suggested response as a draft.",
  NOT_INTERESTED: "Stops every follow-up and moves the lead to Lost. Not an unsubscribe.",
  UNSUBSCRIBE: "Permanent suppression of the address and a stop of every campaign. Can't be lifted.",
  OUT_OF_OFFICE: "Marks it as waiting. Nothing is sent; set a reminder by hand if useful.",
  OTHER: "Leaves it for manual review.",
};

export default async function ConversationPage({ params, searchParams }: PageProps<"/inbox/[id]">) {
  await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const linkQuery = typeof sp.linkq === "string" ? sp.linkq.slice(0, 100) : "";
  const ws = await conversationWorkspace(prisma, id);
  if (!ws) notFound();
  const { conversation: c, items, activities } = ws;
  const [blocks, candidates, searched] = await Promise.all([
    outreachBlocks(prisma, c),
    c.businessId ? Promise.resolve([]) : matchCandidates(prisma, c.id),
    c.businessId || !linkQuery ? Promise.resolve([]) : searchLeadsForLinking(prisma, linkQuery),
  ]);
  const optedOut = blocks.some((b) => (OPT_OUT_REASONS as readonly string[]).includes(b.reason));
  const mergedInto = c.mergedIntoId ? await prisma.conversation.findUnique({ where: { id: c.mergedIntoId }, select: { id: true, email: true } }) : null;
  const latestInbound = c.messages.at(-1) ?? null;
  const name = verifiedContactName(c.contact);
  const suggestion = c.classification && !optedOut ? SUGGESTED_ACTION[c.classification] : undefined;
  const dueDefault = suggestion ? dueInDays(suggestion.days) : defaultReminderDue();

  return (
    <div className="grid gap-6">
      <div>
        <div className="mb-1 text-xs text-muted-foreground">
          <Link href="/inbox" className="hover:underline">
            Inbox
          </Link>{" "}
          / {c.email}
        </div>
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
          {c.business ? c.business.name : "Unmatched sender"} <ConversationStatusBadge status={c.status} /> <CategoryBadge category={c.classification} />
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {name ? `${name} · ` : ""}
          {c.email} · {c.subject}
          {c.campaign ? (
            <>
              {" "}
              · campaign{" "}
              <Link href={`/campaigns/${c.campaign.id}`} className="underline">
                {c.campaign.name}
              </Link>
            </>
          ) : null}
        </p>
        <p className="mt-2 rounded-md border border-dashed border-violet-500/50 px-3 py-1.5 text-xs text-violet-800 dark:text-violet-200">
          Demo mode: these messages were simulated on this computer. Nothing here was really sent or received, and nothing can be sent from the inbox.
        </p>
        {mergedInto ? (
          <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-sm" role="note">
            The leads were merged: this conversation was folded into{" "}
            <Link href={`/inbox/${mergedInto.id}`} className="font-medium underline">
              the surviving lead&apos;s conversation
            </Link>
            .
          </p>
        ) : null}
        {optedOut ? (
          <p className="mt-2 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-sm font-medium text-red-800 dark:text-red-200" role="note">
            This person has opted out (unsubscribed or asked not to be contacted). That is permanent: no follow-up, task or reply should go to them.
          </p>
        ) : null}
        {c.classificationStale ? (
          <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-sm" role="note">
            A new message arrived after this was classified as {c.classification ? CATEGORY_LABEL[c.classification].toLowerCase() : "?"}. Read it and classify again.
          </p>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
              <CardDescription>Our messages, their replies, notes and events, oldest first.</CardDescription>
            </CardHeader>
            <CardContent>
              <ol className="grid gap-3" aria-label="Conversation timeline">
                {items.map((it) => (
                  <li key={`${it.kind}-${it.id}`}>
                    {it.kind === "outbound" ? (
                      <div className="ml-auto grid max-w-[95%] gap-1 rounded-lg border bg-muted/40 p-3 text-sm" data-kind="outbound">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">You → {it.toEmail}</span> {formatDateTime(it.at)} ·{" "}
                          <Link href={`/campaigns/${it.campaign.id}`} className="underline">
                            {it.campaign.name}
                          </Link>{" "}
                          · step {it.step.position} ({it.step.name}) {it.simulated ? <SimulatedTag direction="out" /> : null}
                          <Link href={`/outreach/messages/${it.id}`} className="underline">
                            Open message
                          </Link>
                        </div>
                        <p className="font-medium">{it.subject}</p>
                        <pre className="font-sans text-sm whitespace-pre-wrap">{it.body}</pre>
                      </div>
                    ) : it.kind === "inbound" ? (
                      <div className="grid max-w-[95%] gap-1 rounded-lg border border-primary/30 bg-background p-3 text-sm" data-kind="inbound">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">{it.fromEmail} → you</span> {formatDateTime(it.at)} {it.simulated ? <SimulatedTag direction="in" /> : null}
                          <span title={it.matchDetail ?? undefined}>matched by {it.matchMethod.toLowerCase()}</span>
                          {it.classification ? <CategoryBadge category={it.classification} /> : null}
                        </div>
                        <p className="font-medium">{it.subject}</p>
                        <pre className="font-sans text-sm whitespace-pre-wrap">{it.body}</pre>
                      </div>
                    ) : it.kind === "note" ? (
                      <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-sm">
                        <p className="text-xs text-muted-foreground">
                          Internal note · {it.author} · {formatDateTime(it.at)}
                        </p>
                        <p className="whitespace-pre-wrap">{it.body}</p>
                      </div>
                    ) : it.kind === "event" ? (
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(it.at)} · {it.summary}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Reply drafts (not sent)</CardTitle>
              <CardDescription>Internal only. Nothing can be sent from here; copy the text if you want to use it. A live mailbox needs a separate approval.</CardDescription>
              {optedOut ? <p className="text-sm font-medium text-destructive">This person has opted out: don&apos;t send them a reply.</p> : null}
            </CardHeader>
            <CardContent className="grid gap-4">
              {latestInbound ? (
                <details className="rounded-md border p-2 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Their latest message</summary>
                  <pre className="mt-2 font-sans whitespace-pre-wrap">{latestInbound.body}</pre>
                </details>
              ) : null}
              {c.drafts.map((d) => (
                <div key={d.id} className="grid gap-2 rounded-lg border border-dashed p-3" data-draft={d.id}>
                  <p className="text-xs font-medium text-muted-foreground">Draft · unsent · saved {formatDateTime(d.updatedAt)}</p>
                  <ActionForm action={saveDraftAction} className="grid gap-2">
                    <input type="hidden" name="conversationId" value={c.id} />
                    <input type="hidden" name="draftId" value={d.id} />
                    <Input name="subject" defaultValue={d.subject} aria-label="Draft subject" required maxLength={300} />
                    <Textarea name="body" defaultValue={d.body} rows={5} aria-label="Draft text" required />
                    <div className="flex flex-wrap gap-2">
                      <SubmitButton size="sm" variant="outline">
                        Save draft
                      </SubmitButton>
                      <CopyButton text={`${d.subject}\n\n${d.body}`} />
                    </div>
                  </ActionForm>
                  <ActionForm action={discardDraftAction}>
                    <input type="hidden" name="draftId" value={d.id} />
                    <SubmitButton size="sm" variant="ghost">
                      Discard draft
                    </SubmitButton>
                  </ActionForm>
                </div>
              ))}
              <ActionForm action={saveDraftAction} className="grid gap-2">
                <input type="hidden" name="conversationId" value={c.id} />
                <input type="hidden" name="inReplyToId" value={latestInbound?.id ?? ""} />
                <Field label="Subject" htmlFor="draft-subject">
                  <Input id="draft-subject" name="subject" defaultValue={c.subject.startsWith("Re:") ? c.subject : `Re: ${c.subject}`} required maxLength={300} />
                </Field>
                <Field label="New draft" htmlFor="draft-body" hint="Plain text. Saved as an unsent draft.">
                  <Textarea id="draft-body" name="body" rows={5} required />
                </Field>
                <div>
                  <SubmitButton size="sm">Save as draft</SubmitButton>
                </div>
              </ActionForm>
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Lead and contact</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm">
              {c.business ? (
                <>
                  <p className="flex flex-wrap items-center gap-2">
                    <Link href={`/leads/${c.business.id}`} className="font-medium underline">
                      {c.business.name}
                    </Link>
                    <StageBadge stage={c.business.stage} />
                  </p>
                  <p className="text-muted-foreground">
                    {c.business.city ?? ""} · {name ?? "No verified contact name"} · {c.email}
                  </p>
                </>
              ) : (
                <p className="text-amber-700 dark:text-amber-300">Not linked to a lead: {c.unmatchedReason}</p>
              )}
              {blocks.length ? (
                <div className="rounded-md border border-red-500/30 bg-red-500/5 p-2 text-xs">
                  <p className="font-medium">Outreach is blocked for this recipient:</p>
                  <ul className="mt-1 list-inside list-disc">
                    {blocks.map((s) => (
                      <li key={s.id}>
                        {s.kind.toLowerCase()} {s.value === c.businessId ? "(this lead)" : s.value}: {s.reason === "REPLIED" ? "reply hold (lift it on the Suppression list)" : s.reason.toLowerCase().replace(/_/g, " ")}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-muted-foreground">Classifying a reply never lifts these.</p>
                </div>
              ) : null}
              {!c.businessId ? (
                <div className="grid gap-2 rounded-md border p-2">
                  <p className="text-xs font-medium">Link to an existing lead (recorded in the audit log)</p>
                  {candidates.length === 0 ? <p className="text-xs text-muted-foreground">No lead uses this address or its domain. Nothing is matched by name automatically.</p> : null}
                  {candidates.map((x) => (
                    <ActionForm key={x.businessId} action={linkAction} className="flex flex-wrap items-center gap-2 text-xs">
                      <input type="hidden" name="conversationId" value={c.id} />
                      <input type="hidden" name="businessId" value={x.businessId} />
                      <input type="hidden" name="contactId" value={x.contactId ?? ""} />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{x.name}</span> {x.city ? `(${x.city})` : ""} — {x.reason}
                      </span>
                      <SubmitButton size="xs" variant="outline">
                        Link to this lead
                      </SubmitButton>
                    </ActionForm>
                  ))}
                  <form action={`/inbox/${c.id}`} className="flex flex-wrap items-center gap-2 border-t pt-2">
                    <Input name="linkq" defaultValue={linkQuery} placeholder="Find a lead by name, city or address" aria-label="Find a lead to link" className="h-8 max-w-64 text-xs" />
                    <SubmitButton size="xs" variant="ghost">
                      Search leads
                    </SubmitButton>
                  </form>
                  {linkQuery && searched.length === 0 ? <p className="text-xs text-muted-foreground">No lead found for &ldquo;{linkQuery}&rdquo;.</p> : null}
                  {searched.map((x) => (
                    <ActionForm key={x.id} action={linkAction} className="flex flex-wrap items-center gap-2 text-xs">
                      <input type="hidden" name="conversationId" value={c.id} />
                      <input type="hidden" name="businessId" value={x.id} />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{x.name}</span> {x.city ? `(${x.city})` : ""} — your choice; check it&apos;s the same business
                      </span>
                      <SubmitButton size="xs" variant="outline">
                        Link to this lead
                      </SubmitButton>
                    </ActionForm>
                  ))}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Classify the reply</CardTitle>
              <CardDescription>By hand (no AI). You can change it later.</CardDescription>
            </CardHeader>
            <CardContent>
              <ActionForm action={classifyAction} className="grid gap-2 text-sm">
                <input type="hidden" name="conversationId" value={c.id} />
                <NativeSelect name="category" defaultValue={c.classification ?? ""} aria-label="Category" required>
                  <option value="" disabled>
                    Choose a category…
                  </option>
                  {(Object.keys(ReplyCategory) as ReplyCategory[]).map((k) => (
                    <option key={k} value={k}>
                      {CATEGORY_LABEL[k]}
                    </option>
                  ))}
                </NativeSelect>
                <Textarea name="note" rows={2} defaultValue={c.classificationNote ?? ""} aria-label="Classification note" placeholder="Objection, reason for not being interested, back-from-holiday date…" />
                <ul className="grid gap-0.5 text-xs text-muted-foreground">
                  {(Object.keys(EFFECT) as ReplyCategory[]).map((k) => (
                    <li key={k}>
                      <span className="font-medium text-foreground">{CATEGORY_LABEL[k]}:</span> {EFFECT[k]}
                    </li>
                  ))}
                </ul>
                <div>
                  <SubmitButton size="sm">Save classification</SubmitButton>
                </div>
              </ActionForm>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Conversation</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <div className="flex flex-wrap gap-2">
                <ActionForm action={readAction}>
                  <input type="hidden" name="conversationId" value={c.id} />
                  <input type="hidden" name="read" value={c.unread ? "1" : "0"} />
                  <SubmitButton size="sm" variant="outline">
                    {c.unread ? "Mark read" : "Mark unread"}
                  </SubmitButton>
                </ActionForm>
                <ActionForm action={archiveAction}>
                  <input type="hidden" name="conversationId" value={c.id} />
                  <input type="hidden" name="archived" value={c.archivedAt ? "0" : "1"} />
                  <SubmitButton size="sm" variant="outline">
                    {c.archivedAt ? "Reopen" : "Archive"}
                  </SubmitButton>
                </ActionForm>
              </div>
              <ActionForm action={statusAction} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="conversationId" value={c.id} />
                <NativeSelect name="status" defaultValue={c.status} aria-label="Conversation status" className="max-w-44">
                  {(Object.keys(ConversationStatus) as ConversationStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {CONVERSATION_STATUS_LABEL[s]}
                    </option>
                  ))}
                </NativeSelect>
                <SubmitButton size="sm" variant="outline">
                  Set status
                </SubmitButton>
              </ActionForm>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Follow-up tasks</CardTitle>
              <CardDescription>Created only when you ask. Nothing is scheduled to be sent.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {c.tasks.length ? (
                <ul className="divide-y">
                  {c.tasks.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center gap-2 py-1.5">
                      <PriorityBadge priority={t.priority} />
                      <span className={cn("min-w-0 flex-1", t.status !== "OPEN" && "text-muted-foreground line-through")}>{t.title}</span>
                      <span className="text-xs text-muted-foreground">due {formatDateTime(t.dueAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {optedOut ? (
                <p className="text-xs text-muted-foreground">No follow-up tasks: this person has opted out.</p>
              ) : c.businessId ? (
                <ActionForm action={createTaskAction} className="grid gap-2">
                  <input type="hidden" name="conversationId" value={c.id} />
                  {suggestion ? <p className="text-xs">Suggested: {suggestion.title}</p> : null}
                  <Input name="title" defaultValue={suggestion?.title ?? ""} placeholder="Task title" aria-label="Task title" required maxLength={200} />
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input name="dueAt" type="datetime-local" defaultValue={dueDefault} aria-label="Due (UK time)" required />
                    <NativeSelect name="priority" defaultValue={suggestion?.priority ?? "NORMAL"} aria-label="Priority">
                      <option value="HIGH">High</option>
                      <option value="NORMAL">Normal</option>
                      <option value="LOW">Low</option>
                    </NativeSelect>
                  </div>
                  <Textarea name="notes" rows={2} placeholder="Details (optional)" aria-label="Task details" />
                  <div>
                    <SubmitButton size="sm" variant="outline">
                      Create task
                    </SubmitButton>
                  </div>
                </ActionForm>
              ) : (
                <p className="text-xs text-muted-foreground">Link the conversation to a lead to add tasks (tasks belong to a lead).</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Internal note</CardTitle>
            </CardHeader>
            <CardContent>
              <ActionForm action={noteAction} className="grid gap-2">
                <input type="hidden" name="conversationId" value={c.id} />
                <Textarea
                  name="body"
                  rows={3}
                  aria-label="Note"
                  required
                  placeholder={c.businessId ? "Only you see this. It also appears on the lead's notes." : "Only you see this. It moves to the lead when you link the conversation."}
                />
                <div>
                  <SubmitButton size="sm" variant="outline">
                    Add note
                  </SubmitButton>
                </div>
              </ActionForm>
            </CardContent>
          </Card>

          {activities.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Recent CRM activity</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-1 text-xs">
                  {activities.map((a) => (
                    <li key={a.id}>
                      <span className="text-muted-foreground tabular-nums">{formatDateTime(a.at)}</span> · {a.summary}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
