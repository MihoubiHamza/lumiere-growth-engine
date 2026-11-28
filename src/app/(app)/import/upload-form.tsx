"use client";

import { useActionState } from "react";
import { DataOrigin } from "@/generated/prisma/enums";
import { Input } from "@/components/ui/input";
import { Field, FormMessage, NativeSelect, SubmitButton, type ActionState } from "@/components/forms";
import { uploadCsvAction } from "./actions";

export function UploadForm({ allowReal = false }: { allowReal?: boolean }) {
  const [state, action] = useActionState<ActionState, FormData>(uploadCsvAction, {});
  return (
    <form action={action} className="grid gap-4">
      <FormMessage state={state} />
      <Field label="CSV file (UTF-8, up to 2 MB / 2,000 rows)" htmlFor="file">
        <Input id="file" name="file" type="file" accept=".csv,text/csv" required />
      </Field>
      <Field label="Data origin" htmlFor="dataOrigin">
        <NativeSelect id="dataOrigin" name="dataOrigin" defaultValue={DataOrigin.FICTIONAL}>
          <option value={DataOrigin.FICTIONAL}>Fictional sample</option>
          <option value={DataOrigin.TEST}>Test records</option>
          {allowReal ? <option value={DataOrigin.REAL}>Real businesses</option> : null}
        </NativeSelect>
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirmFictional" className="mt-0.5 size-4 accent-primary" />
        <span>{allowReal ? "I have checked this file and its data source; real data is allowed only after the legal review." : "This file contains fictional or test data only, not real businesses or people."}</span>
      </label>
      <div>
        <SubmitButton pendingText="Checking the file…">Preview import</SubmitButton>
      </div>
    </form>
  );
}
