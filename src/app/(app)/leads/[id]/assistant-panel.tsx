"use client";

import { useActionState, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { ActionForm } from "@/components/action-form";
import { Field, SubmitButton } from "@/components/forms";
import { Textarea } from "@/components/ui/textarea";
import { preparePromptAction, saveAnswerAction, type PrepareState } from "./assistant-actions";

const ACTIONS = [
  { key: "first-email", label: "Generate first email", task: "FIRST_CONTACT", channel: "EMAIL" },
  { key: "first-instagram", label: "Generate Instagram DM", task: "FIRST_CONTACT", channel: "INSTAGRAM" },
  { key: "first-whatsapp", label: "Generate WhatsApp message", task: "FIRST_CONTACT", channel: "WHATSAPP" },
  { key: "follow-up", label: "Generate follow-up", task: "FOLLOW_UP", channel: null },
  { key: "reply", label: "Generate reply to their message", task: "REPLY", channel: null },
  { key: "objection", label: "Generate objection response", task: "OBJECTION", channel: null },
  { key: "negotiation", label: "Generate negotiation response", task: "NEGOTIATION", channel: null },
] as const;
const RESPONSE = new Set(["REPLY", "OBJECTION", "NEGOTIATION"]);

/** Prepare with Claude: build the prompt, copy it to claude.ai, paste the answer back. */
export function AssistantPanel({ businessId, channels }: { businessId: string; channels: { EMAIL: boolean; INSTAGRAM: boolean; WHATSAPP: boolean } }) {
  const [actionKey, setActionKey] = useState<(typeof ACTIONS)[number]["key"]>("first-email");
  const [channel, setChannel] = useState<"EMAIL" | "INSTAGRAM" | "WHATSAPP">("EMAIL");
  const [state, prepare, pending] = useActionState<PrepareState, FormData>(preparePromptAction, {});
  const action = ACTIONS.find((a) => a.key === actionKey)!;
  const chosenChannel = action.channel ?? channel;
  const needsTheirMessage = RESPONSE.has(action.task);

  return (
    <div className="grid gap-4 text-sm">
      <form action={prepare} className="grid gap-3">
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="task" value={action.task} />
        <input type="hidden" name="channel" value={chosenChannel} />
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="What to write">
          {ACTIONS.map((a) => (
            <button
              key={a.key}
              type="button"
              role="radio"
              aria-checked={actionKey === a.key}
              onClick={() => setActionKey(a.key)}
              className={`rounded-full border px-2.5 py-1 text-xs hover:bg-muted ${actionKey === a.key ? "bg-muted font-medium" : ""}`}
            >
              {a.label}
            </button>
          ))}
        </div>
        {action.channel === null ? (
          <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label="Channel">
            <span className="text-xs text-muted-foreground">Channel:</span>
            {(["EMAIL", "INSTAGRAM", "WHATSAPP"] as const).map((c) => (
              <label key={c} className={`flex items-center gap-1 ${channels[c] ? "" : "opacity-50"}`}>
                <input type="radio" name="channelPick" checked={channel === c} disabled={!channels[c]} onChange={() => setChannel(c)} className="accent-primary" />
                {c === "EMAIL" ? "Email" : c === "INSTAGRAM" ? "Instagram" : "WhatsApp"}
              </label>
            ))}
          </div>
        ) : null}
        {needsTheirMessage ? (
          <Field
            label="Their message"
            htmlFor="theirMessage"
            hint={chosenChannel === "EMAIL" ? "Optional for email: their latest email from the inbox is used if you leave this empty." : "Paste their Instagram or WhatsApp message here."}
          >
            <Textarea id="theirMessage" name="theirMessage" rows={3} defaultValue={state.theirMessage ?? ""} />
          </Field>
        ) : null}
        {!channels[chosenChannel] ? (
          <p className="text-xs text-destructive">
            {chosenChannel === "EMAIL" ? "This lead has no email address." : chosenChannel === "WHATSAPP" ? "This lead has no phone number for WhatsApp." : "No Instagram link is known for this lead (you can still write; add their profile link to the lead to open it directly)."}
          </p>
        ) : null}
        <div>
          <SubmitButton disabled={pending}>Prepare with Claude</SubmitButton>
        </div>
        {state.error ? <p className="text-sm text-destructive">{state.error}</p> : null}
      </form>

      {state.prompt ? (
        <div className="grid gap-3 rounded-lg border p-3">
          <p className="font-medium">1. Copy this prompt and paste it into Claude (your own claude.ai account).</p>
          <div className="flex flex-wrap gap-2">
            <CopyButton text={state.prompt} label="Copy prompt" variant="default" />
            <a href="https://claude.ai/new" target="_blank" rel="noreferrer" className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
              Open claude.ai
            </a>
          </div>
          <Textarea readOnly value={state.prompt} rows={6} aria-label="Prompt for Claude" className="font-mono text-xs" />
          <ActionForm action={saveAnswerAction} className="grid gap-2">
            <input type="hidden" name="businessId" value={businessId} />
            <input type="hidden" name="task" value={state.task} />
            <input type="hidden" name="channel" value={state.channel} />
            <input type="hidden" name="theirMessage" value={state.theirMessage ?? ""} />
            <Field label="2. Paste Claude's whole answer here" htmlFor="answer" hint="Including the ```json block. The app checks prices, discounts, links and promises against your playbooks.">
              <Textarea id="answer" name="answer" rows={6} required className="font-mono text-xs" />
            </Field>
            <div>
              <SubmitButton>Save Claude&apos;s answer as a draft</SubmitButton>
            </div>
          </ActionForm>
        </div>
      ) : null}
    </div>
  );
}
