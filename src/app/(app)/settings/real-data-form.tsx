"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Field, FormMessage, SubmitButton, type ActionState } from "@/components/forms";
import { realDataSettingAction } from "./actions";

export function RealDataForm({ settingOn, envKeySet, sentence }: { settingOn: boolean; envKeySet: boolean; sentence: string }) {
  const [state, action] = useActionState<ActionState, FormData>(realDataSettingAction, {});
  if (settingOn) {
    return (
      <form action={action} className="grid gap-2">
        <FormMessage state={state} />
        <input type="hidden" name="on" value="0" />
        <div>
          <SubmitButton variant="destructive">Turn real-data discovery off</SubmitButton>
        </div>
      </form>
    );
  }
  return (
    <form action={action} className="grid gap-3">
      <FormMessage state={state} />
      <input type="hidden" name="on" value="1" />
      <Field label={`Type exactly: "${sentence}"`} htmlFor="confirmation">
        <Input id="confirmation" name="confirmation" autoComplete="off" disabled={!envKeySet} />
      </Field>
      <div>
        <SubmitButton variant="outline" className={envKeySet ? "" : "pointer-events-none opacity-50"}>
          Turn real-data discovery on
        </SubmitButton>
      </div>
    </form>
  );
}
