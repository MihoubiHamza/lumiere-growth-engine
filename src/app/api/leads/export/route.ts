import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/server";
import { audit } from "@/lib/audit";
import { toCsv } from "@/lib/csv/export";
import { leadOrderBy, leadWhere, parseLeadFilters } from "@/lib/leads/queries";

export const dynamic = "force-dynamic";

const MAX_EXPORT = 10_000;

export async function GET(request: Request) {
  const session = await getSession();
  if (!session || session.mfaPending) return Response.json({ error: "Not signed in" }, { status: 401 });

  const params = Object.fromEntries(new URL(request.url).searchParams.entries());
  const filters = parseLeadFilters(params);
  const leads = await prisma.business.findMany({
    where: leadWhere(filters),
    orderBy: leadOrderBy(filters),
    take: MAX_EXPORT,
    include: { contacts: true, sources: { orderBy: { discoveredAt: "asc" } } },
  });

  const csv = toCsv(leads, [
    { header: "id", value: (b) => b.id },
    { header: "name", value: (b) => b.name },
    { header: "legal_name", value: (b) => b.legalName },
    { header: "company_number", value: (b) => b.companyNumber },
    { header: "legal_form", value: (b) => b.legalForm },
    { header: "legal_status", value: (b) => b.legalStatus },
    { header: "category", value: (b) => b.category },
    { header: "services", value: (b) => b.services },
    { header: "booking_platform", value: (b) => b.bookingPlatform },
    { header: "website", value: (b) => b.websiteUrl },
    { header: "website_status", value: (b) => b.websiteStatus },
    { header: "independence", value: (b) => b.independence },
    { header: "email", value: (b) => b.contacts.filter((c) => c.type === "EMAIL").map((c) => c.value) },
    { header: "email_kind", value: (b) => b.contacts.filter((c) => c.type === "EMAIL").map((c) => c.kind) },
    { header: "phone", value: (b) => b.contacts.filter((c) => c.type === "PHONE").map((c) => c.value) },
    { header: "country_code", value: (b) => b.countryCode },
    { header: "region", value: (b) => b.region },
    { header: "city", value: (b) => b.city },
    { header: "postcode", value: (b) => b.postcode },
    { header: "address", value: (b) => b.addressLine },
    { header: "stage", value: (b) => b.stage },
    { header: "score", value: (b) => b.score },
    { header: "data_origin", value: (b) => b.dataOrigin },
    { header: "source_url", value: (b) => b.sources.map((s) => s.sourceUrl).filter(Boolean) },
    { header: "source_type", value: (b) => b.sources.map((s) => s.type) },
    { header: "discovered_at", value: (b) => b.discoveredAt },
    { header: "archived_at", value: (b) => b.archivedAt },
  ]);

  await audit(prisma, {
    actorId: session.user.id,
    action: "lead.export",
    entityType: "Business",
    data: { count: leads.length, filters },
  });

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="lumiere-leads-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
