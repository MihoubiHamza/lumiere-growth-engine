import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { hashPassword, passwordProblem, verifyPassword } from "@/lib/auth/password";
import { base32Decode, base32Encode, hotp, otpauthUri, totp, totpStep, verifyTotp } from "@/lib/auth/totp";

const FAST = { N: 2 ** 10, r: 8, p: 1 };

describe("password hashing (scrypt)", () => {
  it("verifies the right password and rejects others", async () => {
    const h = await hashPassword("correct horse battery staple", FAST);
    expect(h.startsWith("scrypt$1024$8$1$")).toBe(true);
    expect(await verifyPassword("correct horse battery staple", h)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", h)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
  it("salts every hash", async () => {
    expect(await hashPassword("same password here", FAST)).not.toBe(await hashPassword("same password here", FAST));
  });
  it("uses OWASP parameters by default", async () => {
    const h = await hashPassword("a long enough password");
    expect(h.split("$").slice(1, 4)).toEqual(["131072", "8", "1"]);
    expect(await verifyPassword("a long enough password", h)).toBe(true);
  });
  it("requires 12+ characters", () => {
    expect(passwordProblem("short")).toMatch(/12/);
    expect(passwordProblem("twelve chars")).toBeNull();
  });
});

describe("HOTP/TOTP", () => {
  // RFC 4226 appendix D test vectors (secret "12345678901234567890").
  const rfcSecret = Buffer.from("12345678901234567890");
  it("matches RFC 4226 vectors", () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    expected.forEach((code, counter) => expect(hotp(rfcSecret, counter)).toBe(code));
  });
  it("matches the RFC 6238 SHA-1 vector at T=59s (last 6 digits)", () => {
    expect(totp(base32Encode(rfcSecret), 59_000)).toBe("287082");
  });
  it("round-trips base32", () => {
    expect(base32Decode(base32Encode(rfcSecret)).equals(rfcSecret)).toBe(true);
  });
  it("accepts ±1 step and rejects replays and other codes", () => {
    const secret = base32Encode(rfcSecret);
    const now = 1_800_000_000_000;
    const prevCode = totp(secret, now - 30_000);
    expect(verifyTotp(secret, prevCode, { nowMs: now })).toBe(totpStep(now) - 1);
    expect(verifyTotp(secret, totp(secret, now - 90_000), { nowMs: now })).toBeNull();
    const step = verifyTotp(secret, totp(secret, now), { nowMs: now });
    expect(step).toBe(totpStep(now));
    expect(verifyTotp(secret, totp(secret, now), { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, "12345", { nowMs: now })).toBeNull();
  });
  it("builds an otpauth URI", () => {
    const uri = otpauthUri("ABCDEF", "owner@lumiere.example");
    expect(uri).toMatch(/^otpauth:\/\/totp\/Lumiere%20Growth%20Engine%3Aowner%40lumiere\.example\?/);
    expect(uri).toContain("secret=ABCDEF");
  });
});

describe("secret encryption (AES-256-GCM)", () => {
  it("round-trips and uses a fresh IV each time", () => {
    const a = encryptSecret("JBSWY3DPEHPK3PXP");
    const b = encryptSecret("JBSWY3DPEHPK3PXP");
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe("JBSWY3DPEHPK3PXP");
  });
  it("detects tampering", () => {
    const sealed = encryptSecret("secret");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."))).toThrow();
  });
});
