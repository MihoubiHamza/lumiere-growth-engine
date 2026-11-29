// Global suppression list. Suppression always takes priority over eligibility:
// a suppressed email, domain or business can never be messaged, whatever the
// campaign. Entries are never deleted (a database trigger enforces it). Only
// MANUAL blocks and REPLIED holds can be lifted, by the audited liftSuppression().
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { normalizeEmail, normalizePhone } from "@/lib/leads/normalize";
import type { SuppressionKind, SuppressionReason } from "@/generated/prisma/enums";
import type { SuppressionEntry } from "@/generated/prisma/client";

export class SuppressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SuppressionError";
  }
}

/**
 * One database-wide lock shared by every suppression write and by the Calls &
 * Visits log. Holding it for the length of a transaction means a suppression
 * added at the same moment can't slip between a log's suppression check and its
 * write: one waits for the other. (Transaction-scoped: released on commit.)
 */
export async function lockSuppressions(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('lge:suppressions-and-contact'))`;
}

/** Reasons the owner may lift (with a reason, audited). Everything else is permanent. */
export const LIFTABLE_REASONS: SuppressionReason[] = ["MANUAL", "REPLIED"];

// Public suffixes made of two labels that matter for UK/EU salons. A domain block
// never applies to a public suffix itself, so "co.uk" or "example" can't be blocked.
// (Single labels such as "uk", "com" or "example" are always treated as suffixes.)
const MULTI_LABEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "sch.uk", "ac.uk", "gov.uk", "nhs.uk", "police.uk", "mod.uk", "nic.uk",
  "uk.com", "uk.net", "gb.com", "eu.com", "co.com",
  "com.au", "net.au", "org.au", "co.nz", "org.nz", "co.za", "co.ie", "com.dz", "org.dz", "com.fr", "com.es", "com.mt", "com.cy",
]);

// Shared mailbox providers: blocking the whole domain would block unrelated people.
const SHARED_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "live.co.uk", "msn.com", "yahoo.com", "yahoo.co.uk",
  "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "aol.co.uk", "proton.me", "protonmail.com", "gmx.com", "gmx.co.uk", "mail.com",
  "btinternet.com", "sky.com", "talktalk.net", "virginmedia.com", "ntlworld.com", "blueyonder.co.uk", "zoho.com", "yandex.com",
]);

/** Number of labels in the domain's public suffix (1 or 2). */
function publicSuffixLabels(labels: string[]) {
  return labels.length >= 2 && MULTI_LABEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 2 : 1;
}

export function isPublicSuffix(domain: string) {
  const labels = domain.split(".");
  return labels.length <= publicSuffixLabels(labels);
}

/**
 * The domain and each parent domain that could carry a domain block, stopping
 * before the public suffix: mail.salon.co.uk → [mail.salon.co.uk, salon.co.uk].
 * Matching is by whole labels, so "notsalon.co.uk" never matches "salon.co.uk".
 */
export function domainCandidates(domain: string): string[] {
  const labels = domain.toLowerCase().split(".").filter(Boolean);
  const keep = publicSuffixLabels(labels);
  const out: string[] = [];
  for (let i = 0; labels.length - i > keep; i++) out.push(labels.slice(i).join("."));
  return out;
}

export function normalizeSuppressionValue(kind: SuppressionKind, raw: string): string | null {
  const v = raw.trim().toLowerCase();
  if (kind === "EMAIL") return normalizeEmail(v);
  if (kind === "DOMAIN") {
    const d = v.replace(/^@/, "").replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].replace(/\.$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(d) ? d : null;
  }
  if (kind === "PHONE") return normalizePhone(raw); // E.164, the same form as Contact.normalizedValue
  return raw.trim() || null; // BUSINESS: a Business id
}

export interface SuppressionHit {
  id: string;
  kind: SuppressionKind;
  value: string;
  reason: SuppressionReason;
  createdAt: Date;
}

/** Active entries that apply to this recipient: the email, its domain or a parent domain, the phone number, or the business. */
export async function findSuppressions(db: Db | Tx, target: { email?: string | null; businessId?: string | null; phone?: string | null }): Promise<SuppressionHit[]> {
  const email = target.email ? normalizeEmail(target.email) : null;
  const phone = target.phone ? (target.phone.startsWith("+") ? target.phone : normalizePhone(target.phone)) : null;
  const domain = email ? email.split("@")[1] : null;
  const or: { kind: SuppressionKind; value: string | { in: string[] } }[] = [];
  if (email) or.push({ kind: "EMAIL", value: email });
  if (domain) {
    const candidates = domainCandidates(domain);
    if (candidates.length) or.push({ kind: "DOMAIN", value: { in: candidates } });
  }
  if (target.businessId) or.push({ kind: "BUSINESS", value: target.businessId });
  if (phone) or.push({ kind: "PHONE", value: phone });
  if (!or.length) return [];
  return db.suppressionEntry.findMany({
    where: { liftedAt: null, OR: or },
    select: { id: true, kind: true, value: true, reason: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function addSuppression(
  db: Db | Tx,
  args: {
    kind: SuppressionKind;
    value: string;
    reason: SuppressionReason;
    source: string;
    note?: string | null;
    businessId?: string | null;
    actorId: string | null;
  },
): Promise<SuppressionEntry> {
  // Always inside a transaction holding the suppression lock (see lockSuppressions).
  // Only the root client has $connect; a transaction client also exposes $transaction,
  // so testing for that one would nest a new transaction on every call.
  if ("$connect" in db) return (db as Db).$transaction((t) => addSuppression(t, args));
  const tx = db as Tx;
  await lockSuppressions(tx);
  const value = normalizeSuppressionValue(args.kind, args.value);
  if (!value) throw new SuppressionError(`"${args.value}" is not a valid ${args.kind === "PHONE" ? "phone number" : args.kind.toLowerCase()}.`);
  if (args.kind === "DOMAIN") {
    if (isPublicSuffix(value)) throw new SuppressionError(`"${value}" is a public suffix: blocking it would block unrelated businesses. Block the business's own domain.`);
    if (SHARED_MAIL_DOMAINS.has(value)) throw new SuppressionError(`"${value}" is a shared mailbox provider: block the email address instead.`);
  }
  // Idempotent: an active entry for the same value and reason is reused.
  const existing = await tx.suppressionEntry.findFirst({ where: { kind: args.kind, value, reason: args.reason, liftedAt: null } });
  if (existing) return existing;
  const entry = await tx.suppressionEntry.create({
    data: {
      kind: args.kind,
      value,
      reason: args.reason,
      source: args.source,
      note: args.note ?? null,
      businessId: args.businessId ?? (args.kind === "BUSINESS" ? value : null),
      createdById: args.actorId,
    },
  });
  await audit(tx, {
    actorId: args.actorId,
    action: "suppression.add",
    entityType: "SuppressionEntry",
    entityId: entry.id,
    data: { kind: args.kind, value, reason: args.reason, source: args.source },
  });
  return entry;
}

/** Only MANUAL blocks and REPLIED holds can be lifted. Unsubscribes, do-not-contact, bounces and complaints are permanent. */
export async function liftSuppression(db: Db, args: { id: string; reason: string; actorId: string }) {
  const entry = await db.suppressionEntry.findUniqueOrThrow({ where: { id: args.id } });
  if (!LIFTABLE_REASONS.includes(entry.reason)) throw new SuppressionError("Only manual blocks and reply holds can be lifted. Unsubscribes, do-not-contact requests, bounces and complaints are permanent.");
  if (entry.liftedAt) throw new SuppressionError("This entry was already lifted.");
  if (args.reason.trim().length < 5) throw new SuppressionError("Say why the block is being lifted.");
  const lifted = await db.suppressionEntry.update({
    where: { id: entry.id },
    data: { liftedAt: new Date(), liftedById: args.actorId, liftReason: args.reason.trim() },
  });
  await audit(db, { actorId: args.actorId, action: "suppression.lift", entityType: "SuppressionEntry", entityId: entry.id, data: { reason: args.reason.trim(), kind: entry.kind, value: entry.value, was: entry.reason } });
  return lifted;
}
