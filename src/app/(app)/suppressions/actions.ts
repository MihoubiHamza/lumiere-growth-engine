"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { SuppressionKind, SuppressionReason } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { addSuppression, liftSuppression, SuppressionError } from "@/lib/outreach/suppression";
import type { ActionState } from "@/components/forms";

export async function addSuppressionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const kind = z.enum(SuppressionKind).parse(fd.get("kind"));
    // Only these reasons can be added by hand; bounces/unsubscribes come from events.
    const reason = z.enum([SuppressionReason.DO_NOT_CONTACT, SuppressionReason.MANUAL, SuppressionReason.PREVIOUSLY_SUPPRESSED, SuppressionReason.UNSUBSCRIBED]).parse(fd.get("reason"));
    await addSuppression(prisma, {
      kind,
      value: String(fd.get("value") ?? ""),
      reason,
      source: "added by hand",
      note: String(fd.get("note") ?? "").trim() || null,
      actorId: user.id,
    });
  } catch (err) {
    if (err instanceof SuppressionError) return { error: err.message };
    if (err instanceof z.ZodError) return { error: "Choose a type and a reason." };
    throw err;
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Added to the suppression list." };
}

export async function liftSuppressionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await liftSuppression(prisma, { id: String(fd.get("id") ?? ""), reason: String(fd.get("reason") ?? ""), actorId: user.id });
  } catch (err) {
    if (err instanceof SuppressionError) return { error: err.message };
    throw err;
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Lifted. The lift is recorded in the audit log; outreach to this recipient is possible again." };
}

/** Do-not-contact for a whole business, from the lead page. */
export async function doNotContactAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const businessId = z.string().min(1).parse(fd.get("businessId"));
  await addSuppression(prisma, { kind: "BUSINESS", value: businessId, reason: "DO_NOT_CONTACT", source: "lead page", note: String(fd.get("note") ?? "").trim() || null, actorId: user.id });
  revalidatePath("/", "layout");
  return { ok: true, message: "This business is now on the do-not-contact list." };
}
