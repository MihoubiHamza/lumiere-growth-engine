// Fictional sample leads, shared by `npm run db:seed` and the end-to-end tests.
// Everything is invented: .example domains, Ofcom drama phone numbers,
// made-up street names and "9ZZ"-style inward postcodes.
import {
  ActivityType,
  BusinessCategory,
  ContactKind,
  DataOrigin,
  Independence,
  LegalForm,
  LegalStatusVerification,
  PipelineStage,
  SourceType,
  WebsiteStatus,
} from "@/generated/prisma/enums";
import type { Db } from "@/lib/db";
import { STAGE_LABEL } from "@/lib/leads/constants";
import { createLeadInTx, rescoreLead } from "@/lib/leads/service";

interface Sample {
  name: string;
  city: string;
  region: string;
  postcode: string;
  phone: string;
  slug: string;
  category?: BusinessCategory;
  services: string[];
  booking?: string;
  website?: WebsiteStatus;
  independence?: Independence;
  legal?: LegalForm;
  stage?: PipelineStage;
  emailLocal?: string;
  daysAgo: number;
}

const S: Sample[] = [
  { name: "Velvet & Vine Hair Studio", city: "Manchester", region: "Greater Manchester", postcode: "M4 9ZZ", phone: "0161 496 0101", slug: "velvetvine", services: ["Cuts", "Colour", "Balayage", "Blow-dry"], booking: "Example Booking", website: "WORKING", independence: "INDEPENDENT", legal: "LIMITED_COMPANY", stage: "CALL_BOOKED", daysAgo: 70 },
  { name: "The Copper Comb", city: "Manchester", region: "Greater Manchester", postcode: "M1 9ZY", phone: "0161 496 0102", slug: "coppercomb", category: "BARBER", services: ["Skin fade", "Beard trim", "Hot towel shave"], website: "WORKING", independence: "INDEPENDENT", stage: "QUALIFIED", daysAgo: 64 },
  { name: "Lark Beauty Rooms", city: "Leeds", region: "West Yorkshire", postcode: "LS1 9ZZ", phone: "0113 496 0201", slug: "larkbeauty", category: "BEAUTY_SALON", services: ["Facials", "Lash lift", "Brows", "Waxing", "Nails"], booking: "Example Booking", website: "WORKING", independence: "INDEPENDENT", legal: "SOLE_TRADER", stage: "NEEDS_VERIFICATION", daysAgo: 60 },
  { name: "Northern Bloom Salon", city: "Leeds", region: "West Yorkshire", postcode: "LS6 9ZX", phone: "0113 496 0202", slug: "northernbloom", services: ["Cuts", "Colour", "Keratin"], website: "BROKEN", independence: "INDEPENDENT", stage: "DISCOVERED", daysAgo: 58 },
  { name: "Harbourside Hair Co", city: "Bristol", region: "Bristol", postcode: "BS1 9ZZ", phone: "0117 496 0301", slug: "harbourside", services: ["Cuts", "Colour", "Bridal hair", "Extensions"], booking: "Example Booking", website: "WORKING", independence: "INDEPENDENT", legal: "LIMITED_COMPANY", stage: "PROPOSAL_SENT", daysAgo: 55 },
  { name: "Clifton Nail Lounge", city: "Bristol", region: "Bristol", postcode: "BS8 9ZY", phone: "0117 496 0302", slug: "cliftonnails", category: "NAIL_SALON", services: ["Gel nails", "Pedicure", "Nail art"], website: "WORKING", independence: "INDEPENDENT", stage: "INTERESTED", daysAgo: 50 },
  { name: "Thistle & Thread Barbers", city: "Glasgow", region: "Glasgow City", postcode: "G1 9ZZ", phone: "0141 496 0401", slug: "thistlethread", category: "BARBER", services: ["Cuts", "Beard sculpt"], website: "NONE", independence: "INDEPENDENT", legal: "SCOTTISH_PARTNERSHIP", stage: "QUALIFIED", daysAgo: 48 },
  { name: "Merchant City Hair", city: "Glasgow", region: "Glasgow City", postcode: "G1 9ZY", phone: "0141 496 0402", slug: "merchantcity", services: ["Cuts", "Colour", "Perms", "Treatments"], booking: "Example Booking", website: "WORKING", independence: "CHAIN", stage: "LOST", daysAgo: 45 },
  { name: "Bluebell Spa & Beauty", city: "London", region: "Greater London", postcode: "N1 9ZZ", phone: "020 7946 0501", slug: "bluebellspa", category: "SPA", services: ["Massage", "Facials", "Body wraps", "Manicure"], booking: "Example Booking", website: "WORKING", independence: "INDEPENDENT", legal: "LIMITED_COMPANY", stage: "CUSTOMER_WON", daysAgo: 77 },
  { name: "Shoreditch Shears", city: "London", region: "Greater London", postcode: "E2 9ZZ", phone: "020 7946 0502", slug: "shoreditchshears", services: ["Cuts", "Colour", "Afro hair", "Braids"], website: "WORKING", independence: "INDEPENDENT", stage: "CONTACTED", daysAgo: 40 },
  { name: "Peckham Glow Studio", city: "London", region: "Greater London", postcode: "SE15 9ZZ", phone: "020 7946 0503", slug: "peckhamglow", category: "BEAUTY_SALON", services: ["Brows", "Lashes", "Waxing"], website: "NONE", independence: "UNKNOWN", stage: "DISCOVERED", daysAgo: 35 },
  { name: "Golden Hour Hair", city: "Birmingham", region: "West Midlands", postcode: "B1 9ZZ", phone: "0121 496 0601", slug: "goldenhour", services: ["Cuts", "Colour", "Balayage"], booking: "Example Booking", website: "WORKING", independence: "FRANCHISE", stage: "REPLIED", daysAgo: 33 },
  { name: "Jewellery Quarter Barbers", city: "Birmingham", region: "West Midlands", postcode: "B18 9ZZ", phone: "0121 496 0602", slug: "jqbarbers", category: "BARBER", services: ["Cuts", "Shaves"], website: "UNKNOWN", independence: "INDEPENDENT", stage: "DISCOVERED", daysAgo: 30 },
  { name: "Mersey Mane", city: "Liverpool", region: "Merseyside", postcode: "L1 9ZZ", phone: "0151 496 0701", slug: "merseymane", services: ["Cuts", "Colour", "Extensions", "Blow-dry"], website: "WORKING", independence: "INDEPENDENT", legal: "LIMITED_COMPANY", stage: "FOLLOW_UP_SCHEDULED", daysAgo: 28 },
  { name: "Baltic Brow Bar", city: "Liverpool", region: "Merseyside", postcode: "L1 9ZY", phone: "0151 496 0702", slug: "balticbrow", category: "BEAUTY_SALON", services: ["Brows", "Lashes"], booking: "Example Booking", website: "WORKING", independence: "INDEPENDENT", stage: "NEEDS_VERIFICATION", daysAgo: 25 },
  { name: "Leith Walk Hair Rooms", city: "Edinburgh", region: "City of Edinburgh", postcode: "EH6 9ZZ", phone: "0131 496 0801", slug: "leithwalk", services: ["Cuts", "Colour", "Curly cuts"], website: "WORKING", independence: "INDEPENDENT", stage: "QUALIFIED", daysAgo: 22 },
  { name: "Steel City Salon", city: "Sheffield", region: "South Yorkshire", postcode: "S1 9ZZ", phone: "0114 496 0901", slug: "steelcity", services: ["Cuts", "Colour"], website: "NONE", independence: "INDEPENDENT", legal: "SOLE_TRADER", stage: "NEEDS_VERIFICATION", daysAgo: 18 },
  { name: "Lace Market Beauty", city: "Nottingham", region: "Nottinghamshire", postcode: "NG1 9ZZ", phone: "0115 496 0110", slug: "lacemarket", category: "BEAUTY_SALON", services: ["Facials", "Nails", "Waxing", "Tanning"], booking: "Example Booking", website: "WORKING", independence: "INDEPENDENT", stage: "DISCOVERED", daysAgo: 14 },
  { name: "Riverside Cuts", city: "Nottingham", region: "Nottinghamshire", postcode: "NG2 9ZZ", phone: "0115 496 0111", slug: "riversidecuts", category: "BARBER", services: ["Cuts", "Kids cuts", "Beard trim"], website: "UNKNOWN", independence: "UNKNOWN", stage: "DISCOVERED", daysAgo: 10 },
  { name: "Ancoats Colour Lab", city: "Manchester", region: "Greater Manchester", postcode: "M4 9ZX", phone: "07700 900101", slug: "ancoatscolour", services: ["Colour", "Vivids", "Toning", "Cuts"], website: "WORKING", independence: "INDEPENDENT", stage: "INTERESTED", daysAgo: 8 },
  { name: "Kensington Blow Bar", city: "London", region: "Greater London", postcode: "W8 9ZZ", phone: "07700 900102", slug: "kensingtonblow", services: ["Blow-dry", "Styling", "Updos"], booking: "Example Booking", website: "WORKING", independence: "CHAIN", stage: "SUPPRESSED", daysAgo: 6 },
  { name: "Headingley Hair House", city: "Leeds", region: "West Yorkshire", postcode: "LS6 9ZY", phone: "07700 900103", slug: "headingleyhair", services: ["Cuts", "Colour", "Treatments"], website: "WORKING", independence: "INDEPENDENT", stage: "DISCOVERED", daysAgo: 4 },
  { name: "Stokes Croft Studio", city: "Bristol", region: "Bristol", postcode: "BS2 9ZZ", phone: "07700 900104", slug: "stokescroft", services: ["Cuts", "Colour", "Locs", "Braids"], website: "NONE", independence: "INDEPENDENT", stage: "DISCOVERED", daysAgo: 2 },
];

// Two intentional near-duplicates so the duplicate queue has something to show.
const DUPLICATES: Sample[] = [
  { name: "Velvet and Vine Hair", city: "Manchester", region: "Greater Manchester", postcode: "M4 9ZZ", phone: "0161 496 0101", slug: "velvetvine", services: ["Cuts", "Colour"], website: "WORKING", independence: "INDEPENDENT", daysAgo: 20 },
  { name: "Copper Comb Barbers", city: "Manchester", region: "Greater Manchester", postcode: "M1 9ZY", phone: "07700 900150", slug: "coppercomb", category: "BARBER", services: ["Cuts"], website: "WORKING", independence: "INDEPENDENT", daysAgo: 12 },
];

/** The path through the pipeline up to a target stage, for a realistic history. */
function pathTo(target: PipelineStage): PipelineStage[] {
  const linear: PipelineStage[] = [
    "NEEDS_VERIFICATION", "QUALIFIED", "APPROVED_FOR_OUTREACH", "CONTACTED", "REPLIED", "INTERESTED", "CALL_BOOKED", "PROPOSAL_SENT", "PAYMENT_PENDING", "CUSTOMER_WON",
  ];
  if (target === "DISCOVERED") return [];
  if (target === "LOST") return ["NEEDS_VERIFICATION", "QUALIFIED", "CONTACTED", "LOST"];
  if (target === "SUPPRESSED") return ["NEEDS_VERIFICATION", "SUPPRESSED"];
  if (target === "FOLLOW_UP_SCHEDULED") return ["NEEDS_VERIFICATION", "QUALIFIED", "CONTACTED", "FOLLOW_UP_SCHEDULED"];
  const idx = linear.indexOf(target);
  return idx === -1 ? [] : linear.slice(0, idx + 1);
}

export async function seedSampleData(db: Db, actorId: string, now = new Date()) {
  let count = 0;
  for (const s of [...S, ...DUPLICATES]) {
    const discoveredAt = new Date(now.getTime() - s.daysAgo * 86_400_000);
    await db.$transaction(
      async (tx) => {
        const { business } = await createLeadInTx(tx, {
          input: {
            name: s.name,
            legalName: undefined,
            companyNumber: undefined,
            category: s.category ?? BusinessCategory.HAIR_SALON,
            services: s.services,
            bookingPlatform: s.booking,
            websiteUrl: s.website === "NONE" ? undefined : `https://www.${s.slug}.example`,
            websiteStatus: s.website ?? WebsiteStatus.UNKNOWN,
            independence: s.independence ?? Independence.UNKNOWN,
            countryCode: "GB",
            region: s.region,
            city: s.city,
            postcode: s.postcode,
            addressLine: `${10 + count} Example Street`,
            dataOrigin: DataOrigin.FICTIONAL,
          },
          contacts: {
            emails: s.website === "NONE" ? [] : [{ value: `${s.emailLocal ?? "hello"}@${s.slug}.example`, kind: ContactKind.GENERIC_BUSINESS }],
            phones: [s.phone],
          },
          source: {
            type: SourceType.SAMPLE,
            sourceRef: "fictional sample data",
            sourceUrl: `https://directory.example/salons/${s.slug}`,
            note: "Invented for the Phase 1 demo. Not a real business.",
          },
          actorId,
          discoveredAt,
        });

        if (s.legal) {
          await tx.business.update({
            where: { id: business.id },
            data: {
              legalForm: s.legal,
              legalStatus: LegalStatusVerification.VERIFIED_MANUAL,
              legalStatusNote: "Fictional: verified against an invented register entry.",
              legalStatusVerifiedAt: new Date(discoveredAt.getTime() + 86_400_000),
              legalStatusVerifiedById: actorId,
            },
          });
          // Legal status feeds the score: score again so the two never disagree.
          await rescoreLead(tx, business.id, actorId);
        }

        // Stage history spread between discovery and now.
        const steps = pathTo(s.stage ?? "DISCOVERED");
        let prev: PipelineStage = "DISCOVERED";
        for (let i = 0; i < steps.length; i++) {
          const at = new Date(discoveredAt.getTime() + ((i + 1) / (steps.length + 1)) * (now.getTime() - discoveredAt.getTime()));
          await tx.stageChange.create({ data: { businessId: business.id, fromStage: prev, toStage: steps[i], actorId, createdAt: at } });
          await tx.activity.create({
            data: {
              businessId: business.id,
              type: ActivityType.STAGE_CHANGED,
              summary: `Moved from ${STAGE_LABEL[prev]} to ${STAGE_LABEL[steps[i]]}`,
              data: { from: prev, to: steps[i] },
              actorId,
              createdAt: at,
            },
          });
          prev = steps[i];
        }
        if (steps.length) {
          await tx.business.update({ where: { id: business.id }, data: { stage: prev, stageChangedAt: now } });
        }

        if (["CALL_BOOKED", "PROPOSAL_SENT", "INTERESTED", "CUSTOMER_WON"].includes(prev)) {
          await tx.note.create({
            data: {
              businessId: business.id,
              authorId: actorId,
              body: "Fictional note: owner says the phone rings constantly during appointments and evening messages go unanswered.",
              createdAt: new Date(now.getTime() - 3 * 86_400_000),
            },
          });
        }
      },
      { timeout: 30_000 },
    );
    count++;
  }

  // A few reminders: one overdue, two upcoming.
  const byName = async (name: string) => (await db.business.findFirstOrThrow({ where: { name } })).id;
  const reminders = [
    { name: "Velvet & Vine Hair Studio", title: "Prepare demo for the sales call", inDays: 1 },
    { name: "Mersey Mane", title: "Follow up on the proposal questions", inDays: -1 },
    { name: "Lark Beauty Rooms", title: "Verify legal status before any outreach", inDays: 3 },
  ];
  for (const r of reminders) {
    const businessId = await byName(r.name);
    await db.reminder.create({
      data: { businessId, title: r.title, dueAt: new Date(now.getTime() + r.inDays * 86_400_000), createdById: actorId },
    });
    await db.activity.create({
      data: { businessId, type: ActivityType.REMINDER_CREATED, summary: `Reminder set: ${r.title}`, actorId },
    });
  }
  return count;
}
