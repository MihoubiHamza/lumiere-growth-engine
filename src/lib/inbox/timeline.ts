// The conversation workspace: one chronological timeline built from records
// that already exist (outreach messages, inbound messages, notes, drafts,
// outreach events, CRM activity). Nothing is copied.
import type { Db } from "@/lib/db";

export type TimelineItem =
  | { kind: "outbound"; at: Date; id: string; subject: string; body: string; simulated: boolean; campaign: { id: string; name: string }; step: { position: number; name: string }; toEmail: string }
  | { kind: "inbound"; at: Date; id: string; subject: string; body: string; simulated: boolean; fromEmail: string; matchMethod: string; matchDetail: string | null; classification: string | null }
  | { kind: "note"; at: Date; id: string; body: string; author: string }
  | { kind: "event"; at: Date; id: string; type: string; summary: string; simulated: boolean }
  | { kind: "activity"; at: Date; id: string; type: string; summary: string };

const SHOWN_EVENTS = new Set(["INBOUND_RECEIVED", "CLASSIFIED", "CONVERSATION_LINKED", "STOPPED", "UNSUBSCRIBED", "CANCELLED", "APPROVAL_REVOKED"]);

export async function conversationWorkspace(db: Db, id: string) {
  const c = await db.conversation.findUnique({
    where: { id },
    include: {
      business: true,
      contact: true,
      campaign: { select: { id: true, name: true, status: true } },
      messages: { orderBy: { receivedAt: "asc" } },
      drafts: { where: { status: "DRAFT" }, orderBy: { updatedAt: "desc" } },
      tasks: { orderBy: [{ status: "asc" }, { dueAt: "asc" }] },
    },
  });
  if (!c) return null;

  const [outbound, notes, events, activities] = await Promise.all([
    c.businessId
      ? db.outreachMessage.findMany({
          // Includes messages sent to leads that were later merged into this one.
          where: { toEmail: c.email, status: "SENT", OR: [{ businessId: c.businessId }, { business: { mergedIntoId: c.businessId } }] },
          include: { campaign: { select: { id: true, name: true } }, step: { select: { position: true, name: true } } },
          orderBy: { sentAt: "asc" },
        })
      : Promise.resolve([]),
    db.note.findMany({ where: { conversationId: c.id }, include: { author: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
    db.outreachEvent.findMany({
      where: c.businessId ? { OR: [{ conversationId: c.id }, { businessId: c.businessId, type: { in: ["STOPPED", "UNSUBSCRIBED"] } }] } : { conversationId: c.id },
      orderBy: { occurredAt: "asc" },
      take: 200,
    }),
    c.businessId ? db.activity.findMany({ where: { businessId: c.businessId }, orderBy: { createdAt: "desc" }, take: 15 }) : Promise.resolve([]),
  ]);

  const items: TimelineItem[] = [
    ...outbound.map((m) => ({
      kind: "outbound" as const,
      at: m.sentAt ?? m.createdAt,
      id: m.id,
      subject: m.subject,
      body: m.body,
      simulated: m.simulated,
      campaign: m.campaign,
      step: m.step,
      toEmail: m.toEmail,
    })),
    ...c.messages.map((m) => ({
      kind: "inbound" as const,
      at: m.receivedAt,
      id: m.id,
      subject: m.subject,
      body: m.body,
      simulated: m.simulated,
      fromEmail: m.fromEmail,
      matchMethod: m.matchMethod,
      matchDetail: m.matchDetail,
      classification: m.classification,
    })),
    ...notes.map((n) => ({ kind: "note" as const, at: n.createdAt, id: n.id, body: n.body, author: n.author.name })),
    ...events.filter((e) => SHOWN_EVENTS.has(e.type)).map((e) => ({ kind: "event" as const, at: e.occurredAt, id: e.id, type: e.type, summary: e.summary, simulated: e.simulated })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());

  return { conversation: c, items, activities: activities.map((a) => ({ kind: "activity" as const, at: a.createdAt, id: a.id, type: a.type, summary: a.summary })) };
}
