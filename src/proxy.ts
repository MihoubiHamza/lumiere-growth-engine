// Optimistic check only: no session cookie → send to /login.
// Real session validation happens in every page and server action (requireUser).
import { NextResponse, type NextRequest } from "next/server";

// /unsubscribe is public on purpose: a recipient has no account. The token is HMAC-signed.
const PUBLIC_PATHS = ["/login", "/unsubscribe"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();
  const hasCookie = request.cookies.has("lge_session") || request.cookies.has("__Host-lge_session");
  if (!hasCookie) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
