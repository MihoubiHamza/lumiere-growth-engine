import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "@/generated/prisma/client";

export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;

export function createPrisma(url = process.env.DATABASE_URL): PrismaClient {
  if (!url) throw new Error("DATABASE_URL is not set. Run `npm run setup`.");
  const host = new URL(url).hostname;
  // Phase 1 is local-only: refuse anything but a loopback database.
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
    throw new Error(`Phase 1 only connects to a local database (got host "${host}").`);
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

// In development the client is kept on globalThis across hot reloads. Tag it
// with the schema's model list so a client created before a schema change (new
// tables) is replaced instead of silently missing the new models.
const SCHEMA_TAG = Object.keys(Prisma.ModelName).sort().join(",");
const globalForPrisma = globalThis as unknown as { __lgePrisma?: PrismaClient; __lgePrismaTag?: string };

const cached = globalForPrisma.__lgePrismaTag === SCHEMA_TAG ? globalForPrisma.__lgePrisma : undefined;
if (!cached && globalForPrisma.__lgePrisma) void globalForPrisma.__lgePrisma.$disconnect().catch(() => {});

export const prisma: PrismaClient = cached ?? createPrisma();
if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__lgePrisma = prisma;
  globalForPrisma.__lgePrismaTag = SCHEMA_TAG;
}
