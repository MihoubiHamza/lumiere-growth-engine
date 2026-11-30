import { prisma } from "@/lib/db";
import { getCommercialPlaybook, getSalesPlaybook } from "@/lib/assistant/playbook";
import { ActionForm } from "@/components/action-form";
import { Field, SubmitButton } from "@/components/forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { saveCommercialPlaybookAction, saveSalesPlaybookAction } from "./playbook-actions";

/** The one sales brain's knowledge: what Yasmine is, and your prices and negotiation limits. */
export async function PlaybookSettings() {
  const [s, c] = await Promise.all([getSalesPlaybook(prisma), getCommercialPlaybook(prisma)]);
  const slots = [0, 1, 2].map((i) => c.packages[i]);

  return (
    <div id="playbook" className="grid gap-6">
      <h2 className="text-lg font-semibold tracking-tight">Sales playbook</h2>
      <Card>
        <CardHeader>
          <CardTitle>What Claude knows about Yasmine (version {s.version})</CardTitle>
          <CardDescription>
            Used for every message on every channel. The starting text was checked against the receptionist project&apos;s features and known limits;
            keep it true. Claude may only claim what&apos;s listed here.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveSalesPlaybookAction} className="grid gap-3 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Signature name (how messages are signed)" htmlFor="pb-sender">
                <Input id="pb-sender" name="senderName" defaultValue={s.senderName} />
              </Field>
              <Field label="Company in signature" htmlFor="pb-business">
                <Input id="pb-business" name="businessName" defaultValue={s.businessName} />
              </Field>
            </div>
            <Field label="The product in a few sentences" htmlFor="pb-product">
              <Textarea id="pb-product" name="product" rows={3} defaultValue={s.product} />
            </Field>
            <Field label="Features (one per line; nothing else may be claimed)" htmlFor="pb-features">
              <Textarea id="pb-features" name="features" rows={6} defaultValue={s.features.join("\n")} />
            </Field>
            <Field label="Limitations (one per line; Claude is honest about them)" htmlFor="pb-limits">
              <Textarea id="pb-limits" name="limitations" rows={5} defaultValue={s.limitations.join("\n")} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Demo website" htmlFor="pb-demo">
                <Input id="pb-demo" name="demoUrl" defaultValue={s.demoUrl} />
              </Field>
              <Field label="Booking link for calls (optional)" htmlFor="pb-booking" hint="For example a free Google Calendar booking page.">
                <Input id="pb-booking" name="bookingLink" defaultValue={s.bookingLink} />
              </Field>
            </div>
            <Field label="About the demo" htmlFor="pb-demonote">
              <Textarea id="pb-demonote" name="demoNote" rows={2} defaultValue={s.demoNote} />
            </Field>
            <Field label="Tone" htmlFor="pb-tone">
              <Textarea id="pb-tone" name="tone" rows={2} defaultValue={s.tone} />
            </Field>
            <Field label="Objections (one per line: objection :: how to answer)" htmlFor="pb-objections">
              <Textarea id="pb-objections" name="objections" rows={6} defaultValue={s.objections.map((o) => `${o.objection} :: ${o.answer}`).join("\n")} />
            </Field>
            <Field label="Never say (one per line)" htmlFor="pb-never">
              <Textarea id="pb-never" name="doNotSay" rows={4} defaultValue={s.doNotSay.join("\n")} />
            </Field>
            <Field label="Hand over to you when (one per line)" htmlFor="pb-escalate">
              <Textarea id="pb-escalate" name="escalateWhen" rows={4} defaultValue={s.escalateWhen.join("\n")} />
            </Field>
            <div>
              <SubmitButton>Save sales playbook</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Prices and negotiation (version {c.version})</CardTitle>
          <CardDescription>
            {c.packages.length
              ? "Claude may only quote these prices, never below the minimums or above the maximum discount. Anything else is flagged for you."
              : "No packages yet: Claude won't state any price, discount or term; price questions are flagged for you."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ActionForm action={saveCommercialPlaybookAction} className="grid gap-4 text-sm">
            <Field label="Currency (3 letters)" htmlFor="cp-currency">
              <Input id="cp-currency" name="currency" defaultValue={c.currency} maxLength={3} className="w-24 uppercase" placeholder="GBP" />
            </Field>
            {slots.map((p, i) => (
              <fieldset key={i} className="grid gap-2 rounded-lg border p-3">
                <legend className="px-1 text-xs text-muted-foreground">Package {i + 1} (leave empty if unused)</legend>
                <div className="grid gap-2 sm:grid-cols-4">
                  <Field label="Id" htmlFor={`p${i}_id`}>
                    <Input id={`p${i}_id`} name={`p${i}_id`} defaultValue={p?.id ?? ""} placeholder="starter" />
                  </Field>
                  <Field label="Name" htmlFor={`p${i}_name`}>
                    <Input id={`p${i}_name`} name={`p${i}_name`} defaultValue={p?.name ?? ""} />
                  </Field>
                  <Field label="Monthly price" htmlFor={`p${i}_monthly`}>
                    <Input id={`p${i}_monthly`} name={`p${i}_monthly`} type="number" step="0.01" min={0} defaultValue={p?.monthlyPrice ?? ""} />
                  </Field>
                  <Field label="Minimum monthly" htmlFor={`p${i}_minMonthly`}>
                    <Input id={`p${i}_minMonthly`} name={`p${i}_minMonthly`} type="number" step="0.01" min={0} defaultValue={p?.minMonthlyPrice ?? ""} />
                  </Field>
                  <Field label="Setup fee" htmlFor={`p${i}_setup`}>
                    <Input id={`p${i}_setup`} name={`p${i}_setup`} type="number" step="0.01" min={0} defaultValue={p?.setupFee ?? ""} />
                  </Field>
                  <Field label="Minimum setup fee" htmlFor={`p${i}_minSetup`}>
                    <Input id={`p${i}_minSetup`} name={`p${i}_minSetup`} type="number" step="0.01" min={0} defaultValue={p?.minSetupFee ?? ""} />
                  </Field>
                  <Field label="Max discount %" htmlFor={`p${i}_maxDiscount`}>
                    <Input id={`p${i}_maxDiscount`} name={`p${i}_maxDiscount`} type="number" min={0} max={100} defaultValue={p?.maxDiscountPercent ?? ""} />
                  </Field>
                </div>
                <Field label="Included (one per line)" htmlFor={`p${i}_includes`}>
                  <Textarea id={`p${i}_includes`} name={`p${i}_includes`} rows={2} defaultValue={p?.includes.join("\n") ?? ""} />
                </Field>
              </fieldset>
            ))}
            <Field label="Payment terms" htmlFor="cp-terms" hint="For example: monthly, by bank transfer or card, cancel any time with 30 days' notice.">
              <Textarea id="cp-terms" name="paymentTerms" rows={2} defaultValue={c.paymentTerms} />
            </Field>
            <Field label="Concessions Claude may offer (one per line)" htmlFor="cp-concessions" hint="For example: setup fee waived for a 6-month commitment.">
              <Textarea id="cp-concessions" name="allowedConcessions" rows={3} defaultValue={c.allowedConcessions.join("\n")} />
            </Field>
            <Field label="Negotiation notes" htmlFor="cp-notes">
              <Textarea id="cp-notes" name="negotiationNotes" rows={2} defaultValue={c.negotiationNotes} />
            </Field>
            <div>
              <SubmitButton>Save prices and negotiation rules</SubmitButton>
            </div>
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}
