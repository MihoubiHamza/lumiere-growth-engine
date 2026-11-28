// Login, 2FA verification and 2FA enrolment. No Next.js imports (testable).
import type { Db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { dummyPasswordHash, verifyPassword } from "@/lib/auth/password";
import { generateTotpSecret, verifyTotp } from "@/lib/auth/totp";
import {
  createSession,
  isLoginBlocked,
  recordLoginAttempt,
  sessionIdFromToken,
  validateSessionToken,
} from "@/lib/auth/sessions";

export type LoginResult =
  | { ok: true; token: string; expiresAt: Date; mfaPending: boolean }
  | { ok: false; error: "invalid" | "blocked" };

export async function loginWithPassword(
  db: Db,
  input: { email: string; password: string; ip: string; userAgent?: string | null; now?: Date },
): Promise<LoginResult> {
  const email = input.email.trim().toLowerCase();
  const now = input.now ?? new Date();
  if (await isLoginBlocked(db, email, input.ip, now)) return { ok: false, error: "blocked" };

  const user = await db.user.findUnique({ where: { email } });
  // Always run a hash so unknown emails take as long as known ones.
  const ok = user
    ? await verifyPassword(input.password, user.passwordHash)
    : (await verifyPassword(input.password, await dummyPasswordHash()), false);

  await recordLoginAttempt(db, email, input.ip, ok, now);
  if (!ok || !user) {
    await audit(db, { action: "auth.login_failed", entityType: "User", entityId: user?.id, ip: input.ip, data: { email } });
    return { ok: false, error: "invalid" };
  }

  const mfaPending = Boolean(user.totpEnabledAt && user.totpSecret);
  const session = await createSession(db, user.id, { mfaPending, ip: input.ip, userAgent: input.userAgent, now });
  await audit(db, {
    actorId: user.id,
    action: mfaPending ? "auth.password_ok_mfa_pending" : "auth.login",
    entityType: "User",
    entityId: user.id,
    ip: input.ip,
  });
  return { ok: true, ...session, mfaPending };
}

export type MfaResult = { ok: true; token: string; expiresAt: Date } | { ok: false; error: "invalid" | "blocked" | "expired" };

/** Completes a login that is waiting for a 2FA code. Issues a fresh session (no fixation). */
export async function completeMfaLogin(
  db: Db,
  input: { pendingToken: string; code: string; ip: string; userAgent?: string | null; now?: Date },
): Promise<MfaResult> {
  const now = input.now ?? new Date();
  const session = await validateSessionToken(db, input.pendingToken, now);
  if (!session || !session.mfaPending) return { ok: false, error: "expired" };
  const user = await db.user.findUniqueOrThrow({ where: { id: session.userId } });
  if (await isLoginBlocked(db, user.email, input.ip, now)) return { ok: false, error: "blocked" };
  if (!user.totpSecret || !user.totpEnabledAt) return { ok: false, error: "expired" };

  const step = verifyTotp(decryptSecret(user.totpSecret), input.code, {
    nowMs: now.getTime(),
    lastUsedStep: user.totpLastStep,
  });
  await recordLoginAttempt(db, user.email, input.ip, step !== null, now);
  if (step === null) {
    await audit(db, { actorId: user.id, action: "auth.mfa_failed", entityType: "User", entityId: user.id, ip: input.ip });
    return { ok: false, error: "invalid" };
  }

  await db.session.delete({ where: { id: sessionIdFromToken(input.pendingToken) } });
  await db.user.update({ where: { id: user.id }, data: { totpLastStep: step } });
  const fresh = await createSession(db, user.id, { mfaPending: false, ip: input.ip, userAgent: input.userAgent, now });
  await audit(db, { actorId: user.id, action: "auth.login", entityType: "User", entityId: user.id, ip: input.ip, data: { mfa: true } });
  return { ok: true, ...fresh };
}

/** Starts 2FA enrolment: stores a new encrypted secret that is not active yet. */
export async function beginTotpEnrolment(db: Db, userId: string) {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.totpEnabledAt) throw new Error("Two-factor authentication is already on.");
  const secret = generateTotpSecret();
  await db.user.update({ where: { id: userId }, data: { totpSecret: encryptSecret(secret), totpLastStep: null } });
  return secret;
}

export async function pendingTotpSecret(db: Db, userId: string): Promise<string | null> {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.totpEnabledAt || !user.totpSecret) return null;
  return decryptSecret(user.totpSecret);
}

/** Turns 2FA on once the user proves the authenticator app works. */
export async function confirmTotpEnrolment(db: Db, userId: string, code: string, now = new Date()) {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.totpEnabledAt || !user.totpSecret) return false;
  const step = verifyTotp(decryptSecret(user.totpSecret), code, { nowMs: now.getTime() });
  if (step === null) return false;
  await db.user.update({ where: { id: userId }, data: { totpEnabledAt: now, totpLastStep: step } });
  await audit(db, { actorId: userId, action: "auth.mfa_enabled", entityType: "User", entityId: userId });
  return true;
}

/** Turns 2FA off; needs a current code. Other sessions are signed out. */
export async function disableTotp(db: Db, userId: string, code: string, keepSessionToken: string, now = new Date()) {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.totpEnabledAt || !user.totpSecret) return false;
  const step = verifyTotp(decryptSecret(user.totpSecret), code, { nowMs: now.getTime(), lastUsedStep: user.totpLastStep });
  if (step === null) return false;
  await db.user.update({ where: { id: userId }, data: { totpEnabledAt: null, totpSecret: null, totpLastStep: null } });
  await db.session.deleteMany({ where: { userId, id: { not: sessionIdFromToken(keepSessionToken) } } });
  await audit(db, { actorId: userId, action: "auth.mfa_disabled", entityType: "User", entityId: userId });
  return true;
}
