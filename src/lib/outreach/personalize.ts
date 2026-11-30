// Deterministic personalisation (no AI). Every value inserted into a message
// comes from a CRM field and records where that field came from. Nothing is
// invented: a missing value uses the template's fallback, or blocks approval.
//
// Template syntax:
//   {{business_name}}              value (blocks approval if missing)
//   {{contact_first_name|there}}   value, or the fallback text
//   {{#booking_platform}}…{{/booking_platform}}  shown only when the value exists
//   {{^booking_platform}}…{{/booking_platform}}  shown only when it doesn't
import crypto from "node:crypto";
import type { Business, Contact, FieldEvidence } from "@/generated/prisma/client";
import type { SenderIdentity } from "./settings";

export const VARIABLES = {
  business_name: "Business name",
  contact_first_name: "Contact first name (only a verified, named contact)",
  website: "Website domain (only when the website was confirmed working)",
  city: "Town or city",
  services: "Up to three listed services",
  booking_platform: "Online booking platform",
  sender_name: "Your name (Settings → Outreach)",
  sender_business: "Your business name (Settings → Outreach)",
} as const;
export type VariableName = keyof typeof VARIABLES;

export interface ResolvedValue {
  variable: VariableName;
  value: string | null;
  field: string;
  sourceUrl: string | null;
  capturedAt: string | null;
  note?: string;
}

export interface PersonalizationUse extends ResolvedValue {
  fallbackUsed: string | null;
}

export type WarningSeverity = "block" | "warn" | "info";
export interface MessageWarning {
  code: string;
  severity: WarningSeverity;
  message: string;
}

type Evidence = Pick<FieldEvidence, "field" | "value" | "sourceUrl" | "capturedAt">;

function evidenceFor(evidence: Evidence[], field: string, value: string | null) {
  if (!value) return null;
  return evidence.find((e) => e.field === field && e.value === value) ?? evidence.find((e) => e.field === field) ?? null;
}

function joinList(items: string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Resolves every variable for one lead. Unverified data resolves to null, with a note why. */
export function resolveVariables(args: {
  business: Pick<Business, "name" | "websiteDomain" | "websiteStatus" | "city" | "services" | "bookingPlatform">;
  contact: Pick<Contact, "kind" | "verification" | "personName" | "sourceUrl"> | null;
  evidence: Evidence[];
  sender: SenderIdentity | null;
}): Record<VariableName, ResolvedValue> {
  const { business: b, contact: c, evidence, sender } = args;
  const ev = (variable: VariableName, field: string, value: string | null, note?: string): ResolvedValue => {
    const e = evidenceFor(evidence, field, value);
    return { variable, value, field: `Business.${field}`, sourceUrl: e?.sourceUrl ?? null, capturedAt: e?.capturedAt.toISOString() ?? null, note };
  };

  const firstName =
    c && c.kind === "NAMED_PERSON" && c.verification === "VERIFIED" && c.personName?.trim() ? c.personName.trim().split(/\s+/)[0] : null;
  const firstNameNote = !c
    ? "No contact"
    : c.kind !== "NAMED_PERSON"
      ? "The email is not a named person's address"
      : c.verification !== "VERIFIED"
        ? "The contact's name is not verified"
        : !c.personName
          ? "No name recorded"
          : undefined;

  const services = b.services.slice(0, 3);
  return {
    business_name: ev("business_name", "name", b.name || null),
    contact_first_name: { variable: "contact_first_name", value: firstName, field: "Contact.personName", sourceUrl: c?.sourceUrl ?? null, capturedAt: null, note: firstNameNote },
    website:
      b.websiteDomain && b.websiteStatus === "WORKING"
        ? ev("website", "websiteUrl", b.websiteDomain)
        : { variable: "website", value: null, field: "Business.websiteUrl", sourceUrl: null, capturedAt: null, note: b.websiteDomain ? "Website not confirmed working" : "No website" },
    city: ev("city", "city", b.city),
    services: services.length
      ? { ...ev("services", "services", null), value: joinList(services.map((s) => s.toLowerCase())), sourceUrl: evidenceFor(evidence, "services", services[0])?.sourceUrl ?? null }
      : { variable: "services", value: null, field: "Business.services", sourceUrl: null, capturedAt: null, note: "No services recorded" },
    booking_platform: ev("booking_platform", "bookingPlatform", b.bookingPlatform),
    sender_name: { variable: "sender_name", value: sender?.senderName ?? null, field: "Settings.senderIdentity", sourceUrl: null, capturedAt: null },
    sender_business: { variable: "sender_business", value: sender?.businessName ?? null, field: "Settings.senderIdentity", sourceUrl: null, capturedAt: null },
  };
}

const TOKEN = /\{\{\s*([#^/]?)\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/g;

/** Renders one template string. Returns text, the values used, and problems found. */
export function renderTemplate(template: string, values: Record<VariableName, ResolvedValue>) {
  const used = new Map<string, PersonalizationUse>();
  const warnings: MessageWarning[] = [];
  const isKnown = (name: string): name is VariableName => name in VARIABLES;

  // Sections first: {{#x}}…{{/x}} and {{^x}}…{{/x}}.
  let text = template.replace(/\{\{\s*([#^])\s*([a-z_]+)\s*\}\}([\s\S]*?)\{\{\s*\/\s*\2\s*\}\}/g, (_m, kind: string, name: string, inner: string) => {
    if (!isKnown(name)) {
      warnings.push({ code: "unknown_variable", severity: "block", message: `Unknown variable "${name}" in a section` });
      return "";
    }
    const present = Boolean(values[name].value);
    return (kind === "#") === present ? inner : "";
  });

  text = text.replace(TOKEN, (_m, prefix: string, name: string, fallback: string | undefined) => {
    if (prefix) {
      warnings.push({ code: "unbalanced_section", severity: "block", message: `Section tag {{${prefix}${name}}} has no matching pair` });
      return "";
    }
    if (!isKnown(name)) {
      warnings.push({ code: "unknown_variable", severity: "block", message: `Unknown variable "${name}"` });
      return "";
    }
    const v = values[name];
    if (v.value) {
      used.set(name, { ...v, fallbackUsed: null });
      return v.value;
    }
    if (fallback !== undefined) {
      used.set(name, { ...v, fallbackUsed: fallback });
      warnings.push({ code: "fallback_used", severity: "info", message: `${VARIABLES[name]} unavailable${v.note ? ` (${v.note})` : ""}: used "${fallback}"` });
      return fallback;
    }
    warnings.push({ code: "missing_value", severity: "block", message: `${VARIABLES[name]} is missing${v.note ? ` (${v.note})` : ""}. Add a fallback like {{${name}|…}} or remove it.` });
    return `[missing ${name}]`;
  });

  return { text, used: [...used.values()], warnings };
}

// Content checks. Two tiers:
//  - "block": factual claims the system has no evidence for (we visited the site,
//    tested the booking system, read their reviews, verified something, a
//    previous conversation, guarantees, invented figures about their business).
//    The accuracy checkbox can't override these: the text must change.
//  - "warn": wording that is allowed but worth a second look (compliments,
//    urgency, shouty subjects).
const BLOCKED_CLAIMS: { re: RegExp; message: string }[] = [
  {
    re: /\b(i|we|i've|we've|i have|we have)\s+(visited|checked|checked out|looked at|looked through|browsed|saw|seen|went through|reviewed|read)\s+(your|the)\s+(website|site|web\s?site|page|pages|instagram|facebook|tiktok|profile|google\s+(listing|profile|business)|listing)/i,
    message: "Claims we visited or read the business's website or pages",
  },
  {
    re: /\b(i|we|i've|we've|i have|we have)\s+(tested|tried|used|booked through|booked with|went through)\s+(your|the)\s+(online\s+)?(booking|booking system|booking page|system|chat|website|site|app)/i,
    message: "Claims we tested their booking system",
  },
  { re: /\b(great|amazing|fantastic|glowing|excellent|positive|stellar|outstanding|5-star|five-star|\d(\.\d)?-star)\s+(reviews?|ratings?|feedback)\b/i, message: "Mentions reviews or ratings we have no record of" },
  { re: /\byour\s+(google\s+|online\s+|customer\s+|client\s+)?(reviews|ratings|rating)\b/i, message: "Refers to their reviews or ratings, which we have no record of" },
  { re: /\b(rated|ranked)\s+(#?\d|number one|top)/i, message: "States a rating or ranking we have no record of" },
  { re: /\bi\s+noticed\b|\b(i|we)\s+(noticed|verified|confirmed|checked|found|saw|see)\s+that\b/i, message: "Says we checked or noticed something that isn't recorded" },
  { re: /\baccording to\s+(your|our|my)\s+(records|research|analysis|data)\b/i, message: "Cites research or records we don't have" },
  {
    re: /\b(as|since|when)\s+(we|i)\s+(spoke|discussed|met|talked|agreed)\b|\bfollowing\s+(up\s+on\s+)?our\s+(call|conversation|chat|meeting)\b|\bas promised\b/i,
    message: "Implies a previous conversation",
  },
  { re: /\b(guarantee|guaranteed|guarantees)\b|\b100\s?%\s+(more|increase|guaranteed)\b|\brisk[-\s]free\b|\b(double|triple)\s+your\b/i, message: "Makes a guarantee or a promised result" },
  {
    re: /\byou(?:'re|\s+are)\s+(losing|missing|wasting)\b|\byou\s+(lose|miss|waste)\s+(\d|around|about|up to|over)|\b\d+\s?%\s+of\s+your\s+(customers|clients|calls|bookings|enquiries)\b|\byour\s+(customers|clients)\s+(are|have been)\s+(complaining|asking|leaving)\b/i,
    message: "States a fact or figure about their business that we haven't verified",
  },
];

const WARN_WORDING: { re: RegExp; message: string }[] = [
  { re: /\b(i|we)\s+(love|loved|really like|admire|adore)\b|\b(was|were|am|are)\s+(so\s+)?impressed\b/i, message: "A personal compliment: keep it only if it's genuine and neutral" },
  { re: /\b(beautiful|stunning|gorgeous|amazing|incredible)\s+(salon|work|space|studio|shop)\b/i, message: "An opinion about their business: keep it only if it's genuine" },
  { re: /\b(limited time|act now|last chance|only today|don't miss out|hurry)\b/i, message: "Urgency wording: avoid pressure in a first contact" },
  { re: /!!/, message: "Repeated exclamation marks" },
];

/** A footer or unsubscribe link written into the body is never trusted: the real one is added by the server. */
const FOOTER_IN_BODY = /https?:\/\/\S*(unsubscribe|opt[-_]?out)\S*|^\s*--\s*$/im;

export function checkContent(subject: string, body: string): MessageWarning[] {
  const out: MessageWarning[] = [];
  const all = `${subject}\n${body}`;
  for (const p of BLOCKED_CLAIMS) {
    if (p.re.test(all)) out.push({ code: "unsupported_claim", severity: "block", message: `${p.message}. Remove it: approval isn't possible while it's there.` });
  }
  for (const p of WARN_WORDING) {
    if (p.re.test(all)) out.push({ code: "wording", severity: "warn", message: p.message });
  }
  if (FOOTER_IN_BODY.test(body)) {
    out.push({ code: "footer_in_body", severity: "block", message: "Remove the footer or unsubscribe link from the text: the real footer is added automatically" });
  }
  if (/\{\{|\}\}/.test(all)) out.push({ code: "leftover_braces", severity: "block", message: "Unrendered {{…}} left in the message" });
  if (/\[missing [a-z_]+\]/.test(all)) out.push({ code: "missing_value", severity: "block", message: "The message still contains a [missing …] placeholder" });
  if (!subject.trim()) out.push({ code: "empty_subject", severity: "block", message: "Subject is empty" });
  if (body.trim().length < 20) out.push({ code: "short_body", severity: "block", message: "Body is too short" });
  if (subject.length > 150) out.push({ code: "long_subject", severity: "warn", message: "Subject is over 150 characters" });
  if (subject.length > 8 && subject === subject.toUpperCase() && /[A-Z]/.test(subject)) out.push({ code: "shouting", severity: "warn", message: "Subject is all capitals" });
  return out;
}

// ─── Footer and unsubscribe link ─────────────────────────────────────────

function tokenKey() {
  const k = process.env.APP_ENCRYPTION_KEY;
  if (!k) throw new Error("APP_ENCRYPTION_KEY is not set.");
  return crypto.createHash("sha256").update(`unsubscribe:${k}`).digest();
}

/** Signed, unguessable token that identifies one message (for the unsubscribe page). */
export function unsubscribeToken(messageId: string): string {
  const sig = crypto.createHmac("sha256", tokenKey()).update(messageId).digest("base64url").slice(0, 32);
  return `${Buffer.from(messageId).toString("base64url")}.${sig}`;
}

const TOKEN_FORMAT = /^([A-Za-z0-9_-]{1,200})\.([A-Za-z0-9_-]{32})$/;

/** Exactly "<base64url id>.<32-char signature>": no padding, no extra segments, canonical encoding only. */
export function verifyUnsubscribeToken(token: string): string | null {
  const match = TOKEN_FORMAT.exec(token);
  if (!match) return null;
  const [, idPart, sig] = match;
  const messageId = Buffer.from(idPart, "base64url").toString("utf8");
  if (!messageId || Buffer.from(messageId, "utf8").toString("base64url") !== idPart) return null;
  const expected = Buffer.from(unsubscribeToken(messageId).split(".")[1]);
  const given = Buffer.from(sig);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? messageId : null;
}

/** True when APP_URL is a public HTTPS address, so an unsubscribe link in a real email would work. */
export function publicUnsubscribeAvailable() {
  return /^https:\/\//i.test(process.env.APP_URL ?? "");
}

export function unsubscribeUrl(messageId: string) {
  return `${process.env.APP_URL ?? "http://127.0.0.1:3000"}/unsubscribe/${unsubscribeToken(messageId)}`;
}

/** Fingerprint of the sender identity an approval was given for. */
export function senderHash(sender: SenderIdentity): string {
  return crypto.createHash("sha256").update(JSON.stringify([sender.senderName, sender.businessName, sender.postalAddress, sender.replyTo])).digest("hex").slice(0, 32);
}

/**
 * Footer for every message: who is writing, where they are, and how to stop.
 * It is never stored in, or taken from, the editable body: the server builds it
 * from Settings and a signed token each time the message is previewed or sent.
 */
export function complianceFooter(sender: SenderIdentity | null, unsubscribe: string | null): string {
  const who = sender ? `${sender.senderName}, ${sender.businessName}\n${sender.postalAddress}` : "[sender identity missing: set it in Settings → Outreach]";
  const stop = unsubscribe ? `reply "unsubscribe" or use this link: ${unsubscribe}` : `just reply "unsubscribe" and you won't hear from us again.`;
  return `\n\n--\n${who}\n\nIf you'd rather not hear from us, ${stop}`;
}

export const SAMPLE_STEPS = [
  {
    name: "Introduction",
    delayDays: 0,
    subject: "Answering {{business_name}}'s booking enquiries out of hours",
    body:
      "Hi {{contact_first_name|there}},\n\nI'm {{sender_name}} from {{sender_business}}. We build an AI receptionist for salons: it answers questions about services and prices and books, moves and cancels appointments in English, French, Spanish and Arabic, day and night.\n\n{{#booking_platform}}It can point customers to your existing {{booking_platform}} booking page rather than replacing it.\n\n{{/booking_platform}}Would a short call to see if it fits {{business_name}} be useful?\n\nBest regards,\n{{sender_name}}",
  },
  {
    name: "First follow-up",
    delayDays: 4,
    subject: "Re: {{business_name}} and out-of-hours enquiries",
    body:
      "Hi {{contact_first_name|there}},\n\nA quick follow-up on my note about an AI receptionist for {{business_name}}{{#city}} in {{city}}{{/city}}. If questions about {{services|your services}} reach you while you're with clients, it can answer them for you.\n\nHappy to send a two-minute demo video if that's easier.\n\n{{sender_name}}",
  },
  {
    name: "Final follow-up",
    delayDays: 7,
    subject: "Closing the loop",
    body: "Hi {{contact_first_name|there}},\n\nI won't keep writing. If an AI receptionist for {{business_name}} is ever useful, just reply to this email.\n\nAll the best,\n{{sender_name}}",
  },
];
