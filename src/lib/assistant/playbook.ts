// The one sales brain's knowledge: the SALES playbook (what Yasmine is, what it
// can't do, how to talk about it) and the COMMERCIAL playbook (packages, prices,
// minimums, discounts, terms). Both are the owner's configuration, edited in
// Settings and versioned; every draft records the versions it was written with.
//
// The default sales facts were checked against the receptionist repository's
// README (features and "Known limits") on 2026-11-30. Prices are NEVER defaulted:
// with no package configured, the AI may not state any price.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";

export const SALES_KEY = "salesPlaybook";
export const COMMERCIAL_KEY = "commercialPlaybook";

const lines = z.array(z.string().trim().min(1).max(500)).max(40);

export const salesPlaybookSchema = z.object({
  version: z.number().int().min(1).default(1),
  senderName: z.string().trim().max(100).default("Hamza Mihoubi"),
  businessName: z.string().trim().max(100).default("Lumière"),
  product: z.string().trim().max(2000),
  features: lines,
  limitations: lines,
  demoUrl: z.string().trim().url().max(300),
  demoNote: z.string().trim().max(1000),
  bookingLink: z.string().trim().url().max(300).or(z.literal("")).default(""),
  tone: z.string().trim().max(1500),
  objections: z.array(z.object({ objection: z.string().trim().min(1).max(300), answer: z.string().trim().min(1).max(1500) })).max(30),
  doNotSay: lines,
  escalateWhen: lines,
});
export type SalesPlaybook = z.infer<typeof salesPlaybookSchema>;

export const DEFAULT_SALES_PLAYBOOK: SalesPlaybook = {
  version: 1,
  senderName: "Hamza Mihoubi",
  businessName: "Lumière",
  product:
    "Yasmine is an AI receptionist for independent hair and beauty salons. She answers the salon's customers day and night, explains the salon's services, prices and policies, and books, moves and cancels appointments in the salon's calendar, so the team isn't interrupted and enquiries outside opening hours aren't lost.",
  features: [
    "Answers customers on WhatsApp, Facebook Messenger, Instagram Direct and a website chat",
    "Speaks English, French, Spanish and Arabic",
    "Explains the salon's services, prices, durations and policies from the salon's own information",
    "Books, reschedules and cancels appointments directly in the salon's Google Calendar",
    "Asks the customer to confirm a booking, change or cancellation with a typed yes before doing it",
    "Works 24/7, including evenings, Sundays and while staff are with clients",
  ],
  limitations: [
    "Works with Google Calendar; it does not connect to Fresha, Booksy, Treatwell or other booking systems",
    "One shared calendar per salon: no per-stylist availability yet (a stylist preference is written on the booking)",
    "Replies are text; voice-message understanding is limited and not yet verified with live audio",
    "Instagram and Messenger need Meta's approval for each salon before going live",
    "Needs the salon's services, prices, durations, hours and policies to be set up first",
  ],
  demoUrl: "https://hamzamihoubi.com",
  demoNote:
    "A live demo of Yasmine for a fictional salon. It only answers while Hamza's demo server is running, so offer a short live demo call as the main option and the link as a bonus.",
  bookingLink: "",
  tone: "Warm, short, specific to this salon. Sound like a person, not marketing. One clear point per message and one simple question at the end. No hype, no flattery, no exclamation marks in a row. Never pretend to have visited the salon or used its services.",
  objections: [
    { objection: "It's too expensive", answer: "Compare it with one missed booking a week or a part-time receptionist's hours; offer the demo to see the value before talking price. Only quote configured prices." },
    { objection: "We already have someone answering", answer: "Yasmine covers evenings, Sundays and busy moments when nobody can pick up, and frees the team from repetitive questions; she doesn't replace the team." },
    { objection: "Clients prefer talking to a person", answer: "Clients still can; Yasmine handles quick questions and bookings instantly and the team takes over anything personal." },
    { objection: "AI makes mistakes", answer: "Yasmine only uses the salon's own information and asks the customer to confirm every booking change with a typed yes before doing it." },
    { objection: "We don't have time to set it up", answer: "Hamza does the setup from the salon's existing price list and hours; the salon only checks it." },
    { objection: "We use Fresha / Booksy", answer: "Be honest: Yasmine books in Google Calendar and doesn't connect to those systems yet. Ask how many enquiries come through messages instead, and escalate if they need an integration." },
  ],
  doNotSay: [
    "No guarantees of extra bookings, revenue or results",
    "No invented clients, testimonials, case studies or numbers",
    "No claim of legal or GDPR compliance certification",
    "No feature that isn't in the features list",
    "No price, discount or offer that isn't in the commercial playbook",
  ],
  escalateWhen: [
    "Complaints, anger or anything legal (contracts, data protection, liability)",
    "Requests for integrations or features that aren't in the features list",
    "Prices, discounts or terms outside the commercial playbook, or no price configured",
    "The salon proposes a specific date and time for a call or demo",
    "Anything the playbook doesn't answer",
  ],
};

const money = z.coerce.number().min(0).max(100_000);

export const packageSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9-]{1,30}$/, "Use a short id such as starter."),
  name: z.string().trim().min(1).max(80),
  monthlyPrice: money,
  setupFee: money.default(0),
  /** The lowest monthly price the AI may agree to (never below this). */
  minMonthlyPrice: money,
  /** The lowest setup fee the AI may agree to. */
  minSetupFee: money.default(0),
  /** The largest discount the AI may offer, in percent. */
  maxDiscountPercent: z.coerce.number().min(0).max(100).default(0),
  includes: lines.default([]),
});
export type Package = z.infer<typeof packageSchema>;

export const commercialPlaybookSchema = z
  .object({
    version: z.number().int().min(1).default(1),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).or(z.literal("")).default(""),
    packages: z.array(packageSchema).max(5).default([]),
    paymentTerms: z.string().trim().max(1000).default(""),
    allowedConcessions: lines.default([]),
    negotiationNotes: z.string().trim().max(1500).default(""),
  })
  .superRefine((v, ctx) => {
    if (v.packages.length && !v.currency) ctx.addIssue({ code: "custom", path: ["currency"], message: "Choose the currency for your prices (for example GBP or EUR)." });
    v.packages.forEach((p, i) => {
      if (p.minMonthlyPrice > p.monthlyPrice) ctx.addIssue({ code: "custom", path: ["packages", i, "minMonthlyPrice"], message: `${p.name}: the minimum monthly price can't be above the price.` });
      if (p.minSetupFee > p.setupFee) ctx.addIssue({ code: "custom", path: ["packages", i, "minSetupFee"], message: `${p.name}: the minimum setup fee can't be above the fee.` });
    });
  });
export type CommercialPlaybook = z.infer<typeof commercialPlaybookSchema>;
export const EMPTY_COMMERCIAL: CommercialPlaybook = { version: 1, currency: "", packages: [], paymentTerms: "", allowedConcessions: [], negotiationNotes: "" };

export async function getSalesPlaybook(db: Db): Promise<SalesPlaybook> {
  const row = await db.appSetting.findUnique({ where: { key: SALES_KEY } });
  const parsed = salesPlaybookSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : DEFAULT_SALES_PLAYBOOK;
}

export async function getCommercialPlaybook(db: Db): Promise<CommercialPlaybook> {
  const row = await db.appSetting.findUnique({ where: { key: COMMERCIAL_KEY } });
  const parsed = commercialPlaybookSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : EMPTY_COMMERCIAL;
}

async function store(db: Db, key: string, value: { version: number }, actorId: string, action: string) {
  const v = value as unknown as Prisma.InputJsonValue;
  await db.appSetting.upsert({ where: { key }, create: { key, value: v, updatedById: actorId }, update: { value: v, updatedById: actorId } });
  await audit(db, { actorId, action, entityType: "AppSetting", entityId: key, data: { version: value.version } });
}

/** Saves a new version of the sales playbook. */
export async function saveSalesPlaybook(db: Db, input: z.input<typeof salesPlaybookSchema>, actorId: string) {
  const current = await getSalesPlaybook(db);
  const v = salesPlaybookSchema.parse({ ...input, version: current.version + 1 });
  await store(db, SALES_KEY, v, actorId, "assistant.sales_playbook_saved");
  return v;
}

/** Saves a new version of the commercial playbook. */
export async function saveCommercialPlaybook(db: Db, input: z.input<typeof commercialPlaybookSchema>, actorId: string) {
  const current = await getCommercialPlaybook(db);
  const v = commercialPlaybookSchema.parse({ ...input, version: current.version + 1 });
  await store(db, COMMERCIAL_KEY, v, actorId, "assistant.commercial_playbook_saved");
  return v;
}

/** Every amount the AI may state: list prices, setup fees, and the lowest it may agree to. */
export function priceBounds(c: CommercialPlaybook) {
  return c.packages.map((p) => ({
    id: p.id,
    name: p.name,
    monthly: { list: p.monthlyPrice, min: Math.max(p.minMonthlyPrice, p.monthlyPrice * (1 - p.maxDiscountPercent / 100)) },
    setup: { list: p.setupFee, min: Math.max(p.minSetupFee, p.setupFee * (1 - p.maxDiscountPercent / 100)) },
    maxDiscountPercent: p.maxDiscountPercent,
  }));
}
