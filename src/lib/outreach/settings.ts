// Outreach settings stored in AppSetting: the global kill switch and the
// sender identity printed in every message footer.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";

export const KILL_SWITCH_KEY = "outreachKillSwitch";
export const SENDER_IDENTITY_KEY = "senderIdentity";

/** Engaged = nothing can be sent, not even simulated. No row = engaged. */
export async function killSwitchEngaged(db: Db | Tx): Promise<boolean> {
  const row = await db.appSetting.findUnique({ where: { key: KILL_SWITCH_KEY } });
  return (row?.value as { engaged?: boolean } | undefined)?.engaged !== false;
}

export async function setKillSwitch(db: Db, engaged: boolean, actorId: string, reason?: string) {
  await db.appSetting.upsert({
    where: { key: KILL_SWITCH_KEY },
    create: { key: KILL_SWITCH_KEY, value: { engaged }, updatedById: actorId },
    update: { value: { engaged }, updatedById: actorId },
  });
  await audit(db, {
    actorId,
    action: engaged ? "outreach.kill_switch_engaged" : "outreach.kill_switch_released",
    entityType: "AppSetting",
    entityId: KILL_SWITCH_KEY,
    data: { reason: reason ?? null },
  });
}

export const senderIdentitySchema = z.object({
  senderName: z.string().trim().min(2, "Who is sending? (your name)").max(100),
  businessName: z.string().trim().min(2, "Your business's name").max(150),
  postalAddress: z.string().trim().min(10, "A postal address for the footer").max(300),
  replyTo: z.string().trim().email("A reply-to email address").max(254),
});
export type SenderIdentity = z.infer<typeof senderIdentitySchema>;

export async function getSenderIdentity(db: Db | Tx): Promise<SenderIdentity | null> {
  const row = await db.appSetting.findUnique({ where: { key: SENDER_IDENTITY_KEY } });
  const parsed = senderIdentitySchema.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

export async function setSenderIdentity(db: Db, identity: SenderIdentity, actorId: string) {
  const value = senderIdentitySchema.parse(identity) as unknown as Prisma.InputJsonValue;
  await db.appSetting.upsert({
    where: { key: SENDER_IDENTITY_KEY },
    create: { key: SENDER_IDENTITY_KEY, value, updatedById: actorId },
    update: { value, updatedById: actorId },
  });
  await audit(db, { actorId, action: "outreach.sender_identity_set", entityType: "AppSetting", entityId: SENDER_IDENTITY_KEY });
}
