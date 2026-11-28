// Loads FICTIONAL sample leads for the demo. Every business, address, website,
// email and phone number below is invented: websites/emails use .example
// domains and phones use Ofcom's drama ranges. Run after creating your account.
import "dotenv/config";
import { createPrisma } from "@/lib/db";
import { seedSampleData } from "./lib/sample-data";

async function main() {
  const prisma = createPrisma();
  try {
    const user = await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
    if (!user) throw new Error("Create your account first: npm run user:create");
    if ((await prisma.business.count()) > 0) {
      console.log("Leads already exist; the sample data was not loaded again.");
      return;
    }
    const n = await seedSampleData(prisma, user.id);
    console.log(`Loaded ${n} fictional sample leads.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
