import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowDownIcon, ArrowUpIcon, CopyIcon } from "lucide-react";
import type { CampaignStatus } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { listLeads, parseLeadFilters } from "@/lib/leads/queries";
import { CATEGORY_LABEL, LEGAL_FORM_LABEL, STAGE_LABEL, STAGES } from "@/lib/leads/constants";
import { assessLead, isReviewCondition, type EligibilityResult } from "@/lib/outreach/eligibility";
import { renderForEnrollment } from "@/lib/outreach/messages";
import { VARIABLES } from "@/lib/outreach/personalize";
import { getPolicy } from "@/lib/outreach/policy";
import { formatDateTime } from "@/lib/format";
import { ScoreBadge } from "@/components/badges";
import { CampaignStatusBadge, DecisionBadge, MessageStatusBadge, SimulatedBadge } from "@/components/outreach-badges";
import { campaignAutoSendAction } from "../../outreach/autosend-actions";
import { ActionForm } from "@/components/action-form";
import { NativeSelect, SubmitButton } from "@/components/forms";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  addStepAction,
  campaignStatusAction,
  contactReviewAction,
  deleteStepAction,
  draftStepAction,
  duplicateCampaignAction,
  enrollAction,
  excludeAction,
  moveStepAction,
  refreshDraftsAction,
  saveAudienceAction,
  updateCampaignAction,
  updateStepAction,
} from "../actions";
import { SelectGroup, StepForm } from "./client";

export const metadata: Metadata = { title: "Campaign" };

const TABS = ["overview", "sequence", "audience", "recipients", "messages"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { overview: "Overview", sequence: "Sequence", audience: "Choose recipients", recipients: "Recipients", messages: "Messages" };

const NEXT: Record<CampaignStatus, { to: CampaignStatus; label: string; variant?: "outline" | "destructive" }[]> = {
  DRAFT: [{ to: "READY_FOR_REVIEW", label: "Mark ready for review" }],
  READY_FOR_REVIEW: [
    { to: "ACTIVE", label: "Activate" },
    { to: "DRAFT", label: "Back to draft", variant: "outline" },
  ],
  ACTIVE: [{ to: "PAUSED", label: "Pause", variant: "outline" }],
  PAUSED: [{ to: "ACTIVE", label: "Resume" }],
  ARCHIVED: [],
};

export default async function CampaignPage({ params, searchParams }: PageProps<"/campaigns/[id]">) {
  await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const tab: Tab = typeof sp.tab === "string" && (TABS as readonly string[]).includes(sp.tab) ? (sp.tab as Tab) : "overview";
  const c = await prisma.campaign.findUnique({ where: { id }, include: { steps: { orderBy: { position: "asc" } } } });
  if (!c) notFound();
  const archived = c.status === "ARCHIVED";

  return (
    <div className="grid gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="mb-1 text-xs text-muted-foreground">
            <Link href="/campaigns" className="hover:underline">
              Campaigns
            </Link>{" "}
            / {c.countryCode}
          </div>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
            {c.name} <CampaignStatusBadge status={c.status} />
          </h1>
          {c.description ? <p className="mt-1 text-sm text-muted-foreground">{c.description}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {NEXT[c.status].map((n) => (
            <ActionForm key={n.to} action={campaignStatusAction}>
              <input type="hidden" name="campaignId" value={c.id} />
              <input type="hidden" name="status" value={n.to} />
              <SubmitButton variant={n.variant}>{n.label}</SubmitButton>
            </ActionForm>
          ))}
          {!archived ? (
            <ActionForm action={campaignAutoSendAction} className="flex items-center gap-2">
              <input type="hidden" name="campaignId" value={c.id} />
              <input type="hidden" name="on" value={c.autoSend ? "0" : "1"} />
              <SubmitButton variant="outline">{c.autoSend ? `Automatic sending: on (max ${c.dailyCap}/day) · turn off` : "Send automatically when due"}</SubmitButton>
            </ActionForm>
          ) : null}
          <form action={duplicateCampaignAction}>
            <input type="hidden" name="campaignId" value={c.id} />
            <Button type="submit" variant="outline">
              <CopyIcon /> Duplicate
            </Button>
          </form>
          {!archived ? (
            <ActionForm action={campaignStatusAction}>
              <input type="hidden" name="campaignId" value={c.id} />
              <input type="hidden" name="status" value="ARCHIVED" />
              <SubmitButton variant="destructive">Archive</SubmitButton>
            </ActionForm>
          ) : null}
        </div>
      </div>

      <nav className="flex flex-wrap gap-1 border-b pb-2" aria-label="Campaign sections">
        {TABS.map((t) => (
          <Link
            key={t}
            href={`/campaigns/${c.id}?tab=${t}`}
            aria-current={tab === t ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-sm hover:bg-muted", tab === t && "bg-muted font-medium")}
          >
            {TAB_LABEL[t]}
          </Link>
        ))}
      </nav>

      {tab === "overview" ? <Overview campaignId={c.id} /> : null}
      {tab === "sequence" ? <Sequence campaignId={c.id} previewId={typeof sp.preview === "string" ? sp.preview : undefined} /> : null}
      {tab === "audience" ? <Audience campaignId={c.id} sp={sp} /> : null}
      {tab === "recipients" ? <Recipients campaignId={c.id} /> : null}
      {tab === "messages" ? <Messages campaignId={c.id} /> : null}
    </div>
  );
}

// ─── Overview ──────────────────────────────────────────────────────────

async function Overview({ campaignId }: { campaignId: string }) {
  const c = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  const [enroll, msgs, events, history] = await Promise.all([
    prisma.campaignEnrollment.groupBy({ by: ["eligibility", "status"], where: { campaignId }, _count: { _all: true } }),
    prisma.outreachMessage.groupBy({ by: ["status"], where: { campaignId }, _count: { _all: true } }),
    prisma.outreachEvent.groupBy({ by: ["type"], where: { campaignId }, _count: { _all: true } }),
    prisma.outreachEvent.findMany({ where: { campaignId }, orderBy: { occurredAt: "desc" }, take: 40 }),
  ]);
  const e = (pick: (r: (typeof enroll)[number]) => boolean) => enroll.filter(pick).reduce((s, r) => s + r._count._all, 0);
  const m = (s: string) => msgs.find((r) => r.status === s)?._count._all ?? 0;
  const ev = (t: string) => events.find((r) => r.type === t)?._count._all ?? 0;
  const businesses = await prisma.business.findMany({ where: { id: { in: history.map((h) => h.businessId).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });

  const stat = (label: string, value: number, hint?: string) => (
    <Card>
      <CardContent className="grid gap-0.5">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
      </CardContent>
    </Card>
  );

  return (
    <div className="grid gap-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stat("Recipients", e(() => true), `${e((r) => r.status === "EXCLUDED")} excluded · ${e((r) => r.status === "STOPPED")} stopped`)}
        {stat("Eligible", e((r) => r.eligibility === "ELIGIBLE"), "at enrolment")}
        {stat("Needs review", e((r) => r.eligibility === "REVIEW_REQUIRED"), "at enrolment")}
        {stat("Blocked", e((r) => r.eligibility === "BLOCKED"), "at enrolment")}
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Performance <SimulatedBadge />
          </CardTitle>
          <CardDescription>Every send and provider event in Phase 3 is simulated: nothing was really sent, delivered or opened. Opens are not tracked.</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
          {[
            ["Awaiting approval", m("DRAFT")],
            ["Approved", m("APPROVED")],
            ["Rejected", m("REJECTED")],
            ["Sent (simulated)", m("SENT")],
            ["Delivered (simulated)", ev("DELIVERED")],
            ["Bounced", ev("BOUNCED")],
            ["Replies", ev("REPLIED")],
            ["Unsubscribes", ev("UNSUBSCRIBED")],
          ].map(([label, value]) => (
            <div key={label as string} className="flex justify-between border-b py-1">
              <span className="text-muted-foreground">{label}</span>
              <span className="tabular-nums">{value}</span>
            </div>
          ))}
        </CardContent>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Details</CardTitle>
          </CardHeader>
          <CardContent>
            <ActionForm action={updateCampaignAction.bind(null, c.id)} className="grid gap-3">
              <Input name="name" defaultValue={c.name} aria-label="Campaign name" required maxLength={120} disabled={c.status === "ARCHIVED"} />
              <Textarea name="description" defaultValue={c.description ?? ""} rows={2} aria-label="Description" disabled={c.status === "ARCHIVED"} />
              <Input name="countryCode" defaultValue={c.countryCode} aria-label="Country" maxLength={2} disabled={c.status === "ARCHIVED"} />
              {c.status !== "ARCHIVED" ? (
                <div>
                  <SubmitButton size="sm" variant="outline">
                    Save details
                  </SubmitButton>
                </div>
              ) : null}
            </ActionForm>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Campaign history</CardTitle>
            <CardDescription>Append-only. Simulated events are marked.</CardDescription>
          </CardHeader>
          <CardContent>
            {history.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing yet.</p>
            ) : (
              <ul className="grid gap-2 text-sm">
                {history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-xs text-muted-foreground tabular-nums">{formatDateTime(h.occurredAt)}</span>
                    {h.businessId ? <span className="font-medium">{businesses.find((b) => b.id === h.businessId)?.name}</span> : null}
                    <span>{h.summary}</span>
                    {h.simulated && ["SENT", "DELIVERED", "BOUNCED", "REPLIED", "UNSUBSCRIBED", "COMPLAINED"].includes(h.type) ? <SimulatedBadge /> : null}
                    {h.messageId ? (
                      <Link href={`/outreach/messages/${h.messageId}`} className="text-xs underline">
                        message
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ─── Sequence ──────────────────────────────────────────────────────────

async function Sequence({ campaignId, previewId }: { campaignId: string; previewId?: string }) {
  const c = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { steps: { orderBy: { position: "asc" } } } });
  const archived = c.status === "ARCHIVED";
  const enrollments = await prisma.campaignEnrollment.findMany({ where: { campaignId }, orderBy: { createdAt: "asc" }, take: 200 });
  const names = await prisma.business.findMany({ where: { id: { in: enrollments.map((e) => e.businessId) } }, select: { id: true, name: true } });
  const preview = enrollments.find((e) => e.id === previewId) ?? enrollments[0] ?? null;
  const previews = preview ? await Promise.all(c.steps.map((s) => renderForEnrollment(prisma, { enrollmentId: preview.id, stepId: s.id }))) : [];

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="grid content-start gap-4">
        {c.steps.length === 0 ? <p className="text-sm text-muted-foreground">No steps yet. Add the first one below.</p> : null}
        <ol className="grid gap-4">
          {c.steps.map((s, i) => (
            <li key={s.id}>
              <Card>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    <span className="grid size-6 place-items-center rounded-full bg-primary text-xs text-primary-foreground">{s.position}</span>
                    {s.name}
                    <span className="text-xs font-normal text-muted-foreground">{i === 0 ? "sent first" : `${s.delayDays} day(s) after step ${s.position - 1}`}</span>
                  </CardTitle>
                  {!archived ? (
                    <div className="flex gap-1">
                      {(["up", "down"] as const).map((d) => (
                        <form key={d} action={moveStepAction}>
                          <input type="hidden" name="stepId" value={s.id} />
                          <input type="hidden" name="direction" value={d} />
                          <Button
                            type="submit"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={`Move ${s.name} ${d}`}
                            disabled={(d === "up" && i === 0) || (d === "down" && i === c.steps.length - 1)}
                          >
                            {d === "up" ? <ArrowUpIcon /> : <ArrowDownIcon />}
                          </Button>
                        </form>
                      ))}
                      <ActionForm action={deleteStepAction}>
                        <input type="hidden" name="stepId" value={s.id} />
                        <Button type="submit" size="xs" variant="ghost">
                          Delete
                        </Button>
                      </ActionForm>
                    </div>
                  ) : null}
                </CardHeader>
                <CardContent>
                  {archived ? (
                    <pre className="text-xs whitespace-pre-wrap">{`${s.subject}\n\n${s.body}`}</pre>
                  ) : (
                    <StepForm action={updateStepAction.bind(null, s.id)} step={s} first={i === 0} submitLabel="Save step" />
                  )}
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
        {!archived ? (
          <Card>
            <CardHeader>
              <CardTitle>Add a step</CardTitle>
            </CardHeader>
            <CardContent>
              <StepForm action={addStepAction.bind(null, c.id)} first={c.steps.length === 0} submitLabel="Add step" />
            </CardContent>
          </Card>
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle>Personalisation</CardTitle>
            <CardDescription>
              Only verified CRM data is used. Write <code>{"{{variable|fallback}}"}</code> to give a generic alternative; without a fallback, a missing value blocks approval.
              Use <code>{"{{#variable}}…{{/variable}}"}</code> for text that appears only when the value exists.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1 text-xs">
              {Object.entries(VARIABLES).map(([k, label]) => (
                <li key={k}>
                  <code className="rounded bg-muted px-1">{`{{${k}}}`}</code> {label}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">
              The checker flags claims the system can&apos;t back up (&ldquo;I visited your website&rdquo;, &ldquo;we tested your booking&rdquo;, compliments, reviews, guarantees).
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="content-start">
        <CardHeader>
          <CardTitle>Preview</CardTitle>
          <CardDescription>Exactly what each recipient would get. Not saved until you draft messages.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {enrollments.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Choose recipients first (
              <Link href={`/campaigns/${c.id}?tab=audience`} className="underline">
                Choose recipients
              </Link>
              ) to preview real CRM data.
            </p>
          ) : (
            <form className="flex gap-2">
              <input type="hidden" name="tab" value="sequence" />
              <NativeSelect name="preview" defaultValue={preview?.id} aria-label="Preview recipient">
                {enrollments.map((e) => (
                  <option key={e.id} value={e.id}>
                    {names.find((n) => n.id === e.businessId)?.name}
                  </option>
                ))}
              </NativeSelect>
              <Button type="submit" size="sm" variant="outline">
                Show
              </Button>
            </form>
          )}
          {previews.map((p, i) => (
            <div key={c.steps[i].id} className="grid gap-2 rounded-lg border p-3">
              <p className="text-xs font-medium text-muted-foreground">
                Step {c.steps[i].position} · to {p.contact?.value ?? "no email"}
              </p>
              <p className="text-sm font-medium">{p.subject}</p>
              <pre className="font-sans text-sm whitespace-pre-wrap">{p.content}</pre>
              <pre className="rounded border border-dashed bg-muted/40 p-2 font-sans text-xs whitespace-pre-wrap text-muted-foreground" title="Built by the server from Settings; can't be edited">
                {p.footer.trim()}
              </pre>
              {p.warnings.length ? (
                <ul className="grid gap-1 text-xs">
                  {p.warnings.map((w, j) => (
                    <li key={j} className={w.severity === "block" ? "text-destructive" : w.severity === "warn" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>
                      {w.severity === "block" ? "Blocks approval: " : w.severity === "warn" ? "Check: " : ""}
                      {w.message}
                    </li>
                  ))}
                </ul>
              ) : null}
              <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground">Where each value came from</summary>
                <ul className="mt-1 grid gap-0.5">
                  {p.used.map((u) => (
                    <li key={u.variable} className="break-words">
                      <code>{u.variable}</code> = {u.value ?? <em>fallback &ldquo;{u.fallbackUsed}&rdquo;</em>} · {u.field}
                      {u.sourceUrl ? ` · ${u.sourceUrl}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Audience ──────────────────────────────────────────────────────────

async function Audience({ campaignId, sp }: { campaignId: string; sp: Record<string, string | string[] | undefined> }) {
  const c = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  const fromQuery = Object.keys(sp).some((k) => k !== "tab");
  const filters = parseLeadFilters(fromQuery ? sp : ((c.audienceFilter as Record<string, string>) ?? {}));
  const { rows, total } = await listLeads(prisma, { ...filters, page: 1 });
  const enrolled = new Set((await prisma.campaignEnrollment.findMany({ where: { campaignId }, select: { businessId: true } })).map((e) => e.businessId));
  const assessed = await Promise.all(rows.map(async (r) => ({ r, a: await assessLead(prisma, { businessId: r.id, campaignCountry: c.countryCode }) })));
  const archived = c.status === "ARCHIVED";

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Audience filter</CardTitle>
          <CardDescription>Uses the same filters as the Lead Database. Nobody is enrolled until you tick them and press Enrol.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={saveAudienceAction.bind(null, c.id)} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Input name="q" placeholder="Search…" defaultValue={filters.q} aria-label="Search" className="sm:col-span-2" />
            <NativeSelect name="stage" defaultValue={filters.stage ?? ""} aria-label="Stage">
              <option value="">All stages</option>
              {STAGES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect name="minScore" defaultValue={filters.minScore?.toString() ?? ""} aria-label="Minimum score">
              <option value="">Any score</option>
              {[40, 60, 70, 80, 90].map((n) => (
                <option key={n} value={n}>
                  Score ≥ {n}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect name="legalForm" defaultValue={filters.legalForm ?? ""} aria-label="Legal form">
              <option value="">Any legal form</option>
              {Object.entries(LEGAL_FORM_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </NativeSelect>
            <Input name="city" placeholder="City" defaultValue={filters.city} aria-label="City" />
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit" variant="outline" disabled={archived}>
                Apply and save filter
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <ActionForm action={enrollAction} className="grid gap-3">
        <input type="hidden" name="campaignId" value={c.id} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {total} lead(s) match{total > rows.length ? ` (showing ${rows.length})` : ""}. Eligibility is checked now and again before every approval and send.
          </p>
          <div className="flex gap-2">
            <SelectGroup group="eligible" label="Tick all eligible" />
            <SubmitButton size="sm" pendingText="Enrolling…">
              Enrol selected
            </SubmitButton>
          </div>
        </div>
        <ul className="grid gap-2">
          {assessed.map(({ r, a }) => {
            const already = enrolled.has(r.id);
            return (
              <li key={r.id} className="flex flex-wrap items-start gap-3 rounded-lg border p-3 text-sm">
                <input
                  type="checkbox"
                  name="businessIds"
                  value={r.id}
                  aria-label={`Select ${r.name}`}
                  data-group={a.decision === "ELIGIBLE" && !already ? "eligible" : "other"}
                  disabled={already || archived}
                  className="mt-1 size-4 accent-primary"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/leads/${r.id}`} className="font-medium hover:underline">
                      {r.name}
                    </Link>
                    <ScoreBadge score={r.score} />
                    <DecisionBadge decision={a.decision} />
                    {already ? <span className="text-xs text-muted-foreground">already in this campaign</span> : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {CATEGORY_LABEL[r.category]} · {r.city ?? "—"} · {STAGE_LABEL[r.stage]} · {LEGAL_FORM_LABEL[r.legalForm]}
                    {r.legalStatus === "VERIFIED_MANUAL" ? " (verified)" : " (not verified)"} · {a.email ?? "no email"}
                  </p>
                  {a.reasons.length ? <p className="mt-1 text-xs">{a.reasons.slice(0, 3).join(" · ")}</p> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </ActionForm>
    </div>
  );
}

// ─── Recipients ────────────────────────────────────────────────────────

async function Recipients({ campaignId }: { campaignId: string }) {
  const c = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  const enrollments = await prisma.campaignEnrollment.findMany({ where: { campaignId }, orderBy: { createdAt: "asc" } });
  const businesses = await prisma.business.findMany({ where: { id: { in: enrollments.map((e) => e.businessId) } }, include: { contacts: true } });
  const policy = await getPolicy(prisma, c.countryCode, "DEMO");
  const live = await Promise.all(
    enrollments.map(async (e) => ({ e, a: (await assessLead(prisma, { businessId: e.businessId, campaignCountry: c.countryCode, contactId: e.contactId })) as EligibilityResult })),
  );
  if (!enrollments.length) {
    return (
      <p className="text-sm text-muted-foreground">
        No recipients yet.{" "}
        <Link href={`/campaigns/${c.id}?tab=audience`} className="underline">
          Choose recipients
        </Link>
        .
      </p>
    );
  }
  return (
    <ul className="grid gap-3">
      {live.map(({ e, a }) => {
        const b = businesses.find((x) => x.id === e.businessId)!;
        const contact = b.contacts.find((x) => x.id === e.contactId);
        return (
          <li key={e.id}>
            <Card className={cn(e.status !== "ACTIVE" && "opacity-70")}>
              <CardContent className="grid gap-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/leads/${b.id}`} className="font-medium hover:underline">
                    {b.name}
                  </Link>
                  <DecisionBadge decision={a.decision} />
                  <span className="text-xs text-muted-foreground">
                    now · at enrolment: {e.eligibility.toLowerCase().replace(/_/g, " ")} · {e.status.toLowerCase()}
                    {e.stopReason ? ` (${e.stopReason})` : ""}
                    {e.excludedReason ? ` (${e.excludedReason})` : ""}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {contact?.value ?? "No email"} · recipient type: {a.recipientType.toLowerCase().replace(/_/g, " ")}
                </p>
                {/* Shown on the card (not only as a form message) because each review form disappears once answered. */}
                {a.checks
                  .filter((ch) => isReviewCondition(ch.code) && (ch.outcome === "pass" || ch.outcome === "block") && /Reviewed and blocked|Cleared by a recorded review/.test(ch.detail))
                  .map((ch) => (
                    <p key={ch.code} className={cn("text-xs", ch.outcome === "block" ? "text-destructive" : "text-emerald-700 dark:text-emerald-300")}>
                      {ch.label} recorded ({ch.outcome === "pass" ? "allowed" : "blocked"}): {ch.detail.replace(/^.*?(Cleared by a recorded review|Reviewed and blocked): /, "")}
                    </p>
                  ))}
                <details>
                  <summary className="cursor-pointer text-xs text-muted-foreground">Why? ({a.checks.length} checks)</summary>
                  <ul className="mt-2 grid gap-1 text-xs">
                    {a.checks.map((ch) => (
                      <li key={ch.code + ch.detail}>
                        <span
                          className={cn(
                            "mr-1 inline-block w-14 font-medium",
                            ch.outcome === "block" ? "text-destructive" : ch.outcome === "review" ? "text-amber-700 dark:text-amber-300" : ch.outcome === "pass" ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground",
                          )}
                        >
                          {ch.outcome}
                        </span>
                        {ch.label}: {ch.detail}
                      </li>
                    ))}
                  </ul>
                </details>
                {e.status === "ACTIVE" ? (
                  <div className="grid gap-2 md:grid-cols-2">
                    {policy && contact
                      ? a.checks
                          .filter((ch) => ch.outcome === "review" && isReviewCondition(ch.code))
                          .map((ch) => (
                            <ActionForm key={ch.code} action={contactReviewAction} className="grid gap-2 rounded-lg border p-2.5">
                              <p className="text-xs font-medium">
                                Review &ldquo;{ch.label}&rdquo; for {contact.value}
                              </p>
                              <p className="text-xs text-muted-foreground">{ch.detail}. This review answers this check only.</p>
                              <input type="hidden" name="contactId" value={contact.id} />
                              <input type="hidden" name="businessId" value={b.id} />
                              <input type="hidden" name="condition" value={ch.code} />
                              <input type="hidden" name="policyVersion" value={policy.version} />
                              <Textarea name="legalBasis" rows={2} required placeholder="What you checked and the basis you're relying on" aria-label={`${ch.label}: what you checked`} />
                              <div className="flex gap-2">
                                <Button type="submit" size="xs" name="decision" value="ELIGIBLE">
                                  Allow
                                </Button>
                                <Button type="submit" size="xs" variant="destructive" name="decision" value="BLOCKED">
                                  Block
                                </Button>
                              </div>
                            </ActionForm>
                          ))
                      : null}
                    <ActionForm action={excludeAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="enrollmentId" value={e.id} />
                      <Input name="reason" placeholder="Reason to exclude" aria-label={`Reason to exclude ${b.name}`} className="h-7 max-w-56 text-xs" />
                      <Button type="submit" size="xs" variant="outline">
                        Exclude
                      </Button>
                    </ActionForm>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

// ─── Messages ──────────────────────────────────────────────────────────

async function Messages({ campaignId }: { campaignId: string }) {
  const c = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { steps: { orderBy: { position: "asc" } } } });
  const messages = await prisma.outreachMessage.findMany({ where: { campaignId }, orderBy: [{ createdAt: "asc" }] });
  const names = await prisma.business.findMany({ where: { id: { in: messages.map((m) => m.businessId) } }, select: { id: true, name: true } });
  const archived = c.status === "ARCHIVED";
  return (
    <div className="grid gap-4">
      {!archived ? (
        <div className="flex flex-wrap gap-2">
          {c.steps.map((s) => (
            <ActionForm key={s.id} action={draftStepAction}>
              <input type="hidden" name="campaignId" value={c.id} />
              <input type="hidden" name="stepId" value={s.id} />
              <SubmitButton size="sm" variant={s.position === 1 ? "default" : "outline"} pendingText="Drafting…">
                Draft step {s.position}
              </SubmitButton>
            </ActionForm>
          ))}
          <ActionForm action={refreshDraftsAction}>
            <input type="hidden" name="campaignId" value={c.id} />
            <SubmitButton size="sm" variant="ghost">
              Refresh unedited drafts
            </SubmitButton>
          </ActionForm>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Drafting never approves. Blocked recipients are skipped. Follow-ups are drafted automatically after the previous step is sent, and still need approval.
      </p>
      {c.steps.map((s) => {
        const list = messages.filter((m) => m.stepId === s.id);
        return (
          <Card key={s.id}>
            <CardHeader>
              <CardTitle>
                Step {s.position}: {s.name} <span className="text-sm font-normal text-muted-foreground">({list.length})</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {list.length === 0 ? (
                <p className="text-sm text-muted-foreground">No messages for this step yet.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {list.map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <Link href={`/outreach/messages/${m.id}`} className="min-w-0 hover:underline">
                        <span className="font-medium">{names.find((n) => n.id === m.businessId)?.name}</span>{" "}
                        <span className="text-muted-foreground">· {m.subject}</span>
                      </Link>
                      <span className="flex items-center gap-2 text-xs">
                        {m.scheduledFor && m.status !== "SENT" ? <span className="text-muted-foreground">due {formatDateTime(m.scheduledFor)}</span> : null}
                        <MessageStatusBadge status={m.status} simulated={m.simulated} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        );
      })}
      <Link href="/outreach/queue" className={buttonVariants({ variant: "outline", className: "w-fit" })}>
        Open the approval queue
      </Link>
    </div>
  );
}
