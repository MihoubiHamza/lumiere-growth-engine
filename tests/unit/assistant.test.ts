import { describe, expect, it } from "vitest";
import { AnswerFormatError, checkAnswer, moneyIn, parseAnswer, type Answer } from "@/lib/assistant/checks";
import { instagramHandleOf } from "@/lib/assistant/context";
import { commercialPlaybookSchema, DEFAULT_SALES_PLAYBOOK, EMPTY_COMMERCIAL, priceBounds, type CommercialPlaybook } from "@/lib/assistant/playbook";
import { openLinks } from "@/lib/assistant/service";

const answer = (over: Partial<Answer> = {}): Answer => ({
  language: "en",
  salonInsights: ["Books by phone only"],
  angle: "Evening enquiries",
  subject: "Evening bookings at Velvet",
  message: "Hi there, quick idea about your evening enquiries. Would a 2-minute demo help?",
  reasoning: "Short and specific.",
  theirIntent: "none",
  nextAction: "Follow up in 4 days",
  followUpInDays: 4,
  pricesQuoted: [],
  discountPercentOffered: null,
  escalate: false,
  escalationReason: "",
  ...over,
});

const COMMERCIAL: CommercialPlaybook = commercialPlaybookSchema.parse({
  currency: "GBP",
  packages: [{ id: "starter", name: "Starter", monthlyPrice: 49, setupFee: 150, minMonthlyPrice: 39, minSetupFee: 0, maxDiscountPercent: 10, includes: ["Website chat"] }],
  paymentTerms: "Monthly",
});
const check = (a: Answer, commercial = COMMERCIAL, channel: "EMAIL" | "INSTAGRAM" | "WHATSAPP" = "EMAIL", task: "FIRST_CONTACT" | "NEGOTIATION" = "FIRST_CONTACT") =>
  checkAnswer(a, { channel, task, sales: DEFAULT_SALES_PLAYBOOK, commercial });
const codes = (a: Answer, commercial?: CommercialPlaybook, channel?: "EMAIL" | "INSTAGRAM" | "WHATSAPP", task?: "FIRST_CONTACT" | "NEGOTIATION") =>
  check(a, commercial, channel, task).map((f) => `${f.severity}:${f.code}`);

describe("reading Claude's answer", () => {
  it("accepts a ```json block surrounded by text, or bare braces", () => {
    const json = JSON.stringify({ message: "Hello", subject: "Hi" });
    expect(parseAnswer(`Here you go:\n\`\`\`json\n${json}\n\`\`\`\nGood luck!`).message).toBe("Hello");
    expect(parseAnswer(`Sure! ${json} Hope it helps.`).subject).toBe("Hi");
    expect(parseAnswer(`\`\`\`json\n${json}\n\`\`\``).escalate).toBe(false); // defaults filled in
  });

  it("explains what is wrong with a bad paste", () => {
    expect(() => parseAnswer("")).toThrow(/Paste Claude's answer/);
    expect(() => parseAnswer("I can't help with that.")).toThrow(/No JSON answer found/);
    expect(() => parseAnswer("```json\n{ message: 'x' }\n```")).toThrow(/isn't valid JSON/);
    expect(() => parseAnswer('```json\n{"subject":"no message"}\n```')).toThrow(AnswerFormatError);
  });
});

describe("the commercial rules", () => {
  it("the floor is the stricter of the minimum price and the maximum discount", () => {
    expect(priceBounds(COMMERCIAL)[0]).toMatchObject({ monthly: { list: 49, min: 44.1 }, setup: { list: 150, min: 135 } });
  });

  it("refuses a minimum above the price, and prices without a currency", () => {
    expect(commercialPlaybookSchema.safeParse({ currency: "GBP", packages: [{ id: "a", name: "A", monthlyPrice: 40, minMonthlyPrice: 50 }] }).success).toBe(false);
    expect(commercialPlaybookSchema.safeParse({ packages: [{ id: "a", name: "A", monthlyPrice: 40, minMonthlyPrice: 30 }] }).success).toBe(false);
  });
});

describe("checks on the message itself", () => {
  it("finds amounts of money in several formats", () => {
    expect(moneyIn("£49 a month, 150 GBP setup, €49,90 or 1,200 euros, $5")).toEqual([49, 150, 49.9, 1200, 5]);
    expect(moneyIn("We open at 9 and have 3 chairs")).toEqual([]);
  });

  it("with no prices configured, any amount or discount is blocked", () => {
    expect(codes(answer({ message: "It's only £49 a month." }), EMPTY_COMMERCIAL)).toContain("block:price_not_configured");
    expect(codes(answer({ message: "I can do 10% off." }), EMPTY_COMMERCIAL)).toContain("block:discount_outside_rules");
    expect(codes(answer())).toEqual([]);
  });

  it("allows configured prices and negotiation down to the floor, never below", () => {
    expect(codes(answer({ message: "Starter is £49 a month plus a £150 setup." }))).toEqual([]);
    expect(codes(answer({ message: "I could do £45 a month." }), COMMERCIAL, "EMAIL", "NEGOTIATION")).toEqual([]);
    expect(codes(answer({ message: "Let's say £40 a month." }), COMMERCIAL, "EMAIL", "NEGOTIATION")).toContain("block:price_outside_rules");
    expect(codes(answer({ message: "Setup for £100." }))).toContain("block:price_outside_rules");
    expect(codes(answer({ pricesQuoted: [{ package: "starter", item: "monthly", amount: 30 }] }))).toContain("block:declared_price_outside_rules");
  });

  it("blocks discounts above the maximum, but not statistics", () => {
    expect(codes(answer({ message: "I can offer 10% off the first month." }))).toEqual([]);
    expect(codes(answer({ message: "I can offer 25% off." }))).toContain("block:discount_outside_rules");
    expect(codes(answer({ message: "Je peux faire une remise de 20 %." }))).toContain("block:discount_outside_rules");
    expect(codes(answer({ message: "Around 30% of bookings arrive after closing time." }))).toEqual([]);
    expect(codes(answer({ discountPercentOffered: 15 }))).toContain("block:declared_discount_outside_rules");
  });

  it("allows only the demo site and the booking link", () => {
    expect(codes(answer({ message: "See https://hamzamihoubi.com for a demo." }))).toEqual([]);
    expect(codes(answer({ message: "See https://bit.ly/x or www.example.org." }))).toEqual(["block:link_not_allowed", "block:link_not_allowed"]); // one per link
    expect(codes(answer({ message: "Demo: https://hamzamihoubi.com", subject: "" }), COMMERCIAL, "INSTAGRAM")).toContain("warn:link_in_first_dm");
  });

  it("flags placeholders, guarantees, length, hand-overs and opt-outs", () => {
    expect(codes(answer({ message: "Hi [Name], quick idea." }))).toContain("block:placeholder");
    expect(codes(answer({ message: "Guaranteed more bookings." }))).toContain("warn:guarantee");
    expect(codes(answer({ message: Array(200).fill("word").join(" ") }))).toContain("warn:too_long");
    expect(codes(answer({ subject: "" }))).toContain("warn:no_subject");
    expect(codes(answer({ escalate: true, escalationReason: "Asks for a contract" }))).toContain("warn:escalate");
    expect(codes(answer({ theirIntent: "unsubscribe" }))).toContain("block:unsubscribe");
  });
});

describe("opening the right place", () => {
  it("finds the Instagram handle in the social links", () => {
    expect(instagramHandleOf(["https://facebook.com/velvet", "https://www.instagram.com/velvet.vine/"])).toBe("velvet.vine");
    expect(instagramHandleOf(["https://instagram.com/p/abc123"])).toBeNull();
  });

  it("builds WhatsApp (pre-typed), Instagram and Gmail links", () => {
    expect(openLinks({ channel: "WHATSAPP", text: "Hi there", whatsappNumber: "+447700900123" }).primary?.href).toBe("https://wa.me/447700900123?text=Hi%20there");
    expect(openLinks({ channel: "INSTAGRAM", text: "Hi", instagramHandle: "velvet.vine" }).primary?.href).toBe("https://ig.me/m/velvet.vine");
    const mail = openLinks({ channel: "EMAIL", text: "Body", subject: "Subj", email: "info@velvet.example" });
    expect(mail.primary?.href).toContain("https://mail.google.com/mail/?view=cm&fs=1&to=info%40velvet.example&su=Subj&body=Body");
    expect(mail.secondary?.href).toBe("mailto:info%40velvet.example?subject=Subj&body=Body");
  });
});
