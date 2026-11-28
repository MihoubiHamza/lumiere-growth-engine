// Next.js glue for auth: cookies, request info, page guards.
import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { validateSessionToken } from "@/lib/auth/sessions";

const secureCookies = (process.env.APP_URL ?? "").startsWith("https://");
// The __Host- prefix requires Secure; plain http on 127.0.0.1 uses a normal name.
export const SESSION_COOKIE = secureCookies ? "__Host-lge_session" : "lge_session";

export async function setSessionCookie(token: string, expiresAt: Date) {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookies,
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

export async function getSessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function requestInfo() {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "127.0.0.1";
  return { ip, userAgent: h.get("user-agent") };
}

/** Current session (memoised per request). */
export const getSession = cache(async () => {
  const token = await getSessionToken();
  return validateSessionToken(prisma, token);
});

/** Use in every protected page and server action. */
export async function requireUser() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.mfaPending) redirect("/login/verify");
  return session.user;
}
