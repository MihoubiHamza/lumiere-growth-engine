import type { Metadata } from "next";
import { verifyUnsubscribeToken } from "@/lib/outreach/personalize";
import { AuthCard } from "@/app/login/auth-card";
import { UnsubscribeForm } from "./unsubscribe-form";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false, follow: false } };

// Opening the link changes nothing (mail scanners open links). Only the button does.
export default async function UnsubscribePage({ params }: PageProps<"/unsubscribe/[token]">) {
  const { token } = await params;
  const valid = verifyUnsubscribeToken(token) !== null;
  return (
    <AuthCard
      title="Unsubscribe"
      description={valid ? "Confirm and we won't email this address again." : "This link isn't valid. Reply \"unsubscribe\" to the email instead."}
    >
      {valid ? <UnsubscribeForm token={token} /> : null}
    </AuthCard>
  );
}
