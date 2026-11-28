// Local PostgreSQL for development and tests, run from the project folder with
// the `embedded-postgres` package (real PostgreSQL binaries from npm).
// No Docker is involved, so the n8n container is never touched.
// Every cluster listens on 127.0.0.1 only.
import EmbeddedPostgres from "embedded-postgres";
import fs from "node:fs";
import path from "node:path";

export const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
export const DATA_DIR = path.join(PROJECT_ROOT, ".data");

export interface LocalPgOptions {
  dir: string;
  port: number;
  password: string;
  persistent: boolean;
  quiet?: boolean;
}

export function createLocalPostgres(opts: LocalPgOptions) {
  return new EmbeddedPostgres({
    databaseDir: opts.dir,
    port: opts.port,
    user: "postgres",
    password: opts.password,
    authMethod: "scram-sha-256",
    persistent: opts.persistent,
    autoRehydrateSymlinks: true,
    // UTF-8 regardless of the Windows code page (names like "Lumière", Arabic).
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
    onLog: opts.quiet ? () => {} : (m) => process.stdout.write(`[pg] ${m}`),
    onError: (e) => process.stderr.write(`[pg] ${String(e)}\n`),
  });
}

export function clusterExists(dir: string) {
  return fs.existsSync(path.join(dir, "PG_VERSION"));
}

export async function ensureDatabase(pg: EmbeddedPostgres, name: string) {
  const client = pg.getPgClient();
  await client.connect();
  try {
    const res = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (res.rowCount === 0) {
      // Identifier is a fixed constant from our own code, never user input.
      await client.query(`CREATE DATABASE "${name}"`);
    }
  } finally {
    await client.end();
  }
}

export function databaseUrl(port: number, password: string, db: string) {
  return `postgresql://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/${db}`;
}
