"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { AnswerFormatError } from "@/lib/assistant/checks";
import { AssistantError, buildSalesContext, SALES_CHANNELS, SALES_TASKS } from "@/lib/assistant/context";
import { discardDraft, editDraft, markSent, saveAnswer } from "@/lib/assistant/service";
import { TouchpointError } from "@/lib/touchpoints/service";
import type { ActionState } from "@/components/forms";

export type PrepareState = { error?: string; prompt?: string; task?: string; channel?: string; theirMessage?: string };

const taskInput = z.object({
  businessId: z.string().min(1),
  task: z.enum(SALES_TASKS),
  channel: z.enum(SALES_CHANNELS),
  theirMessage: z.string().max(5000).optional(),
});

function readTask(fd: FormData) {
  return taskInput.parse({
    businessId: fd.get("businessId"),
    task: fd.get("task"),
    channel: fd.get("channel"),
    theirMessage: (fd.get("theirMessage") as string | null) || undefined,
  });
}

function fail(err: unknown): { error: string } {
  if (err instanceof AssistantError || err instanceof AnswerFormatError || err instanceof TouchpointError) return { error: err.message };
  if (err instanceof z.ZodError) return { error: "Choose what to write and the channel." };
  console.error(err);
  return { error: "Something went wrong. Nothing was changed." };
}

/** Builds the full prompt for Claude (nothing is sent anywhere). */
export async function preparePromptAction(_prev: PrepareState, fd: FormData): Promise<PrepareState> {
  await requireUser();
  try {
    const t = readTask(fd);
    const ctx = await buildSalesContext(prisma, t);
    return { prompt: ctx.prompt, task: t.task, channel: t.channel, theirMessage: t.theirMessage ?? "" };
  } catch (err) {
    return fail(err);
  }
}

/** Saves Claude's pasted answer as a checked draft. */
export async function saveAnswerAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const t = readTask(fd);
    const { flags } = await saveAnswer(prisma, { ...t, raw: String(fd.get("answer") ?? ""), source: "CLAUDE_PASTE", actorId: user.id });
    revalidatePath(`/leads/${t.businessId}`);
    const blocking = flags.filter((f) => f.severity === "block").length;
    return { ok: true, message: blocking ? `Draft saved with ${blocking} problem(s) to fix before sending: see the red notes.` : "Draft saved. Review it below, then copy and send it yourself." };
  } catch (err) {
    return fail(err);
  }
}

export async function editDraftAction(draftId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const d = await editDraft(prisma, { draftId, subject: (fd.get("subject") as string | null) ?? null, body: String(fd.get("body") ?? ""), actorId: user.id });
    revalidatePath(`/leads/${d.businessId}`);
    return { ok: true, message: "Edits saved and checked again." };
  } catch (err) {
    return fail(err);
  }
}

export async function markSentAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  if (fd.get("confirmSent") !== "on") return { error: "Tick the box to confirm you sent this message yourself." };
  try {
    const draftId = z.string().min(1).parse(fd.get("draftId"));
    const r = await markSent(prisma, { draftId, actorId: user.id });
    revalidatePath("/", "layout");
    return { ok: true, message: `Recorded in Calls & Visits${r.reminderId ? ", with a follow-up task" : ""}.` };
  } catch (err) {
    return fail(err);
  }
}

export async function discardDraftAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await discardDraft(prisma, { draftId: z.string().min(1).parse(fd.get("draftId")), actorId: user.id });
    revalidatePath("/", "layout");
    return { ok: true, message: "Draft discarded." };
  } catch (err) {
    return fail(err);
  }
}
