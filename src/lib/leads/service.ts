// All lead writes go through this module, so every change gets:
// a timeline entry, an audit-log row, a fresh score and a duplicate check.
import type { Prisma } from "@/generated/prisma/client";
import {
  ActivityType,
  ContactKind,
  ContactType,
  DuplicateStatus,
  LegalForm,
  LegalStatusVerification,
  PipelineStage,
  SourceType,
} from "@/generated/prisma/enums";
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { STAGE_LABEL } from "@/lib/leads/constants";
import { lockSuppressions } from "@/lib/outreach/suppression";
import { findDuplicates, orderPair, type DupCandidateResult } from "@/lib/leads/duplicates";
import { FICTIONAL_HINT, fictionalProblems } from "@/lib/leads/fictional-guard";
import { realDataGate } from "@/lib/real-data-gate";
import {
  domainOf,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  normalizePostcode,
  normalizeUrl,
  suggestEmailKind,
} from "@/lib/leads/normalize";
import type { ContactInput, LeadInput } from "@/lib/leads/schemas";
import { defaultScorer, scoringInputHash, type LeadScorer, type ScoringInput } from "@/lib/leads/scoring";

export class LeadError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message);
    this.name = "LeadError";
  }
}

const EVIDENCE_FIELDS = [
  "name", "legalName", "companyNumber", "category", "services", "bookingPlatform",
  "websiteUrl", "city", "postcode", "addressLine", "region",
] as const;

function fieldValue(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) return v.length ? v.join("; ") : null;
  return String(v);
}

function businessDataFromInput(input: LeadInput) {
  const websiteUrl = input.websiteUrl ? normalizeUrl(input.websiteUrl) : null;
  return {
    name: input.name,
    normalizedName: normalizeName(input.name),
    legalName: input.legalName ?? null,
    companyNumber: input.companyNumber?.toUpperCase() ?? null,
    category: input.category,
    services: input.services,
    bookingPlatform: input.bookingPlatform ?? null,
    websiteUrl,
    websiteDomain: domainOf(websiteUrl),
    websiteStatus: input.websiteStatus,
    independence: input.independence,
    countryCode: input.countryCode,
    region: input.region ?? null,
    city: input.city ?? null,
    postcode: normalizePostcode(input.postcode),
    addressLine: input.addressLine ?? null,
    dataOrigin: input.dataOrigin,
  };
}

export function normalizeContact(type: ContactType, raw: string, countryCode = "GB"): string | null {
  switch (type) {
    case ContactType.EMAIL:
      return normalizeEmail(raw);
    case ContactType.PHONE:
      return normalizePhone(raw, countryCode);
    case ContactType.WEB_FORM:
      return normalizeUrl(raw);
    default:
      return raw.trim().toLowerCase() || null;
  }
}

type GuardInput = { websiteDomain?: string | null; emails?: string[]; phones?: string[] };

/**
 * FICTIONAL/TEST records must pass the fictional-data guard. REAL records are
 * allowed only while the real-data gate is open (both keys).
 */
async function assertDataAllowed(tx: Tx, origin: string, input: GuardInput) {
  if (origin === "REAL") {
    if (!(await realDataGate(tx)).open) {
      throw new LeadError("Real business data is switched off until the legal review is done (see Settings → Real-data discovery).");
    }
    return;
  }
  assertFictional(input);
}

function assertFictional(input: GuardInput) {
  const problems = fictionalProblems(input);
  if (problems.length) throw new LeadError(`${problems.join(" ")} ${FICTIONAL_HINT}`);
}

async function logActivity(
  tx: Tx,
  a: { businessId: string; type: ActivityType; summary: string; data?: Prisma.InputJsonValue; actorId?: string | null; at?: Date },
) {
  await tx.activity.create({
    data: {
      businessId: a.businessId,
      type: a.type,
      summary: a.summary,
      data: a.data,
      actorId: a.actorId ?? null,
      ...(a.at ? { createdAt: a.at } : {}),
    },
  });
}

// ─── Scoring and duplicates ────────────────────────────────────────────

export async function rescoreLead(tx: Tx, businessId: string, actorId: string | null, scorer: LeadScorer = defaultScorer) {
  const b = await tx.business.findUniqueOrThrow({
    where: { id: businessId },
    include: { contacts: true, sources: true },
  });
  const input: ScoringInput = {
    name: b.name,
    category: b.category,
    services: b.services,
    bookingPlatform: b.bookingPlatform,
    websiteUrl: b.websiteUrl,
    websiteStatus: b.websiteStatus,
    independence: b.independence,
    legalForm: b.legalForm,
    legalStatus: b.legalStatus,
    addressLine: b.addressLine,
    city: b.city,
    postcode: b.postcode,
    hasEmail: b.contacts.some((c) => c.type === ContactType.EMAIL && c.verification !== "INVALID"),
    hasPhone: b.contacts.some((c) => c.type === ContactType.PHONE && c.verification !== "INVALID"),
    hasContactPage: Boolean(b.contactPageUrl) || b.contacts.some((c) => c.type === ContactType.WEB_FORM),
    hasSourceUrl: b.sources.some((s) => Boolean(s.sourceUrl)),
  };
  const inputHash = scoringInputHash(input);
  const latest = await tx.qualification.findFirst({ where: { businessId }, orderBy: { createdAt: "desc" } });
  if (latest && latest.inputHash === inputHash && latest.scorerVersion === scorer.version) return latest;

  const result = await scorer.score(input);
  const q = await tx.qualification.create({
    data: {
      businessId,
      scorerName: scorer.name,
      scorerVersion: scorer.version,
      score: result.score,
      explanation: result.explanation,
      painPoints: result.painPoints,
      valueProposition: result.valueProposition,
      outreachAngle: result.outreachAngle,
      missingInfo: result.missingInfo,
      factors: result.factors as unknown as Prisma.InputJsonValue,
      inputHash,
    },
  });
  await tx.business.update({ where: { id: businessId }, data: { score: result.score, scoreUpdatedAt: new Date() } });
  if (latest?.score !== result.score) {
    await logActivity(tx, {
      businessId,
      type: ActivityType.SCORED,
      summary: latest ? `Score changed from ${latest.score} to ${result.score}` : `Scored ${result.score}/100`,
      data: { score: result.score, previous: latest?.score ?? null, scorer: `${scorer.name}-v${scorer.version}` },
      actorId,
    });
  }
  return q;
}

/** Recomputes duplicate candidates for one lead. Dismissed pairs stay dismissed. */
export async function refreshDuplicates(tx: Tx, businessId: string): Promise<DupCandidateResult[]> {
  const b = await tx.business.findUniqueOrThrow({ where: { id: businessId }, include: { contacts: true } });
  if (b.archivedAt || b.mergedIntoId) return [];
  const matches = await findDuplicates(tx, {
    id: b.id,
    normalizedName: b.normalizedName,
    websiteDomain: b.websiteDomain,
    postcode: b.postcode,
    city: b.city,
    companyNumber: b.companyNumber,
    addressLine: b.addressLine,
    emails: b.contacts.filter((c) => c.type === ContactType.EMAIL).map((c) => c.normalizedValue),
    phones: b.contacts.filter((c) => c.type === ContactType.PHONE).map((c) => c.normalizedValue),
  });
  for (const m of matches) {
    const [a, z] = orderPair(b.id, m.businessId);
    const existing = await tx.duplicateCandidate.findUnique({ where: { businessAId_businessBId: { businessAId: a, businessBId: z } } });
    if (!existing) {
      await tx.duplicateCandidate.create({ data: { businessAId: a, businessBId: z, score: m.score, reasons: m.reasons } });
    } else if (existing.status === DuplicateStatus.PENDING) {
      await tx.duplicateCandidate.update({ where: { id: existing.id }, data: { score: m.score, reasons: m.reasons } });
    }
  }
  return matches;
}

// ─── Create / update ───────────────────────────────────────────────────

export interface NewLeadContacts {
  /** sourceUrl: where this contact was found (defaults to the main source URL). */
  emails?: { value: string; kind?: ContactKind; sourceUrl?: string | null }[];
  phones?: (string | { value: string; sourceUrl?: string | null })[];
}

/** Columns that discovery may set besides the LeadInput fields. */
export interface LeadExtraFields {
  bookingUrl?: string | null;
  contactPageUrl?: string | null;
  socialLinks?: string[];
  companyStatus?: string | null;
  companiesHouseMatch?: "NOT_CHECKED" | "NO_RELIABLE_MATCH" | "POSSIBLE_MATCH" | "MATCHED_BY_WEBSITE_NUMBER";
  companiesHouseNote?: string | null;
  legalForm?: LegalForm;
  websiteStatus?: "UNKNOWN" | "NONE" | "WORKING" | "BROKEN";
}

/** One piece of provenance for a field, from a specific source URL. */
export interface EvidenceInput {
  field: string;
  value: string;
  sourceUrl: string;
  capturedAt: Date;
}

export interface LeadSourceInput {
  type: SourceType;
  sourceRef?: string | null;
  sourceUrl?: string | null;
  licence?: string | null;
  note?: string | null;
  importRunId?: string | null;
}

export async function createLeadInTx(
  tx: Tx,
  args: {
    input: LeadInput;
    contacts?: NewLeadContacts;
    source: LeadSourceInput;
    /** More sources (e.g. the business website, Companies House) for the same lead. */
    extraSources?: (LeadSourceInput & { discoveredBusinessId?: string | null })[];
    discoveredBusinessId?: string | null;
    /** When given, replaces the automatic evidence (which credits everything to the main source). */
    evidence?: EvidenceInput[];
    extra?: LeadExtraFields;
    actorId: string | null;
    discoveredAt?: Date;
    scorer?: LeadScorer;
  },
) {
  const data = businessDataFromInput(args.input);
  const emails = (args.contacts?.emails ?? []).map((e) => {
    const v = normalizeEmail(e.value);
    if (!v) throw new LeadError(`"${e.value}" is not a valid email address.`, "email");
    return { value: v, kind: e.kind && e.kind !== ContactKind.UNKNOWN ? e.kind : suggestEmailKind(v), sourceUrl: e.sourceUrl ?? null };
  });
  const phones = (args.contacts?.phones ?? []).map((raw) => {
    const p = typeof raw === "string" ? { value: raw, sourceUrl: null } : raw;
    const v = normalizePhone(p.value, data.countryCode);
    if (!v) throw new LeadError(`"${p.value}" is not a phone number we can read.`, "phone");
    return { value: v, sourceUrl: p.sourceUrl ?? null };
  });
  await assertDataAllowed(tx, data.dataOrigin, {
    websiteDomain: data.websiteDomain,
    emails: emails.map((e) => e.value),
    phones: phones.map((p) => p.value),
  });

  const sourceUrl = args.source.sourceUrl ? normalizeUrl(args.source.sourceUrl) : null;
  if (args.source.sourceUrl && !sourceUrl) throw new LeadError("The source URL is not valid.", "sourceUrl");
  const allSourceInputs = [{ ...args.source, discoveredBusinessId: args.discoveredBusinessId ?? null }, ...(args.extraSources ?? [])];
  for (const s of allSourceInputs) {
    const u = s.sourceUrl ? normalizeUrl(s.sourceUrl) : null;
    if (u) await assertDataAllowed(tx, data.dataOrigin, { websiteDomain: domainOf(u) });
  }

  const discoveredAt = args.discoveredAt ?? new Date();
  const business = await tx.business.create({
    data: { ...data, ...(args.extra ?? {}), discoveredAt, stage: PipelineStage.DISCOVERED },
  });
  const sources: { id: string; sourceUrl: string | null }[] = [];
  for (const s of allSourceInputs) {
    sources.push(
      await tx.businessSource.create({
        data: {
          businessId: business.id,
          type: s.type,
          sourceRef: s.sourceRef ?? null,
          sourceUrl: s.sourceUrl ? normalizeUrl(s.sourceUrl) : null,
          licence: s.licence ?? null,
          note: s.note ?? null,
          importRunId: s.importRunId ?? null,
          discoveredBusinessId: s.discoveredBusinessId ?? null,
          discoveredAt,
        },
      }),
    );
  }
  const source = sources[0];
  // Credit evidence to the source whose URL shares the evidence URL's host.
  const sourceFor = (url: string | null) => {
    const host = url ? domainOf(url) : null;
    return (host && sources.find((s) => s.sourceUrl && domainOf(s.sourceUrl) === host)) || source;
  };

  const evidence: Prisma.FieldEvidenceCreateManyInput[] = [];
  if (args.evidence) {
    for (const e of args.evidence) {
      evidence.push({ businessId: business.id, sourceId: sourceFor(e.sourceUrl).id, field: e.field, value: e.value, sourceUrl: e.sourceUrl, capturedAt: e.capturedAt });
    }
  } else {
    for (const f of EVIDENCE_FIELDS) {
      const value = fieldValue((data as Record<string, unknown>)[f]);
      if (value) evidence.push({ businessId: business.id, sourceId: source.id, field: f, value, sourceUrl, capturedAt: discoveredAt });
    }
  }
  for (const e of emails) {
    const where = e.sourceUrl ?? sourceUrl;
    await tx.contact.create({
      data: { businessId: business.id, type: ContactType.EMAIL, kind: e.kind, value: e.value, normalizedValue: e.value, sourceUrl: where, foundAt: discoveredAt },
    });
    if (!args.evidence) evidence.push({ businessId: business.id, sourceId: source.id, field: "email", value: e.value, sourceUrl, capturedAt: discoveredAt });
  }
  for (const p of phones) {
    const where = p.sourceUrl ?? sourceUrl;
    await tx.contact.create({
      data: { businessId: business.id, type: ContactType.PHONE, kind: ContactKind.UNKNOWN, value: p.value, normalizedValue: p.value, sourceUrl: where, foundAt: discoveredAt },
    });
    if (!args.evidence) evidence.push({ businessId: business.id, sourceId: source.id, field: "phone", value: p.value, sourceUrl, capturedAt: discoveredAt });
  }
  if (evidence.length) await tx.fieldEvidence.createMany({ data: evidence });

  await tx.stageChange.create({ data: { businessId: business.id, toStage: PipelineStage.DISCOVERED, actorId: args.actorId, createdAt: discoveredAt } });
  await logActivity(tx, {
    businessId: business.id,
    type: args.source.type === SourceType.CSV_IMPORT || args.source.type === SourceType.OPENSTREETMAP ? ActivityType.IMPORTED : ActivityType.LEAD_CREATED,
    summary:
      args.source.type === SourceType.CSV_IMPORT
        ? "Imported from CSV"
        : args.source.type === SourceType.OPENSTREETMAP
          ? "Imported from lead discovery (OpenStreetMap)"
          : "Lead created",
    data: { source: args.source.type, sourceRef: args.source.sourceRef ?? null },
    actorId: args.actorId,
    at: discoveredAt,
  });
  await audit(tx, { actorId: args.actorId, action: "lead.create", entityType: "Business", entityId: business.id, data: { source: args.source.type } });

  await rescoreLead(tx, business.id, args.actorId, args.scorer);
  const duplicates = await refreshDuplicates(tx, business.id);
  return { business, duplicates };
}

export async function createLead(db: Db, args: Parameters<typeof createLeadInTx>[1]) {
  return db.$transaction((tx) => createLeadInTx(tx, args), { timeout: 20_000 });
}

export async function updateLead(db: Db, id: string, input: LeadInput, actorId: string) {
  return db.$transaction(async (tx) => {
    const before = await tx.business.findUniqueOrThrow({ where: { id } });
    const data = businessDataFromInput(input);
    await assertDataAllowed(tx, data.dataOrigin, { websiteDomain: data.websiteDomain });
    if (before.dataOrigin !== data.dataOrigin && before.dataOrigin === "REAL") {
      throw new LeadError("A real record can't be relabelled as fictional or test data.");
    }

    const changed: Record<string, { from: string | null; to: string | null }> = {};
    for (const [k, v] of Object.entries(data)) {
      const from = fieldValue((before as Record<string, unknown>)[k]);
      const to = fieldValue(v);
      if (from !== to && k !== "normalizedName" && k !== "websiteDomain") changed[k] = { from, to };
    }
    if (Object.keys(changed).length === 0) return before;

    const updated = await tx.business.update({ where: { id }, data });
    const evidence = Object.entries(changed)
      .filter(([k, v]) => (EVIDENCE_FIELDS as readonly string[]).includes(k) && v.to)
      .map(([field, v]) => ({ businessId: id, field, value: v.to as string, sourceUrl: null }));
    if (evidence.length) await tx.fieldEvidence.createMany({ data: evidence });

    await logActivity(tx, {
      businessId: id,
      type: ActivityType.LEAD_UPDATED,
      summary: `Edited ${Object.keys(changed).join(", ")}`,
      data: changed,
      actorId,
    });
    await audit(tx, { actorId, action: "lead.update", entityType: "Business", entityId: id, data: changed });
    await rescoreLead(tx, id, actorId);
    await refreshDuplicates(tx, id);
    return updated;
  });
}

// ─── Contacts ──────────────────────────────────────────────────────────

export async function addContact(db: Db, businessId: string, input: ContactInput, actorId: string) {
  return db.$transaction(async (tx) => {
    const b = await tx.business.findUniqueOrThrow({ where: { id: businessId } });
    const normalized = normalizeContact(input.type, input.value, b.countryCode);
    if (!normalized) throw new LeadError("That value isn't valid for this contact type.", "value");
    await assertDataAllowed(tx, b.dataOrigin, {
      emails: input.type === ContactType.EMAIL ? [normalized] : [],
      phones: input.type === ContactType.PHONE ? [normalized] : [],
      websiteDomain: input.type === ContactType.WEB_FORM ? domainOf(normalized) : null,
    });
    const sourceUrl = input.sourceUrl ? normalizeUrl(input.sourceUrl) : null;
    if (sourceUrl) await assertDataAllowed(tx, b.dataOrigin, { websiteDomain: domainOf(sourceUrl) });

    const exists = await tx.contact.findUnique({
      where: { businessId_type_normalizedValue: { businessId, type: input.type, normalizedValue: normalized } },
    });
    if (exists) throw new LeadError("This contact is already recorded for the lead.", "value");

    const kind =
      input.kind !== ContactKind.UNKNOWN ? input.kind : input.type === ContactType.EMAIL ? suggestEmailKind(normalized) : ContactKind.UNKNOWN;
    const contact = await tx.contact.create({
      data: {
        businessId,
        type: input.type,
        kind,
        value: input.type === ContactType.EMAIL || input.type === ContactType.PHONE ? normalized : input.value.trim(),
        normalizedValue: normalized,
        label: input.label ?? null,
        personName: input.personName ?? null,
        sourceUrl,
      },
    });
    await tx.fieldEvidence.create({ data: { businessId, field: input.type.toLowerCase(), value: normalized, sourceUrl } });
    await logActivity(tx, { businessId, type: ActivityType.CONTACT_ADDED, summary: `Added ${input.type.toLowerCase()} ${contact.value}`, actorId });
    await audit(tx, { actorId, action: "contact.create", entityType: "Contact", entityId: contact.id, data: { businessId, type: input.type, kind } });
    await rescoreLead(tx, businessId, actorId);
    await refreshDuplicates(tx, businessId);
    return contact;
  });
}

export async function removeContact(db: Db, contactId: string, actorId: string) {
  return db.$transaction(async (tx) => {
    const c = await tx.contact.delete({ where: { id: contactId } });
    await logActivity(tx, { businessId: c.businessId, type: ActivityType.CONTACT_REMOVED, summary: `Removed ${c.type.toLowerCase()} ${c.value}`, actorId });
    await audit(tx, { actorId, action: "contact.delete", entityType: "Contact", entityId: c.id, data: { businessId: c.businessId, type: c.type, value: c.value } });
    await rescoreLead(tx, c.businessId, actorId);
    return c;
  });
}

// ─── Pipeline, legal status, archive, notes ─────────────────────────────

export async function changeStage(db: Db, id: string, toStage: PipelineStage, actorId: string, reason?: string) {
  return db.$transaction((tx) => changeStageInTx(tx, id, toStage, actorId, reason));
}

/** The same stage change, inside a caller's transaction (so it commits or fails with the rest). */
export async function changeStageInTx(tx: Tx, id: string, toStage: PipelineStage, actorId: string, reason?: string) {
  // Suppressing a lead blocks contact: serialise it with the contact log's checks (see lockSuppressions).
  if (toStage === "SUPPRESSED") await lockSuppressions(tx);
  const b = await tx.business.findUniqueOrThrow({ where: { id } });
  if (b.stage === toStage) return b;
  const now = new Date();
  const updated = await tx.business.update({ where: { id }, data: { stage: toStage, stageChangedAt: now } });
  await tx.stageChange.create({ data: { businessId: id, fromStage: b.stage, toStage, reason: reason ?? null, actorId, createdAt: now } });
  await logActivity(tx, {
    businessId: id,
    type: ActivityType.STAGE_CHANGED,
    summary: `Moved from ${STAGE_LABEL[b.stage]} to ${STAGE_LABEL[toStage]}`,
    data: { from: b.stage, to: toStage, reason: reason ?? null },
    actorId,
  });
  await audit(tx, { actorId, action: "lead.stage_change", entityType: "Business", entityId: id, data: { from: b.stage, to: toStage, reason: reason ?? null } });
  return updated;
}

export async function verifyLegalStatus(db: Db, id: string, args: { legalForm: LegalForm; note: string }, actorId: string) {
  return db.$transaction(async (tx) => {
    const now = new Date();
    const updated = await tx.business.update({
      where: { id },
      data: {
        legalForm: args.legalForm,
        legalStatus: LegalStatusVerification.VERIFIED_MANUAL,
        legalStatusNote: args.note,
        legalStatusVerifiedAt: now,
        legalStatusVerifiedById: actorId,
      },
    });
    await logActivity(tx, {
      businessId: id,
      type: ActivityType.LEGAL_STATUS_VERIFIED,
      summary: `Legal status verified by hand: ${args.legalForm}`,
      data: { legalForm: args.legalForm, note: args.note },
      actorId,
    });
    await audit(tx, { actorId, action: "lead.legal_status_verified", entityType: "Business", entityId: id, data: { legalForm: args.legalForm, note: args.note } });
    await rescoreLead(tx, id, actorId);
    return updated;
  });
}

export async function setArchived(db: Db, id: string, archived: boolean, actorId: string) {
  return db.$transaction(async (tx) => {
    const updated = await tx.business.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
    await logActivity(tx, {
      businessId: id,
      type: archived ? ActivityType.LEAD_ARCHIVED : ActivityType.LEAD_RESTORED,
      summary: archived ? "Lead archived" : "Lead restored",
      actorId,
    });
    await audit(tx, { actorId, action: archived ? "lead.archive" : "lead.restore", entityType: "Business", entityId: id });
    if (!archived) await refreshDuplicates(tx, id);
    return updated;
  });
}

export async function addNote(db: Db, businessId: string, body: string, actorId: string) {
  return db.$transaction(async (tx) => {
    const note = await tx.note.create({ data: { businessId, body, authorId: actorId } });
    const preview = body.length > 80 ? `${body.slice(0, 77)}…` : body;
    await logActivity(tx, { businessId, type: ActivityType.NOTE_ADDED, summary: `Note: ${preview}`, data: { noteId: note.id }, actorId });
    await audit(tx, { actorId, action: "note.create", entityType: "Note", entityId: note.id, data: { businessId } });
    return note;
  });
}

// ─── Duplicates: merge and dismiss ──────────────────────────────────────

const FILLABLE = [
  "legalName", "companyNumber", "bookingPlatform", "websiteUrl", "websiteDomain",
  "region", "city", "postcode", "addressLine",
] as const;

/** Merges `loserId` into `survivorId`. The loser is archived and points at the survivor. */
export async function mergeLeads(db: Db, args: { survivorId: string; loserId: string; actorId: string }) {
  const { survivorId, loserId, actorId } = args;
  if (survivorId === loserId) throw new LeadError("Pick two different leads.");
  return db.$transaction(
    async (tx) => {
      // The merge copies blocks and archives the merged lead: serialise it with suppression writes and the contact log.
      await lockSuppressions(tx);
      const [survivor, loser] = await Promise.all([
        tx.business.findUniqueOrThrow({ where: { id: survivorId }, include: { contacts: true } }),
        tx.business.findUniqueOrThrow({ where: { id: loserId }, include: { contacts: true } }),
      ]);
      if (loser.mergedIntoId || survivor.mergedIntoId) throw new LeadError("One of these leads was already merged.");

      // Fill the survivor's empty fields from the loser; keep the survivor's values otherwise.
      const fill: Record<string, unknown> = {};
      for (const f of FILLABLE) if (!survivor[f] && loser[f]) fill[f] = loser[f];
      const services = [...new Set([...survivor.services, ...loser.services])];
      if (services.length !== survivor.services.length) fill.services = services;
      if (loser.discoveredAt < survivor.discoveredAt) fill.discoveredAt = loser.discoveredAt;
      if (Object.keys(fill).length) await tx.business.update({ where: { id: survivorId }, data: fill });

      // Move contacts that the survivor doesn't have yet; drop exact duplicates.
      const have = new Set(survivor.contacts.map((c) => `${c.type}:${c.normalizedValue}`));
      for (const c of loser.contacts) {
        if (have.has(`${c.type}:${c.normalizedValue}`)) await tx.contact.delete({ where: { id: c.id } });
        else await tx.contact.update({ where: { id: c.id }, data: { businessId: survivorId } });
      }
      await tx.businessSource.updateMany({ where: { businessId: loserId }, data: { businessId: survivorId } });
      await tx.fieldEvidence.updateMany({ where: { businessId: loserId }, data: { businessId: survivorId } });
      await tx.note.updateMany({ where: { businessId: loserId }, data: { businessId: survivorId } });
      await tx.reminder.updateMany({ where: { businessId: loserId }, data: { businessId: survivorId } });

      // Inbox conversations follow the lead. If the survivor already has a
      // conversation with the same address, the merged lead's one is folded into
      // it (messages, drafts, notes, tasks) and kept, archived, as a pointer.
      const loserConversations = await tx.conversation.findMany({ where: { businessId: loserId, mergedIntoId: null } });
      for (const lc of loserConversations) {
        const target = await tx.conversation.findFirst({ where: { businessId: survivorId, email: lc.email, mergedIntoId: null } });
        if (!target) {
          await tx.conversation.update({ where: { id: lc.id }, data: { businessId: survivorId } });
          continue;
        }
        await tx.inboundMessage.updateMany({ where: { conversationId: lc.id }, data: { conversationId: target.id } });
        await tx.replyDraft.updateMany({ where: { conversationId: lc.id }, data: { conversationId: target.id } });
        await tx.note.updateMany({ where: { conversationId: lc.id }, data: { conversationId: target.id } });
        await tx.reminder.updateMany({ where: { conversationId: lc.id }, data: { conversationId: target.id } });
        const loserNewer = (lc.lastInboundAt?.getTime() ?? 0) > (target.lastInboundAt?.getTime() ?? 0);
        await tx.conversation.update({
          where: { id: target.id },
          data: {
            unread: target.unread || lc.unread,
            lastMessageAt: lc.lastMessageAt > target.lastMessageAt ? lc.lastMessageAt : target.lastMessageAt,
            ...(loserNewer ? { lastInboundAt: lc.lastInboundAt, lastPreview: lc.lastPreview } : {}),
            // New messages joined it: the classification needs another look.
            classificationStale: target.classification ? true : target.classificationStale,
          },
        });
        await tx.conversation.update({ where: { id: lc.id }, data: { mergedIntoId: target.id, archivedAt: new Date() } });
      }

      // Holds and blocks on the merged lead keep applying to the lead it was merged into.
      const blocks = await tx.suppressionEntry.findMany({ where: { kind: "BUSINESS", value: loserId, liftedAt: null } });
      for (const h of blocks) {
        const exists = await tx.suppressionEntry.findFirst({ where: { kind: "BUSINESS", value: survivorId, reason: h.reason, liftedAt: null } });
        if (exists) continue;
        const copy = await tx.suppressionEntry.create({
          data: { kind: "BUSINESS", value: survivorId, reason: h.reason, source: `carried over from merged lead (${h.source})`, note: h.note, businessId: survivorId, createdById: actorId },
        });
        await audit(tx, { actorId, action: "suppression.add", entityType: "SuppressionEntry", entityId: copy.id, data: { kind: "BUSINESS", value: survivorId, reason: h.reason, source: "lead merge", from: h.id } });
      }

      await tx.business.update({ where: { id: loserId }, data: { mergedIntoId: survivorId, archivedAt: new Date() } });

      const [a, z] = orderPair(survivorId, loserId);
      await tx.duplicateCandidate.updateMany({
        where: { businessAId: a, businessBId: z },
        data: { status: DuplicateStatus.MERGED, resolvedAt: new Date(), resolvedById: actorId },
      });
      // Other pending pairs that involve the loser are no longer meaningful.
      await tx.duplicateCandidate.updateMany({
        where: { status: DuplicateStatus.PENDING, OR: [{ businessAId: loserId }, { businessBId: loserId }] },
        data: { status: DuplicateStatus.DISMISSED, resolvedAt: new Date(), resolvedById: actorId },
      });

      await logActivity(tx, { businessId: survivorId, type: ActivityType.MERGED, summary: `Merged "${loser.name}" into this lead`, data: { loserId }, actorId });
      await logActivity(tx, { businessId: loserId, type: ActivityType.MERGED, summary: `Merged into "${survivor.name}"`, data: { survivorId }, actorId });
      await audit(tx, { actorId, action: "lead.merge", entityType: "Business", entityId: survivorId, data: { survivorId, loserId, filled: Object.keys(fill) } });

      await rescoreLead(tx, survivorId, actorId);
      await refreshDuplicates(tx, survivorId);
      return { survivorId, loserId };
    },
    { timeout: 20_000 },
  );
}

export async function dismissDuplicate(db: Db, candidateId: string, actorId: string) {
  return db.$transaction(async (tx) => {
    const c = await tx.duplicateCandidate.update({
      where: { id: candidateId },
      data: { status: DuplicateStatus.DISMISSED, resolvedAt: new Date(), resolvedById: actorId },
    });
    for (const id of [c.businessAId, c.businessBId]) {
      await logActivity(tx, { businessId: id, type: ActivityType.DUPLICATE_DISMISSED, summary: "Marked as not a duplicate", data: { candidateId }, actorId });
    }
    await audit(tx, { actorId, action: "duplicate.dismiss", entityType: "DuplicateCandidate", entityId: candidateId });
    return c;
  });
}
