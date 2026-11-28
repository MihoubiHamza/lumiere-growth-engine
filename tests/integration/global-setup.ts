// Starts a throwaway PostgreSQL (embedded-postgres) for integration tests,
// applies the real migrations, and removes the cluster afterwards.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { DATA_DIR, PROJECT_ROOT, createLocalPostgres, databaseUrl, ensureDatabase } from "../../scripts/lib/local-postgres";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const port = 54330 + Math.floor(Math.random() * 500);
  const password = crypto.randomBytes(18).toString("base64url");
  const dir = path.join(DATA_DIR, `pg-test-${process.pid}-${port}`);
  const pg = createLocalPostgres({ dir, port, password, persistent: false, quiet: true });
  await pg.initialise();
  await pg.start();
  await ensureDatabase(pg, "lge_test");
  const url = databaseUrl(port, password, "lge_test");

  execFileSync(process.execPath, [path.join(PROJECT_ROOT, "node_modules", "prisma", "build", "index.js"), "migrate", "deploy"], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });

  project.provide("databaseUrl", url);
  return async () => {
    await pg.stop();
  };
}
