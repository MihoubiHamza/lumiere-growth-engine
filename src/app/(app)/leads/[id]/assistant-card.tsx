import { prisma } from "@/lib/db";
import type { Flag } from "@/lib/assistant/checks";
import { CHANNEL_NAME, instagramHandleOf, TASK_NAME } from "@/lib/assistant/context";
import { finalText, openLinks, type DraftAnalysis } from "@/lib/assistant/service";
import { formatDateTime } from "@/lib/format";
import { ActionForm } from "@/components/action-form";
import { CopyButton } from "@/components/copy-button";
import { Field, SubmitButton } from "@/components/forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AssistantPanel } from "./assistant-panel";
import { discardDraftAction, editDraftAction, markSentAction } from "./assistant-actions";

/** The sales assistant on a lead: prepare with Claude, review drafts, send them yourself. */
export async function AssistantCard({ businessId }: { businessId: string }) {
  const b = await prisma.business.findUniqueOrThrow({ where: { id: businessId }, include: { contacts: true } });
  const drafts = await prisma.salesDraft.findMany({ where: { businessId, status: { in: ["DRAFT", "SENT"] } }, orderBy: { createdAt: "desc" }, take: 20 });
  const email = b.contacts.find((c) => c.type === "EMAIL" && c.verification !== "INVALID")?.value ?? null;
  const phone = b.contacts.find((c) => c.type === "PHONE" && c.verification !== "INVALID")?.normalizedValue ?? null;
  const ig = instagramHandleOf(b.socialLinks);
  const texts = await Promise.all(drafts.map((d) => finalText(prisma, d)));

  return (
    <Card id="assistant">
      <CardHeader>
        <CardTitle>Sales assistant</CardTitle>
        <CardDescription>
          Claude writes with everything known about this salon, the conversation so far and your playbooks (Settings → Sales playbook). You review,
          copy and send every message yourself: nothing is ever sent from here.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <AssistantPanel businessId={businessId} channels={{ EMAIL: Boolean(email), INSTAGRAM: true, WHATSAPP: Boolean(phone) }} />

        {drafts.length ? (
          <ul className="grid gap-4">
            {drafts.map((d, i) => {
              const a = d.analysis as unknown as DraftAnalysis;
              const flags = (d.flags ?? []) as unknown as Flag[];
              const blocking = flags.filter((f) => f.severity === "block");
              const links = openLinks({ channel: d.channel, text: texts[i], subject: d.subject, email, whatsappNumber: phone, instagramHandle: ig });
              return (
                <li key={d.id} className="grid gap-3 rounded-lg border p-3 text-sm" data-testid="sales-draft">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {TASK_NAME[d.task]} · {CHANNEL_NAME[d.channel]}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {d.status === "SENT" ? `Sent by you ${formatDateTime(d.sentAt)}` : `Draft · ${formatDateTime(d.createdAt)}`}
                      {d.editedByOwner ? " · edited by you" : ""} · written with Claude
                    </span>
                  </div>
                  {flags.length ? (
                    <ul className="grid gap-1 text-xs">
                      {flags.map((f, j) => (
                        <li key={j} className={f.severity === "block" ? "text-destructive" : "text-amber-700 dark:text-amber-300"}>
                          {f.severity === "block" ? "Fix before sending: " : "Check: "}
                          {f.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {a.angle || a.salonInsights.length ? (
                    <div className="grid gap-1 rounded bg-muted/40 p-2 text-xs">
                      {a.angle ? <p><span className="font-medium">Angle:</span> {a.angle}</p> : null}
                      {a.salonInsights.length ? <p><span className="font-medium">What this salon needs:</span> {a.salonInsights.join(" · ")}</p> : null}
                      {a.reasoning ? <p><span className="font-medium">Why this message:</span> {a.reasoning}</p> : null}
                      {a.theirIntent && a.theirIntent !== "none" ? <p><span className="font-medium">Their intent:</span> {a.theirIntent.replace(/_/g, " ")}</p> : null}
                      {a.nextAction ? <p><span className="font-medium">Next:</span> {a.nextAction}</p> : null}
                    </div>
                  ) : null}
                  {d.status === "DRAFT" ? (
                    <>
                      <ActionForm action={editDraftAction.bind(null, d.id)} className="grid gap-2">
                        {d.channel === "EMAIL" ? (
                          <Field label="Subject" htmlFor={`subject-${d.id}`}>
                            <Input id={`subject-${d.id}`} name="subject" defaultValue={d.subject ?? ""} maxLength={200} />
                          </Field>
                        ) : null}
                        <Field label="Message" htmlFor={`body-${d.id}`} hint={d.channel === "EMAIL" ? "The sender line and \"reply unsubscribe\" opt-out are added below automatically." : undefined}>
                          <Textarea id={`body-${d.id}`} name="body" rows={7} defaultValue={d.body} />
                        </Field>
                        <div>
                          <SubmitButton variant="outline" size="sm">
                            Save edits
                          </SubmitButton>
                        </div>
                      </ActionForm>
                      <div className="grid gap-2 rounded border border-dashed p-2">
                        <p className="text-xs font-medium text-muted-foreground">
                          Exactly what to send{d.channel === "EMAIL" ? ` to ${email}` : d.channel === "WHATSAPP" ? ` to ${phone}` : ig ? ` to @${ig}` : ""}:
                        </p>
                        {d.subject ? <p className="text-xs">Subject: {d.subject}</p> : null}
                        <pre className="font-sans text-xs whitespace-pre-wrap">{texts[i]}</pre>
                        <div className="flex flex-wrap gap-2">
                          <CopyButton text={texts[i]} label="Copy message" variant="default" />
                          {d.subject ? <CopyButton text={d.subject} label="Copy subject" /> : null}
                          {links.primary ? (
                            <a href={links.primary.href} target="_blank" rel="noreferrer" className="rounded-md border px-3 py-1.5 hover:bg-muted">
                              {links.primary.label}
                            </a>
                          ) : null}
                          {links.secondary ? (
                            <a href={links.secondary.href} className="rounded-md border px-3 py-1.5 hover:bg-muted">
                              {links.secondary.label}
                            </a>
                          ) : null}
                        </div>
                        {d.channel === "INSTAGRAM" ? <p className="text-xs text-muted-foreground">Instagram can&apos;t pre-type a message: copy it, open the DM, paste and send.</p> : null}
                      </div>
                      <div className="flex flex-wrap items-end gap-3">
                        <ActionForm action={markSentAction} className="grid gap-2">
                          <input type="hidden" name="draftId" value={d.id} />
                          <label className="flex items-start gap-2 text-xs">
                            <input type="checkbox" name="confirmSent" className="mt-0.5 size-4 accent-primary" />
                            <span>I sent this message myself{blocking.length ? " (despite the problems above)" : ""}.</span>
                          </label>
                          <div>
                            <SubmitButton size="sm">I sent it</SubmitButton>
                          </div>
                        </ActionForm>
                        <ActionForm action={discardDraftAction}>
                          <input type="hidden" name="draftId" value={d.id} />
                          <SubmitButton size="sm" variant="outline">
                            Discard
                          </SubmitButton>
                        </ActionForm>
                      </div>
                    </>
                  ) : (
                    <pre className="font-sans text-xs whitespace-pre-wrap text-muted-foreground">{texts[i]}</pre>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}
