"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FormMessage, SubmitButton, type ActionState } from "@/components/forms";
import { createCampaignAction } from "./actions";

export function NewCampaignForm() {
  const [state, action] = useActionState<ActionState, FormData>(createCampaignAction, {});
  const v = (k: string, d = "") => state.values?.[k] ?? d;
  return (
    <form action={action} className="grid gap-3">
      <FormMessage state={state} />
      <Field label="Campaign name" htmlFor="name" error={state.fieldErrors?.name}>
        <Input id="name" name="name" required maxLength={120} defaultValue={v("name")} placeholder="Manchester hair salons — spring" />
      </Field>
      <Field label="Description" htmlFor="description">
        <Textarea id="description" name="description" rows={2} maxLength={1000} defaultValue={v("description")} />
      </Field>
      <Field label="Country" htmlFor="countryCode" hint="The country's outreach policy (Settings → Outreach) decides eligibility.">
        <Input id="countryCode" name="countryCode" defaultValue={v("countryCode", "GB")} maxLength={2} />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="withSample" defaultChecked className="mt-0.5 size-4 accent-primary" />
        <span>Start with the 3-step sample sequence (introduction, two follow-ups). You can edit every word.</span>
      </label>
      <div>
        <SubmitButton pendingText="Creating…">Create campaign</SubmitButton>
      </div>
    </form>
  );
}
