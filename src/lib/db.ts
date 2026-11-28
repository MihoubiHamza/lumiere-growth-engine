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

const globalForPrisma = globalThis as unknown as { __lgePrisma?: PrismaClient };

export const prisma: PrismaClient = globalForPrisma.__lgePrisma ?? createPrisma();
if (process.env.NODE_ENV !== "production") globalForPrisma.__lgePrisma = prisma;
