// Outreach eligibility: an operational safeguard, NOT a statement that outreach
// is lawful. It is completely separate from the sales-fit score. Every check is
// listed with its outcome; the worst outcome wins:
//   BLOCKED > REVIEW_REQUIRED > ELIGIBLE
//
// Human reviews are specific: a review answers exactly one check (its
// "condition") and can only turn that check's "review" into "pass" (or "block").
// It never clears another check, and never clears a block. These checks can
// never be cleared by a review at all: suppression, the lead record (archived,
// merged, suppressed, Lost, Customer won), data origin, country, policy, email,
// and an unverified legal form when the policy requires a verified one.
import type { Business, Contact } from "@/generated/prisma/client";
import type { Db, Tx } from "@/lib/db";
import { getPolicy, RECIPIENT_TYPE_LABEL, type LoadedPolicy, type RecipientType, type RuleAction } from "./policy";
import { findSuppressions, type SuppressionHit } from "./suppression";
import { realDataGate } from "@/lib/real-data-gate";

export type Decision = "ELIGIBLE" | "REVIEW_REQUIRED" | "BLOCKED";
export type CheckOutcome = "pass" | "review" | "block" | "info";

/** The only checks a human review can answer, one review per condition. */
export const REVIEW_CONDITIONS = ["recipient_type", "provenance", "legal_basis"] as const;
export type ReviewCondition = (typeof REVIEW_CONDITIONS)[number];
export const REVIEW_CONDITION_LABEL: Record<ReviewCondition, string> = {
  recipient_type: "Recipient type",
  provenance: "Contact provenance",
  legal_basis: "Legal basis",
};
export const isReviewCondition = (c: string): c is ReviewCondition => (REVIEW_CONDITIONS as readonly string[]).includes(c);

export interface EligibilityCheck {
  code: string;
  label: string;
  outcome: CheckOutcome;
  detail: string;
}

export interface EligibilityResult {
  decision: Decision;
  recipientType: RecipientType;
  checks: EligibilityCheck[];
  /** The reasons behind the decision (blocking or review checks), in plain English. */
  reasons: string[];
  policyId: string | null;
  policyVersion: number | null;
  contactId: string | null;
  email: string | null;
  /** True when at least one check was answered by a recorded review. */
  clearedByReview: boolean;
  assessedAt: string;
}

const CORPORATE = new Set(["LIMITED_COMPANY", "PLC", "LLP", "SCOTTISH_PARTNERSHIP"]);

export function recipientTypeOf(
  b: Pick<Business, "legalForm" | "legalStatus">,
  c: Pick<Contact, "kind"> | null,
): RecipientType {
  if (b.legalStatus !== "VERIFIED_MANUAL") return "UNKNOWN";
  if (b.legalForm === "SOLE_TRADER") return "SOLE_TRADER";
  if (b.legalForm === "PARTNERSHIP") return "PARTNERSHIP";
  if (CORPORATE.has(b.legalForm)) {
    if (c?.kind === "GENERIC_BUSINESS") return "CORPORATE_GENERIC";
    if (c?.kind === "NAMED_PERSON") return "CORPORATE_NAMED";
    return "CORPORATE_UNCLASSIFIED";
  }
  return "UNKNOWN";
}

/** Picks the email to use: generic business address first, verified before unverified, never INVALID. */
export function chooseEmailContact<T extends Pick<Contact, "type" | "kind" | "verification" | "createdAt">>(contacts: T[]): T | null {
  const emails = contacts.filter((c) => c.type === "EMAIL" && c.verification !== "INVALID");
  const rank = (c: T) => (c.kind === "GENERIC_BUSINESS" ? 0 : c.kind === "UNKNOWN" ? 1 : 2) * 2 + (c.verification === "VERIFIED" ? 0 : 1);
  return [...emails].sort((a, b) => rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null;
}

export interface RecordedReview {
  decision: Decision;
  legalBasis: string;
  createdAt: Date;
}

export interface AssessInput {
  business: Pick<Business, "id" | "name" | "countryCode" | "dataOrigin" | "legalForm" | "legalStatus" | "stage" | "archivedAt" | "mergedIntoId">;
  contact: Pick<Contact, "id" | "value" | "kind" | "verification" | "sourceUrl" | "type"> | null;
  contactHasEvidence: boolean;
  campaignCountry: string;
  policy: LoadedPolicy | null;
  suppressions: SuppressionHit[];
  /** Latest human review per condition for this contact under the current policy version. */
  reviews: Partial<Record<ReviewCondition, RecordedReview>>;
  /** The real-data gate (both keys). Real records are blocked while it is closed. */
  realDataOpen?: boolean;
  now?: Date;
}

/** Pure decision function: same input, same answer. */
export function assessEligibility(i: AssessInput): EligibilityResult {
  const checks: EligibilityCheck[] = [];
  const add = (code: string, label: string, outcome: CheckOutcome, detail: string) => checks.push({ code, label, outcome, detail });
  const b = i.business;
  const c = i.contact;
  const recipientType = recipientTypeOf(b, c);
  let cleared = false;

  /** A check that needs a human: the matching review (and only that one) decides it. */
  const reviewable = (code: ReviewCondition, label: string, detail: string) => {
    const r = i.reviews[code];
    if (r?.decision === "BLOCKED") add(code, label, "block", `${detail}. Reviewed and blocked: ${r.legalBasis}`);
    else if (r?.decision === "ELIGIBLE") {
      cleared = true;
      add(code, label, "pass", `${detail}. Cleared by a recorded review: ${r.legalBasis}`);
    } else add(code, label, "review", detail);
  };

  // 1. Suppression always comes first and always wins.
  if (i.suppressions.length) {
    for (const s of i.suppressions) {
      add("suppressed", "Suppression list", "block", `${s.kind.toLowerCase()} ${s.value} is suppressed (${s.reason.toLowerCase().replace(/_/g, " ")})`);
    }
  } else add("suppressed", "Suppression list", "pass", "Not on the suppression list");

  // 2. The record itself (never cleared by a review: change the record instead).
  if (b.archivedAt || b.mergedIntoId) add("record", "Lead record", "block", "Lead is archived or merged");
  else if (b.stage === "SUPPRESSED") add("record", "Lead record", "block", "Lead is in the Unsubscribed / Suppressed stage");
  else if (b.stage === "LOST" || b.stage === "CUSTOMER_WON") add("record", "Lead record", "review", `Lead is in the ${b.stage === "LOST" ? "Lost" : "Customer won"} stage: move it to another stage first`);
  else add("record", "Lead record", "pass", "Active lead");

  // 3. Data origin: a real record needs the real-data gate open; the LIVE policy then applies.
  if (b.dataOrigin === "REAL") {
    if (i.realDataOpen) add("origin", "Data origin", "pass", "Real record (live policy applies)");
    else add("origin", "Data origin", "block", "Real record: real data is switched off (Settings → Real data)");
  }
  else add("origin", "Data origin", "pass", `${b.dataOrigin === "FICTIONAL" ? "Fictional" : "Test"} record (demo policy applies)`);

  // 4. Country.
  if (b.countryCode !== i.campaignCountry) add("country", "Country", "block", `Lead country ${b.countryCode} differs from the campaign country ${i.campaignCountry}`);
  else add("country", "Country", "pass", b.countryCode);

  // 5. Policy must exist and be reviewed.
  const p = i.policy;
  if (!p) add("policy", "Country policy", "block", `No outreach policy configured for ${i.campaignCountry} (${b.dataOrigin === "REAL" ? "live" : "demo"})`);
  else if (p.status !== "REVIEWED") add("policy", "Country policy", "block", `The ${p.countryCode} ${p.scope.toLowerCase()} policy has not been reviewed`);
  else add("policy", "Country policy", "pass", `${p.countryCode} ${p.scope.toLowerCase()} policy v${p.version} (reviewed)`);

  // 6. An email address to write to.
  if (!c) add("email", "Email address", "block", "No usable email address on the lead");
  else if (c.type !== "EMAIL") add("email", "Email address", "block", `${c.value} is not an email address`);
  else if (c.verification === "INVALID") add("email", "Email address", "block", `${c.value} is marked invalid`);
  else add("email", "Email address", "pass", `${c.value} (${c.verification.toLowerCase()})`);

  // 7. Rules of a reviewed policy.
  if (p && p.status === "REVIEWED") {
    let action: RuleAction = p.rules.recipientTypes[recipientType];
    // An unknown legal form is never automatically eligible, whatever was stored.
    if (recipientType === "UNKNOWN" && action === "ALLOW") action = "REVIEW";
    const typeDetail = `${RECIPIENT_TYPE_LABEL[recipientType]}: policy says ${action}`;
    if (action === "ALLOW") add("recipient_type", "Recipient type", "pass", typeDetail);
    else if (action === "BLOCK") add("recipient_type", "Recipient type", "block", typeDetail);
    else reviewable("recipient_type", "Recipient type", typeDetail);

    // Not reviewable: verify the legal form on the lead page instead.
    if (p.rules.requireVerifiedLegalStatus && b.legalStatus !== "VERIFIED_MANUAL") {
      add("legal_status", "Legal status", "review", "Legal form not verified by hand: verify it on the lead page (a review can't replace this)");
    } else add("legal_status", "Legal status", "pass", b.legalStatus === "VERIFIED_MANUAL" ? `Verified: ${b.legalForm}` : "Not required by policy");

    if (p.rules.requireContactProvenance && c && !c.sourceUrl && !i.contactHasEvidence) {
      reviewable("provenance", "Contact provenance", "No record of where this email address was found");
    } else add("provenance", "Contact provenance", "pass", !c ? "No contact" : c.sourceUrl ? `Found at ${c.sourceUrl}` : "Evidence recorded");

    if (p.rules.requireLegalBasis) reviewable("legal_basis", "Legal basis review", "Legal basis for contacting this address under the current policy version");
    else add("legal_basis", "Legal basis review", "info", "Not required by policy");
  } else {
    add("recipient_type", "Recipient type", "info", `${RECIPIENT_TYPE_LABEL[recipientType]} (no reviewed policy to apply)`);
  }

  const blocked = checks.some((x) => x.outcome === "block");
  const needsReview = checks.some((x) => x.outcome === "review");
  const decision: Decision = blocked ? "BLOCKED" : needsReview ? "REVIEW_REQUIRED" : "ELIGIBLE";
  const reasons = checks.filter((x) => x.outcome === "block" || x.outcome === "review").map((x) => `${x.label}: ${x.detail}`);

  return {
    decision,
    recipientType,
    checks,
    reasons,
    policyId: p?.id ?? null,
    policyVersion: p?.version ?? null,
    contactId: c?.id ?? null,
    email: c?.value ?? null,
    clearedByReview: cleared,
    assessedAt: (i.now ?? new Date()).toISOString(),
  };
}

/** Latest review per condition for a contact under one policy version. */
export async function loadReviews(db: Db | Tx, args: { contactId: string; policyId: string; policyVersion: number }) {
  const rows = await db.contactEligibilityReview.findMany({
    where: { contactId: args.contactId, policyId: args.policyId, policyVersion: args.policyVersion },
    orderBy: { createdAt: "desc" },
  });
  const out: Partial<Record<ReviewCondition, RecordedReview>> = {};
  for (const r of rows) {
    if (isReviewCondition(r.condition) && !out[r.condition]) out[r.condition] = { decision: r.decision, legalBasis: r.legalBasis, createdAt: r.createdAt };
  }
  return out;
}

/** Loads everything for one lead and assesses it. contactId: a specific contact, else the best email. */
export async function assessLead(db: Db | Tx, args: { businessId: string; campaignCountry: string; contactId?: string | null }): Promise<EligibilityResult> {
  const b = await db.business.findUniqueOrThrow({ where: { id: args.businessId }, include: { contacts: true } });
  const contact = args.contactId ? (b.contacts.find((c) => c.id === args.contactId) ?? null) : chooseEmailContact(b.contacts);
  const scope = b.dataOrigin === "REAL" ? "LIVE" : "DEMO";
  const policy = await getPolicy(db, args.campaignCountry, scope);
  const [suppressions, evidence, reviews] = await Promise.all([
    findSuppressions(db, { email: contact?.value, businessId: b.id }),
    contact ? db.fieldEvidence.count({ where: { businessId: b.id, field: "email", value: contact.value } }) : Promise.resolve(0),
    contact && policy ? loadReviews(db, { contactId: contact.id, policyId: policy.id, policyVersion: policy.version }) : Promise.resolve({}),
  ]);
  return assessEligibility({
    business: b,
    contact,
    contactHasEvidence: evidence > 0,
    campaignCountry: args.campaignCountry,
    policy,
    suppressions,
    reviews,
    realDataOpen: b.dataOrigin === "REAL" ? (await realDataGate(db)).open : false,
  });
}
