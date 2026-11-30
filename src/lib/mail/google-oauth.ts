// Gmail through Google's OAuth 2.0 (no password stored). The owner creates a
// free OAuth client in their own Google Cloud project and puts its id and secret
// in .env. The app asks for the "https://mail.google.com/" scope, which Gmail
// requires for SMTP and IMAP with OAuth (XOAUTH2), plus "openid email" to learn
// which address was connected. Only the refresh token is kept (encrypted).
//
// fetch is injectable so tests never call Google.
import crypto from "node:crypto";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GMAIL_SCOPES = ["https://mail.google.com/", "openid", "email"];

export type Fetch = typeof fetch;

export class GoogleOAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoogleOAuthError";
  }
}

export function googleClient() {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function redirectUri() {
  return `${process.env.APP_URL ?? "http://127.0.0.1:3000"}/api/mail/google/callback`;
}

export function newOAuthState() {
  return crypto.randomBytes(24).toString("base64url");
}

export function buildAuthUrl(args: { clientId: string; state: string; redirectUri: string }) {
  const u = new URL(GOOGLE_AUTH_URL);
  u.searchParams.set("client_id", args.clientId);
  u.searchParams.set("redirect_uri", args.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GMAIL_SCOPES.join(" "));
  u.searchParams.set("access_type", "offline"); // a refresh token
  u.searchParams.set("prompt", "consent"); // always return a refresh token
  u.searchParams.set("state", args.state);
  return u.toString();
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(body: Record<string, string>, f: Fetch): Promise<TokenResponse> {
  const res = await f(GOOGLE_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || json.error) throw new GoogleOAuthError(`Google refused the request: ${json.error_description ?? json.error ?? `HTTP ${res.status}`}`);
  return json;
}

/** The address in the id_token returned directly by Google's token endpoint (over TLS). */
function emailFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8")) as { email?: string; email_verified?: boolean };
    return payload.email && payload.email_verified !== false ? payload.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Exchanges the authorisation code for a refresh token and the connected address. */
export async function exchangeCode(args: { code: string; clientId: string; clientSecret: string; redirectUri: string }, f: Fetch = fetch) {
  const t = await tokenRequest({ code: args.code, client_id: args.clientId, client_secret: args.clientSecret, redirect_uri: args.redirectUri, grant_type: "authorization_code" }, f);
  if (!t.refresh_token) throw new GoogleOAuthError("Google didn't return a refresh token. Remove the app's access in your Google account, then connect again.");
  const email = emailFromIdToken(t.id_token);
  if (!email) throw new GoogleOAuthError("Google didn't say which address was connected.");
  return { refreshToken: t.refresh_token, email };
}

/** A short-lived access token for SMTP/IMAP (XOAUTH2). */
export async function refreshAccessToken(args: { refreshToken: string; clientId: string; clientSecret: string }, f: Fetch = fetch) {
  const t = await tokenRequest({ refresh_token: args.refreshToken, client_id: args.clientId, client_secret: args.clientSecret, grant_type: "refresh_token" }, f);
  if (!t.access_token) throw new GoogleOAuthError("Google didn't return an access token.");
  return { accessToken: t.access_token, expiresAt: new Date(Date.now() + (t.expires_in ?? 3600) * 1000) };
}
