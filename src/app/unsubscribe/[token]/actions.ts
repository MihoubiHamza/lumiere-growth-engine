"use server";

import { prisma } from "@/lib/db";
import { unsubscribeByMessage } from "@/lib/outreach/messages";
import { verifyUnsubscribeToken } from "@/lib/outreach/personalize";
import type { ActionState } from "@/components/forms";

/** Public on purpose: the recipient has no account. Only a valid signed token works. */
export async function confirmUnsubscribeAction(token: string): Promise<ActionState> {
  const messageId = verifyUnsubscribeToken(token);
  if (!messageId) return { error: "This link isn't valid." };
  const m = await unsubscribeByMessage(prisma, messageId);
  if (!m) return { error: "This link isn't valid." };
  return { ok: true, message: "You're unsubscribed. You won't receive any more emails from us." };
}
