import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { assessLead } from "@/lib/outreach/eligibility";
import { composeText, hasBlockingWarning, messageFooter } from "@/lib/outreach/messages";
import { checkContent } from "@/lib/outreach/personalize";
import type { MessageWarning, PersonalizationUse } from "@/lib/outreach/personalize";
import { findSuppressions } from "@/lib/outreach/suppression";
import { getSenderIdentity, killSwitchEngaged } from "@/lib/outreach/settings";
import { getMailbox, isTestRecipient } from "@/lib/mail/settings";
import { formatDateTime } from "@/lib/format";
import { ActionForm } from "@/components/action-form";
import { Field, SubmitButton } from "@/components/forms";
import { DecisionBadge, MessageStatusBadge, SimulatedBadge } from "@/components/outreach-badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { approveMessageAction, editMessageAction, mailboxSendAction, manualSendAction, rejectMessageAction, returnToDraftAction, sendSimulatedAction, simulateEventAction } from "../../../campaigns/actions";
import { simulateReplyAction } from "../../../inbox/actions";
import { ReplyExamples } from "../../../inbox/reply-examples";
import { FAKE_REPLIES } from "@/lib/inbox/provider";

export const metadata: Metadata = { title: "Message" };

export default async function MessagePage({ params }: PageProps<"/outreach/messages/[id]">) {
  await requireUser();
  const { id } = await params;
  const m = await prisma.outreachMessage.findUnique({
    where: { id },
    include: { campaign: true, step: true, enrollment: true, events: { orderBy: { occurredAt: "asc" } } },
  });
  if (!m) notFound();
  const b = await prisma.business.findUniqueOrThrow({ where: { id: m.businessId } });
  const [elig, sup, killed, sender, mailbox] = await Promise.all([
    assessLead(prisma, { businessId: m.businessId, campaignCountry: m.campaign.countryCode, contactId: m.contactId }),
    findSuppressions(prisma, { email: m.toEmail, businessId: m.businessId }),
    killSwitchEngaged(prisma),
    getSenderIdentity(prisma),
    getMailbox(prisma),
  ]);
  const real = b.dataOrigin === "REAL";
  const footer = messageFooter(sender, m.id, { real }).trim();
  const fullText = composeText(m.body, sender, m.id, { real });
  const mailto = `mailto:${encodeURIComponent(m.toEmail)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(fullText)}`;
  // Stored warnings plus a fresh check of the text as it is now (approval re-checks it too).
  const stored = (m.warnings ?? []) as unknown as MessageWarning[];
  const fresh = checkContent(m.subject, m.body).filter((w) => !stored.some((x) => x.code === w.code && x.message === w.message));
  const warnings = [...stored, ...fresh];
  const used = (m.personalization ?? []) as unknown as PersonalizationUse[];
  const blocking = hasBlockingWarning(warnings);
  const editable = m.status === "DRAFT" || m.status === "REJECTED" || m.status === "FAILED";

  return (
    <div className="grid gap-6">
      <div>
        <div className="mb-1 text-xs text-muted-foreground">
          <Link href="/outreach/queue" className="hover:underline">
            Approval queue
          </Link>{" "}
          /{" "}
          <Link href={`/campaigns/${m.campaignId}?tab=messages`} className="hover:underline">
            {m.campaign.name}
          </Link>{" "}
          / step {m.step.position}
        </div>
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight">
          {b.name} <MessageStatusBadge status={m.status} simulated={m.simulated} />
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          To {m.toEmail || "no email"} · {m.step.name}
          {m.scheduledFor ? ` · due ${formatDateTime(m.scheduledFor)}` : ""} · campaign {m.campaign.status.toLowerCase().replace(/_/g, " ")} · recipient{" "}
          {m.enrollment.status.toLowerCase()}
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>{editable ? "Review and edit" : "Message"}</CardTitle>
              <CardDescription>
                The text you write, then the footer the server adds (sender identity and a signed unsubscribe link). Plain text only; no tracking pixels.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {editable ? (
                <ActionForm action={editMessageAction.bind(null, m.id)} className="grid gap-3">
                  <Field label="Subject" htmlFor="subject">
                    <Input id="subject" name="subject" defaultValue={m.subject} required maxLength={200} />
                  </Field>
                  <Field label="Body" htmlFor="body" hint="Don't add a signature block or unsubscribe link: the footer below is added automatically.">
                    <Textarea id="body" name="body" defaultValue={m.body} rows={14} required className="font-mono text-xs" />
                  </Field>
                  <div>
                    <SubmitButton variant="outline" size="sm">
                      Save edits
                    </SubmitButton>
                  </div>
                </ActionForm>
              ) : (
                <div className="grid gap-2">
                  <p className="font-medium">{m.subject}</p>
                  <pre className="font-sans text-sm whitespace-pre-wrap">{m.body}</pre>
                </div>
              )}
              <div className="mt-3 grid gap-1">
                <p className="text-xs font-medium text-muted-foreground">Footer (added by the server, can&apos;t be edited)</p>
                <pre id="footer" className="rounded border border-dashed bg-muted/40 p-2 font-sans text-xs whitespace-pre-wrap">
                  {footer}
                </pre>
                {m.legacyFooter ? <p className="text-xs text-destructive">Drafted before footers were kept separate: refresh drafts or edit it before approving.</p> : null}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Personalisation sources</CardTitle>
              <CardDescription>
                Every inserted value and the CRM field it came from.{m.editedManually ? " This message was edited by hand: check the text still matches these sources." : ""}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {used.length === 0 ? (
                <p className="text-sm text-muted-foreground">No personalisation used.</p>
              ) : (
                <ul className="grid gap-1 text-xs">
                  {used.map((u) => (
                    <li key={u.variable} className="break-words">
                      <code className="rounded bg-muted px-1">{u.variable}</code> ={" "}
                      {u.value ? <span className="font-medium">{u.value}</span> : <em>fallback &ldquo;{u.fallbackUsed}&rdquo;</em>} · {u.field}
                      {u.sourceUrl ? ` · ${u.sourceUrl}` : " · no source URL recorded"}
                      {u.capturedAt ? ` · ${formatDateTime(u.capturedAt)}` : ""}
                      {u.note && !u.value ? ` · ${u.note}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Eligibility now <DecisionBadge decision={elig.decision} />
              </CardTitle>
              <CardDescription>Separate from the sales score. Checked again on approval and on sending. An operational safeguard, not legal advice.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 text-xs">
              {sup.length ? (
                <p className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 font-medium text-red-700 dark:text-red-300">
                  Suppressed: {sup.map((s) => `${s.kind.toLowerCase()} ${s.value} (${s.reason.toLowerCase().replace(/_/g, " ")})`).join(", ")}
                </p>
              ) : (
                <p className="text-emerald-700 dark:text-emerald-300">Not on the suppression list.</p>
              )}
              <ul className="grid gap-1">
                {elig.checks.map((c) => (
                  <li key={c.code + c.detail}>
                    <span
                      className={cn(
                        "mr-1 inline-block w-14 font-medium",
                        c.outcome === "block" ? "text-destructive" : c.outcome === "review" ? "text-amber-700 dark:text-amber-300" : c.outcome === "pass" ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground",
                      )}
                    >
                      {c.outcome}
                    </span>
                    {c.label}: {c.detail}
                  </li>
                ))}
              </ul>
              {m.approvalEligibility ? (
                <p className="text-muted-foreground">
                  At approval ({formatDateTime(m.approvedAt)}): {(m.approvalEligibility as { decision: string }).decision.toLowerCase()}
                </p>
              ) : null}
            </CardContent>
          </Card>

          {warnings.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Checks</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-1 text-xs">
                  {warnings.map((w, i) => (
                    <li key={i} className={w.severity === "block" ? "text-destructive" : w.severity === "warn" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>
                      {w.severity === "block" ? "Blocks approval: " : w.severity === "warn" ? "Check: " : ""}
                      {w.message}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Decision</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {m.status === "DRAFT" ? (
                <ActionForm action={approveMessageAction} className="grid gap-2">
                  <input type="hidden" name="messageId" value={m.id} />
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" name="confirm" className="mt-0.5 size-4 accent-primary" />
                    <span>I have read this message, and every statement in it is accurate.</span>
                  </label>
                  <div>
                    <SubmitButton disabled={blocking || elig.decision !== "ELIGIBLE"}>Approve</SubmitButton>
                  </div>
                  {blocking ? <p className="text-xs text-destructive">Fix the blocking problems first.</p> : null}
                  {elig.decision !== "ELIGIBLE" ? <p className="text-xs text-destructive">Not eligible right now: see the checks above.</p> : null}
                </ActionForm>
              ) : null}
              {m.status === "DRAFT" || m.status === "APPROVED" ? (
                <ActionForm action={rejectMessageAction} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="messageId" value={m.id} />
                  <Input name="reason" placeholder="Reason for rejecting" aria-label="Reason for rejecting" className="h-8 max-w-64" />
                  <Button type="submit" variant="outline" size="sm">
                    Reject
                  </Button>
                </ActionForm>
              ) : null}
              {m.status === "REJECTED" ? <p className="text-sm">Rejected: {m.rejectReason}. Edit it to send it back for review.</p> : null}
              {m.status === "APPROVED" && real && mailbox ? (
                <ActionForm action={mailboxSendAction} className="grid gap-2 rounded-lg border p-3">
                  <input type="hidden" name="messageId" value={m.id} />
                  <p className="text-xs text-muted-foreground">
                    Send it through your connected mailbox ({mailbox.email}). Test mode: only to your own test addresses
                    {isTestRecipient(mailbox, m.toEmail) ? "; this recipient is one of them." : `; ${m.toEmail} is not one of them, so this will be refused.`}
                  </p>
                  <div>
                    <SubmitButton>Send through my mailbox</SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
              {m.status === "APPROVED" && real ? (
                <ActionForm action={manualSendAction} className="grid gap-2">
                  <input type="hidden" name="messageId" value={m.id} />
                  <p className="text-xs text-muted-foreground">
                    Send it from your own mailbox: open it in your email app (or copy the text below), press Send there, then confirm here. The app
                    records it and schedules the next follow-up. It sends nothing itself. Needs the kill switch released and the campaign active.
                    {killed ? " The kill switch is engaged." : ""}
                  </p>
                  <a href={mailto} className="w-fit rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted">
                    Open in my email app
                  </a>
                  <Textarea readOnly value={fullText} rows={8} aria-label="Full email text to copy" className="font-mono text-xs" />
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" name="confirmSent" className="mt-0.5 size-4 accent-primary" />
                    <span>I sent exactly this email to {m.toEmail} from my mailbox.</span>
                  </label>
                  <div>
                    <SubmitButton>I sent it</SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
              {m.status === "APPROVED" && !real ? (
                <ActionForm action={sendSimulatedAction} className="grid gap-2">
                  <input type="hidden" name="messageId" value={m.id} />
                  <p className="text-xs text-muted-foreground">
                    Uses the fake provider: nothing leaves this computer. Needs the kill switch released and the campaign active.
                    {killed ? " The kill switch is engaged." : ""}
                  </p>
                  <div>
                    <SubmitButton>Send (simulated)</SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
              {m.status === "SENDING" ? <p className="text-sm">Being sent right now. Reload in a moment.</p> : null}
              {m.status === "FAILED" ? (
                <ActionForm action={returnToDraftAction} className="grid gap-2">
                  <input type="hidden" name="messageId" value={m.id} />
                  <p className="text-sm text-destructive">Send failed: {m.lastSendError ?? "unknown reason"}</p>
                  <p className="text-xs text-muted-foreground">Nothing is retried automatically. Return it to drafts, review it and approve it again.</p>
                  <div>
                    <SubmitButton variant="outline">Return to drafts</SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
              {m.status === "SENT" && m.simulated ? (
                <ActionForm action={simulateReplyAction} className="grid gap-2 rounded-lg border border-dashed border-violet-500/50 p-3">
                  <input type="hidden" name="messageId" value={m.id} />
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <SimulatedBadge /> Simulate a reply from {m.toEmail}. It goes to the Inbox, labelled simulated; nothing is really received.
                  </p>
                  <Field label="Pick an example" htmlFor="sim-example" hint="Or write your own text below. All examples are fictional.">
                    <ReplyExamples targetId="sim-body" />
                  </Field>
                  <Field label="Reply text" htmlFor="sim-body">
                    <Textarea id="sim-body" name="body" rows={4} required defaultValue={FAKE_REPLIES.INTERESTED.body} />
                  </Field>
                  <div>
                    <SubmitButton size="sm" variant="outline">
                      Simulate a reply
                    </SubmitButton>
                  </div>
                </ActionForm>
              ) : null}
              {m.status === "SENT" && m.simulated ? (
                <ActionForm action={simulateEventAction} className="grid gap-2">
                  <input type="hidden" name="messageId" value={m.id} />
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <SimulatedBadge /> Pretend the provider reported a delivery event, to test the follow-up rules. (Replies go through the form above.)
                  </p>
                  <Input name="detail" placeholder="Optional detail (e.g. bounce reason)" aria-label="Event detail" className="h-8" />
                  <div className="flex flex-wrap gap-2">
                    {(["DELIVERED", "BOUNCED", "UNSUBSCRIBED", "COMPLAINED"] as const).map((t) => (
                      <Button key={t} type="submit" name="type" value={t} size="xs" variant="outline">
                        Simulate {t.toLowerCase()}
                      </Button>
                    ))}
                  </div>
                </ActionForm>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>History</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="grid gap-1.5 text-xs">
                {m.events.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground tabular-nums">{formatDateTime(e.occurredAt)}</span>
                    <span>{e.summary}</span>
                    {e.simulated && ["SENT", "DELIVERED", "BOUNCED", "REPLIED", "UNSUBSCRIBED", "COMPLAINED"].includes(e.type) ? <SimulatedBadge /> : null}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
