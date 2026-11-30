"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { connectPasswordMailbox, sendMailboxTest } from "@/lib/mail/actions-core";
import { checkMailbox } from "@/lib/mail/inbound";
import { disconnectMailbox, setTestRecipients } from "@/lib/mail/settings";
import type { ActionState } from "@/components/forms";

function failure(err: unknown): ActionState {
  if (err instanceof z.ZodError) return { error: "Please check the mailbox details (addresses, host names and ports)." };
  const msg = err instanceof Error ? err.message : "Something went wrong.";
  // Never echo credentials: these messages come from our own code or the mail server.
  return { error: msg.slice(0, 300) };
}

const passwordMailboxSchema = z.object({
  email: z.string().trim().email(),
  username: z.string().trim().max(254).optional(),
  password: z.string().min(1, "The mailbox password is required.").max(500),
  smtpHost: z.string().trim().min(3),
  smtpPort: z.coerce.number().int().min(1).max(65535),
  imapHost: z.string().trim().min(3),
  imapPort: z.coerce.number().int().min(1).max(65535),
});

export async function connectPasswordMailboxAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const v = passwordMailboxSchema.parse(Object.fromEntries(fd.entries()));
    await connectPasswordMailbox(prisma, { ...v, actorId: user.id });
  } catch (err) {
    return failure(err);
  }
  revalidatePath("/settings");
  return { ok: true, message: "Mailbox saved. Send a test email to check it works." };
}

export async function testRecipientsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const list = String(fd.get("recipients") ?? "")
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  try {
    await setTestRecipients(prisma, { recipients: list, actorId: user.id });
  } catch (err) {
    return failure(err);
  }
  revalidatePath("/settings");
  return { ok: true, message: "Test addresses saved." };
}

export async function sendMailboxTestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await sendMailboxTest(prisma, { to: z.string().email().parse(fd.get("to")), actorId: user.id });
  } catch (err) {
    return failure(err);
  }
  return { ok: true, message: "Test email sent. Check that address's inbox." };
}

export async function checkMailboxNowAction(): Promise<ActionState> {
  await requireUser();
  const r = await checkMailbox(prisma);
  revalidatePath("/", "layout");
  if (r.status === "not-connected") return { error: "No mailbox is connected." };
  if (r.status === "real-data-off") return { error: "Real data is off (Settings → Real data): replies from real salons aren't read." };
  if (r.status === "error") return { error: `The mailbox check failed: ${r.error}` };
  if (r.status === "started") return { ok: true, message: "First check done: from now on, new replies are read. Older mail is never imported." };
  return { ok: true, message: `${r.imported} reply(ies) filed, ${r.bounces} bounce(s), ${r.skipped} unrelated message(s) skipped.` };
}

export async function disconnectMailboxAction(): Promise<ActionState> {
  const user = await requireUser();
  await disconnectMailbox(prisma, user.id);
  revalidatePath("/settings");
  return { ok: true, message: "Mailbox disconnected. Its stored credentials were deleted." };
}
