"use client";

import { FAKE_REPLIES } from "@/lib/inbox/fixtures";
import { NativeSelect } from "@/components/forms";

/** Fills a textarea with one of the fictional example replies. */
export function ReplyExamples({ targetId }: { targetId: string }) {
  return (
    <NativeSelect
      id="sim-example"
      aria-label="Example reply"
      defaultValue=""
      onChange={(e) => {
        const r = FAKE_REPLIES[e.target.value as keyof typeof FAKE_REPLIES];
        const el = document.getElementById(targetId) as HTMLTextAreaElement | null;
        if (r && el) el.value = r.body;
      }}
    >
      <option value="">Choose an example…</option>
      {(Object.keys(FAKE_REPLIES) as (keyof typeof FAKE_REPLIES)[]).map((k) => (
        <option key={k} value={k}>
          {FAKE_REPLIES[k].label}
        </option>
      ))}
    </NativeSelect>
  );
}
