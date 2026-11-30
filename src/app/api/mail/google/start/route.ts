import { cookies } from "next/headers";
import { getSession } from "@/lib/auth/server";
import { buildAuthUrl, googleClient, newOAuthState, redirectUri } from "@/lib/mail/google-oauth";

export const dynamic = "force-dynamic";

const OAUTH_STATE_COOKIE = "lge_google_oauth_state";

/** Starts "Connect Gmail": a signed-in owner is sent to Google's consent page. */
export async function GET(request: Request) {
  const session = await getSession();
  if (!session || session.mfaPending) return Response.json({ error: "Not signed in" }, { status: 401 });
  const client = googleClient();
  if (!client) return Response.redirect(new URL("/settings?mailbox=no-client#mailbox", request.url), 303);
  const state = newOAuthState();
  (await cookies()).set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax", // sent back on Google's top-level redirect
    secure: (process.env.APP_URL ?? "").startsWith("https://"),
    path: "/api/mail/google",
    maxAge: 600,
  });
  return Response.redirect(buildAuthUrl({ clientId: client.clientId, state, redirectUri: redirectUri() }), 303);
}
