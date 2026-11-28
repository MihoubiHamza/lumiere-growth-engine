// One-time local setup: writes .env with a random local database password and
// a random encryption key. Safe to re-run: existing values are never changed;
// only missing keys are added.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, databaseUrl } from "./lib/local-postgres";

const envPath = path.join(PROJECT_ROOT, ".env");
const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
const has = (key: string) => new RegExp(`^${key}=`, "m").test(existing);

const lines: string[] = [];
if (!existing) lines.push("# Local development only. Never commit this file.");

let password = /^PG_DEV_PASSWORD=(.*)$/m.exec(existing)?.[1];
const port = Number(/^PG_DEV_PORT=(.*)$/m.exec(existing)?.[1] ?? 54329);
if (!has("PG_DEV_PORT")) lines.push(`PG_DEV_PORT=${port}`);
if (!password) {
  password = crypto.randomBytes(24).toString("base64url");
  lines.push(`PG_DEV_PASSWORD=${password}`);
}
if (!has("DATABASE_URL")) lines.push(`DATABASE_URL=${databaseUrl(port, password, "lumiere_growth")}`);
if (!has("APP_URL")) lines.push("APP_URL=http://127.0.0.1:3000");
if (!has("APP_ENCRYPTION_KEY")) lines.push(`APP_ENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}`);

if (lines.length === 0) {
  console.log(".env is complete; nothing changed.");
} else {
  const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(envPath, existing + prefix + lines.join("\n") + "\n", { mode: 0o600 });
  const added = lines.filter((l) => !l.startsWith("#")).map((l) => l.split("=")[0]);
  console.log(`Updated .env (added: ${added.join(", ")}). Values are not printed.`);
}
