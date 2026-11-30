"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { resumeAutoSend, runAutoSend, saveAutoSendSettings, setCampaignAutoSend, stopAutoSend } from "@/lib/outreach/autosend";
import type { ActionState } from "@/components/forms";

export async function saveAutoSendAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await saveAutoSendSettings(
      prisma,
      {
        enabled: fd.get("enabled") === "on",
        dailyLimit: Number(fd.get("dailyLimit")),
        days: fd.getAll("days").map(Number),
        startTime: String(fd.get("startTime") ?? ""),
        endTime: String(fd.get("endTime") ?? ""),
        timeZone: String(fd.get("timeZone") ?? "").trim(),
        minIntervalMinutes: Number(fd.get("minIntervalMinutes")),
      },
      user.id,
    );
  } catch (err) {
    if (err instanceof z.ZodError) return { error: err.issues.map((i) => i.message).join(" ") };
    throw err;
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Automatic sending settings saved." };
}

export async function stopAutoSendAction(): Promise<ActionState> {
  const user = await requireUser();
  await stopAutoSend(prisma, user.id);
  revalidatePath("/", "layout");
  return { ok: true, message: "Automatic sending is off. Nothing more will be sent automatically." };
}

export async function resumeAutoSendAction(): Promise<ActionState> {
  const user = await requireUser();
  await resumeAutoSend(prisma, user.id);
  revalidatePath("/", "layout");
  return { ok: true, message: "Resumed. The next run checks everything again before sending." };
}

export async function runAutoSendNowAction(): Promise<ActionState> {
  await requireUser();
  const r = await runAutoSend(prisma);
  revalidatePath("/", "layout");
  return r.status === "sent" ? { ok: true, message: r.detail } : r.status === "error" ? { error: r.detail } : { ok: true, message: `Nothing sent: ${r.detail}` };
}

export async function campaignAutoSendAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const campaignId = z.string().min(1).parse(fd.get("campaignId"));
  const on = fd.get("on") === "1";
  try {
    await setCampaignAutoSend(prisma, { campaignId, on, dailyCap: fd.get("dailyCap") ? Number(fd.get("dailyCap")) : undefined, actorId: user.id });
  } catch (err) {
    if (err instanceof z.ZodError) return { error: "The campaign's daily cap must be between 1 and 200." };
    throw err;
  }
  revalidatePath("/", "layout");
  return { ok: true, message: on ? "This campaign's approved emails will be sent automatically when due." : "Automatic sending is off for this campaign." };
}
