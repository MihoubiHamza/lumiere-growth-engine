import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArchiveIcon, ArchiveRestoreIcon, ExternalLinkIcon, PencilIcon, TrashIcon } from "lucide-react";
import { DuplicateStatus, PipelineStage, ReminderStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import {
  CATEGORY_LABEL,
  CONTACT_KIND_LABEL,
  INDEPENDENCE_LABEL,
  LEGAL_FORM_LABEL,
  STAGE_LABEL,
  WEBSITE_STATUS_LABEL,
} from "@/lib/leads/constants";
import { SCORE_DISCLAIMER } from "@/lib/safety";
import type { ScoreFactor } from "@/lib/leads/scoring";
import { defaultReminderDue, formatDate, formatDateTime, toLocalInputValue } from "@/lib/format";

/** "Now" for the log form, as a UK-time input value. */
function nowInputValue() {
  return toLocalInputValue(new Date());
}
import { OriginBadge, ScoreBadge, StageBadge } from "@/components/badges";
import { CategoryBadge, ConversationStatusBadge } from "@/components/inbox-badges";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/forms";
import {
  addContactAction,
  addNoteAction,
  addReminderAction,
  archiveAction,
  changeStageAction,
  dismissDuplicateAction,
  mergeAction,
  removeContactAction,
  resolveReminderAction,
  verifyLegalAction,
} from "../actions";
import { ContactForm, LegalStatusForm, NoteForm, ReminderForm } from "./panels";
import { TouchpointForm } from "../../calls/touchpoint-form";
import { realDataGate } from "@/lib/real-data-gate";

const SOURCE_LABEL: Record<string, string> = {
  CSV_IMPORT: "CSV import",
  SAMPLE: "Fictional sample",
  MANUAL: "Added by hand",
  OPENSTREETMAP: "OpenStreetMap",
  WEBSITE: "Business website",
  COMPANIES_HOUSE: "Companies House",
};

const CH_MATCH_LABEL: Record<string, string> = {
  NOT_CHECKED: "Not checked",
  NO_RELIABLE_MATCH: "No reliable match",
  POSSIBLE_MATCH: "Possible match: verify by hand",
  MATCHED_BY_WEBSITE_NUMBER: "Matched by the company number on its website (legal status still unverified)",
};

export async function generateMetadata({ params }: PageProps<"/leads/[id]">): Promise<Metadata> {
  const { id } = await params;
  const b = await prisma.business.findUnique({ where: { id }, select: { name: true } });
  return { title: b?.name ?? "Lead" };
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children || "—"}</dd>
    </div>
  );
}

export default async function LeadPage({ params }: PageProps<"/leads/[id]">) {
  await requireUser();
  const { id } = await params;
  const realOpen = (await realDataGate(prisma)).open;
  const lead = await prisma.business.findUnique({
    where: { id },
    include: {
      contacts: { orderBy: { createdAt: "asc" } },
      sources: { orderBy: { discoveredAt: "asc" }, include: { importRun: { select: { fileName: true } } } },
      evidence: { orderBy: { capturedAt: "desc" }, take: 40 },
      qualifications: { orderBy: { createdAt: "desc" }, take: 5 },
      notes: { orderBy: { createdAt: "desc" }, include: { author: { select: { name: true } } } },
      reminders: { orderBy: [{ status: "asc" }, { dueAt: "asc" }] },
      activities: { orderBy: { createdAt: "desc" }, take: 100, include: { actor: { select: { name: true } } } },
      mergedInto: { select: { id: true, name: true } },
      legalStatusVerifiedBy: { select: { name: true } },
    },
  });
  if (!lead) notFound();

  const duplicates = await prisma.duplicateCandidate.findMany({
    where: { status: DuplicateStatus.PENDING, OR: [{ businessAId: id }, { businessBId: id }] },
    include: {
      businessA: { select: { id: true, name: true, city: true, postcode: true } },
      businessB: { select: { id: true, name: true, city: true, postcode: true } },
    },
    orderBy: { score: "desc" },
  });

  const conversations = await prisma.conversation.findMany({ where: { businessId: id }, orderBy: { lastMessageAt: "desc" }, take: 10 });

  const q = lead.qualifications[0];
  const factors = (q?.factors ?? []) as unknown as ScoreFactor[];
  const painPoints = (q?.painPoints ?? []) as string[];
  const missing = (q?.missingInfo ?? []) as string[];
  const defaultDue = defaultReminderDue();

  return (
    <div className="grid gap-6">
      {lead.mergedInto ? (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          This lead was merged into{" "}
          <Link className="font-medium underline" href={`/leads/${lead.mergedInto.id}`}>
            {lead.mergedInto.name}
          </Link>
          .
        </div>
      ) : lead.archivedAt ? (
        <div className="rounded-lg border bg-muted px-4 py-3 text-sm">Archived on {formatDate(lead.archivedAt)}.</div>
      ) : null}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Link href="/leads" className="hover:underline">
              Lead Database
            </Link>
            <span>/</span>
            <span>{CATEGORY_LABEL[lead.category]}</span>
            <OriginBadge origin={lead.dataOrigin} />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight break-words">{lead.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <StageBadge stage={lead.stage} />
            <ScoreBadge score={lead.score} />
            <span className="text-muted-foreground">
              {[lead.city, lead.postcode].filter(Boolean).join(", ")} · discovered {formatDate(lead.discoveredAt)}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`/leads/${lead.id}/edit`} className={buttonVariants({ variant: "outline" })}>
            <PencilIcon /> Edit
          </Link>
          {!lead.mergedInto ? (
            <form action={archiveAction}>
              <input type="hidden" name="id" value={lead.id} />
              <input type="hidden" name="archive" value={lead.archivedAt ? "0" : "1"} />
              <Button type="submit" variant="outline">
                {lead.archivedAt ? <ArchiveRestoreIcon /> : <ArchiveIcon />} {lead.archivedAt ? "Restore" : "Archive"}
              </Button>
            </form>
          ) : null}
        </div>
      </div>

      <Card>
        <CardContent className="pt-0">
          <form action={changeStageAction} className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <input type="hidden" name="id" value={lead.id} />
            <label className="grid flex-1 gap-1.5 text-sm">
              <span className="font-medium">Move to stage</span>
              <NativeSelect name="stage" defaultValue={lead.stage} aria-label="Pipeline stage">
                {Object.values(PipelineStage).map((s) => (
                  <option key={s} value={s}>
                    {STAGE_LABEL[s]}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="grid flex-[2] gap-1.5 text-sm">
              <span className="font-medium">Reason (optional)</span>
              <Input name="reason" maxLength={500} placeholder="Why the move?" />
            </label>
            <Button type="submit">Move</Button>
          </form>
          {lead.stage === PipelineStage.APPROVED_FOR_OUTREACH ? (
            <p className="mt-2 text-xs text-muted-foreground">
              Stage only. Outreach is not built yet (Phase 3), and nothing is sent from this app.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="grid content-start gap-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Qualification</CardTitle>
              <CardDescription>{SCORE_DISCLAIMER}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 text-sm">
              {q ? (
                <>
                  <div className="flex items-center gap-3">
                    <span className="text-3xl font-semibold tabular-nums">{q.score}</span>
                    <span className="text-muted-foreground">
                      / 100 · {q.scorerName} scorer v{q.scorerVersion} · {formatDateTime(q.createdAt)}
                    </span>
                  </div>
                  {factors.length ? (
                    <table className="w-full text-sm">
                      <tbody>
                        {factors.map((f) => (
                          <tr key={f.name} className="border-b last:border-0">
                            <td className="py-1.5 pr-3">{f.name}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums">
                              {f.points}/{f.max}
                            </td>
                            <td className="py-1.5 text-muted-foreground">{f.evidence}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p>{q.explanation}</p>
                  )}
                  {painPoints.length ? (
                    <div>
                      <h3 className="mb-1 font-medium">Possible pain points</h3>
                      <ul className="list-disc space-y-1 pl-5">
                        {painPoints.map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <div>
                    <h3 className="mb-1 font-medium">Suggested value proposition</h3>
                    <p>{q.valueProposition}</p>
                  </div>
                  <div>
                    <h3 className="mb-1 font-medium">Outreach angle</h3>
                    <p>{q.outreachAngle}</p>
                  </div>
                  {missing.length ? (
                    <div>
                      <h3 className="mb-1 font-medium">Needs human verification</h3>
                      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                        {missing.map((m) => (
                          <li key={m}>{m}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {lead.qualifications.length > 1 ? (
                    <p className="text-xs text-muted-foreground">
                      History: {lead.qualifications.map((x) => `${x.score} (${formatDate(x.createdAt)})`).join(" → ")}
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground">Not scored yet.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Contacts</CardTitle>
              <CardDescription>Generic business addresses and contacts that identify a person are handled differently by law; classify each one.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              {lead.contacts.length ? (
                <ul className="divide-y rounded-lg border text-sm">
                  {lead.contacts.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                      <span className="w-16 text-xs font-medium text-muted-foreground uppercase">{c.type.replace("_", " ")}</span>
                      <span className="min-w-0 flex-1 break-all">
                        {c.value}
                        {c.personName ? <span className="text-muted-foreground"> · {c.personName}</span> : null}
                      </span>
                      <span className="text-xs text-muted-foreground">{CONTACT_KIND_LABEL[c.kind]}</span>
                      {c.sourceUrl ? (
                        <a href={c.sourceUrl} rel="noreferrer noopener" target="_blank" className="text-xs underline" title="Where it was found">
                          source
                        </a>
                      ) : null}
                      <form action={removeContactAction}>
                        <input type="hidden" name="contactId" value={c.id} />
                        <Button type="submit" variant="ghost" size="icon-xs" aria-label={`Remove ${c.value}`}>
                          <TrashIcon />
                        </Button>
                      </form>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No contacts recorded.</p>
              )}
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium">Add a contact</summary>
                <div className="mt-3">
                  <ContactForm action={addContactAction.bind(null, lead.id)} />
                </div>
              </details>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Notes</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <NoteForm action={addNoteAction.bind(null, lead.id)} />
              {lead.notes.map((n) => (
                <div key={n.id} className="rounded-lg border p-3 text-sm">
                  <p className="whitespace-pre-wrap">{n.body}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {n.author.name} · {formatDateTime(n.createdAt)}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
              <CardDescription>Everything that happened with this lead, including logged calls, visits and messages.</CardDescription>
            </CardHeader>
            <CardContent>
              <ol className="relative grid gap-3 border-l pl-4 text-sm">
                {lead.activities.map((a) => (
                  <li key={a.id} className="relative">
                    <span className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-primary/60" aria-hidden />
                    <p>{a.summary}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatDateTime(a.createdAt)}
                      {a.actor ? ` · ${a.actor.name}` : " · system"}
                    </p>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y">
                <Row label="Legal name">{lead.legalName}</Row>
                <Row label="Company no.">{lead.companyNumber}</Row>
                <Row label="Independence">{INDEPENDENCE_LABEL[lead.independence]}</Row>
                <Row label="Website">
                  {lead.websiteUrl ? (
                    <a href={lead.websiteUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline">
                      {lead.websiteDomain} <ExternalLinkIcon className="size-3" />
                    </a>
                  ) : null}
                </Row>
                <Row label="Website status">{WEBSITE_STATUS_LABEL[lead.websiteStatus]}</Row>
                <Row label="Booking platform">
                  {lead.bookingPlatform}
                  {lead.bookingUrl ? (
                    <a href={lead.bookingUrl} target="_blank" rel="noreferrer noopener" className="ml-1 text-xs underline">
                      booking page
                    </a>
                  ) : null}
                </Row>
                <Row label="Contact page">
                  {lead.contactPageUrl ? (
                    <a href={lead.contactPageUrl} target="_blank" rel="noreferrer noopener" className="underline">
                      {lead.contactPageUrl.replace(/^https?:\/\//, "")}
                    </a>
                  ) : null}
                </Row>
                <Row label="Social links">
                  {lead.socialLinks.length
                    ? lead.socialLinks.map((u) => (
                        <a key={u} href={u} target="_blank" rel="noreferrer noopener" className="mr-2 underline">
                          {new URL(u).hostname.replace(/^www\./, "")}
                        </a>
                      ))
                    : null}
                </Row>
                <Row label="Companies House">
                  {CH_MATCH_LABEL[lead.companiesHouseMatch]}
                  {lead.companyStatus ? ` · ${lead.companyStatus}` : ""}
                  {lead.companiesHouseNote ? <span className="block text-xs text-muted-foreground">{lead.companiesHouseNote}</span> : null}
                </Row>
                <Row label="Services">{lead.services.join(", ")}</Row>
                <Row label="Address">{[lead.addressLine, lead.city, lead.postcode, lead.region, lead.countryCode].filter(Boolean).join(", ")}</Row>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Legal status</CardTitle>
              <CardDescription>Verified by hand only. Unknown status means manual review, never &ldquo;allowed&rdquo;.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              <p>
                <span className="font-medium">{LEGAL_FORM_LABEL[lead.legalForm]}</span>{" "}
                {lead.legalStatus === "VERIFIED_MANUAL" ? (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    · verified {formatDate(lead.legalStatusVerifiedAt)}
                    {lead.legalStatusVerifiedBy ? ` by ${lead.legalStatusVerifiedBy.name}` : ""}
                  </span>
                ) : (
                  <span className="text-amber-600 dark:text-amber-400">· not verified</span>
                )}
              </p>
              {lead.legalStatusNote ? <p className="text-muted-foreground">{lead.legalStatusNote}</p> : null}
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer font-medium">Record verification</summary>
                <div className="mt-3">
                  <LegalStatusForm action={verifyLegalAction.bind(null, lead.id)} current={lead.legalForm} />
                </div>
              </details>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Conversations <span className="text-sm font-normal text-muted-foreground">({conversations.length})</span>
                {conversations.some((c) => c.unread) ? <span className="size-2 rounded-full bg-primary" aria-label="Unread conversation" /> : null}
              </CardTitle>
              <CardDescription>Inbox replies from this lead (simulated in demo mode).</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm">
              {conversations.length === 0 ? (
                <p className="text-muted-foreground">No replies yet.</p>
              ) : (
                <ul className="divide-y">
                  {conversations.map((c) => (
                    <li key={c.id} className="grid gap-0.5 py-2">
                      <Link href={`/inbox/${c.id}`} className={c.unread ? "font-semibold hover:underline" : "font-medium hover:underline"}>
                        {c.email} · {c.subject}
                      </Link>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <ConversationStatusBadge status={c.status} /> <CategoryBadge category={c.classification} /> latest {formatDateTime(c.lastInboundAt ?? c.lastMessageAt)}
                        {c.unread ? " · unread" : ""}
                      </span>
                      {c.lastPreview ? <span className="truncate text-xs">{c.lastPreview}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Log a call, visit or message</CardTitle>
              <CardDescription>Records contact made outside the app. It shows on the timeline and the Calls &amp; visits page. Nothing is dialled or sent.</CardDescription>
            </CardHeader>
            <CardContent>
              {lead.dataOrigin === "REAL" && !realOpen ? (
                <p className="text-sm text-muted-foreground">Real data is switched off (Settings → Real data), so contact with this real record can&apos;t be logged.</p>
              ) : (
                <TouchpointForm businessId={lead.id} contacts={lead.contacts.map((c) => ({ id: c.id, type: c.type, value: c.value, verification: c.verification }))} defaultWhen={nowInputValue()} stage={lead.stage} />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Follow-up reminders</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {lead.reminders.length ? (
                <ul className="grid gap-2 text-sm">
                  {lead.reminders.map((r) => {
                    const overdue = r.status === ReminderStatus.OPEN && r.dueAt <= new Date();
                    return (
                      <li key={r.id} className="rounded-lg border p-2.5">
                        <p className={r.status !== ReminderStatus.OPEN ? "text-muted-foreground line-through" : ""}>{r.title}</p>
                        <p className={overdue ? "text-xs font-medium text-destructive" : "text-xs text-muted-foreground"}>
                          {overdue ? "Overdue · " : ""}
                          {formatDateTime(r.dueAt)}
                          {r.status !== ReminderStatus.OPEN ? ` · ${r.status.toLowerCase()}` : ""}
                        </p>
                        {r.status === ReminderStatus.OPEN ? (
                          <div className="mt-2 flex gap-2">
                            <form action={resolveReminderAction}>
                              <input type="hidden" name="reminderId" value={r.id} />
                              <input type="hidden" name="outcome" value="DONE" />
                              <Button size="xs" type="submit">
                                Done
                              </Button>
                            </form>
                            <form action={resolveReminderAction}>
                              <input type="hidden" name="reminderId" value={r.id} />
                              <input type="hidden" name="outcome" value="CANCELLED" />
                              <Button size="xs" variant="ghost" type="submit">
                                Cancel
                              </Button>
                            </form>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              <ReminderForm action={addReminderAction.bind(null, lead.id)} defaultDue={defaultDue} />
            </CardContent>
          </Card>

          {duplicates.length ? (
            <Card className="border-amber-500/40">
              <CardHeader>
                <CardTitle>Possible duplicates</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 text-sm">
                {duplicates.map((d) => {
                  const other = d.businessAId === id ? d.businessB : d.businessA;
                  return (
                    <div key={d.id} className="rounded-lg border p-2.5">
                      <Link href={`/leads/${other.id}`} className="font-medium underline">
                        {other.name}
                      </Link>
                      <p className="text-xs text-muted-foreground">
                        {[other.city, other.postcode].filter(Boolean).join(", ")} · match {d.score}%
                      </p>
                      <p className="mt-1 text-xs">{(d.reasons as string[]).join("; ")}</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <form action={mergeAction}>
                          <input type="hidden" name="survivorId" value={id} />
                          <input type="hidden" name="loserId" value={other.id} />
                          <Button size="xs" type="submit">
                            Merge into this lead
                          </Button>
                        </form>
                        <form action={dismissDuplicateAction}>
                          <input type="hidden" name="candidateId" value={d.id} />
                          <Button size="xs" variant="ghost" type="submit">
                            Not a duplicate
                          </Button>
                        </form>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Sources and evidence</CardTitle>
              <CardDescription>Where and when each piece of information was found.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm">
              {lead.sources.map((s) => (
                <div key={s.id} className="rounded-lg border p-2.5">
                  <p className="font-medium">
                    {SOURCE_LABEL[s.type]}
                    {s.licence ? ` · ${s.licence}` : ""}
                    {s.importRun ? ` · ${s.importRun.fileName}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(s.discoveredAt)}
                    {s.sourceRef ? ` · ${s.sourceRef}` : ""}
                  </p>
                  {s.sourceUrl ? <p className="mt-1 text-xs break-all">{s.sourceUrl}</p> : null}
                  {s.note ? <p className="mt-1 text-xs text-muted-foreground">{s.note}</p> : null}
                </div>
              ))}
              {lead.evidence.length ? (
                <details>
                  <summary className="cursor-pointer text-xs font-medium">Field evidence ({lead.evidence.length})</summary>
                  <ul className="mt-2 grid gap-1 text-xs">
                    {lead.evidence.map((e) => (
                      <li key={e.id} className="break-words">
                        <span className="font-medium">{e.field}</span>: {e.value}
                        <span className="text-muted-foreground">
                          {" "}
                          · {formatDate(e.capturedAt)}
                          {e.sourceId ? "" : " · manual edit"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
