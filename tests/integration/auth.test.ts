import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { beginTotpEnrolment, completeMfaLogin, confirmTotpEnrolment, disableTotp, loginWithPassword } from "@/lib/auth/login";
import { totp } from "@/lib/auth/totp";
import {
  MAX_FAILURES_PER_EMAIL,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  createSession,
  deleteExpiredSessions,
  sessionIdFromToken,
  validateSessionToken,
} from "@/lib/auth/sessions";
import { makeUser, resetDb } from "./helpers";

const ip = "127.0.0.1";

beforeEach(resetDb);

describe("password login", () => {
  it("creates a session for the right password and stores only the token hash", async () => {
    const { user, password } = await makeUser();
    const res = await loginWithPassword(prisma, { email: " OWNER@lumiere.example ", password, ip });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.mfaPending).toBe(false);
    const stored = await prisma.session.findMany();
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(sessionIdFromToken(res.token));
    expect(stored[0].id).not.toBe(res.token);
    const s = await validateSessionToken(prisma, res.token);
    expect(s?.user.id).toBe(user.id);
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    await makeUser();
    const wrong = await loginWithPassword(prisma, { email: "owner@lumiere.example", password: "nope nope nope", ip });
    const unknown = await loginWithPassword(prisma, { email: "nobody@lumiere.example", password: "nope nope nope", ip });
    expect(wrong).toEqual({ ok: false, error: "invalid" });
    expect(unknown).toEqual({ ok: false, error: "invalid" });
    expect(await prisma.auditLog.count({ where: { action: "auth.login_failed" } })).toBe(2);
  });

  it("locks an email after repeated failures, even with the right password", async () => {
    const { password } = await makeUser();
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL; i++) {
      await loginWithPassword(prisma, { email: "owner@lumiere.example", password: "wrong password!", ip });
    }
    const res = await loginWithPassword(prisma, { email: "owner@lumiere.example", password, ip });
    expect(res).toEqual({ ok: false, error: "blocked" });
  });

  it("unlocks after the 15-minute window", async () => {
    const { password } = await makeUser();
    const past = new Date(Date.now() - 16 * 60 * 1000);
    for (let i = 0; i < MAX_FAILURES_PER_EMAIL; i++) {
      await loginWithPassword(prisma, { email: "owner@lumiere.example", password: "wrong password!", ip, now: past });
    }
    expect((await loginWithPassword(prisma, { email: "owner@lumiere.example", password, ip })).ok).toBe(true);
  });
});

describe("sessions", () => {
  it("expires after idle time and after the absolute limit", async () => {
    const { user } = await makeUser();
    const t0 = new Date("2026-11-01T10:00:00Z");
    const { token } = await createSession(prisma, user.id, { mfaPending: false, now: t0 });
    expect(await validateSessionToken(prisma, token, new Date(t0.getTime() + SESSION_IDLE_MS - 1000))).not.toBeNull();

    const { token: idle } = await createSession(prisma, user.id, { mfaPending: false, now: t0 });
    expect(await validateSessionToken(prisma, idle, new Date(t0.getTime() + SESSION_IDLE_MS + 1000))).toBeNull();

    // Keep a session active every 6 h: it still ends at the absolute limit.
    const { token: busy } = await createSession(prisma, user.id, { mfaPending: false, now: t0 });
    let t = t0.getTime();
    while (t + 6 * 3600_000 < t0.getTime() + SESSION_ABSOLUTE_MS) {
      t += 6 * 3600_000;
      expect(await validateSessionToken(prisma, busy, new Date(t))).not.toBeNull();
    }
    expect(await validateSessionToken(prisma, busy, new Date(t0.getTime() + SESSION_ABSOLUTE_MS + 1000))).toBeNull();
  });

  it("ignores missing and oversized tokens, and cleans up expired rows", async () => {
    const { user } = await makeUser();
    expect(await validateSessionToken(prisma, undefined)).toBeNull();
    expect(await validateSessionToken(prisma, "x".repeat(500))).toBeNull();
    await createSession(prisma, user.id, { mfaPending: false, now: new Date("2020-01-01") });
    expect(await deleteExpiredSessions(prisma)).toBe(1);
  });
});

describe("two-factor authentication", () => {
  it("enrols, then requires a code at login, and rejects replays", async () => {
    const { user, password } = await makeUser();
    const secret = await beginTotpEnrolment(prisma, user.id);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.totpSecret).not.toContain(secret); // encrypted at rest
    expect(await confirmTotpEnrolment(prisma, user.id, "000000")).toBe(false);

    const enrolAt = new Date(Date.now() - 120_000);
    expect(await confirmTotpEnrolment(prisma, user.id, totp(secret, enrolAt.getTime()), enrolAt)).toBe(true);

    const login = await loginWithPassword(prisma, { email: user.email, password, ip });
    expect(login.ok && login.mfaPending).toBe(true);
    if (!login.ok) return;
    // A pending session is not a signed-in session.
    expect((await validateSessionToken(prisma, login.token))?.mfaPending).toBe(true);

    expect(await completeMfaLogin(prisma, { pendingToken: login.token, code: "123456", ip })).toEqual({ ok: false, error: "invalid" });
    const code = totp(secret);
    const done = await completeMfaLogin(prisma, { pendingToken: login.token, code, ip });
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.token).not.toBe(login.token); // fresh session, no fixation
    expect(await validateSessionToken(prisma, login.token)).toBeNull();

    // Same code again on a new login: rejected (replay).
    const again = await loginWithPassword(prisma, { email: user.email, password, ip });
    if (!again.ok) throw new Error("login failed");
    expect(await completeMfaLogin(prisma, { pendingToken: again.token, code, ip })).toEqual({ ok: false, error: "invalid" });
  });

  it("a pending login expires after 5 minutes", async () => {
    const { user, password } = await makeUser();
    const secret = await beginTotpEnrolment(prisma, user.id);
    await confirmTotpEnrolment(prisma, user.id, totp(secret));
    const t0 = new Date();
    const login = await loginWithPassword(prisma, { email: user.email, password, ip, now: t0 });
    if (!login.ok) throw new Error("login failed");
    const later = new Date(t0.getTime() + 6 * 60_000);
    const res = await completeMfaLogin(prisma, { pendingToken: login.token, code: totp(secret, later.getTime()), ip, now: later });
    expect(res).toEqual({ ok: false, error: "expired" });
  });

  it("turning 2FA off needs a valid code and signs out other sessions", async () => {
    const { user } = await makeUser();
    const secret = await beginTotpEnrolment(prisma, user.id);
    const past = new Date(Date.now() - 120_000);
    await confirmTotpEnrolment(prisma, user.id, totp(secret, past.getTime()), past);
    const keep = await createSession(prisma, user.id, { mfaPending: false });
    await createSession(prisma, user.id, { mfaPending: false });
    expect(await disableTotp(prisma, user.id, "000000", keep.token)).toBe(false);
    expect(await disableTotp(prisma, user.id, totp(secret), keep.token)).toBe(true);
    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(sessions.map((s) => s.id)).toEqual([sessionIdFromToken(keep.token)]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).totpSecret).toBeNull();
  });
});
