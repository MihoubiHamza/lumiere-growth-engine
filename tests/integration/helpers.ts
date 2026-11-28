import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import type { LeadInput } from "@/lib/leads/schemas";

// Fast scrypt parameters for tests only (production uses N=2^17).
export const FAST_SCRYPT = { N: 2 ** 10, r: 8, p: 1 };

export async function resetDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"${t.tablename}"`).join(", ");
  // TRUNCATE is not blocked by the row-level audit trigger (see the migration).
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export async function makeUser(email = "owner@lumiere.example", password = "correct horse battery staple") {
  const user = await prisma.user.create({
    data: { email, name: "Test Owner", passwordHash: await hashPassword(password, FAST_SCRYPT) },
  });
  return { user, password };
}

export function lead(overrides: Partial<LeadInput> = {}): LeadInput {
  return {
    name: "Example Hair Studio",
    legalName: undefined,
    companyNumber: undefined,
    category: "HAIR_SALON",
    services: ["Cuts", "Colour", "Blow-dry"],
    bookingPlatform: undefined,
    websiteUrl: "https://www.examplehair.example",
    websiteStatus: "WORKING",
    independence: "INDEPENDENT",
    countryCode: "GB",
    region: "Greater Manchester",
    city: "Manchester",
    postcode: "M4 9ZZ",
    addressLine: "1 Example Street",
    dataOrigin: "FICTIONAL",
    ...overrides,
  };
}
