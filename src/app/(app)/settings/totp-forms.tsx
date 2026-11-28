"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Field, FormMessage, SubmitButton, type ActionState } from "@/components/forms";
import { confirmTotpAction, disableTotpAction } from "./actions";

function CodeForm({ action, label, button, variant }: { action: typeof confirmTotpAction; label: string; button: string; variant?: "default" | "destructive" }) {
  const [state, formAction] = useActionState<ActionState, FormData>(action, {});
  return (
    <form action={formAction} className="grid max-w-xs gap-3">
      <FormMessage state={state} />
      <Field label={label} htmlFor={`code-${button}`}>
        <Input id={`code-${button}`} name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required />
      </Field>
      <div>
        <SubmitButton variant={variant}>{button}</SubmitButton>
      </div>
    </form>
  );
}

export function ConfirmTotpForm() {
  return <CodeForm action={confirmTotpAction} label="Code from the app" button="Turn on" />;
}

export function DisableTotpForm() {
  return <CodeForm action={disableTotpAction} label="Current code" button="Turn off" variant="destructive" />;
}
