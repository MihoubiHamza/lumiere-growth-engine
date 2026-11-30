"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireUser, getSessionToken } from "@/lib/auth/server";
import { beginTotpEnrolment, confirmTotpEnrolment, disableTotp } from "@/lib/auth/login";
import { setRealDataSetting } from "@/lib/real-data-gate";
import { senderIdentitySchema, setKillSwitch } from "@/lib/outreach/settings";
import { updateSenderIdentity } from "@/lib/outreach/messages";
import { policyRulesSchema, RECIPIENT_TYPES, savePolicy } from "@/lib/outreach/policy";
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

// ─── Outreach ──────────────────────────────────────────────────────────

export async function killSwitchAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const engage = fd.get("engage") === "1";
  if (!engage && fd.get("confirm") !== "on") return { error: "Tick the box to confirm you only want simulated sending." };
  await setKillSwitch(prisma, engage, user.id, String(fd.get("reason") ?? "") || undefined);
  revalidatePath("/", "layout");
  return { ok: true, message: engage ? "Kill switch engaged: nothing can be sent." : "Kill switch released: simulated sending is possible." };
}

export async function senderIdentityAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = senderIdentitySchema.safeParse({
    senderName: fd.get("senderName"),
    businessName: fd.get("businessName"),
    postalAddress: fd.get("postalAddress"),
    replyTo: fd.get("replyTo"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { revoked } = await updateSenderIdentity(prisma, parsed.data, user.id);
  revalidatePath("/", "layout");
  return {
    ok: true,
    message: `Sender identity saved. Footers use it from now on.${revoked ? ` ${revoked} approved message(s) went back to drafts: approve them again with the new identity.` : ""}`,
  };
}

export async function savePolicyAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const recipientTypes = Object.fromEntries(RECIPIENT_TYPES.map((t) => [t, fd.get(`rt_${t}`)]));
  const parsed = policyRulesSchema.safeParse({
    recipientTypes,
    requireVerifiedLegalStatus: fd.get("requireVerifiedLegalStatus") === "on",
    requireContactProvenance: fd.get("requireContactProvenance") === "on",
    requireLegalBasis: fd.get("requireLegalBasis") === "on",
  });
  if (!parsed.success) {
    const unknown = parsed.error.issues.find((i) => i.path.includes("UNKNOWN"));
    return { error: unknown ? "Unknown legal form can only be Review or Block, never Allow." : "Choose Allow, Review or Block for every recipient type." };
  }
  const countryCode = String(fd.get("countryCode") ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) return { error: "Use a 2-letter country code." };
  const scope = fd.get("scope") === "LIVE" ? "LIVE" : "DEMO";
  const reviewed = fd.get("reviewed") === "on";
  const notes = String(fd.get("notes") ?? "").trim();
  if (reviewed && notes.length < 20) return { error: "Describe what you reviewed and why these rules (20+ characters) before marking it reviewed." };
  try {
    await savePolicy(prisma, { countryCode, scope, rules: parsed.data, reviewed, notes: notes || null, actorId: user.id });
  } catch (err) {
    return { error: (err as Error).message };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: `Policy saved${reviewed ? " and marked reviewed" : ""}. Earlier per-contact reviews no longer apply to the new version.` };
}
