"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { DataOrigin } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { MAX_IMPORT_BYTES } from "@/lib/csv/columns";
import { commitImport, discardImport, previewImport } from "@/lib/csv/import";
import { LeadError } from "@/lib/leads/service";
import type { ActionState } from "@/components/forms";

export async function uploadCsvAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  if (fd.get("confirmFictional") !== "on") {
    return { error: "Tick the confirmation box first. Real business data is only accepted while real-data discovery is on (Settings)." };
  }
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a CSV file." };
  if (file.size > MAX_IMPORT_BYTES) return { error: "The file is larger than 2 MB." };
  if (!/\.csv$/i.test(file.name)) return { error: "Only .csv files are accepted." };
  const origin = z.enum(DataOrigin).catch(DataOrigin.FICTIONAL).parse(fd.get("dataOrigin"));

  const text = new TextDecoder("utf-8", { fatal: false }).decode(await file.arrayBuffer());
  let runId: string;
  try {
    const run = await previewImport(prisma, { text, fileName: file.name, dataOrigin: origin, actorId: user.id });
    runId = run.id;
  } catch (err) {
    if (err instanceof Error && err.name === "RealDataGateClosed") return { error: err.message };
    console.error(err);
    return { error: "The file could not be read." };
  }
  redirect(`/import/${runId}`);
}

export async function commitImportAction(fd: FormData) {
  const user = await requireUser();
  const runId = z.string().min(1).parse(fd.get("runId"));
  const mode = z.enum(["skip_likely", "import_all"]).parse(fd.get("mode"));
  try {
    await commitImport(prisma, { runId, mode, actorId: user.id });
  } catch (err) {
    if (!(err instanceof LeadError)) throw err;
  }
  revalidatePath("/", "layout");
  redirect(`/import/${runId}`);
}

export async function discardImportAction(fd: FormData) {
  const user = await requireUser();
  const runId = z.string().min(1).parse(fd.get("runId"));
  await discardImport(prisma, runId, user.id);
  redirect("/import");
}
