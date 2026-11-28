import { z } from "zod";
import {
  BusinessCategory,
  ContactKind,
  ContactType,
  DataOrigin,
  Independence,
  LegalForm,
  PipelineStage,
  WebsiteStatus,
} from "@/generated/prisma/enums";
import { normalizeUrl } from "@/lib/leads/normalize";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const leadInputSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(200),
  legalName: optionalText(200),
  companyNumber: optionalText(8).refine((v) => !v || /^[A-Z0-9]{8}$/i.test(v), {
    message: "UK company numbers have 8 characters (e.g. 01234567 or SC123456).",
  }),
  category: z.enum(BusinessCategory).default(BusinessCategory.HAIR_SALON),
  services: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  bookingPlatform: optionalText(80),
  websiteUrl: optionalText(500).refine((v) => !v || normalizeUrl(v) !== null, { message: "Enter a valid web address." }),
  websiteStatus: z.enum(WebsiteStatus).default(WebsiteStatus.UNKNOWN),
  independence: z.enum(Independence).default(Independence.UNKNOWN),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, "Use a 2-letter country code (GB).")
    .default("GB"),
  region: optionalText(100),
  city: optionalText(100),
  postcode: optionalText(10),
  addressLine: optionalText(200),
  dataOrigin: z.enum(DataOrigin).default(DataOrigin.FICTIONAL),
});
export type LeadInput = z.infer<typeof leadInputSchema>;

export const contactInputSchema = z.object({
  type: z.enum(ContactType),
  kind: z.enum(ContactKind).default(ContactKind.UNKNOWN),
  value: z.string().trim().min(1).max(300),
  label: optionalText(80),
  personName: optionalText(120),
  sourceUrl: optionalText(500).refine((v) => !v || normalizeUrl(v) !== null, { message: "Enter a valid source URL." }),
});
export type ContactInput = z.infer<typeof contactInputSchema>;

export const stageChangeSchema = z.object({
  stage: z.enum(PipelineStage),
  reason: optionalText(500),
});

export const legalStatusSchema = z.object({
  legalForm: z.enum(LegalForm),
  note: z.string().trim().min(3, "Say how you verified it (e.g. Companies House record and website footer).").max(1000),
});

export const noteSchema = z.object({ body: z.string().trim().min(1, "Write something first.").max(5000) });

export const reminderSchema = z.object({
  title: z.string().trim().min(1, "Give the reminder a title.").max(200),
  dueAt: z.coerce.date({ message: "Pick a date and time." }),
  notes: optionalText(2000),
});

/** Splits "a; b, c" into a clean list. */
export function splitList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[;,\n]/).map((s) => s.trim()).filter(Boolean))];
}
