"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton, type ActionState } from "@/components/forms";
import { confirmUnsubscribeAction } from "./actions";

export function UnsubscribeForm({ token }: { token: string }) {
  const [state, action] = useActionState<ActionState, FormData>(confirmUnsubscribeAction.bind(null, token), {});
  if (state.ok) return <FormMessage state={state} />;
  return (
    <form action={action} className="grid gap-3">
      <FormMessage state={state} />
      <SubmitButton pendingText="Unsubscribing…">Unsubscribe</SubmitButton>
    </form>
  );
}
