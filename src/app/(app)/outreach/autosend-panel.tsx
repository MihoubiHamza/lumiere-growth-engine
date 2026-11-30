import { prisma } from "@/lib/db";
import { autoSendOverview } from "@/lib/outreach/autosend";
import { formatDateTime } from "@/lib/format";
import { ActionForm } from "@/components/action-form";
import { Field, SubmitButton } from "@/components/forms";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { resumeAutoSendAction, runAutoSendNowAction, saveAutoSendAction, stopAutoSendAction } from "./autosend-actions";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Status and controls for automatic sending (used on the queue page and in Settings). */
export async function AutoSendPanel({ withSettings = false }: { withSettings?: boolean }) {
  const o = await autoSendOverview(prisma);
  const s = o.settings;
  const blockers = [
    !s.enabled && "automatic sending is off",
    o.state.pausedForError && `paused after an error: ${o.state.pausedForError}`,
    o.killSwitch && "the kill switch is engaged",
    !o.realDataOn && "real data is off",
    !o.mailbox && "no mailbox is connected",
    !o.inWindow && `outside the sending days and hours (${s.timeZone})`,
  ].filter(Boolean) as string[];

  return (
    <Card id="autosend">
      <CardHeader>
        <CardTitle>Automatic sending</CardTitle>
        <CardDescription>
          Approved emails in campaigns set to &quot;Send automatically&quot; go out through {o.mailbox ?? "the connected mailbox"} when they are due: one at
          a time, within the limits below, after every check. {o.testMode ? "Test mode: only your own test addresses can receive them." : ""} It runs
          every minute while the worker (<code>npm run worker</code>) runs; nothing is sent while it is stopped.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Sent today", `${o.sentToday} / ${s.dailyLimit}`],
            ["Left today", String(o.remainingToday)],
            ["Due now", String(o.queuedNow)],
            ["Scheduled later", String(o.scheduledLater)],
            ["Sent automatically today", String(o.autoSentToday)],
            ["Failed today", String(o.failedToday)],
            ["Due, not a test address", String(o.waitingNotTestAddress)],
            ["Last run", o.state.lastRunAt ? formatDateTime(new Date(o.state.lastRunAt)) : "never"],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border p-2">
              <div className="text-xs text-muted-foreground">{label}</div>
              <div className="font-medium tabular-nums">{value}</div>
            </div>
          ))}
        </div>
        <p className={blockers.length ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300"}>
          {blockers.length ? `Not sending: ${blockers.join("; ")}.` : "Active: the next due email goes out at the next run."}
        </p>
        {o.state.lastResult ? <p className="text-xs text-muted-foreground">Last result: {o.state.lastResult}</p> : null}
        <div className="flex flex-wrap gap-2">
          {s.enabled ? (
            <ActionForm action={stopAutoSendAction}>
              <SubmitButton variant="destructive">Stop automatic sending now</SubmitButton>
            </ActionForm>
          ) : null}
          {o.state.pausedForError ? (
            <ActionForm action={resumeAutoSendAction}>
              <SubmitButton variant="outline">Resume after checking the error</SubmitButton>
            </ActionForm>
          ) : null}
          <ActionForm action={runAutoSendNowAction}>
            <SubmitButton variant="outline">Run once now</SubmitButton>
          </ActionForm>
        </div>

        {withSettings ? (
          <ActionForm action={saveAutoSendAction} className="grid gap-3 rounded-lg border p-3">
            <label className="flex items-center gap-2 font-medium">
              <input type="checkbox" name="enabled" defaultChecked={s.enabled} className="size-4 accent-primary" />
              Send due emails automatically
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Daily limit (mailbox)" htmlFor="dailyLimit" hint="All mailbox sends count, by hand too.">
                <Input id="dailyLimit" name="dailyLimit" type="number" min={1} max={200} defaultValue={s.dailyLimit} />
              </Field>
              <Field label="Minutes between sends" htmlFor="minIntervalMinutes">
                <Input id="minIntervalMinutes" name="minIntervalMinutes" type="number" min={1} max={1440} defaultValue={s.minIntervalMinutes} />
              </Field>
              <Field label="Time zone" htmlFor="timeZone" hint="For example Africa/Algiers or Europe/London.">
                <Input id="timeZone" name="timeZone" defaultValue={s.timeZone} />
              </Field>
              <Field label="From" htmlFor="startTime">
                <Input id="startTime" name="startTime" type="time" defaultValue={s.startTime} />
              </Field>
              <Field label="Until" htmlFor="endTime">
                <Input id="endTime" name="endTime" type="time" defaultValue={s.endTime} />
              </Field>
            </div>
            <fieldset className="flex flex-wrap gap-3">
              <legend className="mb-1 text-xs text-muted-foreground">Sending days</legend>
              {DAYS.map((d, i) => (
                <label key={d} className="flex items-center gap-1">
                  <input type="checkbox" name="days" value={i + 1} defaultChecked={s.days.includes(i + 1)} className="size-4 accent-primary" />
                  {d}
                </label>
              ))}
            </fieldset>
            <div>
              <SubmitButton>Save automatic sending</SubmitButton>
            </div>
          </ActionForm>
        ) : null}
      </CardContent>
    </Card>
  );
}
