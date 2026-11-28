// Runs the local development PostgreSQL in the foreground. Ctrl+C stops it.
import "dotenv/config";
import path from "node:path";
import { DATA_DIR, clusterExists, createLocalPostgres, ensureDatabase } from "./lib/local-postgres";

async function main() {
  const password = process.env.PG_DEV_PASSWORD;
  const port = Number(process.env.PG_DEV_PORT ?? 54329);
  if (!password) {
    console.error("PG_DEV_PASSWORD is missing. Run `npm run setup` first.");
    process.exit(1);
  }
  const dir = path.join(DATA_DIR, "pg-dev");
  const pg = createLocalPostgres({ dir, port, password, persistent: true, quiet: true });

  if (!clusterExists(dir)) {
    console.log(`Creating a new local cluster in ${dir} …`);
    await pg.initialise();
  }
  await pg.start();
  await ensureDatabase(pg, "lumiere_growth");
  console.log(`PostgreSQL is running on 127.0.0.1:${port} (database lumiere_growth). Ctrl+C to stop.`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log("\nStopping PostgreSQL …");
    await pg.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // Keep the process alive.
  setInterval(() => {}, 1 << 30);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
