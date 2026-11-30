"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { saveCommercialPlaybook, saveSalesPlaybook } from "@/lib/assistant/playbook";
import type { ActionState } from "@/components/forms";

const lines = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

function zodError(err: unknown): ActionState {
  if (err instanceof z.ZodError) return { error: err.issues.map((i) => `${i.path.join(".") || "form"}: ${i.message}`).join(" · ") };
  throw err;
}

export async function saveSalesPlaybookAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const objections = lines(fd.get("objections")).map((l) => {
      const [objection, ...rest] = l.split("::");
      return { objection: objection.trim(), answer: rest.join("::").trim() };
    });
    if (objections.some((o) => !o.answer)) return { error: 'Write each objection as: objection :: how to answer it (one per line).' };
    const v = await saveSalesPlaybook(
      prisma,
      {
        senderName: String(fd.get("senderName") ?? ""),
        businessName: String(fd.get("businessName") ?? ""),
        product: String(fd.get("product") ?? ""),
        features: lines(fd.get("features")),
        limitations: lines(fd.get("limitations")),
        demoUrl: String(fd.get("demoUrl") ?? ""),
        demoNote: String(fd.get("demoNote") ?? ""),
        bookingLink: String(fd.get("bookingLink") ?? "").trim(),
        tone: String(fd.get("tone") ?? ""),
        objections,
        doNotSay: lines(fd.get("doNotSay")),
        escalateWhen: lines(fd.get("escalateWhen")),
      },
      user.id,
    );
    revalidatePath("/settings");
    return { ok: true, message: `Sales playbook saved (version ${v.version}).` };
  } catch (err) {
    return zodError(err);
  }
}

export async function saveCommercialPlaybookAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const packages = [0, 1, 2]
      .map((i) => ({
        id: String(fd.get(`p${i}_id`) ?? "").trim().toLowerCase(),
        name: String(fd.get(`p${i}_name`) ?? "").trim(),
        monthlyPrice: fd.get(`p${i}_monthly`),
        setupFee: fd.get(`p${i}_setup`) || 0,
        minMonthlyPrice: fd.get(`p${i}_minMonthly`),
        minSetupFee: fd.get(`p${i}_minSetup`) || 0,
        maxDiscountPercent: fd.get(`p${i}_maxDiscount`) || 0,
        includes: lines(fd.get(`p${i}_includes`)),
      }))
      .filter((p) => p.name || p.id || p.monthlyPrice);
    const v = await saveCommercialPlaybook(
      prisma,
      {
        currency: String(fd.get("currency") ?? ""),
        packages: packages as never,
        paymentTerms: String(fd.get("paymentTerms") ?? ""),
        allowedConcessions: lines(fd.get("allowedConcessions")),
        negotiationNotes: String(fd.get("negotiationNotes") ?? ""),
      },
      user.id,
    );
    revalidatePath("/settings");
    return { ok: true, message: v.packages.length ? `Commercial playbook saved (version ${v.version}, ${v.packages.length} package(s)).` : `Saved (version ${v.version}). No packages: Claude won't state any price.` };
  } catch (err) {
    return zodError(err);
  }
}
