// Reads Claude's answer and checks it against the playbooks. The checks never
// trust the AI's own declarations: they scan the message text itself for prices,
// discounts, links and placeholders. A "block" flag means "don't send this as it
// is"; a "warn" flag means "look carefully". The owner sees every flag.
import { z } from "zod";
import { priceBounds, type CommercialPlaybook, type SalesPlaybook } from "./playbook";
import { wordLimit, type SalesChannelName, type SalesTaskName } from "./context";

export const answerSchema = z.object({
  language: z.string().max(10).default("other"),
  salonInsights: z.array(z.string().max(500)).max(8).default([]),
  angle: z.string().max(800).default(""),
  subject: z.string().max(200).default(""),
  message: z.string().trim().min(1, "The answer has no message.").max(6000),
  reasoning: z.string().max(2000).default(""),
  theirIntent: z.string().max(40).default("none"),
  nextAction: z.string().max(800).default(""),
  followUpInDays: z.number().int().min(0).max(90).nullable().default(null),
  pricesQuoted: z.array(z.object({ package: z.string().max(40), item: z.string().max(20), amount: z.number() })).max(10).default([]),
  discountPercentOffered: z.number().min(0).max(100).nullable().default(null),
  escalate: z.boolean().default(false),
  escalationReason: z.string().max(800).default(""),
});
export type Answer = z.infer<typeof answerSchema>;

export class AnswerFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnswerFormatError";
  }
}

/** Finds the JSON object in what was pasted (a ```json block, or the outermost braces). */
export function parseAnswer(raw: string): Answer {
  const text = raw.trim();
  if (!text) throw new AnswerFormatError("Paste Claude's answer first.");
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!candidate || !candidate.trim().startsWith("{")) throw new AnswerFormatError("No JSON answer found. Paste Claude's whole reply, including the ```json block.");
  let json: unknown;
  try {
    json = JSON.parse(candidate);
  } catch {
    throw new AnswerFormatError("Claude's answer isn't valid JSON. Ask Claude to \"reply again with only the JSON block\" and paste that.");
  }
  const r = answerSchema.safeParse(json);
  if (!r.success) throw new AnswerFormatError(`Claude's answer is missing something: ${r.error.issues.map((i) => `${i.path.join(".") || "answer"}: ${i.message}`).join("; ")}`);
  return r.data;
}

export interface Flag {
  code: string;
  severity: "block" | "warn";
  message: string;
}

const CURRENCY = String.raw`(?:£|€|\$|US\$|GBP|EUR|USD|DZD|CAD|AUD|DA|dollars?|euros?|pounds?|dinars?)`;
const NUMBER = String.raw`\d{1,3}(?:[ ,.]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const MONEY = new RegExp(String.raw`(?:${CURRENCY}\s?(${NUMBER}))|(?:(${NUMBER})\s?${CURRENCY})`, "gi");
const PERCENT = /(\d{1,3}(?:[.,]\d+)?)\s?%/g;
const DISCOUNT_WORDS = /\b(off|discount|reduction|reduced|cheaper|remise|réduction|rabais|descuento|rebaja)\b|خصم|تخفيض/i;
const URL_RE =/\b(?:https?:\/\/|www\.)[^\s)<>"']+/gi;

function toNumber(s: string) {
  // "1,200" / "1 200" / "1.200" thousands and "49,90" / "49.90" decimals.
  const t = s.replace(/\s/g, "");
  if (/^\d{1,3}([.,]\d{3})+$/.test(t)) return Number(t.replace(/[.,]/g, ""));
  return Number(t.replace(",", "."));
}

/** Every amount of money written in the text. */
export function moneyIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(MONEY)) {
    const n = toNumber(m[1] ?? m[2] ?? "");
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

function hostOf(u: string) {
  try {
    return new URL(u.startsWith("http") ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

/** Is this amount one the commercial playbook allows (a list price, or between the floor and the list price)? */
function amountAllowed(n: number, c: CommercialPlaybook) {
  return priceBounds(c).some(
    (b) => (n >= b.monthly.min - 0.005 && n <= b.monthly.list + 0.005) || (b.setup.list > 0 && n >= b.setup.min - 0.005 && n <= b.setup.list + 0.005),
  );
}

export function checkAnswer(a: Answer, args: { channel: SalesChannelName; task: SalesTaskName; sales: SalesPlaybook; commercial: CommercialPlaybook }): Flag[] {
  const flags: Flag[] = [];
  const text = `${a.subject}\n${a.message}`;
  const c = args.commercial;
  const configured = c.packages.length > 0;
  const maxDiscount = Math.max(0, ...c.packages.map((p) => p.maxDiscountPercent));

  // Prices: scan the text itself, not only what the AI declared.
  for (const n of moneyIn(text)) {
    if (!configured) flags.push({ code: "price_not_configured", severity: "block", message: `States an amount (${n}) but no prices are configured: set your packages in Settings → Sales playbook, or remove it.` });
    else if (!amountAllowed(n, c)) flags.push({ code: "price_outside_rules", severity: "block", message: `States ${n}, which isn't a configured price or is below your minimum.` });
  }
  for (const p of a.pricesQuoted) {
    if (!configured || !amountAllowed(p.amount, c)) flags.push({ code: "declared_price_outside_rules", severity: "block", message: `Claude says it quoted ${p.amount} (${p.package} ${p.item}), which your rules don't allow.` });
  }
  // Discounts.
  // Only percentages that read as a discount ("20% off", "remise de 10 %"), not statistics.
  const percents = [...text.matchAll(PERCENT)]
    .filter((m) => DISCOUNT_WORDS.test(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40)))
    .map((m) => toNumber(m[1]));
  for (const pc of percents) {
    if (!configured || pc > maxDiscount) flags.push({ code: "discount_outside_rules", severity: "block", message: `Mentions ${pc}%: ${configured ? `your maximum discount is ${maxDiscount}%` : "no discount is configured"}.` });
  }
  if (a.discountPercentOffered !== null && (!configured || a.discountPercentOffered > maxDiscount)) {
    flags.push({ code: "declared_discount_outside_rules", severity: "block", message: `Claude says it offered ${a.discountPercentOffered}% off, above what your rules allow.` });
  }
  // Links: only the demo site and the booking link.
  const allowed = new Set([hostOf(args.sales.demoUrl), args.sales.bookingLink ? hostOf(args.sales.bookingLink) : null].filter(Boolean));
  for (const u of text.match(URL_RE) ?? []) {
    const h = hostOf(u);
    if (!h || !allowed.has(h)) flags.push({ code: "link_not_allowed", severity: "block", message: `Contains a link that isn't yours: ${u}` });
    else if (args.channel === "INSTAGRAM" && args.task === "FIRST_CONTACT") flags.push({ code: "link_in_first_dm", severity: "warn", message: "A link in a first Instagram DM often lands in the hidden requests folder." });
  }
  // Placeholders and leftovers.
  if (/\[[^\]]{2,40}\]|\{\{|<[A-Z_]{3,}>|lorem ipsum/i.test(text)) flags.push({ code: "placeholder", severity: "block", message: "Contains a placeholder such as [Name]: fill it in or regenerate." });
  // Risky promises.
  if (/\bguarantee|\bgaranti|\bgarantiz|\b100\s?%/i.test(text)) flags.push({ code: "guarantee", severity: "warn", message: "Contains a guarantee or \"100%\": your playbook says no guarantees." });
  // Length.
  const words = a.message.split(/\s+/).filter(Boolean).length;
  const limit = wordLimit(args.channel, args.task);
  if (words > limit * 1.25) flags.push({ code: "too_long", severity: "warn", message: `${words} words: aim for under ${limit} on this channel.` });
  if (args.channel === "EMAIL" && !a.subject.trim()) flags.push({ code: "no_subject", severity: "warn", message: "The email has no subject." });
  // Hand-over.
  if (a.escalate) flags.push({ code: "escalate", severity: "warn", message: `Claude suggests you handle this yourself: ${a.escalationReason || "no reason given"}` });
  if (a.theirIntent === "unsubscribe") flags.push({ code: "unsubscribe", severity: "block", message: "They asked not to be contacted: record it (Calls & Visits → asked not to be contacted, or the Suppression list) instead of sending more." });
  return dedupe(flags);
}

function dedupe(flags: Flag[]) {
  const seen = new Set<string>();
  return flags.filter((f) => (seen.has(f.code + f.message) ? false : (seen.add(f.code + f.message), true)));
}
