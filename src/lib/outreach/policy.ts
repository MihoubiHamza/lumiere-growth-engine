// Country outreach policies. Rules are configuration owned by the user, not
// legal conclusions in code. Until a policy exists AND is marked reviewed,
// every lead in that country is BLOCKED. The defaults are deliberately
// conservative ("REVIEW" everywhere) and are only a starting point.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { realDataGate } from "@/lib/real-data-gate";

export const RECIPIENT_TYPES = [
  "CORPORATE_GENERIC",
  "CORPORATE_NAMED",
  "CORPORATE_UNCLASSIFIED",
  "SOLE_TRADER",
  "PARTNERSHIP",
  "UNKNOWN",
] as const;
export type RecipientType = (typeof RECIPIENT_TYPES)[number];

export const RECIPIENT_TYPE_LABEL: Record<RecipientType, string> = {
  CORPORATE_GENERIC: "Company (verified) · generic business address",
  CORPORATE_NAMED: "Company (verified) · address that identifies a person",
  CORPORATE_UNCLASSIFIED: "Company (verified) · email not classified",
  SOLE_TRADER: "Sole trader",
  PARTNERSHIP: "Partnership (England, Wales, NI)",
  UNKNOWN: "Legal form unknown or not verified",
};

export const ruleActionSchema = z.enum(["ALLOW", "REVIEW", "BLOCK"]);
export type RuleAction = z.infer<typeof ruleActionSchema>;

/** An unknown or unverified legal form can never be set to Allow: only Review or Block. */
export const unknownRuleSchema = z.enum(["REVIEW", "BLOCK"], { message: "Unknown legal form can only be Review or Block." });

export const policyRulesSchema = z.object({
  recipientTypes: z.object({
    CORPORATE_GENERIC: ruleActionSchema,
    CORPORATE_NAMED: ruleActionSchema,
    CORPORATE_UNCLASSIFIED: ruleActionSchema,
    SOLE_TRADER: ruleActionSchema,
    PARTNERSHIP: ruleActionSchema,
    UNKNOWN: unknownRuleSchema,
  }),
  requireVerifiedLegalStatus: z.boolean(),
  requireContactProvenance: z.boolean(),
  requireLegalBasis: z.boolean(),
});
export type PolicyRules = z.infer<typeof policyRulesSchema>;

/** Starting point for a new policy: everything needs a human. Not a legal position. */
export const CONSERVATIVE_DEFAULT_RULES: PolicyRules = {
  recipientTypes: {
    CORPORATE_GENERIC: "REVIEW",
    CORPORATE_NAMED: "REVIEW",
    CORPORATE_UNCLASSIFIED: "REVIEW",
    SOLE_TRADER: "REVIEW",
    PARTNERSHIP: "REVIEW",
    UNKNOWN: "BLOCK",
  },
  requireVerifiedLegalStatus: true,
  requireContactProvenance: true,
  requireLegalBasis: true,
};

export type PolicyScope = "DEMO" | "LIVE";

export interface LoadedPolicy {
  id: string;
  countryCode: string;
  scope: PolicyScope;
  status: "NOT_REVIEWED" | "REVIEWED";
  rules: PolicyRules;
  version: number;
  notes: string | null;
  reviewedAt: Date | null;
}

export async function getPolicy(db: Db | Tx, countryCode: string, scope: PolicyScope): Promise<LoadedPolicy | null> {
  const p = await db.outreachPolicy.findUnique({ where: { countryCode_scope: { countryCode, scope } } });
  if (!p) return null;
  const rules = policyRulesSchema.safeParse(p.rules);
  return {
    id: p.id,
    countryCode: p.countryCode,
    scope: p.scope,
    status: p.status,
    // Unreadable rules fall back to the conservative default (never to "allow").
    rules: rules.success ? rules.data : CONSERVATIVE_DEFAULT_RULES,
    version: p.version,
    notes: p.notes,
    reviewedAt: p.reviewedAt,
  };
}

/**
 * Saves a policy. Every save bumps the version, which invalidates earlier
 * per-contact legal-basis reviews (they were made under different rules).
 */
export async function savePolicy(
  db: Db,
  args: { countryCode: string; scope: PolicyScope; rules: PolicyRules; reviewed: boolean; notes?: string | null; actorId: string },
) {
  if (args.scope === "LIVE" && args.reviewed && !(await realDataGate(db)).open) {
    throw new Error("Switch real data on first (Settings → Real data): a live policy can only be marked reviewed while it is on.");
  }
  const rules = policyRulesSchema.parse(args.rules) as unknown as Prisma.InputJsonValue;
  const now = new Date();
  const existing = await db.outreachPolicy.findUnique({ where: { countryCode_scope: { countryCode: args.countryCode, scope: args.scope } } });
  const p = existing
    ? await db.outreachPolicy.update({
        where: { id: existing.id },
        data: {
          rules,
          notes: args.notes ?? null,
          status: args.reviewed ? "REVIEWED" : "NOT_REVIEWED",
          version: existing.version + 1,
          reviewedById: args.reviewed ? args.actorId : null,
          reviewedAt: args.reviewed ? now : null,
        },
      })
    : await db.outreachPolicy.create({
        data: {
          countryCode: args.countryCode,
          scope: args.scope,
          rules,
          notes: args.notes ?? null,
          status: args.reviewed ? "REVIEWED" : "NOT_REVIEWED",
          reviewedById: args.reviewed ? args.actorId : null,
          reviewedAt: args.reviewed ? now : null,
        },
      });
  await audit(db, {
    actorId: args.actorId,
    action: "outreach.policy_saved",
    entityType: "OutreachPolicy",
    entityId: p.id,
    data: { countryCode: p.countryCode, scope: p.scope, status: p.status, version: p.version, rules: args.rules as unknown as Prisma.InputJsonValue },
  });
  return p;
}
