import { describe, expect, it } from "vitest";
import { CSV_TEMPLATE, LEAD_CSV_COLUMNS } from "@/lib/csv/columns";
import { csvCell, toCsv } from "@/lib/csv/export";
import { parseLeadCsv } from "@/lib/csv/import";

describe("CSV export", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(csvCell('Cuts, "Colour"\nand more')).toBe('"Cuts, ""Colour""\nand more"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(["a", "b"])).toBe("a; b");
  });
  it("neutralises spreadsheet formulas", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+44 7700 900123")).toBe("'+44 7700 900123");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
  });
  it("writes a BOM and CRLF rows", () => {
    const out = toCsv([{ a: 1 }], [{ header: "a", value: (r) => r.a }]);
    expect(out).toBe("﻿a\r\n1\r\n");
  });
});

describe("CSV import parsing", () => {
  it("accepts the downloadable template", () => {
    const r = parseLeadCsv(CSV_TEMPLATE, "FICTIONAL");
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0];
    expect(row.input.name).toBe("Example Hair Studio");
    expect(row.input.services).toEqual(["Cuts", "Colour", "Blow-dry"]);
    expect(row.email).toBe("info@example-hair.example.com");
    expect(row.emailKind).toBe("GENERIC_BUSINESS");
    expect(row.phone).toBe("+447700900123");
    expect(row.discoveredAt).toBe("2026-11-01T00:00:00.000Z");
  });

  it("maps alternative headers and ignores unknown columns", () => {
    const csv = "Business Name,Town,Telephone,Favourite colour\nAlias Salon,Leeds,0113 496 0999,blue\n";
    const r = parseLeadCsv(csv, "TEST");
    expect(r.rows[0].input.city).toBe("Leeds");
    expect(r.rows[0].phone).toBe("+441134960999");
    expect(r.errors).toEqual([{ row: 0, field: "header", message: 'Unknown column "Favourite colour" was ignored.' }]);
  });

  it("requires a name column", () => {
    const r = parseLeadCsv("city\nLeeds\n", "FICTIONAL");
    expect(r.rows).toEqual([]);
    expect(r.errors[0].message).toMatch(/name/);
  });

  it("reports row errors without stopping the other rows", () => {
    const csv = [
      LEAD_CSV_COLUMNS.join(","),
      "Good Salon,,,,,,,,,info@good.example,,,GB,,Leeds,,,,",
      ",,,,,,,,,,,,GB,,Leeds,,,,",
      "Bad Email,,,,,,,,,not-an-email,,,GB,,Leeds,,,,",
      "Bad Category,,,WIZARD,,,,,,,,,GB,,Leeds,,,,",
    ].join("\n");
    const r = parseLeadCsv(csv, "FICTIONAL");
    expect(r.rows.map((x) => x.input.name)).toEqual(["Good Salon"]);
    expect(r.errors.map((e) => e.row).sort()).toEqual([2, 3, 4]);
  });

  it("rejects real-looking contact details (Phase 1 boundary)", () => {
    const csv = "name,website,email,phone\nReal Salon,https://realsalon.co.uk,owner@gmail.com,07911 123456\n";
    const r = parseLeadCsv(csv, "FICTIONAL");
    expect(r.rows).toEqual([]);
    const fictional = r.errors.filter((e) => e.field === "fictional");
    expect(fictional.length).toBe(4); // website, email, phone + the hint
  });

  it("rejects a real-looking source URL", () => {
    const r = parseLeadCsv("name,source_url\nSalon,https://www.realdirectory.co.uk/x\n", "FICTIONAL");
    expect(r.rows).toEqual([]);
    expect(r.errors.some((e) => e.message.includes("Source URL"))).toBe(true);
  });

  it("refuses files over the row limit", () => {
    const csv = "name\n" + Array.from({ length: 2001 }, (_, i) => `Salon ${i}`).join("\n");
    const r = parseLeadCsv(csv, "FICTIONAL");
    expect(r.rows).toEqual([]);
    expect(r.errors[0].message).toMatch(/2000/);
  });
});
