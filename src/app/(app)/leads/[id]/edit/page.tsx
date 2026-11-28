import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { realDataGate } from "@/lib/real-data-gate";
import { PageHeader } from "@/components/badges";
import { LeadForm } from "../../lead-form";
import { updateLeadAction } from "../../actions";

export const metadata: Metadata = { title: "Edit lead" };

export default async function EditLeadPage({ params }: PageProps<"/leads/[id]/edit">) {
  await requireUser();
  const { id } = await params;
  const lead = await prisma.business.findUnique({ where: { id } });
  if (!lead) notFound();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={`Edit ${lead.name}`} description="Every change is recorded on the timeline and in the audit log." />
      <LeadForm allowReal={(await realDataGate(prisma)).open} action={updateLeadAction.bind(null, lead.id)} lead={lead} mode="edit" />
    </div>
  );
}
