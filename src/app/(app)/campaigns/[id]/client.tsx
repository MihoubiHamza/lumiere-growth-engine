"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Field, FormMessage, SubmitButton, type ActionState } from "@/components/forms";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

export function StepForm({
  action,
  step,
  first,
  submitLabel,
}: {
  action: Action;
  step?: { name: string; delayDays: number; subject: string; body: string };
  first: boolean;
  submitLabel: string;
}) {
  const [state, formAction] = useActionState<ActionState, FormData>(action, {});
  const v = (k: string, d: string) => state.values?.[k] ?? d;
  const fe = state.fieldErrors ?? {};
  const idp = step ? step.name.replace(/\W+/g, "-").toLowerCase() : "new";
  return (
    <form action={formAction} className="grid gap-3">
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <Field label="Step name" htmlFor={`name-${idp}`} error={fe.name}>
          <Input id={`name-${idp}`} name="name" defaultValue={v("name", step?.name ?? "")} required maxLength={80} />
        </Field>
        <Field label={first ? "Delay" : "Days after previous"} htmlFor={`delay-${idp}`} error={fe.delayDays}>
          <Input id={`delay-${idp}`} name="delayDays" type="number" min={0} max={90} defaultValue={v("delayDays", String(step?.delayDays ?? 3))} disabled={first} />
        </Field>
      </div>
      <Field label="Subject" htmlFor={`subject-${idp}`} error={fe.subject}>
        <Input id={`subject-${idp}`} name="subject" defaultValue={v("subject", step?.subject ?? "")} required maxLength={200} />
      </Field>
      <Field label="Body" htmlFor={`body-${idp}`} error={fe.body} hint="The sender footer and unsubscribe link are added automatically.">
        <Textarea id={`body-${idp}`} name="body" rows={9} defaultValue={v("body", step?.body ?? "")} required className="font-mono text-xs" />
      </Field>
      <div>
        <SubmitButton size="sm">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}

/** Ticks every checkbox with the given data-group inside the closest form. */
export function SelectGroup({ group, label }: { group: string; label: string }) {
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      onClick={(e) => {
        const form = (e.currentTarget as HTMLElement).closest("form");
        form?.querySelectorAll<HTMLInputElement>(`input[data-group="${group}"]`).forEach((i) => {
          if (!i.disabled) i.checked = true;
        });
      }}
    >
      {label}
    </Button>
  );
}
