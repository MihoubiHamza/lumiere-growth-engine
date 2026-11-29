"use client";

import { useActionState, useState } from "react";
import { Field, FormMessage, NativeSelect, SubmitButton, type ActionState } from "@/components/forms";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ContactType, ContactVerification, PipelineStage } from "@/generated/prisma/enums";
import {
  CHANNEL_LABEL,
  CHANNELS,
  contactProblem,
  logStageProblem,
  MEDIUM_LABEL,
  MESSAGE_MEDIA,
  OBJECTION_LABEL,
  OBJECTIONS,
  OUTCOME_LABEL,
  OUTCOMES,
  type Channel,
  type MessageMedium,
} from "@/lib/touchpoints/rules";
import { logTouchpointAction } from "./actions";

type ContactOption = { id: string; type: ContactType; value: string; verification: ContactVerification };

const STAGE_CHOICES: { value: PipelineStage; label: string }[] = [
  { value: "CONTACTED", label: "Contacted" },
  { value: "FOLLOW_UP_SCHEDULED", label: "Follow-up scheduled" },
  { value: "INTERESTED", label: "Interested" },
  { value: "CALL_BOOKED", label: "Call booked" },
  { value: "LOST", label: "Lost" },
];

/** Logs contact made outside the app. The server re-checks every rule. */
export function TouchpointForm({ businessId, contacts, defaultWhen, stage }: { businessId: string; contacts: ContactOption[]; defaultWhen: string; stage: PipelineStage }) {
  const [state, action] = useActionState<ActionState, FormData>(logTouchpointAction, {});
  const v = state.values ?? {};
  const [channel, setChannel] = useState<Channel>((v.channel as Channel) || "CALL");
  const [direction, setDirection] = useState(v.direction || "OUTBOUND");
  const [medium, setMedium] = useState<MessageMedium | "">((v.medium as MessageMedium) || "");
  const fe = state.fieldErrors ?? {};
  const screeningNeeded = channel === "CALL" && direction === "OUTBOUND";
  // Only the contacts this channel can use (the server checks again).
  const usable = contacts.filter((c) => contactProblem(channel, medium || undefined, c) === null);
  const contactRequired = channel === "CALL" || medium === "EMAIL" || medium === "SMS" || medium === "WHATSAPP";
  const stages = STAGE_CHOICES.filter((s) => s.value !== stage && logStageProblem(stage, s.value) === null);

  return (
    <form action={action} className="grid gap-3 text-sm" aria-label="Log a call, visit or message">
      <FormMessage state={state} />
      <input type="hidden" name="businessId" value={businessId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Channel" htmlFor="tp-channel">
          <NativeSelect id="tp-channel" name="channel" value={channel} onChange={(e) => setChannel(e.target.value as Channel)}>
            {CHANNELS.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABEL[c]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Who started it" htmlFor="tp-direction">
          <NativeSelect id="tp-direction" name="direction" value={direction} onChange={(e) => setDirection(e.target.value)}>
            <option value="OUTBOUND">We contacted them</option>
            <option value="INBOUND">They contacted us</option>
          </NativeSelect>
        </Field>
      </div>
      {direction === "INBOUND" ? (
        <fieldset className="grid gap-2 rounded-lg border p-3" aria-label="They contacted us">
          <legend className="px-1 text-xs font-medium">They contacted us</legend>
          <p className="text-xs text-muted-foreground">
            Use this only when they started the contact: they called our number, walked in, or messaged us first. It is recorded even if the lead is blocked, but then it
            can&apos;t add a next step or move the stage. A call, visit or message you started is &ldquo;We contacted them&rdquo;, with every safeguard.
          </p>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" name="inboundConfirmed" className="mt-0.5 size-4 accent-primary" defaultChecked={v.inboundConfirmed === "on"} />
            They contacted us first: this is not a call, visit or message we started.
          </label>
          <Field label="How they got in touch" htmlFor="tp-inbound-how" error={fe.inbound}>
            <Input id="tp-inbound-how" name="inboundHow" defaultValue={v.inboundHow} maxLength={300} placeholder="e.g. they called our number after seeing the flyer" />
          </Field>
        </fieldset>
      ) : null}
      {channel === "MESSAGE" ? (
        <Field label="Sent by" htmlFor="tp-medium" error={fe.medium}>
          <NativeSelect id="tp-medium" name="medium" value={medium} onChange={(e) => setMedium(e.target.value as MessageMedium)} required>
            <option value="" disabled>
              Choose…
            </option>
            {MESSAGE_MEDIA.map((m) => (
              <option key={m} value={m}>
                {MEDIUM_LABEL[m]}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={channel === "CALL" ? "Number called" : contactRequired ? (medium === "EMAIL" ? "Email address" : "Phone number") : "Contact (optional)"}
          htmlFor="tp-contact"
          error={fe.contactId}
        >
          <NativeSelect key={`${channel}-${medium}`} id="tp-contact" name="contactId" defaultValue={v.contactId ?? (contactRequired ? (usable[0]?.id ?? "") : "")} required={contactRequired}>
            {!contactRequired || usable.length === 0 ? <option value="">{contactRequired ? "No suitable contact on this lead" : "None"}</option> : null}
            {usable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.value}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Person spoken to (optional)" htmlFor="tp-name">
          <Input id="tp-name" name="contactName" defaultValue={v.contactName} maxLength={120} placeholder="e.g. owner, front desk" />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="When (UK time)" htmlFor="tp-when" error={fe.occurredAt}>
          <Input id="tp-when" name="occurredAt" type="datetime-local" defaultValue={v.occurredAt ?? defaultWhen} required />
        </Field>
        <Field label="Outcome" htmlFor="tp-outcome" error={fe.outcome}>
          <NativeSelect id="tp-outcome" name="outcome" defaultValue={v.outcome ?? ""} required>
            <option value="" disabled>
              Choose…
            </option>
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {OUTCOME_LABEL[o]}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>

      {screeningNeeded ? (
        <fieldset className="grid gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
          <legend className="px-1 text-xs font-medium">TPS / CTPS screening, declared by you (required for every outbound call)</legend>
          <p className="text-xs text-muted-foreground">
            Check the number yourself against both registers, at most 28 days before the call and before it. The app only records what you declare: it does not and
            can&apos;t check the registers. A listed number can&apos;t be called for marketing.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="You checked TPS at (UK time)" htmlFor="tp-tps">
              <Input id="tp-tps" name="tpsCheckedAt" type="datetime-local" defaultValue={v.tpsCheckedAt} required />
            </Field>
            <Field label="TPS result you saw" htmlFor="tp-tps-result">
              <NativeSelect id="tp-tps-result" name="tpsResult" defaultValue={v.tpsResult ?? ""} required>
                <option value="" disabled>
                  Choose…
                </option>
                <option value="not_listed">Not listed</option>
                <option value="listed">Listed</option>
              </NativeSelect>
            </Field>
            <Field label="You checked CTPS at (UK time)" htmlFor="tp-ctps">
              <Input id="tp-ctps" name="ctpsCheckedAt" type="datetime-local" defaultValue={v.ctpsCheckedAt} required />
            </Field>
            <Field label="CTPS result you saw" htmlFor="tp-ctps-result">
              <NativeSelect id="tp-ctps-result" name="ctpsResult" defaultValue={v.ctpsResult ?? ""} required>
                <option value="" disabled>
                  Choose…
                </option>
                <option value="not_listed">Not listed</option>
                <option value="listed">Listed</option>
              </NativeSelect>
            </Field>
          </div>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" name="screeningDeclared" className="mt-0.5 size-4 accent-primary" defaultChecked={v.screeningDeclared === "on"} />
            I checked this number against the TPS and CTPS registers myself, at the times above, and saw the results above.
          </label>
        </fieldset>
      ) : null}

      <fieldset className="grid gap-1">
        <legend className="mb-1 text-xs font-medium">Objections (up to 4)</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {OBJECTIONS.map((o) => (
            <label key={o} className="flex items-center gap-2 text-xs">
              <input type="checkbox" name="objections" value={o} className="size-4 accent-primary" />
              {OBJECTION_LABEL[o]}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Their words (optional)" htmlFor="tp-quote">
        <Input id="tp-quote" name="quote" defaultValue={v.quote} maxLength={500} placeholder="What they said, as close to word for word as possible" />
      </Field>
      <Field label="Notes (optional, saved as a lead note)" htmlFor="tp-notes">
        <Textarea id="tp-notes" name="notes" rows={2} defaultValue={v.notes} maxLength={5000} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <Field label="Next step (optional, creates a task)" htmlFor="tp-next" error={fe.nextStep}>
          <Input id="tp-next" name="nextTitle" defaultValue={v.nextTitle} maxLength={200} placeholder="e.g. Call back after 10am" />
        </Field>
        <Field label="Due (UK time)" htmlFor="tp-next-due">
          <Input id="tp-next-due" name="nextDue" type="datetime-local" defaultValue={v.nextDue} />
        </Field>
      </div>
      <Field label="Move the lead to (optional)" htmlFor="tp-stage" error={fe.stage}>
        <NativeSelect id="tp-stage" name="stage" defaultValue={v.stage ?? ""}>
          <option value="">Keep the current stage</option>
          {stages.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {stages.length === 0 ? <p className="text-xs text-muted-foreground">The lead is in a final stage: a logged contact doesn&apos;t move it. Use the pipeline for a deliberate change.</p> : null}
      <p className="text-xs text-muted-foreground">
        &ldquo;Asked not to be contacted&rdquo; adds permanent do-not-contact entries for the lead and the number or address used, stops every campaign and moves the lead to
        Suppressed. This form only records what happened; it never dials or sends anything.
      </p>
      <div>
        <SubmitButton size="sm">Log it</SubmitButton>
      </div>
    </form>
  );
}
