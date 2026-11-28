import type { Metadata } from "next";
import { requireUser } from "@/lib/auth/server";
import { PageHeader } from "@/components/badges";
import { LeadForm } from "../lead-form";
import { createLeadAction } from "../actions";

export const metadata: Metadata = { title: "New lead" };

export default async function NewLeadPage() {
  await requireUser();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New lead" description="Add a fictional salon by hand. Duplicates are checked when you save." />
      <LeadForm action={createLeadAction} mode="create" />
    </div>
  );
}
