// End-to-end test server: a throwaway PostgreSQL + a production build of the
// app on 127.0.0.1:3100, seeded with fictional data and a generated test
// account. Credentials go to .data/e2e/credentials.json (git-ignored) and are
// never printed. Everything is removed when Playwright stops the server.
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, PROJECT_ROOT, createLocalPostgres, databaseUrl, ensureDatabase } from "./lib/local-postgres";

const APP_PORT = 3100;
const PG_PORT = 54390;

async function main() {
  const e2eDir = path.join(DATA_DIR, "e2e");
  fs.rmSync(e2eDir, { recursive: true, force: true });
  fs.mkdirSync(e2eDir, { recursive: true });

  const pgPassword = crypto.randomBytes(18).toString("base64url");
  const pg = createLocalPostgres({ dir: path.join(e2eDir, "pg"), port: PG_PORT, password: pgPassword, persistent: false, quiet: true });
  await pg.initialise();
  await pg.start();
  await ensureDatabase(pg, "lge_e2e");

  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl(PG_PORT, pgPassword, "lge_e2e"),
    APP_URL: `http://127.0.0.1:${APP_PORT}`,
    APP_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
    NEXT_TELEMETRY_DISABLED: "1",
    // Never inherit the owner's real-data key or Google client from .env: the
    // browser tests start from the locked, unconfigured state. (Set but empty, so
    // Next.js doesn't load the .env values over them.)
    LGE_REAL_DATA_GATE: "",
    GOOGLE_OAUTH_CLIENT_ID: "",
    GOOGLE_OAUTH_CLIENT_SECRET: "",
  };
  const run = (script: string, args: string[], extra: Record<string, string> = {}) =>
    execFileSync(process.execPath, [script, ...args], { cwd: PROJECT_ROOT, env: { ...env, ...extra }, stdio: "inherit" });
  const tsx = path.join(PROJECT_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
  const next = path.join(PROJECT_ROOT, "node_modules", "next", "dist", "bin", "next");

  run(path.join(PROJECT_ROOT, "node_modules", "prisma", "build", "index.js"), ["migrate", "deploy"]);

  const credentials = { email: "e2e-owner@lumiere.example", password: crypto.randomBytes(18).toString("base64url") };
  run(tsx, ["scripts/create-user.ts", "--email", credentials.email, "--name", "E2E Owner"], { LGE_NEW_PASSWORD: credentials.password });
  fs.writeFileSync(path.join(e2eDir, "credentials.json"), JSON.stringify(credentials), { mode: 0o600 });
  run(tsx, ["scripts/seed.ts"]);

  if (!process.env.E2E_SKIP_BUILD) run(next, ["build"]);
  const worker = spawn(process.execPath, [tsx, "src/worker/index.ts"], {
    cwd: PROJECT_ROOT,
    env: { ...env, LGE_ENRICH_RETRY_DELAY_SECONDS: "1" },
    stdio: "inherit",
  });
  const server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(APP_PORT)], { cwd: PROJECT_ROOT, env, stdio: "inherit" });

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    server.kill();
    worker.kill();
    await pg.stop().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  server.on("exit", stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
