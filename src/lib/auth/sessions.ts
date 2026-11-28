// Session and login logic with no Next.js imports, so it can be tested directly.
// The cookie holds a random 256-bit token; the database stores only its SHA-256.
import crypto from "node:crypto";
import type { Db } from "@/lib/db";
import { sha256Hex } from "@/lib/crypto";

export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000; // 12 h without activity
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days at most
export const MFA_PENDING_MS = 5 * 60 * 1000; // 5 min to enter the 2FA code
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function newSessionToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function sessionIdFromToken(token: string): string {
  return sha256Hex(token);
}

export async function createSession(
  db: Db,
  userId: string,
  opts: { mfaPending: boolean; ip?: string | null; userAgent?: string | null; now?: Date },
) {
  const now = opts.now ?? new Date();
  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + (opts.mfaPending ? MFA_PENDING_MS : SESSION_IDLE_MS));
  await db.session.create({
    data: {
      id: sessionIdFromToken(token),
      userId,
      mfaPending: opts.mfaPending,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      ip: opts.ip ?? null,
      userAgent: opts.userAgent?.slice(0, 300) ?? null,
    },
  });
  return { token, expiresAt };
}

export type SessionWithUser = NonNullable<Awaited<ReturnType<typeof validateSessionToken>>>;

/** Returns the session and user, or null if missing/expired. Slides the idle expiry. */
export async function validateSessionToken(db: Db, token: string | undefined | null, now = new Date()) {
  if (!token || token.length > 100) return null;
  const id = sessionIdFromToken(token);
  const session = await db.session.findUnique({
    where: { id },
    include: { user: { select: { id: true, email: true, name: true, totpEnabledAt: true } } },
  });
  if (!session) return null;
  const absoluteEnd = session.createdAt.getTime() + SESSION_ABSOLUTE_MS;
  if (session.expiresAt.getTime() <= now.getTime() || absoluteEnd <= now.getTime()) {
    await db.session.deleteMany({ where: { id } });
    return null;
  }
  if (!session.mfaPending && now.getTime() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    const expiresAt = new Date(Math.min(now.getTime() + SESSION_IDLE_MS, absoluteEnd));
    await db.session.update({ where: { id }, data: { lastSeenAt: now, expiresAt } });
    session.expiresAt = expiresAt;
    session.lastSeenAt = now;
  }
  return session;
}

export async function deleteSessionByToken(db: Db, token: string) {
  await db.session.deleteMany({ where: { id: sessionIdFromToken(token) } });
}

export async function deleteExpiredSessions(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - SESSION_ABSOLUTE_MS);
  const res = await db.session.deleteMany({
    where: { OR: [{ expiresAt: { lte: now } }, { createdAt: { lte: cutoff } }] },
  });
  return res.count;
}

// ─── Login rate limiting ───────────────────────────────────────────────

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL = 5;
export const MAX_FAILURES_PER_IP = 20;

export async function isLoginBlocked(db: Db, email: string, ip: string, now = new Date()) {
  const since = new Date(now.getTime() - LOGIN_WINDOW_MS);
  const [byEmail, byIp] = await Promise.all([
    db.loginAttempt.count({ where: { email, success: false, createdAt: { gte: since } } }),
    db.loginAttempt.count({ where: { ip, success: false, createdAt: { gte: since } } }),
  ]);
  return byEmail >= MAX_FAILURES_PER_EMAIL || byIp >= MAX_FAILURES_PER_IP;
}

export async function recordLoginAttempt(db: Db, email: string, ip: string, success: boolean, now = new Date()) {
  await db.loginAttempt.create({ data: { email, ip, success, createdAt: now } });
}

export async function deleteOldLoginAttempts(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const res = await db.loginAttempt.deleteMany({ where: { createdAt: { lte: cutoff } } });
  return res.count;
}
