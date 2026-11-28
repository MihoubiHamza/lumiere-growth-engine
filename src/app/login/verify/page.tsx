import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/server";
import { AuthCard } from "../auth-card";
import { VerifyForm } from "../login-form";

export const metadata: Metadata = { title: "Two-factor check" };

export default async function VerifyPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!session.mfaPending) redirect("/");
  return (
    <AuthCard title="Two-factor check" description="Enter the code your authenticator app shows for Lumière Growth Engine.">
      <VerifyForm />
    </AuthCard>
  );
}
