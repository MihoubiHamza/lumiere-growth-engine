"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { fromLocalInputValue } from "@/lib/format";
import { SuppressionError } from "@/lib/outreach/suppression";
import { logTouchpoint, TouchpointError } from "@/lib/touchpoints/service";
import type { ActionState } from "@/components/forms";

const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string).trim() : "");
/** A UK-time date-time ("YYYY-MM-DDTHH:mm") from the form, or null. A bare date is refused (it can't be ordered against a same-day call). */
const ukDateTime = (v: string) => (v ? (fromLocalInputValue(v) ?? new Date(Number.NaN)) : null);
const ticked = (fd: FormData, k: string) => fd.get(k) === "on" || fd.get(k) === "yes";
const listed = (v: string) => (v === "listed" ? true : v === "not_listed" ? false : null);

/** Logs a call, visit or one-to-one message that happened outside the app. Nothing is sent or dialled. */
export async function logTouchpointAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const values = Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION")) as [string, string][]);
  const channel = str(fd, "channel");
  const direction = str(fd, "direction") || "OUTBOUND";
  const nextTitle = str(fd, "nextTitle");
  try {
    await logTouchpoint(
      prisma,
      {
        businessId: str(fd, "businessId"),
        channel: channel as "CALL",
        direction: direction as "OUTBOUND",
        inbound: direction === "INBOUND" ? { confirmed: ticked(fd, "inboundConfirmed"), how: str(fd, "inboundHow") } : undefined,
        medium: channel === "MESSAGE" ? ((str(fd, "medium") || undefined) as "EMAIL" | undefined) : undefined,
        contactId: str(fd, "contactId") || undefined,
        contactName: str(fd, "contactName") || undefined,
        occurredAt: ukDateTime(str(fd, "occurredAt")) ?? new Date(Number.NaN),
        outcome: str(fd, "outcome") as "CONVERSATION",
        objections: fd.getAll("objections").filter((v): v is string => typeof v === "string") as ["PRICE"],
        quote: str(fd, "quote") || undefined,
        notes: str(fd, "notes") || undefined,
        nextStep: nextTitle ? { title: nextTitle, dueAt: ukDateTime(str(fd, "nextDue")) ?? new Date(Number.NaN) } : undefined,
        stage: (str(fd, "stage") || undefined) as "CONTACTED" | undefined,
        screening:
          channel === "CALL" && direction === "OUTBOUND"
            ? {
                tpsCheckedAt: ukDateTime(str(fd, "tpsCheckedAt")),
                ctpsCheckedAt: ukDateTime(str(fd, "ctpsCheckedAt")),
                tpsListed: listed(str(fd, "tpsResult")),
                ctpsListed: listed(str(fd, "ctpsResult")),
                declared: ticked(fd, "screeningDeclared"),
              }
            : undefined,
      },
      user.id,
    );
  } catch (err) {
    if (err instanceof TouchpointError || err instanceof SuppressionError) return { error: err.message, values };
    if (err instanceof z.ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const i of err.issues) fieldErrors[String(i.path[0] ?? "form")] ??= i.message;
      return { error: err.issues[0]?.message ?? "Check the form.", fieldErrors, values };
    }
    console.error(err);
    return { error: "Something went wrong. Nothing was saved.", values };
  }
  revalidatePath("/", "layout");
  return { ok: true, message: "Logged. (Nothing was sent or dialled: this only records what happened.)" };
}
