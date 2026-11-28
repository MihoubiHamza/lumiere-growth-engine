// CSV import in two steps: preview (validate, find duplicates, nothing written
// to leads) and commit (create leads from the stored preview).
import Papa from "papaparse";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { ContactKind, DataOrigin, ImportStatus, SourceType } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { sha256Hex } from "@/lib/crypto";
import { HEADER_ALIASES, LEAD_CSV_COLUMNS, MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, type LeadCsvColumn } from "@/lib/csv/columns";
import { findDuplicates, LIKELY_DUPLICATE, scorePair, type DupProfile } from "@/lib/leads/duplicates";
import { FICTIONAL_HINT, fictionalProblems } from "@/lib/leads/fictional-guard";
import { domainOf, normalizeEmail, normalizeName, normalizePhone, normalizePostcode, normalizeUrl } from "@/lib/leads/normalize";
import { leadInputSchema, splitList, type LeadInput } from "@/lib/leads/schemas";
import { createLeadInTx, LeadError } from "@/lib/leads/service";
import { assertRealDataAllowed } from "@/lib/real-data-gate";

export interface RowError {
  row: number; // 1-based data row (header is row 0)
  field: string;
  message: string;
}

export interface PreviewRow {
  row: number;
  input: LeadInput;
  email: string | null;
  emailKind: ContactKind;
  phone: string | null;
  sourceUrl: string | null;
  discoveredAt: string | null;
  duplicates: { businessId?: string; row?: number; name: string; score: number; reasons: string[] }[];
}

export interface ParsedCsv {
  rows: PreviewRow[];
  errors: RowError[];
  rowCount: number;
}

function canonicalHeader(h: string): LeadCsvColumn | null {
  const key = h.replace(/^﻿/, "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if ((LEAD_CSV_COLUMNS as readonly string[]).includes(key)) return key as LeadCsvColumn;
  return HEADER_ALIASES[key] ?? null;
}

function enumFromCsv(value: string | undefined) {
  return value ? value.trim().toUpperCase().replace(/[\s-]+/g, "_") : undefined;
}

/** Parses and validates CSV text. Pure apart from Papa; no database access. */
export function parseLeadCsv(text: string, dataOrigin: DataOrigin): ParsedCsv {
  const errors: RowError[] = [];
  if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) {
    return { rows: [], rowCount: 0, errors: [{ row: 0, field: "file", message: `File is larger than ${MAX_IMPORT_BYTES / 1024 / 1024} MB.` }] };
  }
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => canonicalHeader(h) ?? `__unknown__${h}`,
  });
  const fields = parsed.meta.fields ?? [];
  if (!fields.includes("name")) {
    return { rows: [], rowCount: 0, errors: [{ row: 0, field: "header", message: 'The file needs a "name" column. Download the template to see the format.' }] };
  }
  for (const f of fields.filter((f) => f.startsWith("__unknown__"))) {
    errors.push({ row: 0, field: "header", message: `Unknown column "${f.slice(11)}" was ignored.` });
  }
  for (const e of parsed.errors) errors.push({ row: (e.row ?? -1) + 1, field: "csv", message: e.message });

  const data = parsed.data;
  if (data.length > MAX_IMPORT_ROWS) {
    return { rows: [], rowCount: data.length, errors: [{ row: 0, field: "file", message: `At most ${MAX_IMPORT_ROWS} rows per import (this file has ${data.length}).` }] };
  }

  const rows: PreviewRow[] = [];
  data.forEach((raw, i) => {
    const rowNo = i + 1;
    const rowErrors: RowError[] = [];
    const candidate = {
      name: raw.name ?? "",
      legalName: raw.legal_name,
      companyNumber: raw.company_number?.replace(/\s+/g, ""),
      category: enumFromCsv(raw.category) || undefined,
      services: splitList(raw.services),
      bookingPlatform: raw.booking_platform,
      websiteUrl: raw.website,
      websiteStatus: enumFromCsv(raw.website_status) || undefined,
      independence: enumFromCsv(raw.independence) || undefined,
      countryCode: raw.country_code || undefined,
      region: raw.region,
      city: raw.city,
      postcode: raw.postcode,
      addressLine: raw.address,
      dataOrigin,
    };
    const res = leadInputSchema.safeParse(candidate);
    if (!res.success) {
      for (const issue of res.error.issues) rowErrors.push({ row: rowNo, field: String(issue.path[0] ?? "row"), message: issue.message });
    }

    const email = raw.email?.trim() ? normalizeEmail(raw.email) : null;
    if (raw.email?.trim() && !email) rowErrors.push({ row: rowNo, field: "email", message: `"${raw.email}" is not a valid email.` });
    const kindRaw = enumFromCsv(raw.email_kind);
    const kindParse = z.enum(ContactKind).safeParse(kindRaw ?? "UNKNOWN");
    if (!kindParse.success) rowErrors.push({ row: rowNo, field: "email_kind", message: "Use GENERIC_BUSINESS, NAMED_PERSON or UNKNOWN." });

    const country = res.success ? res.data.countryCode : "GB";
    const phone = raw.phone?.trim() ? normalizePhone(raw.phone, country) : null;
    if (raw.phone?.trim() && !phone) rowErrors.push({ row: rowNo, field: "phone", message: `"${raw.phone}" is not a phone number we can read.` });

    const sourceUrl = raw.source_url?.trim() ? normalizeUrl(raw.source_url) : null;
    if (raw.source_url?.trim() && !sourceUrl) rowErrors.push({ row: rowNo, field: "source_url", message: "Not a valid URL." });

    let discoveredAt: string | null = null;
    if (raw.discovered_at?.trim()) {
      const d = new Date(raw.discovered_at.trim());
      if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 86_400_000) {
        rowErrors.push({ row: rowNo, field: "discovered_at", message: "Use a past date like 2026-11-01." });
      } else discoveredAt = d.toISOString();
    }

    // Fictional/test files must be visibly fictional. REAL files need the gate (checked in previewImport).
    if (res.success && dataOrigin !== "REAL") {
      const websiteDomain = domainOf(res.data.websiteUrl ?? null);
      const problems = fictionalProblems({
        websiteDomain,
        emails: email ? [email] : [],
        phones: phone ? [phone] : [],
      });
      const sourceDomain = domainOf(sourceUrl);
      if (sourceDomain) problems.push(...fictionalProblems({ websiteDomain: sourceDomain }).map((p) => p.replace("Website", "Source URL")));
      for (const p of problems) rowErrors.push({ row: rowNo, field: "fictional", message: p });
    }

    if (rowErrors.length || !res.success) {
      errors.push(...rowErrors);
      return;
    }
    rows.push({
      row: rowNo,
      input: res.data,
      email,
      emailKind: kindParse.success ? kindParse.data : ContactKind.UNKNOWN,
      phone,
      sourceUrl,
      discoveredAt,
      duplicates: [],
    });
  });

  if (errors.some((e) => e.field === "fictional")) {
    errors.push({ row: 0, field: "fictional", message: FICTIONAL_HINT });
  }
  return { rows, errors, rowCount: data.length };
}

function profileOf(r: PreviewRow): DupProfile {
  return {
    normalizedName: normalizeName(r.input.name),
    websiteDomain: domainOf(r.input.websiteUrl ?? null),
    postcode: normalizePostcode(r.input.postcode),
    city: r.input.city ?? null,
    emails: r.email ? [r.email] : [],
    phones: r.phone ? [r.phone] : [],
  };
}

/** Step 1: validate, check duplicates (in file and in the database), store a preview. */
export async function previewImport(
  db: Db,
  args: { text: string; fileName: string; dataOrigin: DataOrigin; actorId: string },
) {
  if (args.dataOrigin === "REAL") await assertRealDataAllowed(db);
  const parsed = parseLeadCsv(args.text, args.dataOrigin);

  for (let i = 0; i < parsed.rows.length; i++) {
    const r = parsed.rows[i];
    const p = profileOf(r);
    for (let j = 0; j < i; j++) {
      const m = scorePair(p, profileOf(parsed.rows[j]));
      if (m.score >= 60) r.duplicates.push({ row: parsed.rows[j].row, name: parsed.rows[j].input.name, ...m });
    }
    for (const d of await findDuplicates(db, p)) {
      r.duplicates.push({ businessId: d.businessId, name: d.name, score: d.score, reasons: d.reasons });
    }
  }

  const duplicateCount = parsed.rows.filter((r) => r.duplicates.length > 0).length;
  const run = await db.importRun.create({
    data: {
      fileName: args.fileName.slice(0, 200),
      fileHash: sha256Hex(args.text),
      dataOrigin: args.dataOrigin,
      rowCount: parsed.rowCount,
      validCount: parsed.rows.length,
      errorCount: new Set(parsed.errors.filter((e) => e.row > 0).map((e) => e.row)).size,
      duplicateCount,
      preview: parsed.rows as unknown as Prisma.InputJsonValue,
      errors: parsed.errors as unknown as Prisma.InputJsonValue,
      createdById: args.actorId,
    },
  });
  await audit(db, {
    actorId: args.actorId,
    action: "import.preview",
    entityType: "ImportRun",
    entityId: run.id,
    data: { fileName: run.fileName, rows: parsed.rowCount, valid: parsed.rows.length },
  });
  return run;
}

export type DuplicateMode = "skip_likely" | "import_all";

/** Step 2: create leads from the stored preview. Rows are created one by one so one bad row can't block the rest. */
export async function commitImport(db: Db, args: { runId: string; mode: DuplicateMode; actorId: string }) {
  const run = await db.importRun.findUniqueOrThrow({ where: { id: args.runId } });
  if (run.status !== ImportStatus.PREVIEWED) throw new LeadError("This import was already committed or discarded.");
  const rows = (run.preview ?? []) as unknown as PreviewRow[];
  const errors = (run.errors ?? []) as unknown as RowError[];

  let created = 0;
  let skipped = 0;
  for (const r of rows) {
    const likely = r.duplicates.some((d) => d.score >= LIKELY_DUPLICATE);
    if (args.mode === "skip_likely" && likely) {
      skipped++;
      continue;
    }
    try {
      await db.$transaction(
        (tx) =>
          createLeadInTx(tx, {
            input: r.input,
            contacts: {
              emails: r.email ? [{ value: r.email, kind: r.emailKind }] : [],
              phones: r.phone ? [r.phone] : [],
            },
            source: {
              type: SourceType.CSV_IMPORT,
              sourceRef: `${run.fileName} row ${r.row}`,
              sourceUrl: r.sourceUrl,
              importRunId: run.id,
            },
            actorId: args.actorId,
            discoveredAt: r.discoveredAt ? new Date(r.discoveredAt) : undefined,
          }),
        { timeout: 20_000 },
      );
      created++;
    } catch (err) {
      skipped++;
      errors.push({ row: r.row, field: "row", message: err instanceof Error ? err.message : "Could not create this row." });
    }
  }

  const updated = await db.importRun.update({
    where: { id: run.id },
    data: {
      status: ImportStatus.COMMITTED,
      createdCount: created,
      skippedCount: skipped,
      errors: errors as unknown as Prisma.InputJsonValue,
      preview: Prisma.DbNull,
      committedAt: new Date(),
    },
  });
  await audit(db, { actorId: args.actorId, action: "import.commit", entityType: "ImportRun", entityId: run.id, data: { created, skipped, mode: args.mode } });
  return updated;
}

export async function discardImport(db: Db, runId: string, actorId: string) {
  const run = await db.importRun.update({
    where: { id: runId, status: ImportStatus.PREVIEWED },
    data: { status: ImportStatus.DISCARDED },
  });
  await audit(db, { actorId, action: "import.discard", entityType: "ImportRun", entityId: runId });
  return run;
}
