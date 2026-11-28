// Read-side queries shared by the lead list page and the CSV export.
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { BusinessCategory, DataOrigin, Independence, LegalForm, PipelineStage } from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";

export const leadFilterSchema = z.object({
  q: z.string().trim().max(200).optional().catch(undefined),
  stage: z.enum(PipelineStage).optional().catch(undefined),
  category: z.enum(BusinessCategory).optional().catch(undefined),
  legalForm: z.enum(LegalForm).optional().catch(undefined),
  independence: z.enum(Independence).optional().catch(undefined),
  origin: z.enum(DataOrigin).optional().catch(undefined),
  city: z.string().trim().max(100).optional().catch(undefined),
  minScore: z.coerce.number().int().min(0).max(100).optional().catch(undefined),
  archived: z.enum(["only", "include"]).optional().catch(undefined),
  sort: z.enum(["recent", "score", "name", "discovered"]).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});
export type LeadFilters = z.infer<typeof leadFilterSchema>;

export function parseLeadFilters(params: Record<string, string | string[] | undefined>): LeadFilters {
  const flat: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(params)) flat[k] = Array.isArray(v) ? v[0] : v || undefined;
  return leadFilterSchema.parse(flat);
}

export function leadWhere(f: LeadFilters): Prisma.BusinessWhereInput {
  const where: Prisma.BusinessWhereInput = { mergedIntoId: null };
  if (f.archived === "only") where.archivedAt = { not: null };
  else if (f.archived !== "include") where.archivedAt = null;
  if (f.stage) where.stage = f.stage;
  if (f.category) where.category = f.category;
  if (f.legalForm) where.legalForm = f.legalForm;
  if (f.independence) where.independence = f.independence;
  if (f.origin) where.dataOrigin = f.origin;
  if (f.city) where.city = { equals: f.city, mode: "insensitive" };
  if (f.minScore != null) where.score = { gte: f.minScore };
  if (f.q) {
    const q = f.q;
    where.OR = [
      { name: { contains: q, mode: "insensitive" } },
      { legalName: { contains: q, mode: "insensitive" } },
      { city: { contains: q, mode: "insensitive" } },
      { postcode: { contains: q, mode: "insensitive" } },
      { websiteDomain: { contains: q.toLowerCase() } },
      { companyNumber: { contains: q.toUpperCase() } },
      { contacts: { some: { normalizedValue: { contains: q.toLowerCase() } } } },
    ];
  }
  return where;
}

export function leadOrderBy(f: LeadFilters): Prisma.BusinessOrderByWithRelationInput[] {
  switch (f.sort) {
    case "score":
      return [{ score: { sort: "desc", nulls: "last" } }, { name: "asc" }];
    case "name":
      return [{ name: "asc" }];
    case "discovered":
      return [{ discoveredAt: "desc" }];
    default:
      return [{ updatedAt: "desc" }];
  }
}

export const PAGE_SIZE = 50;

export async function listLeads(db: Db, f: LeadFilters) {
  const where = leadWhere(f);
  const page = f.page ?? 1;
  const [total, rows] = await Promise.all([
    db.business.count({ where }),
    db.business.findMany({
      where,
      orderBy: leadOrderBy(f),
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        name: true,
        city: true,
        postcode: true,
        category: true,
        stage: true,
        score: true,
        legalForm: true,
        legalStatus: true,
        independence: true,
        dataOrigin: true,
        archivedAt: true,
        updatedAt: true,
        _count: { select: { duplicatesA: { where: { status: "PENDING" } }, duplicatesB: { where: { status: "PENDING" } } } },
      },
    }),
  ]);
  return { total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), rows };
}

export async function distinctCities(db: Db) {
  const rows = await db.business.findMany({
    where: { archivedAt: null, mergedIntoId: null, city: { not: null } },
    distinct: ["city"],
    select: { city: true },
    orderBy: { city: "asc" },
    take: 500,
  });
  return rows.map((r) => r.city as string);
}
