import crypto from "node:crypto";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/server";
import { exchangeCode, googleClient, redirectUri } from "@/lib/mail/google-oauth";
import { GMAIL_SERVERS, saveMailbox } from "@/lib/mail/settings";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "lge_google_oauth_state";

function back(request: Request, status: string) {
  return Response.redirect(new URL(`/settings?mailbox=${status}#mailbox`, request.url), 303);
}

/** Google sends the owner back here with a one-time code. */
export async function GET(request: Request) {
  const session = await getSession();
  if (!session || session.mfaPending) return Response.json({ error: "Not signed in" }, { status: 401 });
  const url = new URL(request.url);
  const jar = await cookies();
  const expected = jar.get(STATE_COOKIE)?.value ?? "";
  jar.delete({ name: STATE_COOKIE, path: "/api/mail/google" });
  const state = url.searchParams.get("state") ?? "";
  const sameState = expected.length > 0 && expected.length === state.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(state));
  if (!sameState) return back(request, "bad-state");
  if (url.searchParams.get("error")) return back(request, "denied");
  const code = url.searchParams.get("code");
  const client = googleClient();
  if (!code || !client) return back(request, "no-client");
  try {
    const { refreshToken, email } = await exchangeCode({ code, ...client, redirectUri: redirectUri() });
    await saveMailbox(prisma, {
      config: { kind: "GMAIL_OAUTH", email, ...GMAIL_SERVERS, username: email, testRecipients: [email] },
      secret: refreshToken,
      actorId: session.user.id,
    });
  } catch (err) {
    console.error("[mailbox] Gmail connection failed:", (err as Error).message);
    return back(request, "failed");
  }
  return back(request, "connected");
}
