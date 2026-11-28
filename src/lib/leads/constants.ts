// Labels and ordering shared by server and client code.
import {
  BusinessCategory,
  ContactKind,
  Independence,
  LegalForm,
  PipelineStage,
  WebsiteStatus,
} from "@/generated/prisma/enums";

export const STAGES: { value: PipelineStage; label: string }[] = [
  { value: PipelineStage.DISCOVERED, label: "Discovered" },
  { value: PipelineStage.NEEDS_VERIFICATION, label: "Needs verification" },
  { value: PipelineStage.QUALIFIED, label: "Qualified" },
  { value: PipelineStage.APPROVED_FOR_OUTREACH, label: "Approved for outreach" },
  { value: PipelineStage.CONTACTED, label: "Contacted" },
  { value: PipelineStage.FOLLOW_UP_SCHEDULED, label: "Follow-up scheduled" },
  { value: PipelineStage.REPLIED, label: "Replied" },
  { value: PipelineStage.INTERESTED, label: "Interested" },
  { value: PipelineStage.CALL_BOOKED, label: "Call booked" },
  { value: PipelineStage.PROPOSAL_SENT, label: "Proposal sent" },
  { value: PipelineStage.PAYMENT_PENDING, label: "Payment pending" },
  { value: PipelineStage.CUSTOMER_WON, label: "Customer won" },
  { value: PipelineStage.LOST, label: "Lost" },
  { value: PipelineStage.SUPPRESSED, label: "Unsubscribed / Suppressed" },
];

export const STAGE_LABEL = Object.fromEntries(STAGES.map((s) => [s.value, s.label])) as Record<PipelineStage, string>;
export const STAGE_ORDER = Object.fromEntries(STAGES.map((s, i) => [s.value, i])) as Record<PipelineStage, number>;

/** Stages that count as "qualified or further along" for analytics. */
export const QUALIFIED_OR_LATER: PipelineStage[] = STAGES.slice(2, 12).map((s) => s.value);

export const CATEGORY_LABEL: Record<BusinessCategory, string> = {
  HAIR_SALON: "Hair salon",
  BARBER: "Barber",
  BEAUTY_SALON: "Beauty salon",
  NAIL_SALON: "Nail salon",
  SPA: "Spa",
  OTHER: "Other",
};

export const LEGAL_FORM_LABEL: Record<LegalForm, string> = {
  UNKNOWN: "Unknown",
  LIMITED_COMPANY: "Limited company",
  PLC: "PLC",
  LLP: "LLP",
  SCOTTISH_PARTNERSHIP: "Scottish partnership",
  SOLE_TRADER: "Sole trader",
  PARTNERSHIP: "Partnership (England, Wales, NI)",
  OTHER: "Other",
};

export const INDEPENDENCE_LABEL: Record<Independence, string> = {
  UNKNOWN: "Unknown",
  INDEPENDENT: "Independent",
  CHAIN: "Chain",
  FRANCHISE: "Franchise",
};

export const WEBSITE_STATUS_LABEL: Record<WebsiteStatus, string> = {
  UNKNOWN: "Not checked",
  NONE: "No website",
  WORKING: "Working",
  BROKEN: "Broken",
};

export const CONTACT_KIND_LABEL: Record<ContactKind, string> = {
  UNKNOWN: "Not classified",
  GENERIC_BUSINESS: "Generic business address",
  NAMED_PERSON: "Identifies a person",
};

export function enumValues<T extends Record<string, string>>(e: T) {
  return Object.values(e) as T[keyof T][];
}
