import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/server";
import { AuthCard } from "./auth-card";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage() {
  const session = await getSession();
  if (session && !session.mfaPending) redirect("/");
  if (session?.mfaPending) redirect("/login/verify");
  return (
    <AuthCard title="Sign in" description="Lumière Growth Engine runs on this computer only.">
      <LoginForm />
    </AuthCard>
  );
}
