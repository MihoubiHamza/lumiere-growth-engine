import crypto from "node:crypto";

// AES-256-GCM for small secrets at rest (2FA secrets). Format: v1.<iv>.<tag>.<ciphertext> (base64url).

function getKey(keyB64 = process.env.APP_ENCRYPTION_KEY): Buffer {
  if (!keyB64) throw new Error("APP_ENCRYPTION_KEY is not set. Run `npm run setup`.");
  const key = Buffer.from(keyB64, "base64");
  if (key.length !== 32) throw new Error("APP_ENCRYPTION_KEY must be 32 bytes (base64).");
  return key;
}

export function encryptSecret(plain: string, keyB64?: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(keyB64), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(sealed: string, keyB64?: string): string {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Unrecognised encrypted value.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(keyB64), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}
