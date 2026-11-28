import { prisma } from "@/lib/db";
import { CONSERVATIVE_DEFAULT_RULES, getPolicy, RECIPIENT_TYPE_LABEL, RECIPIENT_TYPES } from "@/lib/outreach/policy";
import { getSenderIdentity, killSwitchEngaged } from "@/lib/outreach/settings";
import { formatDateTime } from "@/lib/format";
import { ActionForm } from "@/components/action-form";
import { Field, NativeSelect, SubmitButton } from "@/components/forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { killSwitchAction, savePolicyAction, senderIdentityAction } from "./actions";

export async function OutreachSettings() {
  const [killed, sender, demo, live] = await Promise.all([
    killSwitchEngaged(prisma),
    getSenderIdentity(prisma),
    getPolicy(prisma, "GB", "DEMO"),
    getPolicy(prisma, "GB", "LIVE"),
  ]);
  const rules = demo?.rules ?? CONSERVATIVE_DEFAULT_RULES;

  return (
    <div id="outreach" className="grid gap-6">
      <h2 className="text-lg font-semibold tracking-tight">Outreach</h2>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Global kill switch</CardTitle>
            <CardDescription>Engaged by default. While engaged nothing can be sent, not even a simulation. No live email provider exists in this version.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p className={killed ? "font-medium text-emerald-700 dark:text-emerald-300" : "font-medium text-amber-700 dark:text-amber-300"}>
              {killed ? "Engaged: all sending is stopped." : "Released: simulated sending (fake provider) is possible."}
            </p>
            {killed ? (
              <ActionForm action={killSwitchAction} className="grid gap-2">
                <input type="hidden" name="engage" value="0" />
                <label className="flex items-start gap-2">
                  <input type="checkbox" name="confirm" className="mt-0.5 size-4 accent-primary" />
                  <span>I understand this only allows simulated sends with fictional data.</span>
                </label>
                <div>
                  <SubmitButton variant="outline">Release kill switch</SubmitButton>
                </div>
              </ActionForm>
            ) : (
              <ActionForm action={killSwitchAction} className="grid gap-2">
                <input type="hidden" name="engage" value="1" />
                <Input name="reason" placeholder="Reason (optional)" aria-label="Reason for engaging" />
                <div>
                  <SubmitButton variant="destructive">Engage kill switch</SubmitButton>
                </div>
              </ActionForm>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Sender identity</CardTitle>
            <CardDescription>
              Printed in every message footer, with an unsubscribe link. Messages can&apos;t be approved until this is set. Changing it withdraws approvals given
              for the old identity.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm action={senderIdentityAction} className="grid gap-3">
              <Field label="Your name" htmlFor="senderName">
                <Input id="senderName" name="senderName" defaultValue={sender?.senderName} required />
              </Field>
              <Field label="Business name" htmlFor="businessName">
                <Input id="businessName" name="businessName" defaultValue={sender?.businessName} required />
              </Field>
              <Field label="Postal address" htmlFor="postalAddress">
                <Textarea id="postalAddress" name="postalAddress" rows={2} defaultValue={sender?.postalAddress} required />
              </Field>
              <Field label="Reply-to email" htmlFor="replyTo">
                <Input id="replyTo" name="replyTo" type="email" defaultValue={sender?.replyTo} required />
              </Field>
              <div>
                <SubmitButton variant="outline">Save sender identity</SubmitButton>
              </div>
            </ActionForm>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Outreach policy: GB, fictional/test records (demo)</CardTitle>
          <CardDescription>
            Your configuration, not legal advice. Until this policy exists and is marked reviewed, every GB lead is blocked. UK PECR (marketing emails)
            and UK GDPR (personal data) are separate questions: see docs/compliance/outreach-eligibility.md. A sales score never makes a lead eligible.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <p className="text-muted-foreground">
            Status: {demo ? `${demo.status === "REVIEWED" ? "reviewed" : "not reviewed"} · version ${demo.version}${demo.reviewedAt ? ` · reviewed ${formatDateTime(demo.reviewedAt)}` : ""}` : "not configured"}
          </p>
          <ActionForm action={savePolicyAction} className="grid gap-4">
            <input type="hidden" name="countryCode" value="GB" />
            <div className="grid gap-2">
              {RECIPIENT_TYPES.map((t) => (
                <div key={t} className="grid items-center gap-2 sm:grid-cols-[1fr_10rem]">
                  <label htmlFor={`rt_${t}`}>{RECIPIENT_TYPE_LABEL[t]}</label>
                  <NativeSelect id={`rt_${t}`} name={`rt_${t}`} defaultValue={rules.recipientTypes[t]}>
                    {t !== "UNKNOWN" ? <option value="ALLOW">Allow</option> : null}
                    <option value="REVIEW">Needs review</option>
                    <option value="BLOCK">Block</option>
                  </NativeSelect>
                </div>
              ))}
            </div>
            <div className="grid gap-2">
              {(
                [
                  ["requireVerifiedLegalStatus", "Require legal form verified by hand"],
                  ["requireContactProvenance", "Require a recorded source for the email address"],
                  ["requireLegalBasis", "Require a recorded legal-basis review per contact"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2">
                  <input type="checkbox" name={k} defaultChecked={rules[k]} className="size-4 accent-primary" />
                  {label}
                </label>
              ))}
            </div>
            <Field label="Review notes" htmlFor="notes" hint="What you reviewed, and why these rules. Required to mark the policy reviewed.">
              <Textarea id="notes" name="notes" rows={3} defaultValue={demo?.notes ?? ""} />
            </Field>
            <label className="flex items-start gap-2">
              <input type="checkbox" name="reviewed" defaultChecked={demo?.status === "REVIEWED"} className="mt-0.5 size-4 accent-primary" />
              <span>I have reviewed these rules for fictional/test demo records. Saving creates a new version.</span>
            </label>
            <div>
              <SubmitButton>Save policy</SubmitButton>
            </div>
          </ActionForm>
          <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
            Live (real) records: {live ? `policy v${live.version}, not reviewed` : "no policy"}. Live outreach is not available in this version: real records are always blocked
            (no email provider; the Algerian Law 18-07/25-11 and UK reviews are unresolved; the real-data gate is closed).
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
