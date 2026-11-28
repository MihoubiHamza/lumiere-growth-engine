import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  addContact,
  addNote,
  changeStage,
  createLead,
  dismissDuplicate,
  LeadError,
  mergeLeads,
  removeContact,
  setArchived,
  updateLead,
  verifyLegalStatus,
} from "@/lib/leads/service";
import { lead, makeUser, resetDb } from "./helpers";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
});

const manual = { type: "MANUAL" as const, sourceUrl: "https://directory.example/examplehair" };

describe("creating a lead", () => {
  it("stores the lead with source, evidence, contacts, score, timeline and audit", async () => {
    const { business, duplicates } = await createLead(prisma, {
      input: lead({ postcode: "m49zz" }),
      contacts: { emails: [{ value: "Info@ExampleHair.example" }], phones: ["0161 496 0123"] },
      source: manual,
      actorId,
    });
    expect(duplicates).toEqual([]);
    const b = await prisma.business.findUniqueOrThrow({
      where: { id: business.id },
      include: { contacts: true, sources: true, evidence: true, qualifications: true, activities: true, stageChanges: true },
    });
    expect(b.normalizedName).toBe("example hair studio");
    expect(b.websiteDomain).toBe("examplehair.example");
    expect(b.postcode).toBe("M4 9ZZ");
    expect(b.stage).toBe("DISCOVERED");
    expect(b.contacts.map((c) => [c.type, c.value, c.kind])).toEqual([
      ["EMAIL", "info@examplehair.example", "GENERIC_BUSINESS"],
      ["PHONE", "+441614960123", "UNKNOWN"],
    ]);
    expect(b.sources[0]).toMatchObject({ type: "MANUAL", sourceUrl: "https://directory.example/examplehair" });
    expect(b.evidence.map((e) => e.field)).toEqual(expect.arrayContaining(["name", "websiteUrl", "city", "email", "phone"]));
    expect(b.evidence.every((e) => e.sourceUrl === "https://directory.example/examplehair")).toBe(true);
    expect(b.qualifications).toHaveLength(1);
    expect(b.score).toBe(b.qualifications[0].score);
    expect(b.activities.map((a) => a.type).sort()).toEqual(["LEAD_CREATED", "SCORED"]);
    expect(b.stageChanges).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: "lead.create", entityId: b.id } })).toBe(1);
  });

  it("refuses real-looking contact details and writes nothing", async () => {
    await expect(
      createLead(prisma, { input: lead({ websiteUrl: "https://realsalon.co.uk" }), source: manual, actorId }),
    ).rejects.toThrow(LeadError);
    await expect(
      createLead(prisma, { input: lead(), contacts: { phones: ["07911 123456"] }, source: manual, actorId }),
    ).rejects.toThrow(/Ofcom/);
    await expect(
      createLead(prisma, { input: lead(), source: { type: "MANUAL", sourceUrl: "https://www.realdirectory.co.uk/a" }, actorId }),
    ).rejects.toThrow(/reserved example domain/);
    expect(await prisma.business.count()).toBe(0);
    expect(await prisma.activity.count()).toBe(0);
  });

  it("detects duplicates on create and lists them for review", async () => {
    const a = await createLead(prisma, { input: lead(), contacts: { phones: ["0161 496 0123"] }, source: manual, actorId });
    const b = await createLead(prisma, {
      input: lead({ name: "Example Hair", websiteUrl: "https://examplehair.example/" }),
      source: manual,
      actorId,
    });
    expect(b.duplicates[0]).toMatchObject({ businessId: a.business.id });
    expect(b.duplicates[0].score).toBeGreaterThanOrEqual(90);
    const pending = await prisma.duplicateCandidate.findMany({ where: { status: "PENDING" } });
    expect(pending).toHaveLength(1);
  });
});

describe("editing", () => {
  it("records changed fields, new evidence and a new score", async () => {
    const { business } = await createLead(prisma, { input: lead({ independence: "UNKNOWN" }), source: manual, actorId });
    const before = business.score;
    await updateLead(prisma, business.id, lead({ independence: "INDEPENDENT", bookingPlatform: "Example Booking" }), actorId);
    const b = await prisma.business.findUniqueOrThrow({ where: { id: business.id }, include: { activities: true, evidence: true, qualifications: true } });
    const update = b.activities.find((a) => a.type === "LEAD_UPDATED");
    expect(update?.summary).toContain("independence");
    expect(update?.summary).toContain("bookingPlatform");
    expect(b.evidence.some((e) => e.field === "bookingPlatform" && e.sourceId === null)).toBe(true);
    expect(b.qualifications).toHaveLength(2);
    expect(b.score).not.toBe(before);
  });

  it("does nothing when nothing changed", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: manual, actorId });
    await updateLead(prisma, business.id, lead(), actorId);
    expect(await prisma.activity.count({ where: { type: "LEAD_UPDATED" } })).toBe(0);
  });

  it("adds and removes contacts, classifying role addresses", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: manual, actorId });
    const c = await addContact(prisma, business.id, { type: "EMAIL", kind: "UNKNOWN", value: "bookings@examplehair.example", label: undefined, personName: undefined, sourceUrl: undefined }, actorId);
    expect(c.kind).toBe("GENERIC_BUSINESS");
    const person = await addContact(prisma, business.id, { type: "EMAIL", kind: "NAMED_PERSON", value: "sam@examplehair.example", label: undefined, personName: "Sam Example", sourceUrl: undefined }, actorId);
    expect(person.kind).toBe("NAMED_PERSON");
    await expect(
      addContact(prisma, business.id, { type: "EMAIL", kind: "UNKNOWN", value: "BOOKINGS@examplehair.example", label: undefined, personName: undefined, sourceUrl: undefined }, actorId),
    ).rejects.toThrow(/already recorded/);
    await expect(
      addContact(prisma, business.id, { type: "EMAIL", kind: "UNKNOWN", value: "owner@gmail.com", label: undefined, personName: undefined, sourceUrl: undefined }, actorId),
    ).rejects.toThrow(/reserved example domain/);
    await removeContact(prisma, c.id, actorId);
    expect(await prisma.contact.count({ where: { businessId: business.id } })).toBe(1);
  });
});

describe("pipeline, legal status, notes, archive", () => {
  it("logs every stage move with from/to and reason", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: manual, actorId });
    await changeStage(prisma, business.id, "NEEDS_VERIFICATION", actorId);
    await changeStage(prisma, business.id, "QUALIFIED", actorId, "Checked the website");
    await changeStage(prisma, business.id, "QUALIFIED", actorId); // no-op
    const history = await prisma.stageChange.findMany({ where: { businessId: business.id }, orderBy: { createdAt: "asc" } });
    expect(history.map((h) => [h.fromStage, h.toStage])).toEqual([
      [null, "DISCOVERED"],
      ["DISCOVERED", "NEEDS_VERIFICATION"],
      ["NEEDS_VERIFICATION", "QUALIFIED"],
    ]);
    expect(history[2].reason).toBe("Checked the website");
    expect(await prisma.auditLog.count({ where: { action: "lead.stage_change" } })).toBe(2);
  });

  it("records manual legal verification with who, when and how", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: manual, actorId });
    await verifyLegalStatus(prisma, business.id, { legalForm: "LIMITED_COMPANY", note: "Company number in footer matches the register" }, actorId);
    const b = await prisma.business.findUniqueOrThrow({ where: { id: business.id } });
    expect(b).toMatchObject({ legalForm: "LIMITED_COMPANY", legalStatus: "VERIFIED_MANUAL", legalStatusVerifiedById: actorId });
    expect(b.legalStatusVerifiedAt).not.toBeNull();
  });

  it("adds notes to the timeline and archives/restores", async () => {
    const { business } = await createLead(prisma, { input: lead(), source: manual, actorId });
    await addNote(prisma, business.id, "Owner prefers WhatsApp.", actorId);
    await setArchived(prisma, business.id, true, actorId);
    expect((await prisma.business.findUniqueOrThrow({ where: { id: business.id } })).archivedAt).not.toBeNull();
    await setArchived(prisma, business.id, false, actorId);
    const types = (await prisma.activity.findMany({ where: { businessId: business.id } })).map((a) => a.type);
    expect(types).toEqual(expect.arrayContaining(["NOTE_ADDED", "LEAD_ARCHIVED", "LEAD_RESTORED"]));
  });
});

describe("merging duplicates", () => {
  it("moves contacts, notes, sources and reminders; fills gaps; archives the loser", async () => {
    const a = await createLead(prisma, { input: lead({ addressLine: undefined }), contacts: { phones: ["0161 496 0123"] }, source: manual, actorId });
    const b = await createLead(prisma, {
      input: lead({ name: "Example Hair", addressLine: "2 Example Road", services: ["Cuts", "Perms"] }),
      contacts: { phones: ["0161 496 0123"], emails: [{ value: "hello@examplehair.example" }] },
      source: { type: "CSV_IMPORT", sourceRef: "file.csv row 2" },
      actorId,
    });
    await addNote(prisma, b.business.id, "Note on the duplicate", actorId);
    await prisma.reminder.create({ data: { businessId: b.business.id, title: "Call back", dueAt: new Date(), createdById: actorId } });

    await mergeLeads(prisma, { survivorId: a.business.id, loserId: b.business.id, actorId });

    const survivor = await prisma.business.findUniqueOrThrow({
      where: { id: a.business.id },
      include: { contacts: true, sources: true, notes: true, reminders: true },
    });
    expect(survivor.addressLine).toBe("2 Example Road");
    expect(survivor.services).toEqual(["Cuts", "Colour", "Blow-dry", "Perms"]);
    expect(survivor.contacts.map((c) => c.value).sort()).toEqual(["+441614960123", "hello@examplehair.example"]);
    expect(survivor.sources).toHaveLength(2);
    expect(survivor.notes).toHaveLength(1);
    expect(survivor.reminders).toHaveLength(1);

    const loser = await prisma.business.findUniqueOrThrow({ where: { id: b.business.id } });
    expect(loser.mergedIntoId).toBe(a.business.id);
    expect(loser.archivedAt).not.toBeNull();
    expect(await prisma.duplicateCandidate.count({ where: { status: "PENDING" } })).toBe(0);
    expect(await prisma.duplicateCandidate.count({ where: { status: "MERGED" } })).toBe(1);
    await expect(mergeLeads(prisma, { survivorId: a.business.id, loserId: b.business.id, actorId })).rejects.toThrow(/already merged/);
  });

  it("keeps a dismissed pair dismissed when the leads change later", async () => {
    const a = await createLead(prisma, { input: lead(), source: manual, actorId });
    await createLead(prisma, { input: lead({ name: "Example Hair Studio" }), source: manual, actorId });
    const pair = await prisma.duplicateCandidate.findFirstOrThrow();
    await dismissDuplicate(prisma, pair.id, actorId);
    await updateLead(prisma, a.business.id, lead({ bookingPlatform: "Example Booking" }), actorId);
    expect((await prisma.duplicateCandidate.findUniqueOrThrow({ where: { id: pair.id } })).status).toBe("DISMISSED");
    expect(await prisma.duplicateCandidate.count()).toBe(1);
  });
});
