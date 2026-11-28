"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { enqueueCollect, enqueueEnrich, getQueue } from "@/lib/queue";
import { cancelJob, createDiscoveryJob, DiscoveryError, newJobSchema, pauseJob, resumeJob } from "@/lib/discovery/pipeline";
import { attachToExisting, importCandidates, setReview } from "@/lib/discovery/review";
import { RealDataGateClosed } from "@/lib/real-data-gate";
import { LeadError } from "@/lib/leads/service";
import type { ActionState } from "@/components/forms";

function formValues(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$ACTION")) out[k] = out[k] ? `${out[k]},${v}` : v;
  return out;
}

export async function createJobAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = newJobSchema.safeParse({
    source: fd.get("source"),
    areaMode: fd.get("areaMode"),
    area: fd.get("area"),
    radiusKm: fd.get("areaMode") === "CITY_RADIUS" ? fd.get("radiusKm") : undefined,
    categories: fd.getAll("categories"),
    maxResults: fd.get("maxResults"),
    enrichWebsites: fd.get("enrichWebsites") === "on",
    enrichCompaniesHouse: fd.get("enrichCompaniesHouse") === "on",
    extractFile: (fd.get("extractFile") as string | null) || undefined,
  });
  if (!parsed.success) {
    const fe: Record<string, string> = {};
    for (const i of parsed.error.issues) fe[String(i.path[0] ?? "form")] ??= i.message;
    return { error: "Please fix the highlighted fields.", fieldErrors: fe, values: formValues(fd) };
  }
  let id: string;
  try {
    const job = await createDiscoveryJob(prisma, parsed.data, user.id);
    await enqueueCollect(await getQueue(), job.id);
    id = job.id;
  } catch (err) {
    if (err instanceof DiscoveryError || err instanceof RealDataGateClosed) return { error: err.message, values: formValues(fd) };
    console.error(err);
    return { error: "The job could not be started. Is the database running?", values: formValues(fd) };
  }
  revalidatePath("/find");
  redirect(`/find/${id}`);
}

const jobId = (fd: FormData) => z.string().min(1).parse(fd.get("jobId"));

export async function pauseJobAction(fd: FormData) {
  const user = await requireUser();
  await pauseJob(prisma, jobId(fd), user.id);
  revalidatePath(`/find/${jobId(fd)}`);
}

export async function resumeJobAction(fd: FormData) {
  const user = await requireUser();
  const id = jobId(fd);
  const r = await resumeJob(prisma, id, user.id);
  const boss = await getQueue();
  if (r.collect) await enqueueCollect(boss, id);
  await enqueueEnrich(boss, r.candidateIds);
  revalidatePath(`/find/${id}`);
}

export async function cancelJobAction(fd: FormData) {
  const user = await requireUser();
  await cancelJob(prisma, jobId(fd), user.id);
  revalidatePath(`/find/${jobId(fd)}`);
}

/** Bulk review: approve, reject, reset, or import the selected candidates. */
export async function bulkReviewAction(fd: FormData) {
  const user = await requireUser();
  const id = jobId(fd);
  const ids = z.array(z.string().min(1)).max(1000).parse(fd.getAll("ids"));
  const decision = z.enum(["APPROVED", "REJECTED", "PENDING", "IMPORT"]).parse(fd.get("decision"));
  if (ids.length) {
    if (decision === "IMPORT") await importCandidates(prisma, { jobId: id, actorId: user.id, candidateIds: ids });
    else await setReview(prisma, ids, decision, user.id);
  }
  revalidatePath("/", "layout");
}

export async function importApprovedAction(fd: FormData) {
  const user = await requireUser();
  await importCandidates(prisma, { jobId: jobId(fd), actorId: user.id });
  revalidatePath("/", "layout");
}

export async function attachAction(fd: FormData) {
  const user = await requireUser();
  const candidateId = z.string().min(1).parse(fd.get("candidateId"));
  const businessId = z.string().min(1).parse(fd.get("businessId"));
  try {
    await attachToExisting(prisma, { candidateId, businessId, actorId: user.id });
  } catch (err) {
    if (!(err instanceof LeadError)) throw err;
  }
  revalidatePath("/", "layout");
}
