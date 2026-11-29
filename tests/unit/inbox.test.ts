import { describe, expect, it } from "vitest";
import { cleanRef, outboundKeyFromRef } from "@/lib/inbox/ingest";
import { FAKE_REPLIES, FakeInboundProvider, getInboundProvider } from "@/lib/inbox/provider";
import { inboxQuerySchema, verifiedContactName, viewWhere, VIEWS } from "@/lib/inbox/conversations";
import { outboundMessageRef } from "@/lib/outreach/messages";

describe("message references", () => {
  it("reads our own outbound Message-IDs and nothing else", () => {
    const ref = outboundMessageRef("lge-msg-abc12345");
    expect(ref).toBe("<lge-msg-abc12345@outreach.lumiere-growth.invalid>");
    expect(outboundKeyFromRef(ref)).toBe("lge-msg-abc12345");
    expect(outboundKeyFromRef("lge-msg-abc12345@outreach.lumiere-growth.invalid")).toBe("lge-msg-abc12345");
    for (const bad of ["<lge-msg-abc12345@evil.example>", "<x@outreach.lumiere-growth.invalid>", "<lge-msg-a b@outreach.lumiere-growth.invalid>", "", "<>"]) {
      expect(outboundKeyFromRef(bad)).toBeNull();
    }
  });
  it("cleans angle brackets and blanks", () => {
    expect(cleanRef("  <abc@x.example> ")).toBe("abc@x.example");
    expect(cleanRef("   ")).toBeNull();
    expect(cleanRef(null)).toBeNull();
  });
});

describe("fake inbound provider", () => {
  it("only simulates: every message is labelled simulated, and no webhook can ever verify", () => {
    const p = new FakeInboundProvider();
    const m = p.simulate({ from: "a@b.example", to: "me@lumiere.example", subject: "Hi", body: "Hello" });
    expect(m).toMatchObject({ provider: "fake-inbound", simulated: true, from: "a@b.example" });
    expect(m.providerMessageId).toMatch(/^fake-in-/);
    expect(m.messageRef).toMatch(/^<fake-in-.+@inbound\.lumiere-growth\.invalid>$/);
    expect(p.verifySignature()).toBe(false);
    expect(getInboundProvider().simulated).toBe(true);
    expect(p.simulate({ from: "a@b.example", to: "x", subject: "s", body: "b", providerMessageId: "fixed-1" }).providerMessageId).toBe("fixed-1");
  });
  it("has a fictional example for every category", () => {
    expect(Object.keys(FAKE_REPLIES).sort()).toEqual(["INTERESTED", "NOT_INTERESTED", "OBJECTION", "OTHER", "OUT_OF_OFFICE", "QUESTION", "UNSUBSCRIBE"]);
    for (const r of Object.values(FAKE_REPLIES)) expect(r.body).not.toMatch(/@(?!.*\.example)/);
  });
});

describe("inbox views and query parsing", () => {
  it("archived and unsubscribed views include archived conversations; the others don't; folded (merged) ones never show", () => {
    expect(viewWhere("archived")).toEqual({ archivedAt: { not: null }, mergedIntoId: null });
    const opt = { emails: ["a@b.example"], businessIds: ["biz1"] };
    expect(viewWhere("unsubscribed", opt)).toEqual({
      mergedIntoId: null,
      OR: [{ classification: "UNSUBSCRIBE" }, { email: { in: ["a@b.example"] } }, { businessId: { in: ["biz1"] } }],
    });
    for (const v of Object.keys(VIEWS) as (keyof typeof VIEWS)[]) {
      expect(viewWhere(v)).toMatchObject({ mergedIntoId: null });
      if (v !== "archived" && v !== "unsubscribed") expect(viewWhere(v)).toMatchObject({ archivedAt: null });
    }
    expect(viewWhere("unmatched")).toMatchObject({ businessId: null });
  });
  it("the opted-out exclusion is NULL-safe (keeps unclassified and unmatched conversations)", () => {
    const w = viewWhere("needs_reply", { emails: ["a@b.example"], businessIds: ["biz1"] });
    expect(w).toMatchObject({
      AND: [
        { OR: [{ classification: null }, { classification: { not: "UNSUBSCRIBE" } }] },
        { email: { notIn: ["a@b.example"] } },
        { OR: [{ businessId: null }, { businessId: { notIn: ["biz1"] } }] },
      ],
    });
    expect(JSON.stringify(w)).not.toContain('"NOT"');
  });
  it("falls back safely on unknown query values", () => {
    expect(inboxQuerySchema.parse({ view: "drop table", sort: "x", q: "  salon  " })).toMatchObject({ view: "all", sort: "newest", q: "salon" });
  });
  it("shows a contact name only for a verified, named person", () => {
    expect(verifiedContactName({ personName: "Jane Example", kind: "NAMED_PERSON", verification: "VERIFIED" })).toBe("Jane Example");
    expect(verifiedContactName({ personName: "Jane Example", kind: "NAMED_PERSON", verification: "UNVERIFIED" })).toBeNull();
    expect(verifiedContactName({ personName: "Jane Example", kind: "GENERIC_BUSINESS", verification: "VERIFIED" })).toBeNull();
    expect(verifiedContactName(null)).toBeNull();
  });
});
