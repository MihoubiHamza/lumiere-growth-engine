import { describe, expect, it } from "vitest";
import {
  checkContent,
  complianceFooter,
  renderTemplate,
  resolveVariables,
  SAMPLE_STEPS,
  unsubscribeToken,
  verifyUnsubscribeToken,
} from "@/lib/outreach/personalize";
import { assessEligibility, chooseEmailContact, recipientTypeOf, type AssessInput } from "@/lib/outreach/eligibility";
import { CONSERVATIVE_DEFAULT_RULES, policyRulesSchema, type LoadedPolicy, type PolicyRules } from "@/lib/outreach/policy";
import { assertProviderAllowed, FakeEmailProvider, getEmailProvider, SendingDisabled } from "@/lib/outreach/provider";
import { domainCandidates, isPublicSuffix } from "@/lib/outreach/suppression";
import { SAFETY } from "@/lib/safety";

const sender = { senderName: "Sam Example", businessName: "Lumière Demo Ltd", postalAddress: "1 Example Street, Example Town, EX1 1EX", replyTo: "sam@lumiere.example" };

const business = {
  name: "Ancoats Hair Loft",
  websiteDomain: "ancoatshairloft.example",
  websiteStatus: "WORKING" as const,
  city: "Manchester",
  services: ["Cuts", "Colour", "Balayage", "Blow-dry"],
  bookingPlatform: "Fresha",
};
const evidence = [
  { field: "name", value: "Ancoats Hair Loft", sourceUrl: "https://osm-fixture.example/node/9000001", capturedAt: new Date("2026-11-28T12:00:00Z") },
  { field: "bookingPlatform", value: "Fresha", sourceUrl: "https://www.ancoatshairloft.example/", capturedAt: new Date("2026-11-28T12:00:00Z") },
];

describe("personalisation", () => {
  it("fills verified values and records where each came from", () => {
    const values = resolveVariables({ business, contact: { kind: "GENERIC_BUSINESS", verification: "UNVERIFIED", personName: null, sourceUrl: "https://www.ancoatshairloft.example/contact" }, evidence, sender });
    const r = renderTemplate("Hello {{business_name}}, booking via {{booking_platform}} in {{city}}", values);
    expect(r.text).toBe("Hello Ancoats Hair Loft, booking via Fresha in Manchester");
    expect(r.warnings).toEqual([]);
    expect(r.used.find((u) => u.variable === "business_name")).toMatchObject({ field: "Business.name", sourceUrl: "https://osm-fixture.example/node/9000001", fallbackUsed: null });
    expect(r.used.find((u) => u.variable === "booking_platform")?.sourceUrl).toBe("https://www.ancoatshairloft.example/");
  });

  it("never uses an unverified or generic contact's name", () => {
    for (const contact of [
      { kind: "GENERIC_BUSINESS" as const, verification: "VERIFIED" as const, personName: "Priya Example", sourceUrl: null },
      { kind: "NAMED_PERSON" as const, verification: "UNVERIFIED" as const, personName: "Priya Example", sourceUrl: null },
      null,
    ]) {
      const v = resolveVariables({ business, contact, evidence, sender });
      expect(v.contact_first_name.value).toBeNull();
    }
    const ok = resolveVariables({ business, contact: { kind: "NAMED_PERSON", verification: "VERIFIED", personName: "Priya Example", sourceUrl: null }, evidence, sender });
    expect(ok.contact_first_name.value).toBe("Priya");
  });

  it("uses the fallback when a value is missing, and blocks when there is no fallback", () => {
    const v = resolveVariables({ business: { ...business, bookingPlatform: null }, contact: null, evidence, sender });
    const withFallback = renderTemplate("Hi {{contact_first_name|there}}", v);
    expect(withFallback.text).toBe("Hi there");
    expect(withFallback.warnings[0]).toMatchObject({ code: "fallback_used", severity: "info" });
    const without = renderTemplate("We see you use {{booking_platform}}.", v);
    expect(without.text).toContain("[missing booking_platform]");
    expect(without.warnings[0]).toMatchObject({ code: "missing_value", severity: "block" });
  });

  it("only uses the website when it was confirmed working", () => {
    const v = resolveVariables({ business: { ...business, websiteStatus: "UNKNOWN" }, contact: null, evidence, sender });
    expect(v.website.value).toBeNull();
    expect(v.website.note).toMatch(/not confirmed/);
  });

  it("renders conditional sections and rejects unknown variables", () => {
    const v = resolveVariables({ business: { ...business, bookingPlatform: null }, contact: null, evidence, sender });
    expect(renderTemplate("A{{#booking_platform}} uses {{booking_platform}}{{/booking_platform}}{{^booking_platform}} no platform{{/booking_platform}}.", v).text).toBe("A no platform.");
    const bad = renderTemplate("Hello {{favourite_colour}}", v);
    expect(bad.warnings[0]).toMatchObject({ code: "unknown_variable", severity: "block" });
  });

  it("the sample sequence renders with no blocking problems for a typical lead", () => {
    const v = resolveVariables({ business, contact: null, evidence, sender });
    for (const s of SAMPLE_STEPS) {
      const subj = renderTemplate(s.subject, v);
      const body = renderTemplate(s.body, v);
      expect([...subj.warnings, ...body.warnings, ...checkContent(subj.text, body.text)].filter((w) => w.severity === "block")).toEqual([]);
      expect(body.text).not.toMatch(/\{\{|\}\}/);
    }
  });
});

describe("content checks", () => {
  it.each([
    "I visited your website and loved it",
    "We've looked at your Instagram",
    "We tested your online booking system",
    "I tried your booking page last night",
    "Your amazing reviews speak for themselves",
    "Congratulations on your 5-star rating",
    "Your Google reviews are great",
    "You're rated #1 in Leeds",
    "I noticed you're busy",
    "We checked that your phone goes to voicemail",
    "According to our research you get 40 calls a day",
    "As we discussed last week",
    "Following up on our call",
    "Guaranteed more bookings",
    "It's completely risk-free",
    "We'll double your bookings",
    "You're losing customers every evening",
    "You miss around 20 calls a week",
    "30% of your clients book after hours",
  ])("blocks an unsupported factual claim (the accuracy tick can't override it): %s", (text) => {
    const ws = checkContent("Hello", `${text}. More text here to pass the length check.`);
    expect(ws.some((w) => w.code === "unsupported_claim" && w.severity === "block")).toBe(true);
  });

  it.each(["I was impressed by your work", "We love what you do", "What a beautiful salon", "Last chance to try it", "Hello!! there"])(
    "only warns about harmless wording: %s",
    (text) => {
      const ws = checkContent("Hello", `${text}. More text here to pass the length check.`);
      expect(ws.some((w) => w.code === "wording" && w.severity === "warn")).toBe(true);
      expect(ws.filter((w) => w.severity === "block")).toEqual([]);
    },
  );

  it("accepts a plain, factual message", () => {
    expect(checkContent("A question", "We build an AI receptionist for salons. Would a short call help?")).toEqual([]);
  });

  it("blocks a footer or unsubscribe link written into the body", () => {
    for (const body of [
      "Body text that is long enough.\n\n--\nSam",
      "Body text that is long enough. Unsubscribe: https://evil.example/unsubscribe/x",
      "Body text that is long enough. Opt out at http://x.example/opt-out",
    ]) {
      expect(checkContent("Hi", body).some((w) => w.code === "footer_in_body" && w.severity === "block")).toBe(true);
    }
    expect(checkContent("Hi", "Reply with the word stop if you'd rather not hear from me again.").some((w) => w.code === "footer_in_body")).toBe(false);
  });

  it("blocks leftovers and empty parts", () => {
    expect(checkContent("", "short").map((w) => w.code)).toEqual(expect.arrayContaining(["empty_subject", "short_body"]));
    expect(checkContent("Hi {{x}}", "Body long enough to pass the check, really.").some((w) => w.code === "leftover_braces")).toBe(true);
  });
});

describe("footer and unsubscribe token", () => {
  it("always identifies the sender and offers a way out", () => {
    const f = complianceFooter(sender, "http://127.0.0.1:3000/unsubscribe/abc");
    expect(f).toContain("Sam Example, Lumière Demo Ltd");
    expect(f).toContain("1 Example Street");
    expect(f).toContain("/unsubscribe/abc");
    expect(complianceFooter(null, "x")).toContain("sender identity missing");
  });
  it("signs tokens and rejects tampering and malformed tokens", () => {
    const t = unsubscribeToken("msg_123");
    const [id, sig] = t.split(".");
    expect(verifyUnsubscribeToken(t)).toBe("msg_123");
    for (const bad of [
      t.slice(0, -2) + "xx",
      `${Buffer.from("msg_999").toString("base64url")}.${sig}`,
      "garbage",
      "",
      ".",
      `${id}.${"é".repeat(32)}`, // non-ASCII signature must not throw
      `${t}.`, // trailing empty segment
      `${t}.extra`, // extra segment
      `${id}==.${sig}`, // padding
      `.${sig}`,
      `${id}.`,
      `${id}.${sig}x`,
      ` ${t}`,
      t.toUpperCase(),
    ]) {
      expect(verifyUnsubscribeToken(bad)).toBeNull();
    }
  });
});

describe("eligibility (pure)", () => {
  const policy = (rules: Partial<PolicyRules> = {}, status: "REVIEWED" | "NOT_REVIEWED" = "REVIEWED"): LoadedPolicy => ({
    id: "pol",
    countryCode: "GB",
    scope: "DEMO",
    status,
    version: 3,
    notes: null,
    reviewedAt: new Date(),
    rules: { ...CONSERVATIVE_DEFAULT_RULES, ...rules, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, ...(rules.recipientTypes ?? {}) } },
  });
  const base = (over: Partial<AssessInput> = {}): AssessInput => ({
    business: { id: "b1", name: "X", countryCode: "GB", dataOrigin: "FICTIONAL", legalForm: "LIMITED_COMPANY", legalStatus: "VERIFIED_MANUAL", stage: "QUALIFIED", archivedAt: null, mergedIntoId: null },
    contact: { id: "c1", type: "EMAIL", value: "info@x.example", kind: "GENERIC_BUSINESS", verification: "UNVERIFIED", sourceUrl: "https://x.example/contact" },
    contactHasEvidence: true,
    campaignCountry: "GB",
    policy: policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW" }, requireLegalBasis: false }),
    suppressions: [],
    reviews: {},
    ...over,
  });

  it("is ELIGIBLE only when a reviewed policy allows the recipient type and every check passes", () => {
    const r = assessEligibility(base());
    expect(r.decision).toBe("ELIGIBLE");
    expect(r.recipientType).toBe("CORPORATE_GENERIC");
    expect(r.reasons).toEqual([]);
  });

  it("blocks without a policy, or with an unreviewed one (default)", () => {
    expect(assessEligibility(base({ policy: null })).decision).toBe("BLOCKED");
    const r = assessEligibility(base({ policy: policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "ALLOW" } }, "NOT_REVIEWED") }));
    expect(r.decision).toBe("BLOCKED");
    expect(r.reasons.join()).toMatch(/not been reviewed/);
  });

  it("the conservative default needs review for companies and blocks unknown legal forms", () => {
    expect(assessEligibility(base({ policy: policy() })).decision).toBe("REVIEW_REQUIRED");
    const unknown = assessEligibility(base({ policy: policy(), business: { ...base().business, legalStatus: "UNVERIFIED" } }));
    expect(unknown.recipientType).toBe("UNKNOWN");
    expect(unknown.decision).toBe("BLOCKED");
  });

  const ok = (legalBasis = "Company verified; generic address") => ({ decision: "ELIGIBLE" as const, legalBasis, createdAt: new Date() });

  it("suppression wins over everything, including approved reviews", () => {
    const r = assessEligibility(
      base({
        suppressions: [{ id: "s", kind: "EMAIL", value: "info@x.example", reason: "UNSUBSCRIBED", createdAt: new Date() }],
        reviews: { legal_basis: ok(), recipient_type: ok(), provenance: ok() },
      }),
    );
    expect(r.decision).toBe("BLOCKED");
    expect(r.checks[0]).toMatchObject({ code: "suppressed", outcome: "block" });
  });

  it("a review answers only its own condition, and never a block", () => {
    const needsReview = base({ policy: policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, CORPORATE_GENERIC: "REVIEW" } }) });
    expect(assessEligibility(needsReview).decision).toBe("REVIEW_REQUIRED");
    const onlyType = assessEligibility({ ...needsReview, reviews: { recipient_type: ok() } });
    expect(onlyType.decision).toBe("REVIEW_REQUIRED");
    expect(onlyType.checks.find((c) => c.code === "recipient_type")?.outcome).toBe("pass");
    expect(onlyType.checks.find((c) => c.code === "legal_basis")?.outcome).toBe("review");
    const onlyBasis = assessEligibility({ ...needsReview, reviews: { legal_basis: ok() } });
    expect(onlyBasis.decision).toBe("REVIEW_REQUIRED");
    expect(onlyBasis.checks.find((c) => c.code === "recipient_type")?.outcome).toBe("review");
    const both = assessEligibility({ ...needsReview, reviews: { recipient_type: ok(), legal_basis: ok() } });
    expect(both.decision).toBe("ELIGIBLE");
    expect(both.clearedByReview).toBe(true);
    // A review never overrides a BLOCK rule.
    const soleTrader = assessEligibility({
      ...needsReview,
      business: { ...needsReview.business, legalForm: "SOLE_TRADER" },
      policy: policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, SOLE_TRADER: "BLOCK" } }),
      reviews: { recipient_type: ok(), legal_basis: ok(), provenance: ok() },
    });
    expect(soleTrader.decision).toBe("BLOCKED");
    // A BLOCKED review blocks that condition.
    const blockedBasis = { decision: "BLOCKED" as const, legalBasis: "Objected by phone", createdAt: new Date() };
    expect(assessEligibility({ ...needsReview, reviews: { recipient_type: ok(), legal_basis: blockedBasis } }).decision).toBe("BLOCKED");
  });

  it("a legal-basis review never clears an unverified legal form", () => {
    const r = assessEligibility(
      base({
        business: { ...base().business, legalStatus: "UNVERIFIED" },
        policy: policy({ recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, UNKNOWN: "REVIEW" } }),
        reviews: { legal_basis: ok(), recipient_type: ok(), provenance: ok() },
      }),
    );
    expect(r.decision).toBe("REVIEW_REQUIRED");
    expect(r.checks.find((c) => c.code === "legal_status")?.outcome).toBe("review");
  });

  it("a legal-basis review never clears a Lost or Customer-won stage, nor an archived or merged lead", () => {
    const all = { legal_basis: ok(), recipient_type: ok(), provenance: ok() };
    for (const stage of ["LOST", "CUSTOMER_WON"] as const) {
      const r = assessEligibility(base({ business: { ...base().business, stage }, reviews: all }));
      expect(r.decision).toBe("REVIEW_REQUIRED");
      expect(r.checks.find((c) => c.code === "record")?.outcome).toBe("review");
    }
    expect(assessEligibility(base({ business: { ...base().business, archivedAt: new Date() }, reviews: all })).decision).toBe("BLOCKED");
    expect(assessEligibility(base({ business: { ...base().business, mergedIntoId: "other" }, reviews: all })).decision).toBe("BLOCKED");
  });

  it("an unknown legal form is never automatically eligible, under every configurable policy", () => {
    const unknown = { ...base().business, legalStatus: "UNVERIFIED" as const };
    for (const UNKNOWN of ["REVIEW", "BLOCK", "ALLOW"] as const) {
      for (const requireVerifiedLegalStatus of [true, false]) {
        for (const requireContactProvenance of [true, false]) {
          for (const requireLegalBasis of [true, false]) {
            // ALLOW can't be saved (the schema refuses it); it is tested here as if it had been stored by hand.
            const rules = { recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, UNKNOWN: UNKNOWN as "REVIEW" }, requireVerifiedLegalStatus, requireContactProvenance, requireLegalBasis };
            const r = assessEligibility(base({ business: unknown, policy: policy(rules) }));
            expect(r.recipientType).toBe("UNKNOWN");
            expect(r.decision, JSON.stringify(rules)).not.toBe("ELIGIBLE");
          }
        }
      }
    }
  });

  it("the policy schema refuses Allow for an unknown legal form", () => {
    const rules = { ...CONSERVATIVE_DEFAULT_RULES, recipientTypes: { ...CONSERVATIVE_DEFAULT_RULES.recipientTypes, UNKNOWN: "ALLOW" } };
    expect(policyRulesSchema.safeParse(rules).success).toBe(false);
    expect(policyRulesSchema.safeParse(CONSERVATIVE_DEFAULT_RULES).success).toBe(true);
  });

  it("blocks real records, wrong countries, missing or invalid emails, archived and suppressed-stage leads", () => {
    expect(assessEligibility(base({ business: { ...base().business, dataOrigin: "REAL" } })).decision).toBe("BLOCKED"); // real-data gate closed
    const realOpen = assessEligibility(base({ business: { ...base().business, dataOrigin: "REAL" }, realDataOpen: true }));
    expect(realOpen.checks.find((c) => c.code === "origin")).toMatchObject({ outcome: "pass" });
    expect(assessEligibility(base({ campaignCountry: "FR" })).decision).toBe("BLOCKED");
    expect(assessEligibility(base({ contact: null })).decision).toBe("BLOCKED");
    expect(assessEligibility(base({ contact: { ...base().contact!, verification: "INVALID" } })).decision).toBe("BLOCKED");
    expect(assessEligibility(base({ business: { ...base().business, archivedAt: new Date() } })).decision).toBe("BLOCKED");
    expect(assessEligibility(base({ business: { ...base().business, stage: "SUPPRESSED" } })).decision).toBe("BLOCKED");
    expect(assessEligibility(base({ business: { ...base().business, stage: "LOST" } })).decision).toBe("REVIEW_REQUIRED");
  });

  it("requires provenance and verified legal status when the policy says so", () => {
    const noProv = assessEligibility(base({ contact: { ...base().contact!, sourceUrl: null }, contactHasEvidence: false }));
    expect(noProv.decision).toBe("REVIEW_REQUIRED");
    expect(noProv.reasons.join()).toMatch(/where this email address was found/);
  });

  it("classifies recipients from legal form, verification and email kind", () => {
    expect(recipientTypeOf({ legalForm: "LIMITED_COMPANY", legalStatus: "VERIFIED_MANUAL" }, { kind: "NAMED_PERSON" })).toBe("CORPORATE_NAMED");
    expect(recipientTypeOf({ legalForm: "LLP", legalStatus: "VERIFIED_MANUAL" }, { kind: "UNKNOWN" })).toBe("CORPORATE_UNCLASSIFIED");
    expect(recipientTypeOf({ legalForm: "LIMITED_COMPANY", legalStatus: "UNVERIFIED" }, { kind: "GENERIC_BUSINESS" })).toBe("UNKNOWN");
    expect(recipientTypeOf({ legalForm: "PARTNERSHIP", legalStatus: "VERIFIED_MANUAL" }, null)).toBe("PARTNERSHIP");
  });

  it("chooses a generic, verified, valid email first", () => {
    const t = new Date();
    const pick = chooseEmailContact([
      { type: "EMAIL", kind: "NAMED_PERSON", verification: "VERIFIED", createdAt: t },
      { type: "EMAIL", kind: "GENERIC_BUSINESS", verification: "INVALID", createdAt: t },
      { type: "PHONE", kind: "UNKNOWN", verification: "VERIFIED", createdAt: t },
      { type: "EMAIL", kind: "GENERIC_BUSINESS", verification: "UNVERIFIED", createdAt: t },
    ]);
    expect(pick).toMatchObject({ kind: "GENERIC_BUSINESS", verification: "UNVERIFIED" });
  });
});

describe("fake email provider and the safety gate", () => {
  const email = {
    messageId: "m",
    to: "info@x.example",
    from: { name: "S", email: "s@x.example" },
    replyTo: "s@x.example",
    subject: "Hi",
    text: "Plain text body",
    headers: {},
    dataOrigin: "FICTIONAL" as const,
    idempotencyKey: "lge-msg-m",
  };
  it("records sends without any network access, and simulates events", async () => {
    const p = new FakeEmailProvider();
    const r = await p.send(email);
    expect(r.providerMessageId).toMatch(/^fake-/);
    expect(p.outbox).toHaveLength(1);
    expect(p.outbox[0].idempotencyKey).toBe("lge-msg-m");
    expect(p.simulate(r.providerMessageId, "BOUNCED", "mailbox full")).toMatchObject({ type: "BOUNCED", simulated: true, provider: "fake" });
  });
  it("refuses real records and HTML/tracking images", async () => {
    const p = new FakeEmailProvider();
    await expect(p.send({ ...email, dataOrigin: "REAL" })).rejects.toThrow(/fictional/);
    await expect(p.send({ ...email, text: '<img src="https://t.example/p.gif">' })).rejects.toThrow(/tracking/);
  });
  it("SAFETY.outreachEnabled is false, so any non-simulated provider is refused", () => {
    expect(SAFETY.outreachEnabled).toBe(false);
    expect(() => assertProviderAllowed({ name: "live-smtp", simulated: false })).toThrow(SendingDisabled);
    expect(() => assertProviderAllowed(new FakeEmailProvider())).not.toThrow();
    expect(getEmailProvider().simulated).toBe(true);
  });
});

describe("domain suppression matching", () => {
  it("covers genuine subdomains, never public suffixes or look-alike domains", () => {
    expect(domainCandidates("mail.subco.example")).toEqual(["mail.subco.example", "subco.example"]);
    expect(domainCandidates("a.b.salon.co.uk")).toEqual(["a.b.salon.co.uk", "b.salon.co.uk", "salon.co.uk"]);
    expect(domainCandidates("salon.co.uk")).toEqual(["salon.co.uk"]);
    expect(domainCandidates("notsubco.example")).not.toContain("subco.example");
    expect(isPublicSuffix("co.uk")).toBe(true);
    expect(isPublicSuffix("example")).toBe(true);
    expect(isPublicSuffix("salon.co.uk")).toBe(false);
  });
});
