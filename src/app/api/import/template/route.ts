import { getSession } from "@/lib/auth/server";
import { CSV_TEMPLATE } from "@/lib/csv/columns";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session || session.mfaPending) return Response.json({ error: "Not signed in" }, { status: 401 });
  return new Response(CSV_TEMPLATE, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="lumiere-leads-template.csv"',
      "Cache-Control": "no-store",
    },
  });
}
