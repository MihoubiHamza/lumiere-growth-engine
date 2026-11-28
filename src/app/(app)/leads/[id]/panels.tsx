"use client";

import { useActionState, useEffect, useRef } from "react";
import { ContactKind, ContactType, LegalForm } from "@/generated/prisma/enums";
import { CONTACT_KIND_LABEL, LEGAL_FORM_LABEL } from "@/lib/leads/constants";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FormMessage, NativeSelect, SubmitButton, type ActionState } from "@/components/forms";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

function useResetOnSuccess(state: ActionState) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);
  return ref;
}

export function ContactForm({ action }: { action: Action }) {
  const [state, formAction] = useActionState<ActionState, FormData>(action, {});
  const ref = useResetOnSuccess(state);
  const fe = state.fieldErrors ?? {};
  const v = (name: string, fallback = "") => state.values?.[name] ?? fallback;
  return (
    <form ref={ref} action={formAction} className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <FormMessage state={state} />
      </div>
      <Field label="Type" htmlFor="c-type">
        <NativeSelect id="c-type" name="type" defaultValue={v("type", ContactType.EMAIL)}>
          <option value={ContactType.EMAIL}>Email</option>
          <option value={ContactType.PHONE}>Phone</option>
          <option value={ContactType.WEB_FORM}>Web form</option>
          <option value={ContactType.OTHER}>Other</option>
        </NativeSelect>
      </Field>
      <Field label="Value" htmlFor="c-value" error={fe.value}>
        <Input id="c-value" name="value" defaultValue={v("value")} required maxLength={300} />
      </Field>
      <Field label="Identifies" htmlFor="c-kind" hint="Is this a generic business address or a specific person?">
        <NativeSelect id="c-kind" name="kind" defaultValue={v("kind", ContactKind.UNKNOWN)}>
          {Object.values(ContactKind).map((k) => (
            <option key={k} value={k}>
              {CONTACT_KIND_LABEL[k]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Person's name (if any)" htmlFor="c-person" error={fe.personName}>
        <Input id="c-person" name="personName" defaultValue={v("personName")} maxLength={120} />
      </Field>
      <Field label="Found at (source URL)" htmlFor="c-source" error={fe.sourceUrl} className="sm:col-span-2">
        <Input id="c-source" name="sourceUrl" defaultValue={v("sourceUrl")} placeholder="https://salon.example/contact" />
      </Field>
      <div className="sm:col-span-2">
        <SubmitButton size="sm">Add contact</SubmitButton>
      </div>
    </form>
  );
}

export function NoteForm({ action }: { action: Action }) {
  const [state, formAction] = useActionState<ActionState, FormData>(action, {});
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={formAction} className="grid gap-2">
      <FormMessage state={state.error ? state : undefined} />
      <Textarea name="body" rows={3} placeholder="Add a note…" aria-label="Note" required maxLength={5000} />
      <div>
        <SubmitButton size="sm">Add note</SubmitButton>
      </div>
    </form>
  );
}

export function ReminderForm({ action, defaultDue }: { action: Action; defaultDue: string }) {
  const [state, formAction] = useActionState<ActionState, FormData>(action, {});
  const ref = useResetOnSuccess(state);
  const fe = state.fieldErrors ?? {};
  return (
    <form ref={ref} action={formAction} className="grid gap-2">
      <FormMessage state={state.error ? state : undefined} />
      <Field label="Follow up on" htmlFor="r-title" error={fe.title}>
        <Input id="r-title" name="title" required maxLength={200} placeholder="e.g. Check booking platform" />
      </Field>
      <Field label="Due (UK time)" htmlFor="r-due" error={fe.dueAt}>
        <Input id="r-due" name="dueAt" type="datetime-local" defaultValue={defaultDue} required />
      </Field>
      <div>
        <SubmitButton size="sm">Set reminder</SubmitButton>
      </div>
    </form>
  );
}

export function LegalStatusForm({ action, current }: { action: Action; current: LegalForm }) {
  const [state, formAction] = useActionState<ActionState, FormData>(action, {});
  const fe = state.fieldErrors ?? {};
  return (
    <form action={formAction} className="grid gap-2">
      <FormMessage state={state} />
      <Field label="Legal form" htmlFor="l-form">
        <NativeSelect id="l-form" name="legalForm" defaultValue={state.values?.legalForm ?? current}>
          {Object.values(LegalForm).map((v) => (
            <option key={v} value={v}>
              {LEGAL_FORM_LABEL[v]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="How was it verified?" htmlFor="l-note" error={fe.note}>
        <Textarea id="l-note" name="note" defaultValue={state.values?.note} rows={2} required maxLength={1000} placeholder="e.g. Company number on the website footer matches Companies House." />
      </Field>
      <div>
        <SubmitButton size="sm" variant="outline">
          Record verification
        </SubmitButton>
      </div>
    </form>
  );
}
