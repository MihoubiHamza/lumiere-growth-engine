"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ContactKind, SourceType } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import {
  contactInputSchema,
  leadInputSchema,
  legalStatusSchema,
  noteSchema,
  reminderSchema,
  splitList,
  stageChangeSchema,
} from "@/lib/leads/schemas";
import {
  addContact,
  addNote,
  changeStage,
  createLead,
  dismissDuplicate,
  LeadError,
  mergeLeads,
  removeContact,
  setArchived,
  updateLead,
  verifyLegalStatus,
} from "@/lib/leads/service";
import { createReminder, resolveReminder } from "@/lib/reminders";
import { fromLocalInputValue } from "@/lib/format";
import type { ActionState } from "@/components/forms";

/** Text fields from the form, to refill it after an error (never files or passwords). */
function formValues(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string" && !k.startsWith("$ACTION")) out[k] = v;
  return out;
}

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : undefined;
};

function fieldErrors(err: z.ZodError): ActionState {
  const fe: Record<string, string> = {};
  for (const i of err.issues) {
    const k = String(i.path[0] ?? "form");
    fe[k] ??= i.message;
  }
  return { error: "Please fix the highlighted fields.", fieldErrors: fe };
}

function failure(err: unknown): ActionState {
  if (err instanceof LeadError) return { error: err.message, fieldErrors: err.field ? { [err.field]: err.message } : undefined };
  console.error(err);
  return { error: "Something went wrong. Nothing was saved." };
}

function leadFromForm(fd: FormData) {
  return leadInputSchema.safeParse({
    name: str(fd, "name"),
    legalName: str(fd, "legalName"),
    companyNumber: str(fd, "companyNumber")?.replace(/\s+/g, ""),
    category: str(fd, "category"),
    services: splitList(str(fd, "services")),
    bookingPlatform: str(fd, "bookingPlatform"),
    websiteUrl: str(fd, "websiteUrl"),
    websiteStatus: str(fd, "websiteStatus"),
    independence: str(fd, "independence"),
    countryCode: str(fd, "countryCode") || "GB",
    region: str(fd, "region"),
    city: str(fd, "city"),
    postcode: str(fd, "postcode"),
    addressLine: str(fd, "addressLine"),
    dataOrigin: str(fd, "dataOrigin"),
  });
}

export async function createLeadAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  if (fd.get("confirmFictional") !== "on") {
    return { error: "Confirm that this record is fictional or test data.", fieldErrors: { confirmFictional: "Required in Phase 1." }, values: formValues(fd) };
  }
  const parsed = leadFromForm(fd);
  if (!parsed.success) return { ...fieldErrors(parsed.error), values: formValues(fd) };
  const email = str(fd, "email")?.trim();
  const phone = str(fd, "phone")?.trim();
  const emailKind = z.enum(ContactKind).catch(ContactKind.UNKNOWN).parse(str(fd, "emailKind"));
  let id: string;
  try {
    const { business } = await createLead(prisma, {
      input: parsed.data,
      contacts: { emails: email ? [{ value: email, kind: emailKind }] : [], phones: phone ? [phone] : [] },
      source: { type: SourceType.MANUAL, sourceUrl: str(fd, "sourceUrl")?.trim() || null, note: str(fd, "sourceNote")?.trim() || null },
      actorId: user.id,
    });
    id = business.id;
  } catch (err) {
    return { ...failure(err), values: formValues(fd) };
  }
  revalidatePath("/", "layout");
  redirect(`/leads/${id}`);
}

export async function updateLeadAction(id: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = leadFromForm(fd);
  if (!parsed.success) return { ...fieldErrors(parsed.error), values: formValues(fd) };
  try {
    await updateLead(prisma, id, parsed.data, user.id);
  } catch (err) {
    return { ...failure(err), values: formValues(fd) };
  }
  revalidatePath("/", "layout");
  redirect(`/leads/${id}`);
}

export async function changeStageAction(fd: FormData) {
  const user = await requireUser();
  const id = z.string().min(1).parse(str(fd, "id"));
  const parsed = stageChangeSchema.parse({ stage: str(fd, "stage"), reason: str(fd, "reason") });
  await changeStage(prisma, id, parsed.stage, user.id, parsed.reason);
  revalidatePath("/", "layout");
}

export async function addContactAction(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = contactInputSchema.safeParse({
    type: str(fd, "type"),
    kind: str(fd, "kind"),
    value: str(fd, "value"),
    label: str(fd, "label"),
    personName: str(fd, "personName"),
    sourceUrl: str(fd, "sourceUrl"),
  });
  if (!parsed.success) return { ...fieldErrors(parsed.error), values: formValues(fd) };
  try {
    await addContact(prisma, businessId, parsed.data, user.id);
  } catch (err) {
    return { ...failure(err), values: formValues(fd) };
  }
  revalidatePath(`/leads/${businessId}`);
  return { ok: true, message: "Contact added." };
}

export async function removeContactAction(fd: FormData) {
  const user = await requireUser();
  const c = await removeContact(prisma, z.string().min(1).parse(str(fd, "contactId")), user.id);
  revalidatePath(`/leads/${c.businessId}`);
}

export async function verifyLegalAction(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = legalStatusSchema.safeParse({ legalForm: str(fd, "legalForm"), note: str(fd, "note") });
  if (!parsed.success) return { ...fieldErrors(parsed.error), values: formValues(fd) };
  try {
    await verifyLegalStatus(prisma, businessId, parsed.data, user.id);
  } catch (err) {
    return failure(err);
  }
  revalidatePath(`/leads/${businessId}`);
  return { ok: true, message: "Legal status recorded." };
}

export async function archiveAction(fd: FormData) {
  const user = await requireUser();
  const id = z.string().min(1).parse(str(fd, "id"));
  await setArchived(prisma, id, str(fd, "archive") === "1", user.id);
  revalidatePath("/", "layout");
}

export async function addNoteAction(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = noteSchema.safeParse({ body: str(fd, "body") });
  if (!parsed.success) return fieldErrors(parsed.error);
  await addNote(prisma, businessId, parsed.data.body, user.id);
  revalidatePath(`/leads/${businessId}`);
  return { ok: true, message: "Note added." };
}

export async function addReminderAction(businessId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const due = fromLocalInputValue(str(fd, "dueAt") ?? "");
  const parsed = reminderSchema.safeParse({ title: str(fd, "title"), dueAt: due ?? undefined, notes: str(fd, "notes") });
  if (!parsed.success) return fieldErrors(parsed.error);
  await createReminder(prisma, { businessId, ...parsed.data, actorId: user.id });
  revalidatePath("/", "layout");
  return { ok: true, message: "Reminder set." };
}

export async function resolveReminderAction(fd: FormData) {
  const user = await requireUser();
  const id = z.string().min(1).parse(str(fd, "reminderId"));
  const outcome = z.enum(["DONE", "CANCELLED"]).parse(str(fd, "outcome"));
  await resolveReminder(prisma, id, outcome, user.id);
  revalidatePath("/", "layout");
}

export async function mergeAction(fd: FormData) {
  const user = await requireUser();
  const survivorId = z.string().min(1).parse(str(fd, "survivorId"));
  const loserId = z.string().min(1).parse(str(fd, "loserId"));
  await mergeLeads(prisma, { survivorId, loserId, actorId: user.id });
  revalidatePath("/", "layout");
}

export async function dismissDuplicateAction(fd: FormData) {
  const user = await requireUser();
  await dismissDuplicate(prisma, z.string().min(1).parse(str(fd, "candidateId")), user.id);
  revalidatePath("/", "layout");
}
