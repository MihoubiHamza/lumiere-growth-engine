"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ConversationStatus, ReplyCategory } from "@/generated/prisma/enums";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { OutreachError } from "@/lib/outreach/campaigns";
import { outboundMessageRef } from "@/lib/outreach/messages";
import { getSenderIdentity } from "@/lib/outreach/settings";
import { SuppressionError } from "@/lib/outreach/suppression";
import { ingestInbound } from "@/lib/inbox/ingest";
import { getInboundProvider, InboundRejected } from "@/lib/inbox/provider";
import {
  addConversationNote,
  classifyConversation,
  createConversationTask,
  discardDraft,
  InboxError,
  linkConversation,
  saveDraft,
  setArchived,
  setRead,
  setStatus,
  updateTask,
} from "@/lib/inbox/conversations";
import { fromLocalInputValue } from "@/lib/format";
import type { ActionState } from "@/components/forms";

const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : "");
const id = (fd: FormData, k: string) => z.string().min(1).max(100).parse(fd.get(k));

function fail(err: unknown, fd?: FormData): ActionState {
  const values = fd ? Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION")) as [string, string][]) : undefined;
  if (err instanceof InboxError || err instanceof OutreachError || err instanceof SuppressionError || err instanceof InboundRejected) return { error: err.message, values };
  if (err instanceof z.ZodError) return { error: err.issues[0]?.message ?? "Check the form.", values };
  console.error(err);
  return { error: "Something went wrong. Nothing was changed.", values };
}

const done = (message: string): ActionState => {
  revalidatePath("/", "layout");
  return { ok: true, message };
};

// ─── Simulated incoming replies (fake inbound provider only) ───────────

const receivedAt = (fd: FormData) => {
  // UK time, like every other date field in the app.
  return fromLocalInputValue(str(fd, "receivedAt")) ?? new Date();
};

/** Simulates a reply to one of our (simulated) sent messages. */
export async function simulateReplyAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  let conversationId: string;
  try {
    const m = await prisma.outreachMessage.findUniqueOrThrow({ where: { id: id(fd, "messageId") } });
    if (m.status !== "SENT") throw new InboxError("Only sent messages can receive a simulated reply.");
    const sender = await getSenderIdentity(prisma);
    const email = getInboundProvider().simulate({
      from: m.toEmail,
      to: sender?.replyTo ?? "owner@lumiere.example",
      subject: str(fd, "subject") || `Re: ${m.subject}`,
      body: z.string().trim().min(1, "Write the reply text.").max(10_000).parse(str(fd, "body")),
      receivedAt: receivedAt(fd),
      inReplyTo: outboundMessageRef(m.idempotencyKey ?? `lge-msg-${m.id}`),
    });
    conversationId = (await ingestInbound(prisma, email, { actorId: user.id })).conversationId;
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath("/", "layout");
  redirect(`/inbox/${conversationId}`);
}

/** Simulates any incoming email (to try unknown or ambiguous senders and references). */
export async function simulateInboundAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  let conversationId: string;
  try {
    const v = z
      .object({
        from: z.string().trim().min(3, "Who is it from?").max(254),
        to: z.string().trim().max(254),
        subject: z.string().trim().max(300),
        body: z.string().trim().min(1, "Write the message text.").max(10_000),
        providerMessageId: z.string().trim().max(200),
        messageRef: z.string().trim().max(500),
        inReplyTo: z.string().trim().max(500),
        threadRef: z.string().trim().max(500),
      })
      .parse(Object.fromEntries(["from", "to", "subject", "body", "providerMessageId", "messageRef", "inReplyTo", "threadRef"].map((k) => [k, str(fd, k)])));
    const r = await ingestInbound(prisma, getInboundProvider().simulate({ ...v, receivedAt: receivedAt(fd) }), { actorId: user.id });
    if (r.duplicate) return { ok: true, message: "Duplicate: that message is already in the inbox, so nothing new was recorded." };
    conversationId = r.conversationId;
  } catch (err) {
    return fail(err, fd);
  }
  revalidatePath("/", "layout");
  redirect(`/inbox/${conversationId}`);
}

// ─── Conversation actions ─────────────────────────────────────────────

export async function readAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await setRead(prisma, { conversationId: id(fd, "conversationId"), read: str(fd, "read") === "1", actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  return done(str(fd, "read") === "1" ? "Marked read." : "Marked unread.");
}

export async function archiveAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await setArchived(prisma, { conversationId: id(fd, "conversationId"), archived: str(fd, "archived") === "1", actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  return done(str(fd, "archived") === "1" ? "Archived." : "Reopened.");
}

export async function statusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await setStatus(prisma, { conversationId: id(fd, "conversationId"), status: z.enum(ConversationStatus).parse(fd.get("status")), actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  return done("Status changed.");
}

export async function classifyAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const r = await classifyConversation(prisma, {
      conversationId: id(fd, "conversationId"),
      category: z.enum(ReplyCategory, { message: "Choose a category." }).parse(fd.get("category")),
      note: str(fd, "note"),
      actorId: user.id,
    });
    return done(
      `Classified.${r.stopped ? ` ${r.stopped} sequence(s) stopped.` : ""}${r.cancelledTasks ? ` ${r.cancelledTasks} open task(s) cancelled.` : ""}${r.optedOut ? " This person has opted out, so the conversation stays closed." : ""}`,
    );
  } catch (err) {
    return fail(err, fd);
  }
}

export async function linkAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await linkConversation(prisma, { conversationId: id(fd, "conversationId"), businessId: id(fd, "businessId"), contactId: str(fd, "contactId") || null, actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  return done("Linked to the lead. The decision is in the audit log, and the reply hold now covers this lead.");
}

export async function noteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await addConversationNote(prisma, { conversationId: id(fd, "conversationId"), body: str(fd, "body"), actorId: user.id });
  } catch (err) {
    return fail(err, fd);
  }
  return done("Note added.");
}

export async function saveDraftAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await saveDraft(prisma, {
      conversationId: id(fd, "conversationId"),
      draftId: str(fd, "draftId") || null,
      inReplyToId: str(fd, "inReplyToId") || null,
      subject: str(fd, "subject"),
      body: str(fd, "body"),
      actorId: user.id,
    });
  } catch (err) {
    return fail(err, fd);
  }
  return done("Draft saved. It has not been sent; nothing can be sent from the inbox.");
}

export async function discardDraftAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await discardDraft(prisma, { draftId: id(fd, "draftId"), actorId: user.id });
  } catch (err) {
    return fail(err);
  }
  return done("Draft discarded.");
}

const taskInput = (fd: FormData) => ({ title: str(fd, "title"), notes: str(fd, "notes"), dueAt: fromLocalInputValue(str(fd, "dueAt")) ?? undefined, priority: (str(fd, "priority") || "NORMAL") as "NORMAL" });

export async function createTaskAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await createConversationTask(prisma, { conversationId: id(fd, "conversationId"), input: taskInput(fd), actorId: user.id });
  } catch (err) {
    return fail(err, fd);
  }
  return done("Task created.");
}

export async function updateTaskAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await updateTask(prisma, { taskId: id(fd, "taskId"), input: taskInput(fd), actorId: user.id });
  } catch (err) {
    return fail(err, fd);
  }
  return done("Task saved.");
}
