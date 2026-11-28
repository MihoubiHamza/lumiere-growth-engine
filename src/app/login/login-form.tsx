"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Field, FormMessage, SubmitButton, type ActionState } from "@/components/forms";
import { loginAction, verifyMfaAction } from "./actions";

export function LoginForm() {
  const [state, action] = useActionState<ActionState, FormData>(loginAction, {});
  return (
    <form action={action} className="grid gap-4">
      <FormMessage state={state} />
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus defaultValue={state.values?.email} />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <SubmitButton pendingText="Signing in…" className="w-full">
        Sign in
      </SubmitButton>
    </form>
  );
}

export function VerifyForm() {
  const [state, action] = useActionState<ActionState, FormData>(verifyMfaAction, {});
  return (
    <form action={action} className="grid gap-4">
      <FormMessage state={state} />
      <Field label="6-digit code from your authenticator app" htmlFor="code">
        <Input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          autoFocus
        />
      </Field>
      <SubmitButton pendingText="Checking…" className="w-full">
        Verify
      </SubmitButton>
    </form>
  );
}
