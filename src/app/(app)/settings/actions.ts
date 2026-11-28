"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireUser, getSessionToken } from "@/lib/auth/server";
import { beginTotpEnrolment, confirmTotpEnrolment, disableTotp } from "@/lib/auth/login";
import { setRealDataSetting } from "@/lib/real-data-gate";
import type { ActionState } from "@/components/forms";

export async function beginTotpAction() {
  const user = await requireUser();
  await beginTotpEnrolment(prisma, user.id);
  revalidatePath("/settings");
}

export async function confirmTotpAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const ok = await confirmTotpEnrolment(prisma, user.id, String(fd.get("code") ?? ""));
  if (!ok) return { error: "That code didn't match. Check the time on your phone and try the current code." };
  revalidatePath("/settings");
  return { ok: true, message: "Two-factor authentication is on." };
}

export async function disableTotpAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const token = await getSessionToken();
  if (!token) return { error: "Session expired." };
  const ok = await disableTotp(prisma, user.id, String(fd.get("code") ?? ""), token);
  if (!ok) return { error: "That code didn't match." };
  revalidatePath("/settings");
  return { ok: true, message: "Two-factor authentication is off. Other sessions were signed out." };
}

export async function realDataSettingAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const on = fd.get("on") === "1";
  const res = await setRealDataSetting(prisma, { on, confirmation: String(fd.get("confirmation") ?? ""), actorId: user.id });
  if (!res.ok) return { error: res.error };
  revalidatePath("/", "layout");
  return { ok: true, message: on ? "Real-data discovery is ON." : "Real-data discovery is OFF." };
}
